// The extension side of the host protocol (ARCHITECTURE.md §4.1): the shape check, and the constants that must be
// the same as in host/src/proto.rs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { HEADER_NAMES, HOST_NAME, MAX_URL, VERSION, castRequest, connOf, errorMessage, isHostMessage, putSession } from '../src/shared/proto.ts';
import { MAX_HEADER_VALUE } from '../src/shared/headers.ts';

const rust = (file) => readFileSync(new URL(`../../host/src/${file}`, import.meta.url), 'utf8');

test('constants are the same as in the host', () => {
  const src = rust('proto.rs');
  const names = src.match(/HEADER_NAMES: \[&str; 4\] = \[([^\]]*)\]/)?.[1];
  assert.deepEqual(JSON.parse(`[${names}]`), [...HEADER_NAMES]);
  assert.match(src, /pub const MAX_URL: usize = 8 \* 1024;/);
  assert.equal(MAX_URL, 8 * 1024);
  assert.match(src, /pub const MAX_HEADER_VALUE: usize = 16 \* 1024;/);
  assert.equal(MAX_HEADER_VALUE, 16 * 1024);
  assert.match(src, /pub const VERSION: u8 = 1;/);
  assert.equal(VERSION, 1);
  assert.match(rust('install.rs'), new RegExp(`HOST_NAME: &str = "${HOST_NAME.replaceAll('.', '\\.')}"`));
  // Each error code of a sjuryggd call has its own text: old_daemon is not unknown_session.
  for (const code of ['old_daemon', 'unknown_session', 'no_daemon', 'unknown_device']) {
    assert.match(rust('sjurygg.rs'), new RegExp(`"${code}"`), code);
    assert.notEqual(errorMessage(code, 'd')[0], 'errOther', code);
  }
});

test('messages of the host pass', () => {
  for (const m of [
    { v: 1, type: 'result', id: 3, ok: true },
    { v: 1, type: 'result', id: null, ok: false, error: { code: 'invalid_message', detail: 'x' } },
    { v: 1, type: 'devices', id: 3, devices: [{ id: 'cast:abc', name: 'TV', protocol: 'cast', playing: false }] },
    { v: 1, type: 'devices', devices: [] },
    { v: 1, type: 'devices', devices: [{ id: 'manual:tv.lan', name: 'TV', protocol: 'unknown', playing: false, address: 'tv.lan' }] },
    {
      v: 1, type: 'session', session: '1', device: 'cast:abc', state: 'paused', position: 12.5, duration: 60, live: false,
      dvr_window: 0, text_tracks: [{ id: '0', label: 'English' }], item: 'clip.mp4', up_next: ['next.mp4'], place: 2,
    },
    { v: 1, type: 'session.ended', session: '1', last_position: 312.4, reason: 'stopped' },
  ]) {
    assert.equal(isHostMessage(m), true, JSON.stringify(m));
  }
});

test('bad messages fail', () => {
  for (const m of [
    null,
    'result',
    [],
    { type: 'result', id: 1, ok: true },
    { v: 2, type: 'result', id: 1, ok: true },
    { v: 1, type: 'other' },
    { v: 1, type: 'result', id: '1', ok: true },
    { v: 1, type: 'result', id: 1, ok: 'yes' },
    { v: 1, type: 'result', id: 1, ok: false, error: 'x' },
    { v: 1, type: 'devices', devices: [{ id: 1, name: 'TV' }] },
    { v: 1, type: 'devices', devices: {} },
    { v: 1, type: 'devices', devices: [{ id: 'manual:tv.lan', name: 'TV', address: 1 }] },
    { v: 1, type: 'session', session: 1, state: 'playing', position: 0 },
    // The popup reads the device, the duration, the item and the tracks.
    { v: 1, type: 'session', session: '1', state: 'playing', position: 0, duration: 1, item: 'x', text_tracks: [] },
    { v: 1, type: 'session', session: '1', device: 'd', state: 'playing', position: 0, duration: 1, item: 'x', text_tracks: [{ id: 1 }] },
    // The popup reads the queue titles after the item ("Up next").
    { v: 1, type: 'session', session: '1', device: 'd', state: 'playing', position: 0, duration: 1, item: 'x', text_tracks: [], place: 1 },
    { v: 1, type: 'session', session: '1', device: 'd', state: 'playing', position: 0, duration: 1, item: 'x', text_tracks: [], up_next: [1], place: 1 },
    { v: 1, type: 'session.ended', session: '1' },
  ]) {
    assert.equal(isHostMessage(m), false, JSON.stringify(m));
  }
});

