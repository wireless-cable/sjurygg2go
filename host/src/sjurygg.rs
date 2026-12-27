//! The only D-Bus part of the host (REQ-ARC-003): the client of sjuryggd through `sjurygg-dbus`. A Windows build
//! replaces this file.

use crate::proto::{Control, Device, Event, Kind, Mode, Refusal, Request, SessionState, TextTrack};
use futures_util::StreamExt;
use sjurygg_dbus::session::Session1Proxy;
use sjurygg_dbus::zbus::{
    self, Connection, MatchRule, MessageStream, OwnedVariant, Variant, fdo, message,
    proxy::CacheProperties,
};
use sjurygg_dbus::{
    APP_ID, DAEMON_INTERFACE, DAEMON_PATH, Daemon1Proxy, Error, SESSION_INTERFACE, session_path,
};
use std::collections::HashMap;
use std::future::Future;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::sync::{OwnedSemaphorePermit, mpsc};

/// The longest wait for sjuryggd. Then the answer is `unavailable`.
const CALL_TIMEOUT: Duration = Duration::from_secs(20);
/// The limit of `CastYouTube`: sjuryggd waits up to 23 s for the YouTube app, then answers.
const YOUTUBE_TIMEOUT: Duration = Duration::from_secs(30);
/// The longest wait for the user in the sjurygg queue dialog. Then the host closes it: `cancelled`.
pub const DIALOG_TIMEOUT: Duration = Duration::from_secs(300);
const BUS: &str = "org.freedesktop.DBus";
/// The most sessions that the host reports after `devices.list`. sjuryggd has one session per device.
const MAX_SESSIONS: usize = 64;
/// The longest text from sjuryggd that the host sends on (bytes), and the most text tracks per session. sjuryggd is a
/// process of the user, but its strings go into the popup: the host keeps each message small (ARCHITECTURE.md §7).
const MAX_TEXT: usize = 1024;
const MAX_TRACKS: usize = 64;
/// The most `up_next` titles per session.
const MAX_QUEUE: usize = 64;

/// Cuts `s` to at most `MAX_TEXT` bytes, at a character boundary.
fn cut(mut s: String) -> String {
    if s.len() > MAX_TEXT {
        let mut end = MAX_TEXT;
        while !s.is_char_boundary(end) {
            end -= 1;
        }
        s.truncate(end);
    }
    s
}

async fn timed<T>(
    limit: Duration,
    f: impl Future<Output = Result<T, Refusal>>,
) -> Result<T, Refusal> {
    tokio::time::timeout(limit, f).await.unwrap_or_else(|_| {
        Err(Refusal::new(
            "unavailable",
            format!("sjuryggd did not answer in {} s", limit.as_secs()),
        ))
    })
}

fn zbus_refusal(e: zbus::Error) -> Refusal {
    refusal(Error::ZBus(e))
}

/// The decimal `n` of `…/session/<n>`: no sign, no leading zero.
fn session_number(s: &str) -> Option<u32> {
    let canonical =
        !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()) && (s == "0" || !s.starts_with('0'));
    canonical.then(|| s.parse().ok()).flatten()
}

/// The session bus connection, or why there is none.
pub struct Daemon(Result<Connection, String>);

impl Daemon {
    pub async fn connect() -> Self {
        Daemon(Connection::session().await.map_err(|e| e.to_string()))
    }

    fn conn(&self) -> Result<&Connection, Refusal> {
        self.0
            .as_ref()
            .map_err(|e| Refusal::new("no_session_bus", e.clone()))
    }

