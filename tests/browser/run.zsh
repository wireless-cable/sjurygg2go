#!/bin/zsh
# Browser tests: Vivaldi, Chrome and Firefox with new, empty profiles on Xvfb (REQ-TST-001, REQ-TST-010).
# Usage: tests/browser/run.zsh [vivaldi] [chrome] [firefox]     (no argument: all three).
# chrome needs /opt/google/chrome/chrome. Without it, the script prints SKIP and runs the other browsers. B2TV_MODES: see "Modes" below.
# Needs: Xvfb, ffmpeg, libXtst (xkey.py), python3 with PyGObject, dbus-daemon, node, /opt/vivaldi/vivaldi,
# /opt/firefox/firefox-bin with the de and zh-TW language packs (distribution/extensions),
# and first `npm run build` and `cargo build --release --manifest-path host/Cargo.toml`.
# Scratch folder: $B2TV_SCRATCH, default ~/Projects/sjurygg2go-audit/browser-test. Profiles and HOME go in it, never the
# user's. Audio is blocked: PULSE_SERVER and PIPEWIRE_REMOTE point to /nonexistent.
# Each browser gets the real host, installed with `sjurygg2go-host install` into its test HOME, and a fake sjuryggd
# on a private session bus. The browsers never see the session bus of the user.
emulate -L zsh
setopt err_return no_unset pipe_fail