test('the Chromium ID in the host manifest comes from the key in build.mjs', () => {
  const build = readFileSync(new URL('../build.mjs', import.meta.url), 'utf8');
  const key = build.match(/const CHROMIUM_KEY =\s*'([A-Za-z0-9+/=]+)'/)?.[1];
  assert.ok(key);
  // Chromium: the first 16 bytes of SHA-256 of the public key, each hex digit 0-f written as a-p.
  const hex = createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32);
  const id = [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
  assert.match(rust('install.rs'), new RegExp(`CHROMIUM_ID: &str = "${id}"`));
});

test('connOf: the state of the connection after devices.list (REQ-UI-060)', () => {
  const devices = [{ id: 'cast:abc', name: 'TV', protocol: 'cast', playing: false }];
  assert.deepEqual(connOf({ v: 1, type: 'devices', id: 1, devices }), { conn: 'ok', detail: '', devices });
  const err = (code) => ({ v: 1, type: 'result', id: 1, ok: false, error: { code, detail: 'd' } });
  assert.equal(connOf(err('no_daemon')).conn, 'no_daemon');
  assert.equal(connOf(err('no_session_bus')).conn, 'no_session_bus');
  assert.equal(connOf(err('unavailable')).conn, 'unavailable');
  assert.equal(connOf(err('sjurygg_error')).conn, 'error');
  assert.equal(connOf(err('sjurygg_error')).detail, 'd');
  // native.ts errors: Chromium and Firefox texts for a missing manifest, a lost host, a timeout, a full queue.
  assert.equal(connOf(new Error('Specified native messaging host not found.')).conn, 'no_host');
  assert.equal(connOf(new Error('No such native application io.github.wireless_cable.sjurygg2go')).conn, 'no_host');
  assert.equal(connOf(new Error('host disconnected')).conn, 'host_exited');
  assert.equal(connOf(new Error('Native host has exited.')).conn, 'host_exited');
  assert.equal(connOf(new Error('no answer from the host to devices.list')).conn, 'unavailable');
  assert.equal(connOf(new Error('unavailable')).conn, 'unavailable');
});

test('putSession keeps the sessions that run and drops the ended ones', () => {
  const s = (session, state) => ({ session, device: 'd', state, position: 0, duration: 0, live: false, dvr_window: 0, text_tracks: [], item: '', up_next: [], place: 0 });
  let all = putSession({}, s('1', 'playing'));
  all = putSession(all, s('2', 'loading'));
  assert.deepEqual(Object.keys(all), ['1', '2']);
  all = putSession(all, s('1', 'paused'));
  assert.equal(all['1'].state, 'paused');
  assert.deepEqual(Object.keys(putSession(all, s('2', 'stopped'))), ['1']);
  assert.deepEqual(Object.keys(putSession(all, s('1', 'failed'))), ['2']);
  assert.deepEqual(Object.keys(putSession(all, all['1'], true)), ['2']);
});

test('castRequest: the host request for each source (ARCHITECTURE.md §4.1)', () => {
  const video = { id: 1, src: null, w: 640, h: 360, vh: 360, duration: 60, live: false, position: 12.5, paused: false,
    drm: false, playingAt: null, title: 'A\u0007b\n' + 'x'.repeat(300), captureOk: true };
  const hls = { kind: 'hls', url: 'https://cdn.example/v.m3u8', headers: { Cookie: 'c=1', Referer: 'https://a.example/', 'X-Other': 'no' } };
  const r = castRequest(hls, video, 'cast:abc', 'https://a.example/page');
  assert.equal(r.type, 'cast.url');
  assert.equal(r.kind, 'hls');
  assert.equal(r.start, 12.5);
  assert.equal(r.mode, 'ask');
  assert.deepEqual(r.headers, { cookie: 'c=1', referer: 'https://a.example/' });
  assert.equal([...r.title].length, 200);
  assert.doesNotMatch(r.title, /[\u0000-\u001f]/);
  assert.equal(castRequest(hls, { ...video, live: true }, 'd', '').start, null);
  const yt = castRequest({ kind: 'youtube', id: 'dQw4w9WgXcQ' }, video, 'd', '');
  assert.deepEqual([yt.type, yt.video_id, yt.start], ['cast.youtube', 'dQw4w9WgXcQ', 12.5]);
  for (const kind of ['capture', 'drm', 'none']) assert.equal(castRequest({ kind }, video, 'd', ''), null);
  // The mode of the popup sheet and of the menu (dialog), also for YouTube.
  assert.equal(castRequest(hls, video, 'd', '', 'replace').mode, 'replace');
  assert.equal(castRequest(hls, video, 'd', '', 'dialog').mode, 'dialog');
  assert.equal(castRequest({ kind: 'youtube', id: 'dQw4w9WgXcQ' }, video, 'd', '', 'dialog').mode, 'dialog');
});