    /// Answers one request. `permit` is the task permit of the request: a cast drops it before the sjurygg dialog,
    /// because the dialog waits for the user up to `DIALOG_TIMEOUT`.
    pub async fn request(
        &self,
        id: u64,
        req: Request,
        permit: &mut Option<OwnedSemaphorePermit>,
    ) -> Event {
        let r = match &req {
            Request::Hello { .. } => Ok(()),
            Request::DevicesList {} => match timed(CALL_TIMEOUT, self.devices()).await {
                Ok(devices) => {
                    return Event::Devices {
                        id: Some(id),
                        devices,
                    };
                }
                Err(e) => Err(e),
            },
            Request::SessionControl {
                session,
                action,
                value,
            } => match crate::proto::control(*action, value) {
                Ok(c) => timed(CALL_TIMEOUT, self.control(session, c)).await,
                Err(e) => Err(e),
            },
            Request::CastUrl { mode, device, .. } | Request::CastYoutube { mode, device, .. } => {
                return match self.cast(&req, *mode, device, permit).await {
                    Ok((session, used)) => Event::Result {
                        id: Some(id),
                        ok: true,
                        error: None,
                        session: Some(session),
                        mode: Some(used),
                    },
                    Err(e) => Event::answer(Some(id), Err(e)),
                };
            }
            Request::QueueRemember { mode } => timed(CALL_TIMEOUT, self.remember(*mode)).await,
            // ponytail: sjuryggd has no CastStream (REQ-S2T-005) yet (ARCHITECTURE.md §5.1). Implement here when
            // sjurygg has it.
            Request::CaptureStart { .. }
            | Request::CaptureChunk { .. }
            | Request::CaptureEnd { .. } => Err(Refusal::new(
                "unsupported",
                "sjuryggd does not have this method yet",
            )),
        };
        Event::answer(Some(id), r)
    }

    /// `cast.url` and `cast.youtube`: `CastUrl` or `CastYouTube` with the mode of the request. For `dialog`, a busy
    /// device (`AskUser`) gets the sjurygg dialog, then the call again with the choice of the user (ARCHITECTURE.md
    /// §5.1). Gives the session number and the queue choice that sjuryggd used: `append` only when the device played
    /// before the call (§4.1).
    async fn cast(
        &self,
        req: &Request,
        mode: Mode,
        device: &str,
        permit: &mut Option<OwnedSemaphorePermit>,
    ) -> Result<(String, &'static str), Refusal> {
        // CastUrl does not say what it did. A free device gets a new session: the item plays now.
        // ponytail: a session that starts or ends between this read and CastUrl gives the wrong word. Upgrade: sjurygg
        // gives the queue mode in the CastUrl answer.
        let busy = mode != Mode::Replace && timed(CALL_TIMEOUT, self.busy(device)).await?;
        // CastYouTube waits up to 23 s for the YouTube app (sjurygg REQ-WEB-050).
        let limit = match req {
            Request::CastYoutube { .. } => YOUTUBE_TIMEOUT,
            _ => CALL_TIMEOUT,
        };
        match timed(limit, self.cast_url(req, mode.dbus())).await {
            Err(e) if e.code == "ask_user" && mode == Mode::Dialog => {
                drop(permit.take());
                let choice = ask_queue(device, &sjurygg_dbus::search_dirs()).await?;
                let session = timed(limit, self.cast_url(req, choice)).await?;
                Ok((session, choice))
            }
            Ok(session) => {
                let used = match mode {
                    _ if !busy => "replace",
                    Mode::Append | Mode::Replace => mode.dbus(),
                    // `ask` on a busy device with no AskUser: sjuryggd used the setting `already_playing`.
                    Mode::Ask | Mode::Dialog => timed(CALL_TIMEOUT, self.already_playing()).await?,
                };
                Ok((session, used))
            }
            Err(e) => Err(e),
        }
    }

    /// The device plays a session now (`ListDevices`).
    async fn busy(&self, device: &str) -> Result<bool, Refusal> {
        Ok(self
            .devices()
            .await?
            .iter()
            .any(|d| d.id == device && d.playing))
    }