here=${0:A:h}
repo=${here:h:h}
scratch=${B2TV_SCRATCH:-$HOME/Projects/sjurygg2go-audit/browser-test}
run=$scratch/run
# The script deletes $run. Refuse any scratch folder that is not a folder in a folder .../<name>-audit/.
[[ $scratch == */[a-z0-9]*-audit/[a-z0-9]* && $scratch != */*-audit/*/* ]] || { print -u2 "B2TV_SCRATCH must be a folder in a folder <name>-audit/: $scratch"; return 2 }
browsers=("$@")
(( $#browsers )) || browsers=(vivaldi chrome firefox)
if (( ${browsers[(I)chrome]} )) && [[ ! -x /opt/google/chrome/chrome ]]; then
  print 'SKIP chrome: /opt/google/chrome/chrome is missing'
  browsers=(${browsers:#chrome})
  (( $#browsers )) || return 0
fi
pids=()

# Waits until the browser opens its debug port (60 s at most, for a busy PC), then 5 s for the first pages.
wait_port() {
  local i
  for i in {1..120}; do
    python3 -I -c 'import socket, sys; socket.create_connection(("127.0.0.1", int(sys.argv[1])), 1).close()' $1 2>/dev/null && break
    sleep 0.5
  done
  sleep 5
}
free_port() { python3 -I -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])' }

# A PID and all its child processes. Only processes that this script started, never a name pattern.
tree() { local c; print $1; for c in $(pgrep -P $1); do tree $c; done }

stop() {
  local all=() p
  for p in $@; do all+=($(tree $p)); done
  (( $#all )) || return 0
  kill $all 2>/dev/null || true
  sleep 2
  kill -9 $all 2>/dev/null || true
  return 0
}

cleanup() { stop ${(Oa)pids}; pids=(); return 0 }
# INT and TERM end the script: the cleanup empties pids, so the loop must not go on.
trap cleanup EXIT
trap 'cleanup; exit 1' INT TERM

[[ -f $repo/extension/dist/chromium/manifest.json && -f $repo/extension/dist/firefox/manifest.json ]] || {
  print -u2 "run 'npm run build' first"; return 2 }
[[ -x $repo/host/target/release/sjurygg2go-host ]] || {
  print -u2 "run 'cargo build --release --manifest-path host/Cargo.toml' first"; return 2 }

rm -rf -- $run
mkdir -p $run/media $run/bin $run/bus $scratch/shots
# A copy of the host: the driver finds the host processes by this path.
cp $repo/host/target/release/sjurygg2go-host $run/bin/

# A private session bus, as in host/tests/host.rs. No service folder, so it can never start a real sjuryggd.
print -r -- "<!DOCTYPE busconfig PUBLIC \"-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN\"
 \"http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd\">
<busconfig><type>session</type><listen>unix:dir=$run/bus</listen><auth>EXTERNAL</auth>
<policy context=\"default\"><allow send_destination=\"*\"/><allow receive_sender=\"*\"/><allow own=\"*\"/></policy></busconfig>" \
  > $run/bus/bus.conf
dbus-daemon --config-file=$run/bus/bus.conf --nofork --print-address=1 > $run/bus/address & pids+=($!)
for i in {1..50}; do [[ -s $run/bus/address ]] && break; sleep 0.1; done
bus=$(head -1 $run/bus/address)
[[ $bus == unix:* ]] || { print -u2 "no private bus"; return 2 }

# Test media: generated, so the repository holds no binary files.
ffmpeg -loglevel error -f lavfi -i testsrc=size=640x360:rate=25 -t 4 -c:v libx264 -pix_fmt yuv420p $run/media/a.mp4
ffmpeg -loglevel error -f lavfi -i testsrc2=size=640x360:rate=25 -t 4 -c:v libvpx -b:v 300k $run/media/b.webm
cp $run/media/b.webm $run/media/seg0.webm
print -l '#EXTM3U' '#EXT-X-TARGETDURATION:4' '#EXT-X-PLAYLIST-TYPE:VOD' '#EXTINF:4.0,' 'seg0.webm' '#EXT-X-ENDLIST' \
  > $run/media/v.m3u8
# IT-SRC-010: a live playlist (no end tag) and a DASH manifest. The extension never reads them; the pages do.
print -l '#EXTM3U' '#EXT-X-TARGETDURATION:4' '#EXT-X-MEDIA-SEQUENCE:0' '#EXTINF:4.0,' 'seg0.webm' > $run/media/live.m3u8
print -r -- '<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT4S"><Period><AdaptationSet mimeType="video/webm"><Representation id="1" bandwidth="300000"><BaseURL>seg0.webm</BaseURL></Representation></AdaptationSet></Period></MPD>' > $run/media/v.mpd
# IT-CST-001: a file of 30 s, so the tab video plays on with no loop.
ffmpeg -loglevel error -f lavfi -i testsrc=size=320x180:rate=25 -t 30 -c:v libx264 -pix_fmt yuv420p $run/media/long.mp4
# IT-HST-004: a test extension with another ID.
cp -r $here/other $run/other

# The test build is the real build plus a host permission for the test server. This stands for the user's
# "Allow this site" (REQ-PRV-003). The pattern has no port (Firefox does not match a port).
for b in $browsers; do
  # One Chromium build for Vivaldi and Chrome.
  src=chromium
  [[ $b == firefox ]] && src=firefox
  cp -r $repo/extension/dist/$src $run/ext-$b
  python3 -I -c 'import json,sys; p=sys.argv[1]; m=json.load(open(p)); m["host_permissions"]=["*://127.0.0.1/*"]; m["commands"]={"_execute_action":{"suggested_key":{"default":"Ctrl+Shift+U"}}}; json.dump(m,open(p,"w"),indent=1)' \
    $run/ext-$b/manifest.json
done

srv_port=$(free_port)
python3 -I $here/server.py $srv_port $run/media & pids+=($!)

# A free X display: no socket and no lock file.
display=140
while [[ -e /tmp/.X11-unix/X$display || -e /tmp/.X$display-lock ]]; do (( display++ )); done
Xvfb :$display -screen 0 1280x800x24 -nolisten tcp 2>/dev/null & pids+=($!)
sleep 1

base="http://127.0.0.1:$srv_port/"
# FONTCONFIG_FILE: the system fontconfig file for the test HOME. (The too-small text in Vivaldi came from its own
# body style on extension pages, fixed in ui.css.)
[[ -f /etc/fonts/fonts.conf ]] || { print -u2 'no /etc/fonts/fonts.conf'; return 2 }
# No XDG folder of the user: the browsers use only the test HOME.
quiet=(env -u WAYLAND_DISPLAY -u LC_ALL -u LC_MESSAGES -u XDG_CONFIG_HOME -u XDG_DATA_HOME -u XDG_CACHE_HOME DISPLAY=:$display PULSE_SERVER=/nonexistent PIPEWIRE_REMOTE=/nonexistent
  FONTCONFIG_FILE=/etc/fonts/fonts.conf DBUS_SESSION_BUS_ADDRESS=$bus)
result=0

# Modes: each one is a new browser with a new profile and HOME. B2TV_MODES selects some of them (default: all).
#   main     the detection, the menu, the host and the casts, the keyboard (IT-L10N-010) and the removal of a site (IT-PRV-003)
#   private  private windows (IT-PRV-010)
#   de zh-TW the popup and the pages in that language (IT-L10N-001)
#   frames   a player frame of another site (b.localhost) with the stream of a third site (c.localhost), and
#            "Allow these sites too" for the frame site. The stream site needs no grant (resource list)
modes=(${=B2TV_MODES:-main private de zh-TW frames})
for b in $browsers; do
for mode in $modes; do
  dbg=$(free_port)
  home=$run/$b-$mode-home
  calls=$run/$b-$mode-calls
  mkdir -p $home/bin
  # A fake sjurygg-gtk first in PATH (ARCHITECTURE.md §5.1): it writes its arguments and G_MESSAGES_DEBUG to
  # $home/dialog-args, prints $home/dialog-out and exits with the code in $home/dialog-code. The browser gets
  # G_MESSAGES_DEBUG=all, so the test sees that the host removes it.
  print -r -- "#!/bin/sh
echo \"\$* G_MESSAGES_DEBUG=\${G_MESSAGES_DEBUG-unset}\" >> '$home/dialog-args'
cat '$home/dialog-out' 2>/dev/null
exit \$(cat '$home/dialog-code' 2>/dev/null || echo 0)" > $home/bin/sjurygg-gtk
  chmod 755 $home/bin/sjurygg-gtk
  # The real install command, with HOME in the run folder (REQ-HST-002).
  env -u XDG_CONFIG_HOME HOME=$home $run/bin/sjurygg2go-host install --browser $b || { result=1; continue }
  manifest=$home/.mozilla/native-messaging-hosts/io.github.wireless_cable.sjurygg2go.json
  [[ $b == vivaldi ]] && manifest=$home/.config/vivaldi/NativeMessagingHosts/io.github.wireless_cable.sjurygg2go.json
  [[ $b == chrome ]] && manifest=$home/.config/google-chrome/NativeMessagingHosts/io.github.wireless_cable.sjurygg2go.json
  env DBUS_SESSION_BUS_ADDRESS=$bus python3 -I $here/fake_sjuryggd.py $calls > $run/$b-$mode-fake.log 2>&1 &
  fake=$!
  pids+=($fake)
  for i in {1..50}; do grep -q owns $run/$b-$mode-fake.log && break; sleep 0.1; done
  # The language: Vivaldi on Linux takes it from LANGUAGE (with --lang, i18n.getUILanguage stays en-US). Firefox
  # takes intl.locale.requested; /opt/firefox has the de and zh-TW language packs in distribution/extensions.
  lang=en-US
  [[ $mode == (de|zh-TW) ]] && lang=$mode
  drive_env=(B2TV_FAKE_PID=$fake B2TV_BUS=$bus B2TV_CALLS=$calls B2TV_HOME=$home B2TV_MANIFEST=$manifest B2TV_HOST_EXE=$run/bin/sjurygg2go-host
    B2TV_MODE=$mode B2TV_LANG=$lang B2TV_OTHER_EXT=$run/other DISPLAY=:$display)
  # The frames mode keeps the default autoplay policy of Vivaldi: the player frame has no user activation, as after
  # a page that started its player by itself (IT-CST-020 frames). The other modes allow autoplay with sound.
  # Firefox allows autoplay in all modes. With its default (1), Firefox also lets the content script play with sound.
  autoplay=(--autoplay-policy=no-user-gesture-required)
  [[ $mode == frames ]] && autoplay=()
  # IT-HST-004 and IT-ARC-004: the test extension with another ID, in the main and private modes. Firefox: the
  # driver installs it in the main mode.
  exts=$run/ext-$b
  [[ $mode == (main|private) ]] && exts+=,$run/other
  if [[ $b != firefox ]]; then
    # The profile is the default place under the test HOME: there the browser reads NativeMessagingHosts/.
    # Chrome: the same CDP driver as Vivaldi. It ignores --load-extension, so the driver loads the extensions through
    # CDP (B2TV_LOAD_EXT). It gives no debug port for its default profile folder, and it looks for the hosts in the
    # profile folder: a link goes to the folder of the real install command.
    exe=/opt/vivaldi/vivaldi udd=$home/.config/vivaldi load=(--load-extension=$exts)
    if [[ $b == chrome ]]; then
      exe=/opt/google/chrome/chrome udd=$home/chrome-profile load=(--enable-unsafe-extension-debugging)
      mkdir -p $udd
      ln -s $home/.config/google-chrome/NativeMessagingHosts $udd/NativeMessagingHosts
      drive_env+=(B2TV_LOAD_EXT=$exts)
    fi
    $quiet PATH=$home/bin:$PATH G_MESSAGES_DEBUG=all LANGUAGE=${lang/-/_} LANG=${lang/-/_}.UTF-8 HOME=$home $exe \
      --user-data-dir=$udd $load \
      --no-first-run --no-default-browser-check --ozone-platform=x11 --mute-audio --password-store=basic \
      $autoplay --remote-debugging-port=$dbg about:blank > $run/$b-$mode.log 2>&1 &
    pids+=($!)
    wait_port $dbg
    env $drive_env B2TV_BROWSER_PID=$pids[-1] node $here/drive.mjs $b $dbg $base $scratch/shots $run/ext-$b || result=1
  else
    profile=$run/$b-$mode-profile
    mkdir -p $profile
    print -l \
      'user_pref("media.autoplay.default", 0);' \
      'user_pref("browser.shell.checkDefaultBrowser", false);' \
      'user_pref("datareporting.policy.dataSubmissionEnabled", false);' \
      'user_pref("toolkit.telemetry.reportingpolicy.firstRun", false);' \
      'user_pref("browser.aboutwelcome.enabled", false);' \
      "user_pref(\"intl.locale.requested\", \"$lang\");" \
      "user_pref(\"layout.css.prefers-color-scheme.content-override\", ${B2TV_FF_SCHEME:-1});" \
      > $profile/user.js
    $quiet PATH=$home/bin:$PATH G_MESSAGES_DEBUG=all HOME=$home XDG_CONFIG_HOME=$home/.config MOZ_ENABLE_WAYLAND=0 \
      MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1 /opt/firefox/firefox-bin --no-remote --profile $profile --remote-debugging-port $dbg -remote-allow-system-access > $run/$b-$mode.log 2>&1 &
    pids+=($!)
    wait_port $dbg
    env $drive_env B2TV_BROWSER_PID=$pids[-1] \
      B2TV_THEME=$([[ ${B2TV_FF_SCHEME:-1} == 0 ]] && print dark || print light) node $here/drive.mjs firefox $dbg $base $scratch/shots $run/ext-$b || result=1
  fi
  # The browser, then the fake (the driver stopped it already, unless it failed before).
  stop $pids[-1] $fake
  pids[-1]=()  # the browser
  pids[-1]=()  # the fake sjuryggd
  # IT-PRV-021: the Cookie header of the cast is in no file of the profile or the test HOME, and not in the log of
  # the browser and the host. The browser keeps the cookie of the page in its own cookie store and HTTP cache: those
  # files do not count. (The value alone is also in a password word list of Vivaldi, and in the Firefox session
  # store as a name and a value.) Control: a cast of this mode sent the header to the fake sjuryggd.
  if grep -qF testsession=c00kie $calls 2>/dev/null; then
    hits=(${(f)"$(grep -rlaF testsession=c00kie $home ${profile:-} $run/$b-$mode.log 2>/dev/null | grep -vE '/(Cookies|cookies\.sqlite)(-journal|-wal)?$|/[Cc]ache2?/|/Cache_Data/' || true)"})
    if (( $#hits )); then print "FAIL $b IT-PRV-021 $mode: the cookie value is in ${(j:, :)hits}"; result=1
    else print "PASS $b IT-PRV-021 $mode: the cookie value is in no file of the profile and the test HOME, and not in the log"; fi
  fi
  profile=
done
done
return $result
