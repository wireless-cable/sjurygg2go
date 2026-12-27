//! End to end through stdin and stdout, with a fake sjuryggd on a private bus (ARCHITECTURE.md §9). The bus has no
//! service folders, so it can never start a real sjuryggd.

use serde_json::{Value, json};
use sjurygg_dbus::{APP_ID, DAEMON_PATH, DeviceRow, session_path};
use std::collections::{BTreeMap, HashMap};
use std::error::Error;
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::mpsc;
use zbus::object_server::SignalEmitter;
use zbus::{OwnedObjectPath, OwnedVariant};

type R<T = ()> = Result<T, Box<dyn Error>>;

struct FakeDaemon {
    calls: Arc<Mutex<Vec<String>>>,
    /// The setting `already_playing`, as in sjuryggd: `ask`, `append` or `replace`.
    already_playing: Mutex<String>,
}

/// The option keys and header names that sjuryggd takes (sjuryggd `weburl::OPTION_KEYS`, `HEADER_NAMES`).
const OPTION_KEYS: [&str; 3] = ["title", "page_url", "start"];
const HEADER_NAMES: [&str; 4] = ["cookie", "referer", "origin", "user-agent"];

#[zbus::interface(name = "io.github.wireless_cable.Sjurygg.Daemon1")]
impl FakeDaemon {
    /// As sjuryggd: `dash` is refused, an unknown option key or header name is refused, and `ask` on the busy
    /// device `cast:abc` follows `already_playing` (`ask` gives AskUser). Each call gives session 2. The line has the
    /// header names and values and the options, sorted.
    fn cast_url(
        &self,
        url: &str,
        kind: &str,
        headers: HashMap<String, String>,
        options: HashMap<String, OwnedVariant>,
        device_id: &str,
        mode: &str,
    ) -> Result<OwnedObjectPath, sjurygg_dbus::Error> {
        let headers: BTreeMap<_, _> = headers.into_iter().collect();
        let options: BTreeMap<_, _> = options
            .into_iter()
            .map(|(k, v)| (k, v.to_string()))
            .collect();
        if let Ok(mut c) = self.calls.lock() {
            c.push(format!(
                "CastUrl {url} {kind} {headers:?} {options:?} {device_id} {mode}"
            ));
        }
        if let Some(k) = options.keys().find(|k| !OPTION_KEYS.contains(&k.as_str())) {
            return Err(sjurygg_dbus::Error::InvalidArgument(format!("option {k}")));
        }
        if let Some(k) = headers
            .keys()
            .find(|k| !HEADER_NAMES.contains(&k.to_ascii_lowercase().as_str()))
        {
            return Err(sjurygg_dbus::Error::InvalidArgument(format!("header {k}")));
        }
        if kind == "dash" {
            return Err(sjurygg_dbus::Error::UrlRefused(
                "DASH is not supported yet".into(),
            ));
        }
        let setting = self
            .already_playing
            .lock()
            .map(|s| s.clone())
            .unwrap_or_default();
        if device_id == "cast:abc" && mode == "ask" && setting == "ask" {
            return Err(sjurygg_dbus::Error::AskUser);
        }
        OwnedObjectPath::try_from(session_path(2)).map_err(sjurygg_dbus::Error::ZBus)
    }

    /// As sjuryggd 1.1 (sjurygg REQ-WEB-050): an FCast device gives Unsupported, the video ID `unavailable`
    /// gives YouTubeUnavailable (the lounge interface failed), an option key other than `title` and `start` is
    /// refused, and `ask` on `cast:abc` follows `already_playing`. Each other call gives session 2.
    #[zbus(name = "CastYouTube")]
    fn cast_youtube(
        &self,
        video_id: &str,
        options: HashMap<String, OwnedVariant>,
        device_id: &str,
        mode: &str,
    ) -> Result<OwnedObjectPath, sjurygg_dbus::Error> {
        let options: BTreeMap<_, _> = options
            .into_iter()
            .map(|(k, v)| (k, v.to_string()))
            .collect();
        if let Ok(mut c) = self.calls.lock() {
            c.push(format!(
                "CastYouTube {video_id} {options:?} {device_id} {mode}"
            ));
        }
        if let Some(k) = options
            .keys()
            .find(|k| !["title", "start"].contains(&k.as_str()))
        {
            return Err(sjurygg_dbus::Error::InvalidArgument(format!("option {k}")));
        }
        if device_id.starts_with("fcast:") {
            return Err(sjurygg_dbus::Error::Unsupported(
                "an FCast device cannot play a YouTube video (REQ-WEB-090)".into(),
            ));
        }
        let setting = self
            .already_playing
            .lock()
            .map(|s| s.clone())
            .unwrap_or_default();
        if device_id == "cast:abc" && mode == "ask" && setting == "ask" {
            return Err(sjurygg_dbus::Error::AskUser);
        }
        if video_id == "unavailable" {
            return Err(sjurygg_dbus::Error::YouTubeUnavailable(
                "YouTube did not accept the cast.".into(),
            ));
        }
        OwnedObjectPath::try_from(session_path(2)).map_err(sjurygg_dbus::Error::ZBus)
    }

    fn set_setting(&self, key: &str, value: OwnedVariant) {
        if let Ok(mut c) = self.calls.lock() {
            c.push(format!("SetSetting {key} {}", *value));
        }
        if let (sjurygg_dbus::keys::ALREADY_PLAYING, Ok(v)) = (key, String::try_from(value))
            && let Ok(mut s) = self.already_playing.lock()
        {
            *s = v;
        }
    }