    /// The setting `already_playing`: `append` or `replace`. Another value gives `append`: then the tab video is not
    /// paused.
    async fn already_playing(&self) -> Result<&'static str, Refusal> {
        let all = Daemon1Proxy::new(self.conn()?)
            .await
            .map_err(zbus_refusal)?
            .get_settings()
            .await
            .map_err(daemon_refusal)?;
        let value = all
            .get(sjurygg_dbus::keys::ALREADY_PLAYING)
            .and_then(|v| v.downcast_ref::<String>().ok());
        Ok(if value.as_deref() == Some("replace") {
            "replace"
        } else {
            "append"
        })
    }

    /// `CastUrl` for `cast.url`, `CastYouTube` for `cast.youtube`. Gives the session number.
    async fn cast_url(&self, req: &Request, mode: &str) -> Result<String, Refusal> {
        let proxy = Daemon1Proxy::new(self.conn()?)
            .await
            .map_err(zbus_refusal)?;
        let path = match req {
            Request::CastUrl {
                device,
                url,
                kind,
                title,
                page_url,
                start,
                headers,
                ..
            } => {
                let kind = match kind {
                    Kind::File => "file",
                    Kind::Hls => "hls",
                    // sjuryggd answers UrlRefused until sjurygg REQ-WEB-080.
                    Kind::Dash => "dash",
                };
                let headers: HashMap<&str, &str> = headers
                    .0
                    .iter()
                    .map(|(k, v)| (k.as_str(), v.as_str()))
                    .collect();
                let mut options: HashMap<&str, Variant<'_>> =
                    HashMap::from([("title", Variant::from(title.as_str()))]);
                if !page_url.0.is_empty() {
                    options.insert("page_url", Variant::from(page_url.0.as_str()));
                }
                if let Some(s) = start {
                    options.insert("start", Variant::from(*s));
                }
                proxy
                    .cast_url(&url.0, kind, headers, options, device, mode)
                    .await
            }
            Request::CastYoutube {
                device,
                video_id,
                start,
                title,
                ..
            } => {
                let mut options: HashMap<&str, Variant<'_>> =
                    HashMap::from([("title", Variant::from(title.as_str()))]);
                if let Some(s) = start {
                    options.insert("start", Variant::from(*s));
                }
                proxy.cast_youtube(video_id, options, device, mode).await
            }
            _ => return Err(Refusal::new("invalid_message", "not a cast request")),
        }
        .map_err(daemon_refusal)?;
        path.as_str()
            .strip_prefix(&format!("{DAEMON_PATH}/session/"))
            .and_then(session_number)
            .map(|n| n.to_string())
            .ok_or_else(|| Refusal::new("sjurygg_error", "sjuryggd gave no session path"))
    }

    /// "Remember my choice": the sjurygg setting `already_playing` (REQ-UI-020, REQ-S2T-007).
    async fn remember(&self, mode: Mode) -> Result<(), Refusal> {
        Daemon1Proxy::new(self.conn()?)
            .await
            .map_err(zbus_refusal)?
            .set_setting(
                sjurygg_dbus::keys::ALREADY_PLAYING,
                &Variant::from(mode.dbus()),
            )
            .await
            .map_err(daemon_refusal)
    }

    async fn devices(&self) -> Result<Vec<Device>, Refusal> {
        let mut rows = Daemon1Proxy::new(self.conn()?)
            .await
            .map_err(zbus_refusal)?
            .list_devices()
            .await
            .map_err(daemon_refusal)?;
        // The devices that the user added come first: the context menu draws a line after them. The sort is stable.
        rows.sort_by_key(|r| !r.is_manual());
        Ok(rows
            .into_iter()
            .map(|r| Device {
                address: r.added_address().map(|a| cut(a.to_owned())),
                id: cut(r.id),
                name: cut(r.name),
                protocol: cut(r.protocol),
                playing: r.playing,
            })
            .collect())
    }

    async fn session(&self, session: &str) -> Result<Session1Proxy<'static>, Refusal> {
        let n = session_number(session)
            .ok_or_else(|| Refusal::new("unknown_session", "session is not a sjurygg session"))?;
        Session1Proxy::builder(self.conn()?)
            .path(session_path(n))
            .cache_properties(CacheProperties::No)
            .build()
            .await
            .map_err(zbus_refusal)
    }

    async fn control(&self, session: &str, c: Control) -> Result<(), Refusal> {
        let s = self.session(session).await?;
        match c {
            Control::Pause => s.pause().await,
            Control::Resume => s.resume().await,
            Control::Stop => s.stop().await,
            Control::Seek(t) => s.seek(t).await,
            Control::Volume(l) => s.set_volume(l).await,
            Control::TextTrack(t) => s.set_text_track(&t).await,
        }
        .map_err(refusal)
    }

    async fn snapshot(
        &self,
        session: &str,
        error: Option<(String, Vec<String>)>,
    ) -> Result<SessionState, Refusal> {
        let s = self.session(session).await?;
        let (device, state, position, duration, item, queue, tracks) = tokio::try_join!(
            s.device(),
            s.state(),
            s.position(),
            s.duration(),
            s.item(),
            s.queue(),
            s.text_tracks()
        )
        .map_err(zbus_refusal)?;
        // ponytail: Session1 has no index of the current item. The first queue title that is `Item` counts, as in
        // sjurygg-ui-model `current`. Two items with the same title can give the wrong place. Upgrade: a sjurygg
        // `QueueIndex` property.
        let place = queue.iter().position(|q| *q == item).map_or(0, |i| i + 1);
        let has_next = place > 0 && place < queue.len();
        let error = match error {
            Some((code, args)) => {
                let text =
                    sjurygg_dbus::error_text(&code, &args, &device, has_next, str::to_owned).text;
                Some(Refusal::new(error_code(&code), cut(text)))
            }
            None => None,
        };
        Ok(SessionState {
            session: session.to_owned(),
            device: cut(device),
            state: cut(state),
            position,
            // REQ-UI-002: sjurygg Session1 has no Live property. A Google Cast receiver gives the duration -1 for a
            // live stream, and sjuryggd passes it on. 0 is "not known" (an image, a load, FCast live).
            // ponytail: no DVR window. Upgrade: the sjurygg Live and DvrWindow properties (ARCHITECTURE.md §5.2).
            duration: duration.max(0.0),
            live: duration < 0.0,
            dvr_window: 0.0,
            text_tracks: tracks
                .into_iter()
                .take(MAX_TRACKS)
                .map(|(id, label)| TextTrack {
                    id: cut(id),
                    label: cut(label),
                })
                .collect(),
            item: cut(item),
            up_next: queue
                .into_iter()
                .skip(place)
                .take(MAX_QUEUE)
                .map(cut)
                .collect(),
            place,
            error,
        })
    }

    /// Sends one `session` push for each session that exists now (`GetManagedObjects` on the `Daemon1` path), in
    /// number order, at most `MAX_SESSIONS`. Each push goes out when its snapshot is read, so an old snapshot cannot
    /// follow a newer push of `watch`. A session that ends during the read is left out. The whole step has the
    /// `CALL_TIMEOUT` limit, so the caller holds its task permit for at most that time.
    pub async fn push_sessions(&self, out: &mpsc::Sender<Event>) {
        let _ = tokio::time::timeout(CALL_TIMEOUT, self.push_sessions_now(out)).await;
    }

    async fn push_sessions_now(&self, out: &mpsc::Sender<Event>) {
        let numbers = async {
            let om = fdo::ObjectManagerProxy::builder(self.conn()?)
                .destination(APP_ID)
                .path(DAEMON_PATH)
                .build()
                .await
                .map_err(zbus_refusal)?;
            let objects = om
                .get_managed_objects()
                .await
                .map_err(|e| zbus_refusal(e.into()))?;
            let prefix = format!("{DAEMON_PATH}/session/");
            let mut n: Vec<u32> = objects
                .iter()
                .filter(|(_, ifaces)| ifaces.keys().any(|i| i.as_str() == SESSION_INTERFACE))
                .filter_map(|(path, _)| {
                    path.as_str().strip_prefix(&prefix).and_then(session_number)
                })
                .collect();
            n.sort_unstable();
            n.truncate(MAX_SESSIONS);
            Ok::<_, Refusal>(n)
        }
        .await
        .unwrap_or_default();
        for n in numbers {
            if let Ok(s) = self.snapshot(&n.to_string(), None).await {
                let _ = out.send(Event::Session(s)).await;
            }
        }
    }

    /// Subscribes to the signals, then starts the task that sends `DevicesChanged` as `devices`, and session property
    /// changes and errors as `session`, and `Ended` as `session.ended`, until the writer is gone. The subscriptions
    /// exist when this returns.
    pub async fn watch(
        self: Arc<Self>,
        out: mpsc::Sender<Event>,
    ) -> zbus::Result<tokio::task::JoinHandle<()>> {
        let conn = match &self.0 {
            Ok(c) => c.clone(),
            Err(_) => return Ok(tokio::spawn(async {})),
        };
        // No sender in the sjuryggd rules: the bus matches a well-known sender, but the local filter sees the unique
        // name. The loop compares the sender with the cached owner instead.
        let rule = |iface: &'static str, member: &'static str| {
            MatchRule::builder()
                .msg_type(message::Type::Signal)
                .path_namespace(DAEMON_PATH)
                .interface(iface)
                .member(member)
                .build()
        };
        let owner_rule = MatchRule::builder()
            .msg_type(message::Type::Signal)
            .sender(BUS)
            .interface(BUS)
            .member("NameOwnerChanged")
            .arg(0, APP_ID)
            .build()?;
        let mut all = futures_util::stream::select_all([
            MessageStream::for_match_rule(owner_rule, &conn, None).await?,
            MessageStream::for_match_rule(rule(DAEMON_INTERFACE, "DevicesChanged")?, &conn, None)
                .await?,
            MessageStream::for_match_rule(
                rule("org.freedesktop.DBus.Properties", "PropertiesChanged")?,
                &conn,
                None,
            )
            .await?,
            MessageStream::for_match_rule(rule(SESSION_INTERFACE, "Error")?, &conn, None).await?,
            MessageStream::for_match_rule(rule(SESSION_INTERFACE, "Ended")?, &conn, None).await?,
        ]);
        let bus = fdo::DBusProxy::new(&conn).await?;
        let name = zbus::names::BusName::try_from(APP_ID)?;
        let mut owner = timed(CALL_TIMEOUT, async {
            Ok(bus.get_name_owner(name).await.ok().map(|o| o.to_string()))
        })
        .await
        .unwrap_or(None);
        // The last `Error` of each session, for its `Ended`: sjuryggd can remove a session that never played right
        // after its error, so the `session` push of that error has no snapshot (KeyChanged).
        let mut errors: HashMap<u32, (String, Vec<String>)> = HashMap::new();

        Ok(tokio::spawn(async move {
            while let Some(msg) = all.next().await {
                let Ok(msg) = msg else { continue };
                let h = msg.header();
                let (Some(path), Some(member), Some(sender)) = (h.path(), h.member(), h.sender())
                else {
                    continue;
                };
                let event = if member.as_str() == "NameOwnerChanged" {
                    if sender.as_str() != BUS {
                        continue;
                    }
                    let Ok((_, _, new)) = msg.body().deserialize::<(String, String, String)>()
                    else {
                        continue;
                    };
                    owner = (!new.is_empty()).then_some(new);
                    errors.clear();
                    if owner.is_none() {
                        // sjuryggd stopped: its sessions are gone, and a new sjuryggd numbers its sessions again
                        // from the start. One push, so the extension forgets all sessions and tab links (§4.1).
                        Event::answer(
                            None,
                            Err(Refusal::new("no_daemon", "sjuryggd left the session bus")),
                        )
                    } else {
                        // sjuryggd started: the device list is new.
                        match timed(CALL_TIMEOUT, self.devices()).await {
                            Ok(devices) => Event::Devices { id: None, devices },
                            Err(_) => continue,
                        }
                    }
                } else if owner.as_deref() != Some(sender.as_str()) {
                    // Only the real sjuryggd: a signal of another client is dropped.
                    continue;
                } else if member.as_str() == "DevicesChanged" {
                    match timed(CALL_TIMEOUT, self.devices()).await {
                        Ok(devices) => Event::Devices { id: None, devices },
                        Err(_) => continue,
                    }
                } else {
                    let Some(session) = path
                        .as_str()
                        .strip_prefix(&format!("{DAEMON_PATH}/session/"))
                    else {
                        continue;
                    };
                    if member.as_str() == "Ended" {
                        let (Some(n), Ok((raw, at))) = (
                            session_number(session),
                            msg.body().deserialize::<(String, f64)>(),
                        ) else {
                            continue;
                        };
                        let last = errors.remove(&n);
                        let reason = ended_reason(&raw);
                        let event = Event::SessionEnded {
                            session: n.to_string(),
                            last_position: if at.is_finite() && at >= 0.0 { at } else { 0.0 },
                            reason,
                            error: (reason == "error").then(|| ended_error(&raw, last)),
                        };
                        if out.send(event).await.is_err() {
                            break;
                        }
                        continue;
                    }
                    let error = if member.as_str() == "Error" {
                        let e = msg.body().deserialize().ok().map(own_words);
                        if let (Some(n), Some(e)) = (session_number(session), &e) {
                            // ponytail: at most MAX_SESSIONS entries. More only when sjuryggd ends no session.
                            if errors.len() >= MAX_SESSIONS {
                                errors.clear();
                            }
                            errors.insert(n, e.clone());
                        }
                        e
                    } else if msg
                        .body()
                        .deserialize::<(String, HashMap<String, OwnedVariant>, Vec<String>)>()
                        .is_ok_and(|(i, _, _)| i == SESSION_INTERFACE)
                    {
                        None
                    } else {
                        continue;
                    };
                    match timed(CALL_TIMEOUT, self.snapshot(session, error)).await {
                        Ok(s) => Event::Session(s),
                        Err(_) => continue,
                    }
                };
                if out.send(event).await.is_err() {
                    break;
                }
            }
        }))
    }
}

