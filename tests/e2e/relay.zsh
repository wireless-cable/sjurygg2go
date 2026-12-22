#!/bin/zsh
# Relay end-to-end test (REQ-PRV-020, REQ-S2T-001, REQ-S2T-002): a cast that needs the page cookie and Referer, with a
# real sjuryggd and the FCast Receiver Desktop test receiver. Optional: not part of the gate and not of run.zsh.
# Usage: S2TVD=<path to sjuryggd> zsh tests/e2e/relay.zsh
# Needs: first `npm run build` and `cargo build --release --manifest-path host/Cargo.toml`, Xvfb, ffmpeg, busctl,
# journalctl, ImageMagick `import`, the user Flatpak org.fcast.Receiver, /opt/vivaldi/vivaldi.
# Scratch folder: $B2TV_SCRATCH, default ~/Projects/sjurygg2go-audit/e2e. sjuryggd, the browser and the host use
# only a private session bus and XDG folders and HOME in the scratch folder. The receiver has no audio.
# The script casts only to the device FCast-<hostname> (the test receiver). It stops when that name does not give
# exactly one device ID, or when the ID is in the file <scratch>/../owner-devices (one ID a line, outside the
# repository).
emulate -L zsh
setopt err_return no_unset pipe_fail

here=${0:A:h}
repo=${here:h:h}
scratch=${B2TV_SCRATCH:-$HOME/Projects/sjurygg2go-audit/e2e}
[[ $scratch == */[a-z0-9]*-audit/[a-z0-9]* && $scratch != */*-audit/*/* ]] || { print -u2 "B2TV_SCRATCH must be a folder in a folder <name>-audit/: $scratch"; return 2 }
s2tvd=${S2TVD:-}
[[ -x $s2tvd ]] || { print -u2 'set S2TVD to the sjuryggd binary'; return 2 }
[[ -f $repo/extension/dist/chromium/manifest.json && -x $repo/host/target/release/sjurygg2go-host ]] || {
  print -u2 'run npm run build and cargo build --release --manifest-path host/Cargo.toml first'; return 2 }
OWNER_DEVICES=()
[[ -r ${scratch:h}/owner-devices ]] && OWNER_DEVICES=(${(f)"$(<${scratch:h}/owner-devices)"})
DEVICE=FCast-$(hostname)
DBUS=(io.github.wireless_cable.Sjurygg /io/github/wireless_cable/Sjurygg io.github.wireless_cable.Sjurygg)
flatpak ps --columns=application | grep -qx org.fcast.Receiver && { print -u2 'org.fcast.Receiver runs already: stop it first'; return 2 }

pids=()
receiver=0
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
cleanup() { (( receiver )) && flatpak kill org.fcast.Receiver 2>/dev/null; receiver=0; stop ${(Oa)pids}; pids=(); return 0 }
trap cleanup EXIT
trap 'cleanup; exit 1' INT TERM
result=0
check() { if [[ $2 == 1 ]]; then print "PASS $1"; else print "FAIL $1 ${3:-}"; result=1; fi }
free_x() { local d=$1; while [[ -e /tmp/.X11-unix/X$d || -e /tmp/.X$d-lock ]]; do (( d++ )); done; print $d }
free_port() { python3 -I -c 'import socket,sys; s=socket.socket(); s.bind((sys.argv[1], 0)); print(s.getsockname()[1])' $1 }

rm -rf -- $scratch
mkdir -p $scratch/{bus,media/hls,bin,shots,home,vhome} $scratch/xdg/{config,data,cache,state,runtime}
chmod 700 $scratch/xdg/runtime
cp $repo/host/target/release/sjurygg2go-host $scratch/bin/

# The address of this machine on the LAN: a private address. sjuryggd 1.1.0 allows it for a page on that address
# (sjurygg REQ-WEB-020, option A). sjuryggd 1.2.0 and later refuse each address of this machine.
ip=$(ip -4 route get 1.1.1.1 | awk '{for (i = 1; i < NF; i++) if ($i == "src") print $(i + 1)}')
[[ $ip == (10.*|192.168.*|172.(1[6-9]|2[0-9]|3[01]).*) ]] || { print -u2 "no private LAN address: $ip"; return 2 }

# A private session bus with no service folder: nothing can start the sjuryggd of the user.
print -r -- "<!DOCTYPE busconfig PUBLIC \"-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN\"
 \"http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd\">
<busconfig><type>session</type><listen>unix:dir=$scratch/bus</listen><auth>EXTERNAL</auth>
<policy context=\"default\"><allow send_destination=\"*\"/><allow receive_sender=\"*\"/><allow own=\"*\"/></policy></busconfig>" \
  > $scratch/bus/bus.conf