    fn get_settings(&self) -> HashMap<String, OwnedVariant> {
        let v = self
            .already_playing
            .lock()
            .map(|s| s.clone())
            .unwrap_or_default();
        HashMap::from([(
            sjurygg_dbus::keys::ALREADY_PLAYING.to_owned(),
            OwnedVariant::from(zbus::Str::from(v)),
        )])
    }

    fn list_devices(&self) -> Vec<DeviceRow> {
        vec![
            DeviceRow {
                id: "cast:abc".into(),
                name: "Living room".into(),
                protocol: "cast".into(),
                addresses: vec!["10.0.0.9:8009".into()],
                playing: true,
            },
            DeviceRow {
                id: "manual:tv.lan".into(),
                name: "Living room".into(),
                protocol: "unknown".into(),
                addresses: vec!["tv.lan".into(), "10.0.0.8".into()],
                playing: false,
            },
        ]
    }

    #[zbus(signal)]
    async fn devices_changed(e: &SignalEmitter<'_>) -> zbus::Result<()>;
}

struct FakeSession {
    calls: Arc<Mutex<Vec<String>>>,
    state: String,
    duration: f64,
}

impl FakeSession {
    fn record(&self, call: String) {
        if let Ok(mut c) = self.calls.lock() {
            c.push(call);
        }
    }
}

#[zbus::interface(name = "io.github.wireless_cable.Sjurygg.Session1")]
impl FakeSession {
    fn pause(&self) {
        self.record("pause".into())
    }
    fn resume(&self) {
        self.record("resume".into())
    }
    fn stop(&self) {
        self.record("stop".into())
    }
    fn seek(&self, seconds: f64) {
        self.record(format!("seek {seconds}"))
    }
    fn set_volume(&self, level: f64) {
        self.record(format!("volume {level}"))
    }
    fn set_text_track(&self, id: &str) {
        self.record(format!("text_track {id:?}"))
    }
    #[zbus(property)]
    fn device(&self) -> String {
        "cast:abc".into()
    }
    #[zbus(property)]
    fn state(&self) -> String {
        self.state.clone()
    }
    #[zbus(property)]
    fn position(&self) -> f64 {
        12.5
    }
    #[zbus(property)]
    fn duration(&self) -> f64 {
        self.duration
    }
    #[zbus(property)]
    fn item(&self) -> String {
        "clip.mp4".into()
    }
    #[zbus(property)]
    fn queue(&self) -> Vec<String> {
        // One item before the current one: `up_next` starts after `Item`, not at the queue start (REQ-UI-002).
        vec!["old.mp4".into(), "clip.mp4".into(), "next.mp4".into()]
    }
    #[zbus(property)]
    fn text_tracks(&self) -> Vec<(String, String)> {
        vec![("0".into(), "English".into())]
    }
    #[zbus(signal)]
    async fn error(e: &SignalEmitter<'_>, code: &str, args: Vec<&str>) -> zbus::Result<()>;
    #[zbus(signal)]
    async fn ended(e: &SignalEmitter<'_>, reason: &str, last_position: f64) -> zbus::Result<()>;
}

/// A private bus: `dbus-daemon` with its own configuration, as `dbus-run-session` starts it. Its folder is in the
/// system folder for temporary files, not in the build folder: a unix socket path has at most 107 bytes.
struct Bus(Child, String, PathBuf);

impl Bus {
    fn start(name: &str) -> R<Self> {
        let dir = std::env::temp_dir().join(format!("sjurygg2go-{name}-{}", std::process::id()));
        // This fails when the path exists: the folder of another user is never used.
        std::fs::DirBuilder::new().mode(0o700).create(&dir)?;
        let conf = dir.join("bus.conf");
        std::fs::write(
            &conf,
            format!(
                r#"<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN"
 "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig><type>session</type><listen>unix:dir={}</listen><auth>EXTERNAL</auth>
<policy context="default"><allow send_destination="*"/><allow receive_sender="*"/><allow own="*"/></policy></busconfig>"#,
                dir.display()
            ),
        )?;
        let child = Command::new("dbus-daemon")
            .arg(format!("--config-file={}", conf.display()))
            .args(["--nofork", "--print-address=1"])
            .stdout(Stdio::piped())
            .spawn()?;
        let mut bus = Bus(child, String::new(), dir);
        BufReader::new(bus.0.stdout.take().ok_or("no stdout")?).read_line(&mut bus.1)?;
        bus.1.truncate(bus.1.trim_end().len());
        Ok(bus)
    }
}

impl Drop for Bus {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
        let _ = std::fs::remove_dir_all(&self.2);
    }
}

struct Host {
    child: Child,
    stdin: Option<ChildStdin>,
    rx: mpsc::UnboundedReceiver<Value>,
}

impl Host {
    /// `home/bin` is first in `PATH`: the fake `sjurygg-gtk` of the test. Then the relative entry `rel-bin` (the
    /// host runs in `home`): the host must never start a program from it . `G_MESSAGES_DEBUG` is set, so the
    /// test sees that the host removes it for the dialog.
    fn start(bus: &str, home: &Path, stderr: Stdio) -> R<Self> {
        // No system folder: sjurygg puts sjurygg-gtk in /usr/bin, and a program of the user must never start in a
        // test. `home/sys` has links to the tools of the fake dialog only. No display for the same reason.
        let sys = home.join("sys");
        std::fs::create_dir_all(&sys)?;
        for tool in ["cat", "sleep", "yes", "touch"] {
            let link = sys.join(tool);
            if !link.exists() {
                std::os::unix::fs::symlink(Path::new("/usr/bin").join(tool), link)?;
            }
        }
        let path = format!("{}:rel-bin:{}", home.join("bin").display(), sys.display());
        let mut child = Command::new(env!("CARGO_BIN_EXE_sjurygg2go-host"))
            .stderr(stderr)
            .env("PATH", path)
            .env_remove("DISPLAY")
            .env_remove("WAYLAND_DISPLAY")
            .env("G_MESSAGES_DEBUG", "all")
            .arg("chrome-extension://hnaddddbofiokonjmjdighjipiflplok/")
            .env("DBUS_SESSION_BUS_ADDRESS", bus)
            .env("HOME", home)
            .current_dir(home)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()?;
        let mut out = child.stdout.take().ok_or("no stdout")?;
        let (tx, rx) = mpsc::unbounded_channel();
        std::thread::spawn(move || {
            let mut len = [0u8; 4];
            while out.read_exact(&mut len).is_ok() {
                let mut body = vec![0u8; u32::from_ne_bytes(len) as usize];
                if out.read_exact(&mut body).is_err() {
                    break;
                }
                let Ok(v) = serde_json::from_slice(&body) else {
                    break;
                };
                if tx.send(v).is_err() {
                    break;
                }
            }
        });
        let stdin = child.stdin.take();
        Ok(Host { child, stdin, rx })
    }