/// The `session.ended` reason of a `Session1.Ended` reason (ARCHITECTURE.md §5.2).
fn ended_reason(reason: &str) -> &'static str {
    match reason {
        "finished" => "finished",
        "stopped" => "stopped",
        _ => "error",
    }
}

/// The `error` of a `session.ended` with reason `error` (ARCHITECTURE.md §4.1): the last `Session1.Error` of the
/// session, else the `Ended` reason. The detail is the error arguments (for `key_changed` the device ID) only for the
/// codes that have no item title in them. The web page chooses the title, and the extension shows the detail as a text
/// of sjurygg: each other code, also an unknown one, gives its name.
fn ended_error(reason: &str, last: Option<(String, Vec<String>)>) -> Refusal {
    match last {
        Some((code, args)) => Refusal::new(
            error_code(&code),
            cut(if has_title(&code) {
                code
            } else {
                args.join(", ")
            }),
        ),
        None => Refusal::new(
            match reason {
                "connect_failed" => "connect_failed",
                "item_failed" => "item_failed",
                "device_lost" => "device_lost",
                _ => "sjurygg_error",
            },
            cut(reason.to_owned()),
        ),
    }
}

/// The most bytes of the dialog output that the host reads. The longest answer is `replace\n`.
const MAX_CHOICE: u64 = 16;