dbus-daemon --config-file=$scratch/bus/bus.conf --nofork --print-address=1 > $scratch/bus/address & pids+=($!)
for i in {1..50}; do [[ -s $scratch/bus/address ]] && break; sleep 0.1; done
bus=$(head -1 $scratch/bus/address)
[[ $bus == unix:* ]] || { print -u2 'no private bus'; return 2 }
bctl() { busctl --address=$bus "$@" }

# sjuryggd: settings, keys and data only in the scratch folder. Its log goes to the journal (_PID).
env -i PATH=/usr/bin:/bin LANG=C.UTF-8 HOME=$scratch/home XDG_CONFIG_HOME=$scratch/xdg/config \
  XDG_DATA_HOME=$scratch/xdg/data XDG_CACHE_HOME=$scratch/xdg/cache XDG_STATE_HOME=$scratch/xdg/state \
  XDG_RUNTIME_DIR=$scratch/xdg/runtime DBUS_SESSION_BUS_ADDRESS=$bus SJURYGG_DEBUG_PLAYLIST=1 SJURYGG_CAST_TRACE=1 \
  $s2tvd > $scratch/sjuryggd.log 2>&1 & pids+=($!)
daemon=$!
started=$(date +%s)
sleep 2
check 'sjuryggd owns the name on the private bus' $(bctl list | grep -q "^io.github.wireless_cable.Sjurygg  *$daemon " && print 1)

# The test receiver on its own Xvfb. No audio.
rd=$(free_x 117)
Xvfb :$rd -screen 0 1280x720x24 -nolisten tcp 2>/dev/null & pids+=($!)
sleep 1
env -u WAYLAND_DISPLAY DISPLAY=:$rd flatpak run --user --nosocket=wayland --socket=x11 \
  --nosocket=pulseaudio --nofilesystem=xdg-run/pipewire-0 \
  --env=PIPEWIRE_REMOTE=/nonexistent --env=PULSE_SERVER=/nonexistent \
  org.fcast.Receiver --no-systray --no-raop > $scratch/receiver.log 2>&1 &