    fn send_raw(&mut self, body: &[u8]) -> R {
        let w = self.stdin.as_mut().ok_or("stdin closed")?;
        w.write_all(&(body.len() as u32).to_ne_bytes())?;
        w.write_all(body)?;
        Ok(w.flush()?)
    }

    async fn next(&mut self) -> R<Value> {
        Ok(tokio::time::timeout(Duration::from_secs(5), self.rx.recv())
            .await?
            .ok_or("host closed stdout")?)
    }

    /// The next message with this `type`, skipping pushes of other types.
    async fn next_of(&mut self, ty: &str) -> R<Value> {
        loop {
            let v = self.next().await?;
            if v["type"] == ty {
                return Ok(v);
            }
        }
    }

    async fn ask(&mut self, msg: Value) -> R<Value> {
        let id = msg["id"].clone();
        self.send_raw(msg.to_string().as_bytes())?;
        loop {
            let v = self.next().await?;
            if v["id"] == id {
                return Ok(v);
            }
        }
    }
}

fn error_code(v: &Value) -> &str {
    v["error"]["code"].as_str().unwrap_or("")
}

#[tokio::test]
async fn it_hst_end_to_end() -> R {
    let tmp = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("host-{}", std::process::id()));
    std::fs::create_dir_all(&tmp)?;
    let bus = Bus::start("host")?;
    let log = tmp.join("host.log");
    let mut host = Host::start(&bus.1, &tmp, Stdio::from(std::fs::File::create(&log)?))?;
    fake_dialog(&tmp)?;

    let hello =
        json!({"v":1,"id":1,"type":"hello","browser":"firefox","extension_version":"0.1.0"});
    assert_eq!(host.ask(hello).await?["ok"], true);

    // The control: with no sjuryggd on the bus, devices.list fails.
    let r = host
        .ask(json!({"v":1,"id":2,"type":"devices.list"}))
        .await?;
    assert_eq!(error_code(&r), "no_daemon", "{r}");

    let calls = Arc::new(Mutex::new(Vec::new()));
    let fake = zbus::connection::Builder::address(bus.1.as_str())
        .serve_at(
            DAEMON_PATH,
            FakeDaemon {
                calls: calls.clone(),
                already_playing: Mutex::new("ask".into()),
            },
        )
        .serve_at(DAEMON_PATH, zbus::fdo::ObjectManager)
        .serve_at(
            session_path(1),
            FakeSession {
                calls: calls.clone(),
                state: "playing".into(),
                duration: 60.0,
            },
        )
        .name(APP_ID)
        .build()
        .await?;
    // The host sees the new owner of the name (NameOwnerChanged) and sends the device list.
    let r = host.next_of("devices").await?;
    assert_eq!(r.get("id"), None);

    let r = host
        .ask(json!({"v":1,"id":3,"type":"devices.list"}))
        .await?;
    assert_eq!(
        r,
        json!({"v":1,"type":"devices","id":3,"devices":[
            // Added by the user: first, and with its address. A discovered device can announce the same name.
            {"id":"manual:tv.lan","name":"Living room","protocol":"unknown","playing":false,"address":"tv.lan"},
            {"id":"cast:abc","name":"Living room","protocol":"cast","playing":true}]})
    );
    // After the list: one push for each session that exists now, with its device.
    let r = host.next_of("session").await?;
    assert_eq!(
        (
            r["session"].as_str(),
            r["device"].as_str(),
            r["state"].as_str()
        ),
        (Some("1"), Some("cast:abc"), Some("playing")),
        "{r}"
    );

    for (id, action, value) in [
        (10, "pause", Value::Null),
        (11, "resume", Value::Null),
        (12, "seek", json!(30)),
        (13, "volume", json!(0.25)),
        (14, "text_track", json!("")),
        (15, "stop", Value::Null),
    ] {
        let r = host
            .ask(json!({"v":1,"id":id,"type":"session.control","session":"1","action":action,"value":value}))
            .await?;
        assert_eq!(r["ok"], true, "{action}: {r}");
    }
    assert_eq!(
        *calls.lock().map_err(|e| e.to_string())?,
        [
            "pause",
            "resume",
            "seek 30",
            "volume 0.25",
            "text_track \"\"",
            "stop"
        ]
    );
    let r = host
        .ask(json!({"v":1,"id":16,"type":"session.control","session":"9","action":"pause"}))
        .await?;
    assert_eq!(error_code(&r), "unknown_session", "{r}");