test('isHostMessage: the session of a cast result and session.ended', () => {
  assert.ok(isHostMessage({ v: 1, type: 'result', id: 3, ok: true, session: '2' }));
  assert.ok(!isHostMessage({ v: 1, type: 'result', id: 3, ok: true, session: 2 }));
  // R2: the queue choice that sjuryggd used.
  for (const mode of ['append', 'replace']) assert.ok(isHostMessage({ v: 1, type: 'result', id: 3, ok: true, session: '2', mode }));
  for (const mode of ['ask', 'dialog', 1]) assert.ok(!isHostMessage({ v: 1, type: 'result', id: 3, ok: true, session: '2', mode }), String(mode));
  assert.ok(isHostMessage({ v: 1, type: 'session.ended', session: '2', last_position: 42.5, reason: 'error' }));
  assert.ok(isHostMessage({ v: 1, type: 'session.ended', session: '2', last_position: 0, reason: 'error', error: { code: 'key_changed', detail: 'fcast:tv' } }));
  assert.ok(!isHostMessage({ v: 1, type: 'session.ended', session: '2', last_position: 0, reason: 'error', error: { code: 'key_changed' } }));
  for (const bad of [{ last_position: 1, reason: 'gone' }, { last_position: Infinity, reason: 'stopped' }, { last_position: '1', reason: 'stopped' }])
    assert.ok(!isHostMessage({ v: 1, type: 'session.ended', session: '2', ...bad }), JSON.stringify(bad));
});

test('errorMessage: the message key of an error code, errOther with the detail for an unknown code', () => {
  assert.deepEqual(errorMessage('unsupported', 'x'), ['errUnsupported']);
  assert.deepEqual(errorMessage('no_youtube', ''), ['errNoYoutube'], 'F5');
  assert.deepEqual(errorMessage('youtube_unavailable', 'x'), ['errYoutubeUnavailable']);
  assert.deepEqual(errorMessage('no_capture', ''), ['errNoCapture'], 'F5');
  assert.deepEqual(errorMessage('no_video', ''), ['errNoVideo']);
  assert.deepEqual(errorMessage('sjurygg_error', 'D-Bus: no'), ['errOther', 'D-Bus: no']);
  assert.deepEqual(errorMessage('sjurygg_error', ''), ['errOther', 'sjurygg_error']);
  // A code that is a property of every object is not a key (Object.hasOwn).
  assert.deepEqual(errorMessage('toString', ''), ['errOther', 'toString']);
  assert.deepEqual(errorMessage('__proto__', ''), ['errOther', '__proto__']);
  // A cast that never played. The device ID of key_changed comes from the network: shell-quoted.
  assert.deepEqual(errorMessage('connect_failed', 'connect_failed'), ['errConnectFailed']);
  assert.deepEqual(errorMessage('key_changed', "fcast:a'b"), ['errKeyChanged', "sjurygg remove-device 'fcast:a'\\''b'"]);
  // The page chooses the title of the item: no detail of an item error in the text.
  for (const code of ['item_failed', 'item_stopped']) assert.deepEqual(errorMessage(code, 'Run evil, 404'), ['errItemFailed'], code);
  assert.deepEqual(errorMessage('ffmpeg_missing', 'Run evil'), ['errFfmpegMissing']);
  // The command only with its condition: a device that pretends to be the TV must not get trusted (sjurygg REQ-DSC-011).
  for (const lang of ['en', 'de', 'zh_TW']) {
    const m = JSON.parse(readFileSync(new URL(`../static/_locales/${lang}/messages.json`, import.meta.url), 'utf8')).errKeyChanged.message;
    assert.ok(m.split('$CMD$').length === 2 && /If you installed|Wenn Sie die TV-App|如果您重新安裝/.test(m) && /do not run|nicht aus|不要執行/.test(m), lang);
  }
  // The fixed texts of the item errors are in each locale. i18n.test.mjs finds only literal t() keys.
  for (const lang of ['en', 'de', 'zh_TW']) {
    const m = JSON.parse(readFileSync(new URL(`../static/_locales/${lang}/messages.json`, import.meta.url), 'utf8'));
    for (const key of ['errItemFailed', 'errFfmpegMissing']) assert.ok(m[key]?.message && !m[key].message.includes('$'), `${lang} ${key}`);
  }
  // Each key is in the English messages.
  const en = JSON.parse(readFileSync(new URL('../static/_locales/en/messages.json', import.meta.url), 'utf8'));
  for (const code of ['unsupported', 'no_host', 'host_exited', 'no_daemon', 'unavailable', 'no_session_bus', 'unknown_device', 'unknown_session', 'no_video', 'private', 'connect_failed', 'key_changed', 'no_youtube', 'youtube_unavailable', 'no_capture', 'x']) {
    assert.ok(Object.hasOwn(en, errorMessage(code, 'd')[0]), code);
  }
});
