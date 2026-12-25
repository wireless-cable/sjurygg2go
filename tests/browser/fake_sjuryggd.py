# A fake sjuryggd for the browser tests (ARCHITECTURE.md §9). It serves the part of the sjurygg D-Bus interface
# that the host uses: Daemon1.ListDevices, CastUrl, CastYouTube, GetSettings, SetSetting and DevicesChanged, the Session1 objects at
# …/session/<n> with their Error and Ended signals, and ObjectManager.GetManagedObjects. Keep the shapes in sync with
# the fake of host/tests/host.rs.
# Usage: python3 -I fake_sjuryggd.py <calls-file>      (on the bus of DBUS_SESSION_BUS_ADDRESS)
# Each method call adds one line to <calls-file>: the method and its arguments (CastUrl, CastYouTube: one JSON object).
# At the start, session 1 of another client plays on fake:tv1. A device with a session is "playing".
# CastUrl works as in sjuryggd: kind dash gives UrlRefused, an option key or header name that sjuryggd does not
# know gives InvalidArgument, mode ask on a playing device follows the setting
# already_playing (default ask: AskUser), append adds to the queue of the device session, replace replaces it.
# A file <calls-file>.refuse makes each CastUrl give UrlRefused. Stop sends Ended(stopped, Position), then the object
# goes away, as in sjuryggd. With a file <calls-file>.silent, Stop sends no Ended (a later call gets UnknownObject).
# With a file <calls-file>.old, CastUrl and CastYouTube give UnknownMethod, as a sjuryggd from before CastUrl.
# CastYouTube works as CastUrl, with the options title and start. An FCast device gives Unsupported. With a file
# <calls-file>.ytfail, it gives YouTubeUnavailable before the queue choice (sjuryggd gives it after the choice).
# With a file <calls-file>.keychanged, a new session does not connect: it stays "connecting", then sends
# Error(KeyChanged, [device]) and Ended(connect_failed, 0), and goes away.
# Signals: SIGHUP starts session 1 again. SIGUSR1 adds a device, SIGUSR2 removes all devices; both send
# DevicesChanged. SIGWINCH runs the command in <calls-file>.cmd: "ended <reason>", "error <code> <arg>..." or
# "queue <title>|<title>..." (adds the titles at the end of the queue) on the newest session, or "set <key> <value>"
# for a setting.
import json
import os
import signal
import sys

import gi

gi.require_version('Gio', '2.0')
from gi.repository import Gio, GLib  # noqa: E402

try:
    gi.require_version('GLibUnix', '2.0')
    from gi.repository import GLibUnix  # noqa: E402

    on_signal = GLibUnix.signal_add
except (ImportError, ValueError):
    on_signal = GLib.unix_signal_add

APP_ID = 'io.github.wireless_cable.Sjurygg'
PATH = '/io/github/wireless_cable/Sjurygg'
D1 = 'io.github.wireless_cable.Sjurygg.Daemon1'
S1 = 'io.github.wireless_cable.Sjurygg.Session1'
ERR = 'io.github.wireless_cable.Sjurygg.Error.'
XML = f'''<node>
<interface name="{D1}"><method name="ListDevices"><arg type="a(sssasb)" direction="out"/></method>
<method name="CastUrl"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="a{{ss}}" direction="in"/>
<arg type="a{{sv}}" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="in"/>
<arg type="o" direction="out"/></method>
<method name="CastYouTube"><arg type="s" direction="in"/><arg type="a{{sv}}" direction="in"/><arg type="s" direction="in"/>
<arg type="s" direction="in"/><arg type="o" direction="out"/></method>
<method name="SetSetting"><arg type="s" direction="in"/><arg type="v" direction="in"/></method>
<method name="GetSettings"><arg type="a{{sv}}" direction="out"/></method>
<signal name="DevicesChanged"/></interface>
<interface name="org.freedesktop.DBus.ObjectManager"><method name="GetManagedObjects">
<arg type="a{{oa{{sa{{sv}}}}}}" direction="out"/></method></interface>
<interface name="{S1}">
<method name="Pause"/><method name="Resume"/><method name="Stop"/>
<method name="Seek"><arg type="d" direction="in"/></method>
<method name="SetVolume"><arg type="d" direction="in"/></method>
<method name="SetTextTrack"><arg type="s" direction="in"/></method>
<property name="Device" type="s" access="read"/><property name="State" type="s" access="read"/>
<property name="Position" type="d" access="read"/><property name="Duration" type="d" access="read"/>
<property name="Item" type="s" access="read"/><property name="Queue" type="as" access="read"/>
<property name="TextTracks" type="a(ss)" access="read"/>
<signal name="Error"><arg type="s"/><arg type="as"/></signal>
<signal name="Ended"><arg type="s"/><arg type="d"/></signal></interface></node>'''