    // A bad message gives an error, and the host goes on.
    host.send_raw(b"{not json")?;
    let r = host.next_of("result").await?;
    assert_eq!(
        (r["id"].clone(), error_code(&r)),
        (Value::Null, "invalid_message")
    );
    host.send_raw(&vec![b' '; 2 * 1024 * 1024 + 1])?;
    let r = host.next_of("result").await?;
    assert_eq!(error_code(&r), "invalid_message", "{r}");

    // DevicesChanged gives a devices push without id.
    let emitter = SignalEmitter::new(&fake, DAEMON_PATH)?;
    FakeDaemon::devices_changed(&emitter).await?;
    let r = host.next_of("devices").await?;
    assert_eq!(r.get("id"), None);
    assert_eq!(r["devices"][1]["id"], "cast:abc");

    // A property change gives a session push.
    let iface = fake
        .object_server()
        .interface::<_, FakeSession>(session_path(1))
        .await?;
    iface.get_mut().await.state = "paused".into();
    iface
        .get()
        .await
        .state_changed(iface.signal_emitter())
        .await?;
    let r = host.next_of("session").await?;
    assert_eq!(
        r,
        json!({"v":1,"type":"session","session":"1","device":"cast:abc","state":"paused","position":12.5,"duration":60.0,
            "live":false,"dvr_window":0.0,"text_tracks":[{"id":"0","label":"English"}],"item":"clip.mp4","up_next":["next.mp4"],"place":2})
    );

    // REQ-UI-002: a Google Cast receiver gives the duration -1 for a live stream. The session is live, duration 0.
    iface.get_mut().await.duration = -1.0;
    iface
        .get()
        .await
        .state_changed(iface.signal_emitter())
        .await?;
    let r = host.next_of("session").await?;
    assert_eq!((&r["live"], &r["duration"]), (&json!(true), &json!(0.0)));
    iface.get_mut().await.duration = 60.0;

    // A forged Error from another client is dropped. The real one comes with the sjurygg-dbus text.
    let other = zbus::connection::Builder::address(bus.1.as_str())
        .build()
        .await?;
    FakeSession::error(
        &SignalEmitter::new(&other, session_path(1))?,
        "Forged",
        vec![],
    )
    .await?;
    FakeSession::error(
        iface.signal_emitter(),
        "ItemFailed",
        vec!["clip.mp4", "LOAD_FAILED"],
    )
    .await?;
    let r = host.next_of("session").await?;
    assert_eq!(error_code(&r), "item_failed", "{r}");
    assert_eq!(
        r["error"]["detail"],
        "The TV refused an item (LOAD_FAILED). Probably the TV cannot play this format. sjurygg continues with \
         the next item."
    );

    // ItemStopped (sjurygg 4da68de): a session push with the sjurygg text. The session goes on.
    FakeSession::error(
        iface.signal_emitter(),
        "ItemStopped",
        vec!["clip.mp4", "MEDIA_ERROR"],
    )
    .await?;
    let r = host.next_of("session").await?;
    assert_eq!(error_code(&r), "item_stopped", "{r}");
    assert_eq!(
        r["error"]["detail"],
        "cast:abc stopped an item (MEDIA_ERROR). sjurygg continues with the next item."
    );
    assert_eq!(r["state"], "paused", "{r}");

    // The page chooses the title: it is not in the error of the session push or of session.ended, also not for a code
    // that the host does not know. A long title cannot push out the end of the text. An error with no title keeps its
    // arguments.
    let title = "Run evil ".repeat(22);
    for (error, detail) in [
        (
            "ItemFailed",
            "The TV refused an item (404). Probably the TV cannot play this format. sjurygg continues with the next item.",
        ),
        (
            "ItemStopped",
            "cast:abc stopped an item (404). sjurygg continues with the next item.",
        ),
        (
            "FfmpegMissing",
            "sjurygg cannot convert an item for this TV. ffmpeg is not installed.",
        ),
        (
            "SandboxMissing",
            "sjurygg cannot examine or convert an item, because the sandbox of ffmpeg does not work (404).",
        ),
        ("Unknown", "Error Unknown (an item, 404). Cast again."),
    ] {
        FakeSession::error(iface.signal_emitter(), error, vec![&title, "404"]).await?;
        let r = host.next_of("session").await?;
        let text = r["error"]["detail"].as_str().unwrap_or("");
        assert!(text.starts_with(detail), "{error}: {r}");
        FakeSession::ended(iface.signal_emitter(), "item_failed", 0.0).await?;
        let r = host.next_of("session.ended").await?;
        let text = r["error"]["detail"].as_str().unwrap_or("evil");
        assert!(!text.contains("evil"), "{error}: {r}");
    }
    // A receiver writes the reason: an address or a long text in it does not reach the extension.
    let long = "a".repeat(121);
    for (reason, shown) in [
        (
            "the device could not load the media: detailed error code 104",
            "the device could not load the media: detailed error code 104",
        ),
        ("cannot get http://192.0.2.1/t/x", "no reason given"),
        ("update at evil.example", "no reason given"),
        (&long, "no reason given"),
    ] {
        FakeSession::error(iface.signal_emitter(), "ItemStopped", vec!["t", reason]).await?;
        let r = host.next_of("session").await?;
        assert_eq!(
            r["error"]["detail"],
            format!("cast:abc stopped an item ({shown}). sjurygg continues with the next item.")
        );
    }
    FakeSession::error(
        iface.signal_emitter(),
        "DeviceLost",
        vec!["see http://evil.example"],
    )
    .await?;
    let r = host.next_of("session").await?;
    assert_eq!(
        r["error"]["detail"],
        "Connection to cast:abc lost after 3 tries (no reason given). Make sure that the TV is on, then cast again."
    );
    FakeSession::error(iface.signal_emitter(), "DeviceLost", vec!["timeout"]).await?;
    let r = host.next_of("session").await?;
    assert_eq!(
        r["error"]["detail"],
        "Connection to cast:abc lost after 3 tries (timeout). Make sure that the TV is on, then cast again."
    );
    FakeSession::ended(iface.signal_emitter(), "device_lost", 0.0).await?;
    let r = host.next_of("session.ended").await?;
    assert_eq!(r["error"]["detail"], "timeout", "{r}");