receiver=1
ids=()
for i in {1..30}; do
  ids=(${(f)"$(bctl --json=short call $DBUS[1] $DBUS[2] $DBUS[3].Daemon1 ListDevices | python3 -I -c 'import json,sys
for d in json.load(sys.stdin)["data"][0]:
    if d[1] == sys.argv[1]: print(d[0])' $DEVICE)"})
  (( $#ids )) && break
  sleep 1
done
(( $#ids == 1 )) || { print -u2 "not exactly one device $DEVICE: $ids"; return 1 }
id=$ids[1]
(( ${OWNER_DEVICES[(Ie)$id]} == 0 )) || { print -u2 "refused: $id is a device of the owner"; return 1 }
print "device $id"

# Test media and the test server on the LAN address.
ffmpeg -loglevel error -f lavfi -i testsrc=size=640x360:rate=25 -t 30 -c:v libx264 -pix_fmt yuv420p -g 50 -f hls \
  -hls_time 2 -hls_playlist_type vod -hls_segment_filename $scratch/media/hls/seg%d.ts $scratch/media/hls/v.m3u8
ffmpeg -loglevel error -f lavfi -i testsrc2=size=640x360:rate=25 -t 4 -c:v libvpx -b:v 300k $scratch/media/page.webm
pa=$(free_port $ip)
pb=$(free_port $ip)
python3 -I $here/relay_server.py $ip $pa $pb $scratch/media > $scratch/server.log 2>&1 & pids+=($!)
sleep 1
A=http://$ip:$pa
log_from() { tail -n +$(( $1 + 1 )) $scratch/server.log }
lines() { wc -l < $scratch/server.log }
journal() { journalctl _PID=$daemon --since @$1 --no-pager -o cat }
last_session() { bctl tree --list $DBUS[1] 2>/dev/null | grep '/session/' | sort -t/ -k7 -n | tail -1 }
prop() { bctl get-property $DBUS[1] $1 $DBUS[3].Session1 $2 | cut -d' ' -f2- }
stop_all() { local s; for s in $(bctl tree --list $DBUS[1] 2>/dev/null | grep '/session/'); do bctl call $DBUS[1] $s $DBUS[3].Session1 Stop 2>/dev/null || true; done; sleep 3 }

# Control: the same playlist cast without the headers of the page must fail (the server checks are real).
n=$(lines)
t=$(date +%s)
bctl call $DBUS[1] $DBUS[2] $DBUS[3].Daemon1 CastUrl 'ssa{ss}a{sv}ss' $A/a/v.m3u8 hls 0 2 title s control \
  page_url s $A/ $id replace > /dev/null
sleep 6
check 'control: without the headers the web server refuses the relay (403) and the item fails' \
  $(log_from $n | grep -q "^$pa 403 /a/v.m3u8 cookie=no referer=no" && journal $t | grep -q 'ItemFailed' && print 1)
stop_all

# The test browser: a new profile, the host on the private bus. The test build has a host permission for the LAN
# address: this stands for "Allow this site" (REQ-PRV-003).
cp -r $repo/extension/dist/chromium $scratch/ext
python3 -I -c 'import json,sys; p=sys.argv[1]; m=json.load(open(p)); m["host_permissions"]=["*://"+sys.argv[2]+"/*"]; json.dump(m,open(p,"w"),indent=1)' \
  $scratch/ext/manifest.json $ip
HOME=$scratch/vhome $scratch/bin/sjurygg2go-host install --browser vivaldi
vd=$(free_x 140)
Xvfb :$vd -screen 0 1280x800x24 -nolisten tcp 2>/dev/null & pids+=($!)
sleep 1
dbg=$(free_port 127.0.0.1)
env -i PATH=/usr/bin:/bin HOME=$scratch/vhome DISPLAY=:$vd PULSE_SERVER=/nonexistent PIPEWIRE_REMOTE=/nonexistent \
  FONTCONFIG_FILE=/etc/fonts/fonts.conf DBUS_SESSION_BUS_ADDRESS=$bus LANG=en_US.UTF-8 LANGUAGE=en_US \
  /opt/vivaldi/vivaldi --user-data-dir=$scratch/vhome/.config/vivaldi --load-extension=$scratch/ext --no-first-run \
  --no-default-browser-check --ozone-platform=x11 --mute-audio --autoplay-policy=no-user-gesture-required \
  --password-store=basic --remote-debugging-port=$dbg about:blank > $scratch/vivaldi.log 2>&1 & pids+=($!)
sleep 6

# Case 1: playlist and segments on the page origin. They need the cookie and the Referer of the page.
n=$(lines)
t=$(date +%s)
node $here/relay_drive.mjs $dbg $A/ $DEVICE $scratch/shots/popup-case1.png | tee $scratch/drive1.log
s=$(last_session)
st1=$(prop $s State); p1=$(prop $s Position); sleep 3; st2=$(prop $s State); p2=$(prop $s Position)
print "session $s: $st1 $p1 -> $st2 $p2"
check 'case 1: the receiver plays (State playing, Position goes forward)' \
  $([[ $st2 == '"playing"' ]] && (( p2 > p1 )) && print 1) "$st1 $p1 $st2 $p2"
check 'case 1: the session device is the test receiver' $([[ $(prop $s Device) == "\"$id\"" ]] && print 1)
check 'case 1: no audio stream of the receiver (pw-dump)' $([[ $(pw-dump | grep -c fcast) == 0 ]] && print 1)
import -display :$rd -window root $scratch/shots/receiver-case1.png
segs=$(log_from $n | grep -c "^$pa 200 /a/seg[0-9]*.ts cookie=ok referer=ok")
check 'case 1: the relay sends the cookie and the Referer with the playlist and each segment' \
  $( (( segs > 0 )) && [[ $(log_from $n | grep -c " 403 ") == 0 ]] && log_from $n | grep -q "^$pa 200 /a/v.m3u8 cookie=ok referer=ok" && print 1) \
  "segments $segs"
check 'case 1: the cookie value is not in the browser log or the sjuryggd journal' \
  $(tok=$(awk '/^token/{print $2}' $scratch/server.log); ! grep -q $tok $scratch/vivaldi.log && ! journal $started | grep -q $tok && print 1)
stop_all

# Case 2 (known limit, ARCHITECTURE.md §5.3): the master playlist on origin A, the media playlist on origin B. B needs
# the Referer. sjuryggd sends no header to another origin, so the cast fails.
n=$(lines)
t=$(date +%s)
node $here/relay_drive.mjs $dbg $A/x.html $DEVICE $scratch/shots/popup-case2.png | tee $scratch/drive2.log
check 'case 2 (known limit): origin B gets no header and refuses (403)' \
  $(log_from $n | grep -q "^$pb 403 /b/v.m3u8 cookie=no referer=no ua='-'" && ! log_from $n | grep -q "^$pb 200" && print 1)
print 'case 2: the sjuryggd journal:'
journal $t | grep -E 'web relay|reason=|ItemFailed' | sort -u
stop_all
return $result