calls_file = sys.argv[1]
devices = [
    ('fake:tv1', 'Test TV', 'cast', ['127.0.0.1:8009']),
    ('fake:tv2', 'Test FCast', 'fcast', ['127.0.0.1:46899']),
    # Added by the user. The host moves it to the top. The long address must wrap in the popup.
    ('manual:tv', 'Added TV', 'unknown', ['living-room-television-with-a-very-long-host-name.home.arpa', '127.0.0.1']),
]
settings = {'already_playing': 'ask'}
# As sjuryggd weburl::OPTION_KEYS and HEADER_NAMES.
OPTION_KEYS = {'title', 'page_url', 'start'}
HEADER_NAMES = {'cookie', 'referer', 'origin', 'user-agent'}
# Session number -> its properties and the registration ID.
sessions = {}
next_n = [2]
info = Gio.DBusNodeInfo.new_for_xml(XML)
loop = GLib.MainLoop()
bus = {}


def record(*words):
    with open(calls_file, 'a') as f:
        print(*words, file=f)


def path_of(n):
    return f'{PATH}/session/{n}'


def props(n):
    s = sessions[n]
    return {
        'Device': GLib.Variant('s', s['Device']),
        'State': GLib.Variant('s', s['State']),
        'Position': GLib.Variant('d', s['Position']),
        'Duration': GLib.Variant('d', s['Duration']),
        'Item': GLib.Variant('s', s['Item']),
        'Queue': GLib.Variant('as', s['Queue']),
        'TextTracks': GLib.Variant('a(ss)', [('1', 'English'), ('2', 'Deutsch')]),
    }


def changed(n, name, value):
    sessions[n][name] = value
    body = GLib.Variant('(sa{sv}as)', (S1, {name: props(n)[name]}, []))
    bus['conn'].emit_signal(None, path_of(n), 'org.freedesktop.DBus.Properties', 'PropertiesChanged', body)


def start_session(n, device, item, position, duration):
    sessions[n] = {'Device': device, 'State': 'playing', 'Position': position, 'Duration': duration, 'Item': item,
                   'Queue': [item]}
    sessions[n]['id'] = bus['conn'].register_object(path_of(n), info.lookup_interface(S1), session_call, session_prop, None)


def end_session(n, reason, send=True):
    s = sessions.pop(n)
    if send:
        bus['conn'].emit_signal(None, path_of(n), S1, 'Ended', GLib.Variant('(sd)', (reason, s['Position'])))
    bus['conn'].unregister_object(s['id'])


def fail_connect(n, device):
    bus['conn'].emit_signal(None, path_of(n), S1, 'Error', GLib.Variant('(sas)', ('KeyChanged', [device])))
    end_session(n, 'connect_failed')


def session_of(device):
    return next((n for n, s in sessions.items() if s['Device'] == device), None)


def cast_url(params, inv):
    url, kind, headers, options, device, mode = params.unpack()
    record('CastUrl', json.dumps({'url': url, 'kind': kind, 'headers': headers, 'options': options, 'device': device,
                                  'mode': mode}, sort_keys=True))
    if os.path.exists(calls_file + '.refuse') or kind == 'dash':
        return inv.return_dbus_error(ERR + 'UrlRefused', 'The URL uses a blocked port.')
    unknown = sorted(set(options) - OPTION_KEYS) + sorted(k for k in headers if k.lower() not in HEADER_NAMES)
    if unknown:
        return inv.return_dbus_error(ERR + 'InvalidArgument', 'unknown key ' + unknown[0])
    if device not in [d[0] for d in devices]:
        return inv.return_dbus_error(ERR + 'UnknownDevice', device)
    # A Google Cast receiver gives the duration -1 for a live stream, and sjuryggd passes it on.
    enqueue(device, options.get('title', ''), options, mode, -1.0 if url.endswith('/live.m3u8') else 4.0, inv)


def cast_youtube(params, inv):
    video_id, options, device, mode = params.unpack()
    record('CastYouTube', json.dumps({'video_id': video_id, 'options': options, 'device': device, 'mode': mode},
                                     sort_keys=True))
    unknown = sorted(set(options) - {'title', 'start'})
    if unknown:
        return inv.return_dbus_error(ERR + 'InvalidArgument', 'unknown key ' + unknown[0])
    protocol = next((d[2] for d in devices if d[0] == device), None)
    if protocol is None:
        return inv.return_dbus_error(ERR + 'UnknownDevice', device)
    if protocol == 'fcast':
        return inv.return_dbus_error(ERR + 'Unsupported', 'an FCast device cannot play a YouTube video (REQ-WEB-090)')
    if os.path.exists(calls_file + '.ytfail'):
        return inv.return_dbus_error(ERR + 'YouTubeUnavailable', 'YouTube did not accept the cast.')
    enqueue(device, options.get('title') or video_id, options, mode, 4.0, inv)