    cast_checks(&mut host, &calls, &tmp, &fake, &other).await?;
    youtube_checks(&mut host, &calls, &tmp, &fake).await?;

    // sjuryggd leaves the bus. One push without id: no_daemon, so the extension forgets the sessions. Then a
    // new owner gives a devices push again.
    fake.release_name(APP_ID).await?;
    let r = host.next_of("result").await?;
    assert_eq!(
        (&r["id"], error_code(&r)),
        (&Value::Null, "no_daemon"),
        "{r}"
    );
    fake.request_name(APP_ID).await?;
    let r = host.next_of("devices").await?;
    assert_eq!(r.get("id"), None, "{r}");
    let text = std::fs::read_to_string(&log)?;
    assert!(text.contains("cast.url"), "{text}");
    assert!(!text.contains("SECRET"), "{text}");
    host.exits_on_stdin_close().await
}

/// A `sjurygg-gtk` in `home/bin` that writes its arguments and `G_MESSAGES_DEBUG` to `home/dialog-args`, waits
/// while `home/dialog-hold` is there (the user did not choose yet), prints `replace` with no end while
/// `home/dialog-yes` is there, then prints the text of `home/dialog-out` and
/// exits with the code in `home/dialog-code`.
fn fake_dialog(home: &Path) -> R {
    use std::os::unix::fs::PermissionsExt;
    let bin = home.join("bin");
    std::fs::create_dir_all(&bin)?;
    let script = bin.join("sjurygg-gtk");
    std::fs::write(
        &script,
        format!(
            "#!/bin/sh\nh='{}'\necho \"$* G_MESSAGES_DEBUG=${{G_MESSAGES_DEBUG-unset}}\" >> \"$h/dialog-args\"\n\
             while [ -e \"$h/dialog-hold\" ]; do sleep 0.05; done\n\
             [ -e \"$h/dialog-yes\" ] && yes replace\n\
             cat \"$h/dialog-out\" 2>/dev/null\nexit $(cat \"$h/dialog-code\" 2>/dev/null || echo 0)\n",
            home.display()
        ),
    )?;
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755))?;
    // A sjurygg-gtk in the relative PATH entry. It leaves a mark when it runs.
    let rel = home.join("rel-bin");
    std::fs::create_dir_all(&rel)?;
    let script = rel.join("sjurygg-gtk");
    std::fs::write(
        &script,
        format!(
            "#!/bin/sh\ntouch '{}/rel-ran'\necho replace\n",
            home.display()
        ),
    )?;
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755))?;
    Ok(())
}