/// Runs `sjurygg-gtk --ask-queue --device <ID> --print-choice` (ARCHITECTURE.md §5.1) and gives the mode for
/// `CastUrl`: `replace` or `append`. `cancel`, another exit code or other output gives `cancelled`. No URL and no
/// header goes on the command line (sjurygg REQ-WEB-030). `G_MESSAGES_DEBUG` is unset: GLib can write debug text to
/// stdout. The program comes only from `dirs` (`sjurygg_dbus::search_dirs`), never from a bare name.
async fn ask_queue(device: &str, dirs: &[PathBuf]) -> Result<&'static str, Refusal> {
    let Some(program) = sjurygg_dbus::locate_in("sjurygg-gtk", dirs) else {
        return Err(Refusal::new(
            "sjurygg_error",
            "sjurygg-gtk is not installed next to sjurygg",
        ));
    };
    let mut child = tokio::process::Command::new(&program)
        .args(["--ask-queue", "--device", device, "--print-choice"])
        .env_remove("G_MESSAGES_DEBUG")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| Refusal::new("sjurygg_error", format!("sjurygg-gtk did not start: {e}")))?;
    let stdout = child.stdout.take();
    let run = async {
        let mut out = Vec::new();
        if let Some(s) = stdout {
            // At most MAX_CHOICE bytes. Then the pipe closes, so more output cannot block the dialog.
            s.take(MAX_CHOICE).read_to_end(&mut out).await?;
        }
        Ok::<_, std::io::Error>((child.wait().await?, out))
    };
    let cancelled = Refusal::new("cancelled", "the user cancelled the cast");
    // A timeout drops `child`: kill_on_drop stops the dialog.
    match tokio::time::timeout(DIALOG_TIMEOUT, run).await {
        Ok(Ok((status, out))) if status.success() => match out.as_slice() {
            b"replace\n" => Ok("replace"),
            b"append\n" => Ok("append"),
            _ => Err(cancelled),
        },
        _ => Err(cancelled),
    }
}