def enqueue(device, title, options, mode, duration, inv):
    n = session_of(device)
    if n is not None and mode == 'ask':
        mode = settings['already_playing']
        if mode == 'ask':
            return inv.return_dbus_error(ERR + 'AskUser', '')
    if n is None:
        n = next_n[0]
        next_n[0] += 1
        start_session(n, device, title, options.get('start', 0.0), duration)
        if os.path.exists(calls_file + '.keychanged'):
            sessions[n].update(State='connecting', Position=0.0)
            GLib.timeout_add(300, lambda: fail_connect(n, device) or GLib.SOURCE_REMOVE)
            return inv.return_value(GLib.Variant('(o)', (path_of(n),)))
        # The receiver plays: a property change after the answer, as in sjuryggd.
        GLib.idle_add(lambda: changed(n, 'State', 'playing') or GLib.SOURCE_REMOVE)
    elif mode == 'append':
        changed(n, 'Queue', sessions[n]['Queue'] + [title])
    else:
        sessions[n]['Queue'] = [title]
        sessions[n]['Position'] = options.get('start', 0.0)
        changed(n, 'Item', title)
    inv.return_value(GLib.Variant('(o)', (path_of(n),)))


def daemon_call(conn, sender, path, iface, method, params, inv):
    if method == 'ListDevices':
        rows = [(i, name, p, a, session_of(i) is not None) for i, name, p, a in devices]
        return inv.return_value(GLib.Variant('(a(sssasb))', (rows,)))
    if method == 'GetManagedObjects':
        objects = {path_of(n): {S1: props(n)} for n in sessions}
        return inv.return_value(GLib.Variant('(a{oa{sa{sv}}})', (objects,)))
    if method in ('CastUrl', 'CastYouTube') and os.path.exists(calls_file + '.old'):
        return inv.return_dbus_error('org.freedesktop.DBus.Error.UnknownMethod', f"Unknown method '{method}'")
    if method == 'CastUrl':
        return cast_url(params, inv)
    if method == 'CastYouTube':
        return cast_youtube(params, inv)
    if method == 'GetSettings':
        return inv.return_value(GLib.Variant('(a{sv})', ({k: GLib.Variant('s', v) for k, v in settings.items()},)))
    if method == 'SetSetting':
        key, value = params.unpack()
        record('SetSetting', key, value)
        settings[key] = value
        return inv.return_value(None)
    inv.return_dbus_error('org.freedesktop.DBus.Error.UnknownMethod', method)


def session_call(conn, sender, path, iface, method, params, inv):
    n = int(path.rsplit('/', 1)[1])
    args = params.unpack()
    record(method, *args)
    if method == 'Pause':
        changed(n, 'State', 'paused')
    elif method == 'Resume':
        changed(n, 'State', 'playing')
    elif method == 'Seek':
        changed(n, 'Position', float(args[0]))
    inv.return_value(None)
    if method == 'Stop':
        end_session(n, 'stopped', send=not os.path.exists(calls_file + '.silent'))


def session_prop(conn, sender, path, iface, name):
    return props(int(path.rsplit('/', 1)[1]))[name]


def on_bus(conn, _name):
    bus['conn'] = conn
    conn.register_object(PATH, info.lookup_interface(D1), daemon_call, None, None)
    conn.register_object(PATH, info.lookup_interface('org.freedesktop.DBus.ObjectManager'), daemon_call, None, None)

    def start():
        if 1 not in sessions:
            start_session(1, 'fake:tv1', 'Test clip', 83.0, 902.0)
        return GLib.SOURCE_CONTINUE

    start()
    on_signal(GLib.PRIORITY_DEFAULT, signal.SIGHUP, start)

    def more():
        devices.append(('fake:tv3', 'Kitchen TV', 'cast', ['127.0.0.1:8010']))
        conn.emit_signal(None, PATH, D1, 'DevicesChanged', None)
        return GLib.SOURCE_CONTINUE

    def none():
        devices.clear()
        conn.emit_signal(None, PATH, D1, 'DevicesChanged', None)
        return GLib.SOURCE_CONTINUE

    def command():
        words = open(calls_file + '.cmd').read().split()
        if words[:1] == ['set'] and len(words) == 3:
            settings[words[1]] = words[2]
            return GLib.SOURCE_CONTINUE
        n = max(sessions, default=None)
        if n is None or not words:
            return GLib.SOURCE_CONTINUE
        if words[0] == 'queue':
            changed(n, 'Queue', sessions[n]['Queue'] + open(calls_file + '.cmd').read().split(None, 1)[1].strip().split('|'))
        elif words[0] == 'ended':
            end_session(n, words[1])
        elif words[0] == 'error':
            conn.emit_signal(None, path_of(n), S1, 'Error', GLib.Variant('(sas)', (words[1], words[2:])))
        return GLib.SOURCE_CONTINUE

    on_signal(GLib.PRIORITY_DEFAULT, signal.SIGUSR1, more)
    on_signal(GLib.PRIORITY_DEFAULT, signal.SIGUSR2, none)
    on_signal(GLib.PRIORITY_DEFAULT, signal.SIGWINCH, command)


def on_name(_conn, name):
    print('fake sjuryggd owns', name, flush=True)


on_signal(GLib.PRIORITY_DEFAULT, signal.SIGTERM, lambda: loop.quit() or GLib.SOURCE_REMOVE)
Gio.bus_own_name(Gio.BusType.SESSION, APP_ID, Gio.BusNameOwnerFlags.NONE, on_bus, on_name, lambda *_: loop.quit())
loop.run()