/// `cast.url` to `CastUrl`, `UrlRefused`, `AskUser`, the dialog of the menu path, `queue.remember`, `Ended`.
async fn cast_checks(
    host: &mut Host,
    calls: &Arc<Mutex<Vec<String>>>,
    tmp: &Path,
    fake: &zbus::Connection,
    other: &zbus::Connection,
) -> R {
    let taken = |calls: &Arc<Mutex<Vec<String>>>| -> R<Vec<String>> {
        Ok(std::mem::take(
            &mut *calls.lock().map_err(|e| e.to_string())?,
        ))
    };
    taken(calls)?;
    let cast = |id: u64, device: &str, kind: &str, mode: &str| {
        json!({"v":1,"id":id,"type":"cast.url","device":device,"url":"https://cdn.example/v.m3u8?token=SECRET1",
            "kind":kind,"title":"Clip","page_url":"https://p.example/watch","start":12.5,
            "headers":{"Cookie":"sid=SECRET2","Referer":"https://p.example/"},"mode":mode})
    };
    // A free device: a new session, the item plays now (R2: `mode` replace).
    let r = host.ask(cast(30, "fcast:x", "hls", "ask")).await?;
    assert_eq!(
        (r["ok"].clone(), r["session"].clone(), r["mode"].clone()),
        (json!(true), json!("2"), json!("replace")),
        "{r}"
    );
    assert_eq!(
        taken(calls)?,
        [
            r#"CastUrl https://cdn.example/v.m3u8?token=SECRET1 hls {"cookie": "sid=SECRET2", "referer": "https://p.example/"} {"page_url": "\"https://p.example/watch\"", "start": "12.5", "title": "\"Clip\""} fcast:x ask"#
        ]
    );
    // Live: no start.
    let mut live = cast(31, "fcast:x", "file", "ask");
    live["start"] = Value::Null;
    host.ask(live).await?;
    let c = taken(calls)?;
    assert!(
        c[0].contains(r#"{"page_url": "\"https://p.example/watch\"", "title": "\"Clip\""}"#),
        "{c:?}"
    );

    let r = host.ask(cast(32, "fcast:x", "dash", "ask")).await?;
    assert_eq!(
        (error_code(&r), r["error"]["detail"].as_str()),
        ("url_refused", Some("DASH is not supported yet")),
        "{r}"
    );
    let r = host.ask(cast(33, "cast:abc", "hls", "ask")).await?;
    assert_eq!(error_code(&r), "ask_user", "{r}");
    assert_eq!(r.get("session"), None, "{r}");
    let r = host.ask(cast(34, "cast:abc", "hls", "append")).await?;
    assert_eq!(
        (&r["session"], &r["mode"]),
        (&json!("2"), &json!("append")),
        "{r}"
    );
    let r = host.ask(cast(34, "fcast:x", "hls", "append")).await?;
    assert_eq!(
        r["mode"], "replace",
        "append to a free device plays now: {r}"
    );
    let r = host.ask(cast(34, "cast:abc", "hls", "replace")).await?;
    assert_eq!(r["mode"], "replace", "{r}");
    // Nit: the host sends only the header names and option keys of sjuryggd (the fake refuses others).
    let mut all = cast(34, "cast:abc", "hls", "append");
    all["headers"] = json!({"Cookie":"a","Referer":"https://p.example/","Origin":"https://p.example","User-Agent":"UA"});
    assert_eq!(host.ask(all.clone()).await?["ok"], true);
    all["headers"]["X-Other"] = json!("1");
    let r = host.ask(all).await?;
    assert_eq!(error_code(&r), "invalid_header", "{r}");
    let c = taken(calls)?;
    assert!(
        c.last()
            .is_some_and(|l| l.contains(r#""user-agent": "UA"}"#))
            && !c.iter().any(|l| l.to_ascii_lowercase().contains("x-other")),
        "{c:?}"
    );

    // The menu path: the dialog prints a word, then CastUrl again with that mode.
    std::fs::write(tmp.join("dialog-out"), "replace\n")?;
    let r = host.ask(cast(35, "cast:abc", "hls", "dialog")).await?;
    assert_eq!(
        (&r["session"], &r["mode"]),
        (&json!("2"), &json!("replace")),
        "{r}"
    );
    let c = taken(calls)?;
    assert!(
        c.len() == 2 && c[0].ends_with("cast:abc ask") && c[1].ends_with("cast:abc replace"),
        "{c:?}"
    );
    assert_eq!(
        std::fs::read_to_string(tmp.join("dialog-args"))?,
        "--ask-queue --device cast:abc --print-choice G_MESSAGES_DEBUG=unset\n"
    );
    // A free device: no dialog.
    std::fs::write(tmp.join("dialog-out"), "append\n")?;
    let r = host.ask(cast(36, "fcast:x", "hls", "dialog")).await?;
    assert_eq!(
        (&r["session"], &r["mode"]),
        (&json!("2"), &json!("replace")),
        "{r}"
    );
    assert!(taken(calls)?[0].ends_with("fcast:x ask"));
    assert_eq!(
        std::fs::read_to_string(tmp.join("dialog-args"))?
            .lines()
            .count(),
        1
    );
    // Cancel, exit code 1, and other output: no second CastUrl.
    for (out, code) in [
        ("cancel\n", "0"),
        ("", "1"),
        ("append\n", "2"),
        ("maybe\n", "0"),
        ("append", "0"),
    ] {
        std::fs::write(tmp.join("dialog-out"), out)?;
        std::fs::write(tmp.join("dialog-code"), code)?;
        let r = host.ask(cast(37, "cast:abc", "hls", "dialog")).await?;
        assert_eq!(error_code(&r), "cancelled", "{out:?} {code}: {r}");
        assert_eq!(taken(calls)?.len(), 1, "{out:?} {code}");
    }
    // Output with no end: the host reads 16 bytes and closes the pipe, so the dialog ends.
    std::fs::write(tmp.join("dialog-yes"), "")?;
    std::fs::write(tmp.join("dialog-code"), "0")?;
    let r = host.ask(cast(37, "cast:abc", "hls", "dialog")).await;
    std::fs::remove_file(tmp.join("dialog-yes"))?;
    assert_eq!(error_code(&r?), "cancelled");
    taken(calls)?;

    // No sjurygg-gtk in the sjurygg folders: sjurygg_error. The one in the relative PATH entry never runs.
    let gtk = tmp.join("bin/sjurygg-gtk");
    std::fs::rename(&gtk, tmp.join("gtk.off"))?;
    let r = host.ask(cast(37, "cast:abc", "hls", "dialog")).await;
    std::fs::rename(tmp.join("gtk.off"), &gtk)?;
    assert_eq!(error_code(&r?), "sjurygg_error");
    assert!(
        !tmp.join("rel-ran").exists(),
        "the host started sjurygg-gtk by its bare name"
    );
    taken(calls)?;

    // Dialogs that wait for the user hold no task permit. 16 (MAX_TASKS) open dialogs, then hello answers.
    std::fs::write(tmp.join("dialog-out"), "cancel\n")?;
    std::fs::write(tmp.join("dialog-hold"), "")?;
    for id in 100..116 {
        host.send_raw(cast(id, "cast:abc", "hls", "dialog").to_string().as_bytes())?;
    }
    tokio::time::sleep(Duration::from_millis(500)).await;
    let hello =
        json!({"v":1,"id":120,"type":"hello","browser":"firefox","extension_version":"0.1.0"});
    let r = host.ask(hello).await;
    std::fs::remove_file(tmp.join("dialog-hold"))?;
    assert_eq!(r?["ok"], true);
    for _ in 100..116 {
        assert_eq!(error_code(&host.next_of("result").await?), "cancelled");
    }
    taken(calls)?;

    let r = host
        .ask(json!({"v":1,"id":38,"type":"queue.remember","mode":"append"}))
        .await?;
    assert_eq!(r["ok"], true, "{r}");
    assert_eq!(taken(calls)?, [r#"SetSetting already_playing "append""#]);
    let r = host
        .ask(json!({"v":1,"id":39,"type":"queue.remember","mode":"ask"}))
        .await?;
    assert_eq!(error_code(&r), "invalid_message", "{r}");

    // R2: with the stored choice append, `ask` and `dialog` on the busy device queue with no dialog, and the
    // result says append. With replace stored, it says replace.
    let lines = std::fs::read_to_string(tmp.join("dialog-args"))?
        .lines()
        .count();
    for (id, mode) in [(40, "ask"), (41, "dialog")] {
        let r = host.ask(cast(id, "cast:abc", "hls", mode)).await?;
        assert_eq!(
            (&r["ok"], &r["mode"]),
            (&json!(true), &json!("append")),
            "{mode}: {r}"
        );
    }
    assert_eq!(taken(calls)?.len(), 2);
    assert_eq!(
        std::fs::read_to_string(tmp.join("dialog-args"))?
            .lines()
            .count(),
        lines
    );
    host.ask(json!({"v":1,"id":42,"type":"queue.remember","mode":"replace"}))
        .await?;
    let r = host.ask(cast(43, "cast:abc", "hls", "dialog")).await?;
    assert_eq!(r["mode"], "replace", "{r}");
    taken(calls)?;

    // Ended: a forged one from another client is dropped, the real ones give session.ended.
    FakeSession::ended(&SignalEmitter::new(other, session_path(2))?, "stopped", 1.0).await?;
    for (reason, want) in [("stopped", "stopped"), ("finished", "finished")] {
        FakeSession::ended(&SignalEmitter::new(fake, session_path(2))?, reason, 42.5).await?;
        let r = host.next_of("session.ended").await?;
        assert_eq!(
            r,
            json!({"v":1,"type":"session.ended","session":"2","last_position":42.5,"reason":want})
        );
    }
    // A session that fails to connect. The Ended of an error has the last Error of the session (KeyChanged:
    // the device ID), else the Ended reason. The error goes with the Ended, so the extension shows it.
    let s2 = SignalEmitter::new(fake, session_path(2))?;
    let ended = |code: &str, detail: &str| {
        json!({"v":1,"type":"session.ended","session":"2","last_position":0.0,"reason":"error",
            "error":{"code":code,"detail":detail}})
    };
    FakeSession::error(&s2, "KeyChanged", vec!["fcast:tv"]).await?;
    FakeSession::ended(&s2, "connect_failed", 0.0).await?;
    assert_eq!(
        host.next_of("session.ended").await?,
        ended("key_changed", "fcast:tv")
    );
    // The page chooses the title of the item: it never goes into the detail, also not for a code without its own
    // protocol code. An error with no title keeps its arguments.
    for (error, code) in [
        ("ItemFailed", "item_failed"),
        ("ItemStopped", "item_stopped"),
        ("FfmpegMissing", "ffmpeg_missing"),
        ("SandboxMissing", "sjurygg_error"),
    ] {
        FakeSession::error(&s2, error, vec!["Run evil", "404"]).await?;
        FakeSession::ended(&s2, "item_failed", 0.0).await?;
        assert_eq!(host.next_of("session.ended").await?, ended(code, error));
    }
    FakeSession::error(&s2, "DeviceLost", vec!["timeout"]).await?;
    FakeSession::ended(&s2, "device_lost", 0.0).await?;
    assert_eq!(
        host.next_of("session.ended").await?,
        ended("device_lost", "timeout")
    );
    for (reason, code) in [
        ("connect_failed", "connect_failed"),
        ("device_lost", "device_lost"),
        ("other", "sjurygg_error"),
    ] {
        FakeSession::ended(&s2, reason, 0.0).await?;
        assert_eq!(
            host.next_of("session.ended").await?,
            ended(code, reason),
            "{reason}"
        );
    }
    Ok(())
}

/// `cast.youtube` to `CastYouTube` (REQ-S2T-003, sjurygg REQ-WEB-050): the options, `Unsupported`,
/// `YouTubeUnavailable`, `AskUser` and the dialog of the menu path.
async fn youtube_checks(
    host: &mut Host,
    calls: &Arc<Mutex<Vec<String>>>,
    tmp: &Path,
    fake: &zbus::Connection,
) -> R {
    let taken = || -> R<Vec<String>> {
        Ok(std::mem::take(
            &mut *calls.lock().map_err(|e| e.to_string())?,
        ))
    };
    let iface = fake
        .object_server()
        .interface::<_, FakeDaemon>(DAEMON_PATH)
        .await?;
    *iface
        .get()
        .await
        .already_playing
        .lock()
        .map_err(|e| e.to_string())? = "ask".into();
    taken()?;
    let yt = |id: u64, video: &str, device: &str, mode: &str| {
        json!({"v":1,"id":id,"type":"cast.youtube","device":device,"video_id":video,"start":12.5,"title":"Clip",
            "mode":mode})
    };
    // A free device: a new session, the item plays now.
    let r = host.ask(yt(50, "dQw4w9WgXcQ", "cast:free", "ask")).await?;
    assert_eq!(
        (r["ok"].clone(), r["session"].clone(), r["mode"].clone()),
        (json!(true), json!("2"), json!("replace")),
        "{r}"
    );
    assert_eq!(
        taken()?,
        [r#"CastYouTube dQw4w9WgXcQ {"start": "12.5", "title": "\"Clip\""} cast:free ask"#]
    );
    // Live or no position: no start.
    let mut live = yt(51, "dQw4w9WgXcQ", "cast:free", "ask");
    live["start"] = Value::Null;
    assert_eq!(host.ask(live).await?["ok"], true);
    assert_eq!(
        taken()?,
        [r#"CastYouTube dQw4w9WgXcQ {"title": "\"Clip\""} cast:free ask"#]
    );
    // The errors of sjuryggd, with their text.
    let r = host.ask(yt(52, "dQw4w9WgXcQ", "fcast:x", "ask")).await?;
    assert_eq!(
        (error_code(&r), r["error"]["detail"].as_str()),
        (
            "unsupported",
            Some("an FCast device cannot play a YouTube video (REQ-WEB-090)")
        ),
        "{r}"
    );
    let r = host
        .ask(yt(53, "unavailable", "cast:abc", "replace"))
        .await?;
    assert_eq!(
        (error_code(&r), r["error"]["detail"].as_str()),
        (
            "youtube_unavailable",
            Some("YouTube did not accept the cast.")
        ),
        "{r}"
    );
    let r = host.ask(yt(54, "dQw4w9WgXcQ", "cast:abc", "ask")).await?;
    assert_eq!(error_code(&r), "ask_user", "{r}");
    let r = host
        .ask(yt(55, "dQw4w9WgXcQ", "cast:abc", "append"))
        .await?;
    assert_eq!(
        (&r["session"], &r["mode"]),
        (&json!("2"), &json!("append")),
        "{r}"
    );
    taken()?;
    // The menu path: the dialog on the busy device, then CastYouTube again with the choice.
    std::fs::write(tmp.join("dialog-out"), "append\n")?;
    std::fs::write(tmp.join("dialog-code"), "0")?;
    let r = host
        .ask(yt(56, "dQw4w9WgXcQ", "cast:abc", "dialog"))
        .await?;
    assert_eq!(
        (&r["session"], &r["mode"]),
        (&json!("2"), &json!("append")),
        "{r}"
    );
    let c = taken()?;
    assert!(
        c.len() == 2 && c[0].ends_with("cast:abc ask") && c[1].ends_with("cast:abc append"),
        "{c:?}"
    );
    Ok(())
}

impl Host {
    async fn exits_on_stdin_close(mut self) -> R {
        self.stdin = None;
        let start = std::time::Instant::now();
        while self.child.try_wait()?.is_none() {
            assert!(
                start.elapsed() < Duration::from_secs(5),
                "host did not exit"
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(self.child.wait()?.success());
        Ok(())
    }
}

/// A full stderr does not stop the host. Each request logs a line, and a panic would end the process.
#[tokio::test]
async fn a_full_stderr_does_not_panic() -> R {
    let tmp = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("full-{}", std::process::id()));
    let bus = Bus::start("full")?;
    let full = std::fs::OpenOptions::new().write(true).open("/dev/full")?;
    let mut host = Host::start(&bus.1, &tmp, Stdio::from(full))?;
    let hello =
        json!({"v":1,"id":1,"type":"hello","browser":"firefox","extension_version":"0.1.0"});
    assert_eq!(host.ask(hello).await?["ok"], true);
    host.send_raw(b"{bad")?;
    assert_eq!(
        error_code(&host.next_of("result").await?),
        "invalid_message"
    );
    let r = host
        .ask(json!({"v":1,"id":2,"type":"devices.list"}))
        .await?;
    assert_eq!(error_code(&r), "no_daemon", "{r}");
    host.exits_on_stdin_close().await
}

/// A sjuryggd from before `CastUrl`: `Daemon1` with only `ListDevices`.
struct OldDaemon;

#[zbus::interface(name = "io.github.wireless_cable.Sjurygg.Daemon1")]
impl OldDaemon {
    fn list_devices(&self) -> Vec<DeviceRow> {
        Vec::new()
    }
}

/// An old sjuryggd answers `cast.url` with UnknownMethod. That is `old_daemon`, not
/// `unknown_session`. The log line of the cast has the scheme and the host of the URL only: a path can hold a token.
#[tokio::test]
async fn an_old_daemon_gives_old_daemon() -> R {
    let tmp = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("old-{}", std::process::id()));
    std::fs::create_dir_all(&tmp)?;
    let bus = Bus::start("old")?;
    let log = tmp.join("host.log");
    let mut host = Host::start(&bus.1, &tmp, Stdio::from(std::fs::File::create(&log)?))?;
    let _fake = zbus::connection::Builder::address(bus.1.as_str())
        .serve_at(DAEMON_PATH, OldDaemon)
        .name(APP_ID)
        .build()
        .await?;
    // The control: the old daemon answers on the bus.
    let r = host
        .ask(json!({"v":1,"id":1,"type":"devices.list"}))
        .await?;
    assert_eq!(r["devices"], json!([]), "{r}");
    let r = host
        .ask(json!({"v":1,"id":2,"type":"cast.url","device":"fcast:x",
            "url":"https://cdn.example/cdns/SECRET1/v.m3u8?t=SECRET2","kind":"hls","title":"Clip",
            "page_url":"https://p.example/SECRET3","start":null,"headers":{"Cookie":"sid=SECRET4"},"mode":"replace"}))
        .await?;
    assert_eq!(error_code(&r), "old_daemon", "{r}");
    // A session call to a session that does not exist stays unknown_session.
    let r = host
        .ask(json!({"v":1,"id":3,"type":"session.control","session":"9","action":"pause"}))
        .await?;
    assert_eq!(error_code(&r), "unknown_session", "{r}");
    let text = std::fs::read_to_string(&log)?;
    // L3: the kind and the header names, no URL.
    assert!(
        text.contains(r#"cast.url Hls headers ["cookie"]"#),
        "{text}"
    );
    assert!(
        !text.contains("SECRET") && !text.contains("cdn") && !text.contains("p.example"),
        "{text}"
    );
    host.exits_on_stdin_close().await
}