/// True when the first argument of a `Session1.Error` can be the item title. The web page chooses the title. Only
/// these four codes never have one: an unknown code can have one.
fn has_title(code: &str) -> bool {
    !matches!(
        code,
        "KeyChanged" | "ConnectFailed" | "DeviceLost" | "FetchBlocked"
    )
}

/// The longest reason of a receiver that the extension shows, in bytes.
const MAX_REASON: usize = 120;

/// True when a reason of a receiver has no address or link in it: it is short, and it has only ASCII letters, digits,
/// spaces and `_-:,()'`. The error codes of receivers and the fixed texts of sjuryggd have this form.
/// ponytail: a receiver can still write a short sentence. Upgrade: sjuryggd gives a code in place of the text.
fn plain_reason(reason: &str) -> bool {
    reason.len() <= MAX_REASON
        && reason
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b" _-:,()'".contains(&b))
}

/// A `Session1.Error` without the text of others: "an item" in place of the item title, and no reason of a receiver
/// that is not plain. The extension shows the error as a text of sjurygg, in `session` and in `session.ended`.
fn own_words((code, mut args): (String, Vec<String>)) -> (String, Vec<String>) {
    if has_title(&code)
        && let Some(title) = args.first_mut()
    {
        *title = "an item".to_owned();
    }
    let reason = match code.as_str() {
        "ItemFailed" | "ItemStopped" => args.get_mut(1),
        "ConnectFailed" | "DeviceLost" => args.first_mut(),
        _ => None,
    };
    if let Some(reason) = reason
        && !plain_reason(reason)
    {
        *reason = "no reason given".to_owned();
    }
    (code, args)
}

/// The protocol code of a `Session1.Error` code: `ItemFailed` gives `item_failed`.
fn error_code(code: &str) -> &'static str {
    match code {
        "ConnectFailed" => "connect_failed",
        "KeyChanged" => "key_changed",
        "DeviceLost" => "device_lost",
        "ItemFailed" => "item_failed",
        "ItemStopped" => "item_stopped",
        "FfmpegMissing" => "ffmpeg_missing",
        _ => "sjurygg_error",
    }
}

/// The protocol error of a failed `Daemon1` call. A sjuryggd that does not know the method is older than the host
/// (`UnknownMethod`), so its error is `old_daemon`. Only a `Session1` call gives `unknown_session`.
fn daemon_refusal(e: Error) -> Refusal {
    match refusal(e) {
        r if r.code == "unknown_session" => Refusal::new("old_daemon", r.detail),
        r => r,
    }
}

/// The protocol error of a sjuryggd error.
fn refusal(e: Error) -> Refusal {
    let (code, detail) = match e {
        Error::AskUser => ("ask_user", String::new()),
        Error::UrlRefused(d) => ("url_refused", d),
        Error::UnknownDevice(d) => ("unknown_device", d),
        Error::InvalidArgument(d) => ("invalid_argument", d),
        Error::Unavailable(d) => ("unavailable", d),
        // sjurygg REQ-WEB-050: the YouTube lounge interface failed. `d` is a fixed text with no token.
        Error::YouTubeUnavailable(d) => ("youtube_unavailable", d),
        // The device cannot play it: an FCast device, or no YouTube app.
        Error::Unsupported(d) => ("unsupported", d),
        Error::InvalidUri(d) | Error::NotManual(d) | Error::SettingsFile(d) => ("sjurygg_error", d),
        Error::ZBus(e) => {
            let name = match &e {
                zbus::Error::MethodError(name, _, _) => Some(name.as_str().to_owned()),
                zbus::Error::FDO(f) => Some(zbus::DBusError::name(f.as_ref()).to_string()),
                _ => None,
            };
            let code = match name.as_deref() {
                Some(
                    "org.freedesktop.DBus.Error.ServiceUnknown"
                    | "org.freedesktop.DBus.Error.NameHasNoOwner",
                ) => "no_daemon",
                Some(
                    "org.freedesktop.DBus.Error.UnknownObject"
                    | "org.freedesktop.DBus.Error.UnknownMethod"
                    | "org.freedesktop.DBus.Error.UnknownInterface",
                ) => "unknown_session",
                _ => "sjurygg_error",
            };
            (code, e.to_string())
        }
    };
    Refusal::new(code, detail)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cut_keeps_whole_characters() {
        assert_eq!(cut("TV".into()), "TV");
        assert_eq!(cut("a".repeat(MAX_TEXT)).len(), MAX_TEXT);
        assert_eq!(cut("a".repeat(MAX_TEXT + 1)).len(), MAX_TEXT);
        // 3-byte characters: 1023 bytes is the last boundary at or below 1024.
        let t = cut("電".repeat(400));
        assert_eq!(t.len(), 1023);
        assert!(t.chars().all(|c| c == '電'));
    }

    #[test]
    fn session_numbers() {
        for (s, n) in [
            ("0", Some(0)),
            ("1", Some(1)),
            ("4294967295", Some(u32::MAX)),
        ] {
            assert_eq!(session_number(s), n, "{s}");
        }
        for s in [
            "",
            "+5",
            "05",
            "00",
            "-1",
            "1.0",
            " 1",
            "4294967296",
            "\u{661}",
        ] {
            assert_eq!(session_number(s), None, "{s}");
        }
    }

    /// R3: a call that does not end gives `unavailable`.
    #[tokio::test]
    async fn a_slow_call_gives_unavailable() {
        let r = timed(
            Duration::from_millis(10),
            std::future::pending::<Result<(), Refusal>>(),
        )
        .await;
        assert_eq!(r.map_err(|e| e.code), Err("unavailable"));
        assert_eq!(timed(CALL_TIMEOUT, async { Ok(1) }).await, Ok(1));
    }

    /// No sjurygg-gtk in the folders: `sjurygg_error`, and no start by a bare name through `PATH`.
    #[tokio::test]
    async fn no_dialog_program_gives_sjurygg_error() {
        let r = ask_queue("d", &[]).await;
        assert_eq!(r.map_err(|e| e.code), Err("sjurygg_error"));
    }
}
