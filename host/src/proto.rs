//! The message protocol between the extension and the host (ARCHITECTURE.md §4.1): types, limits and checks
//! (REQ-HST-003). No platform part here (REQ-ARC-003).

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeMap;
use std::fmt;

/// Protocol version.
pub const VERSION: u8 = 1;
/// Largest message from the browser to the host.
pub const MAX_IN: u32 = 2 * 1024 * 1024;
/// Largest message from the host to the browser: the browser limit.
pub const MAX_OUT: usize = 1024 * 1024;
/// Longest cast URL, in bytes.
pub const MAX_URL: usize = 8 * 1024;
/// Largest `capture.chunk` data, decoded.
pub const MAX_CHUNK: usize = 1024 * 1024;
/// Longest title, in characters (trust boundary C1).
pub const MAX_TITLE: usize = 200;
/// Longest other string field, in bytes.
pub const MAX_STRING: usize = 256;
/// Longest header value, in bytes.
pub const MAX_HEADER_VALUE: usize = 16 * 1024;
/// Longest error detail, in bytes, so that an answer always fits in `MAX_OUT`.
pub const MAX_DETAIL: usize = 200;
/// The only request headers that go to sjuryggd (REQ-PRV-020), in lower case.
pub const HEADER_NAMES: [&str; 4] = ["cookie", "referer", "origin", "user-agent"];

/// An error answer: `code` is what the extension translates, `detail` is for its console.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Refusal {
    pub code: &'static str,
    pub detail: String,
}

impl Refusal {
    /// `detail` is cut to `MAX_DETAIL` bytes, on a character boundary.
    pub fn new(code: &'static str, detail: impl Into<String>) -> Self {
        let mut detail = detail.into();
        if detail.len() > MAX_DETAIL {
            let mut end = MAX_DETAIL;
            while !detail.is_char_boundary(end) {
                end -= 1;
            }
            detail.truncate(end);
        }
        Refusal { code, detail }
    }
}

fn invalid(detail: impl Into<String>) -> Refusal {
    Refusal::new("invalid_message", detail)
}

/// A URL. Its `Debug` form has no query, fragment or user part (ARCHITECTURE.md §8.2).
#[derive(Clone, PartialEq, Deserialize)]
#[serde(transparent)]
pub struct Url(pub String);

impl fmt::Debug for Url {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&redact_url(&self.0))
    }
}

/// The request headers. Its `Debug` form shows the names only (REQ-PRV-021).
#[derive(Clone, PartialEq, Deserialize)]
#[serde(transparent)]
pub struct Headers(pub BTreeMap<String, String>);

impl fmt::Debug for Headers {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_list().entries(self.0.keys()).finish()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    File,
    Hls,
    Dash,
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Ask,
    Append,
    Replace,
    /// Only from the extension: the host asks with the sjurygg dialog when the device is busy (ARCHITECTURE.md
    /// §5.1). The host never gives this mode to sjuryggd.
    Dialog,
}

impl Mode {
    /// The `mode` argument of `CastUrl`. `Dialog` starts as `ask`.
    pub fn dbus(self) -> &'static str {
        match self {
            Mode::Ask | Mode::Dialog => "ask",
            Mode::Append => "append",
            Mode::Replace => "replace",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    Pause,
    Resume,
    Stop,
    Seek,
    Volume,
    TextTrack,
}

/// The value of a checked `session.control`.
#[derive(Debug, Clone, PartialEq)]
pub enum Control {
    Pause,
    Resume,
    Stop,
    Seek(f64),
    Volume(f64),
    /// The empty string turns the text track off.
    TextTrack(String),
}

/// A message from the extension, without `v` and `id`.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "type", deny_unknown_fields)]
pub enum Request {
    #[serde(rename = "hello")]
    Hello {
        browser: String,
        extension_version: String,
    },
    #[serde(rename = "devices.list")]
    DevicesList {},
    #[serde(rename = "cast.url")]
    CastUrl {
        device: String,
        url: Url,
        kind: Kind,
        title: String,
        page_url: Url,
        /// Seconds, or null for live.
        start: Option<f64>,
        headers: Headers,
        mode: Mode,
    },
    #[serde(rename = "cast.youtube")]
    CastYoutube {
        device: String,
        video_id: String,
        start: Option<f64>,
        title: String,
        mode: Mode,
    },
    #[serde(rename = "capture.start")]
    CaptureStart {
        device: String,
        mime: String,
        title: String,
        mode: Mode,
    },
    #[serde(rename = "capture.chunk")]
    CaptureChunk { session: String, data: String },
    #[serde(rename = "capture.end")]
    CaptureEnd { session: String },
    /// "Remember my choice" of the popup (REQ-UI-020): the sjurygg setting `already_playing`.
    #[serde(rename = "queue.remember")]
    QueueRemember { mode: Mode },
    #[serde(rename = "session.control")]
    SessionControl {
        session: String,
        action: Action,
        #[serde(default)]
        value: Value,
    },
}

impl Request {
    pub fn name(&self) -> &'static str {
        match self {
            Request::Hello { .. } => "hello",
            Request::DevicesList {} => "devices.list",
            Request::CastUrl { .. } => "cast.url",
            Request::CastYoutube { .. } => "cast.youtube",
            Request::CaptureStart { .. } => "capture.start",
            Request::CaptureChunk { .. } => "capture.chunk",
            Request::CaptureEnd { .. } => "capture.end",
            Request::QueueRemember { .. } => "queue.remember",
            Request::SessionControl { .. } => "session.control",
        }
    }

    /// The checks that serde cannot do. Puts the header names in lower case.
    fn check(&mut self) -> Result<(), Refusal> {
        match self {
            Request::Hello {
                browser,
                extension_version,
            } => {
                short("browser", browser)?;
                short("extension_version", extension_version)?;
            }
            Request::DevicesList {} => {}
            Request::CastUrl {
                device,
                url,
                title,
                page_url,
                start,
                headers,
                ..
            } => {
                short("device", device)?;
                check_url(&url.0)?;
                // page_url is metadata: a file:// page can show an http video. So only the length and the characters.
                if page_url.0.len() > MAX_URL || page_url.0.chars().any(char::is_control) {
                    return Err(invalid("page_url is too long or has a control character"));
                }
                check_title(title)?;
                check_start(*start)?;
                *headers = check_headers(headers)?;
            }
            Request::CastYoutube {
                device,
                video_id,
                start,
                title,
                ..
            } => {
                short("device", device)?;
                let ok = video_id.len() == 11
                    && video_id
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
                if !ok {
                    return Err(invalid("video_id is not a YouTube video ID"));
                }
                check_title(title)?;
                check_start(*start)?;
            }
            Request::CaptureStart {
                device,
                mime,
                title,
                mode,
            } => {
                no_dialog(*mode)?;
                short("device", device)?;
                short("mime", mime)?;
                check_title(title)?;
            }
            Request::CaptureChunk { session, data } => {
                short("session", session)?;
                if data.len() > MAX_CHUNK.div_ceil(3) * 4 {
                    return Err(invalid("data is larger than 1 MiB"));
                }
            }
            Request::CaptureEnd { session } => short("session", session)?,
            Request::QueueRemember { mode } => {
                if !matches!(mode, Mode::Append | Mode::Replace) {
                    return Err(invalid("mode of queue.remember must be append or replace"));
                }
            }
            Request::SessionControl {
                session,
                action,
                value,
            } => {
                short("session", session)?;
                control(*action, value)?;
            }
        }
        Ok(())
    }
}

/// Each short string of a request: at most `MAX_STRING` bytes, and no control character (also no NUL).
fn short(field: &str, s: &str) -> Result<(), Refusal> {
    if s.len() > MAX_STRING || s.chars().any(char::is_control) {
        return Err(invalid(format!(
            "{field} is longer than {MAX_STRING} bytes or has a control character"
        )));
    }
    Ok(())
}

/// Only `cast.url` and `cast.youtube` have the mode `dialog` (ARCHITECTURE.md §5.1).
fn no_dialog(mode: Mode) -> Result<(), Refusal> {
    if mode == Mode::Dialog {
        return Err(invalid("mode dialog is only for cast.url and cast.youtube"));
    }
    Ok(())
}

fn check_title(title: &str) -> Result<(), Refusal> {
    if title.chars().count() > MAX_TITLE || title.chars().any(char::is_control) {
        return Err(invalid(
            "title is longer than 200 characters or has a control character",
        ));
    }
    Ok(())
}

/// The checked value of a `session.control`.
pub fn control(action: Action, value: &Value) -> Result<Control, Refusal> {
    let number = |lo: f64, hi: f64| match value.as_f64() {
        Some(n) if (lo..=hi).contains(&n) => Ok(n),
        _ => Err(invalid(format!(
            "value of {action:?} must be a number from {lo} to {hi}"
        ))),
    };
    Ok(match action {
        Action::Pause | Action::Resume | Action::Stop if !value.is_null() => {
            return Err(invalid(format!("{action:?} takes no value")));
        }
        Action::Pause => Control::Pause,
        Action::Resume => Control::Resume,
        Action::Stop => Control::Stop,
        Action::Seek => Control::Seek(number(0.0, f64::MAX)?),
        Action::Volume => Control::Volume(number(0.0, 1.0)?),
        Action::TextTrack => match value.as_str() {
            Some(s) if s.len() <= MAX_STRING && !s.chars().any(char::is_control) => {
                Control::TextTrack(s.to_owned())
            }
            _ => {
                return Err(invalid(
                    "value of TextTrack must be a short string with no control character",
                ));
            }
        },
    })
}

/// Checks a URL in the form that the browser gives: `http://` or `https://` in lower case, only printable ASCII (a
/// name in other letters is punycode there), a host, a valid port, no user part, no `\`, at most 8 KiB. Each other
/// form is refused, not corrected. sjuryggd parses the URL and checks it again.
pub fn check_url(url: &str) -> Result<(), Refusal> {
    let bad = |detail: &str| Err(Refusal::new("invalid_url", detail));
    if url.len() > MAX_URL {
        return bad("URL is longer than 8 KiB");
    }
    if !url.bytes().all(|b| b.is_ascii_graphic() && b != b'\\') {
        return bad("URL has a backslash or a character that is not printable ASCII");
    }
    let Some(rest) = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))
    else {
        return bad("URL is not http or https");
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    if authority.contains('@') {
        return bad("URL has a user name or a password");
    }
    // The colons of an IPv6 address are in brackets.
    let (host, port) = match authority.rfind(':') {
        Some(i) if !authority.ends_with(']') => (&authority[..i], Some(&authority[i + 1..])),
        _ => (authority, None),
    };
    let host_ok = match host.strip_prefix('[').and_then(|h| h.strip_suffix(']')) {
        Some(v6) => v6.parse::<std::net::Ipv6Addr>().is_ok(),
        None => {
            // The browser writes each number form of an IPv4 address (2130706433, 0x7f.1) with 4 decimal parts.
            let last = host
                .trim_end_matches('.')
                .rsplit('.')
                .next()
                .unwrap_or_default();
            let number = match last.strip_prefix("0x") {
                Some(hex) => hex.bytes().all(|b| b.is_ascii_hexdigit()),
                None => last.bytes().all(|b| b.is_ascii_digit()),
            };
            host.bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"-._".contains(&b))
                && (!number || host.parse::<std::net::Ipv4Addr>().is_ok())
        }
    };
    if !host_ok {
        return bad("URL has no valid host");
    }
    // `parse` alone also takes "+80".
    if port.is_some_and(|p| !p.bytes().all(|b| b.is_ascii_digit()) || p.parse::<u16>().is_err()) {
        return bad("URL has no valid port");
    }
    Ok(())
}

fn check_start(start: Option<f64>) -> Result<(), Refusal> {
    match start {
        Some(s) if !(s.is_finite() && s >= 0.0) => Err(invalid("start must be 0 or more")),
        _ => Ok(()),
    }
}

/// Only the 4 names, case-insensitive, each once. A value with a control character (CR, LF) could add a header in
/// the relay, so it is refused. Gives the headers with lower-case names.
fn check_headers(headers: &Headers) -> Result<Headers, Refusal> {
    let mut out = BTreeMap::new();
    for (name, value) in &headers.0 {
        let lower = name.to_ascii_lowercase();
        if !HEADER_NAMES.contains(&lower.as_str()) {
            return Err(Refusal::new(
                "invalid_header",
                "a header name is not one of the 4 allowed names",
            ));
        }
        if value.len() > MAX_HEADER_VALUE || value.chars().any(char::is_control) {
            return Err(Refusal::new(
                "invalid_header",
                format!("header {lower} is longer than 16 KiB or has a control character"),
            ));
        }
        if out.contains_key(&lower) {
            return Err(Refusal::new(
                "invalid_header",
                format!("header {lower} is there twice"),
            ));
        }
        out.insert(lower, value.clone());
    }
    Ok(Headers(out))
}

/// Walks a JSON value and fails on a key that is there twice in one object. `serde_json` keeps only the last one,
/// so `{"cookie":"a","cookie":"b"}` would pass the header check without this.
struct NoDuplicateKeys;

impl<'de> Deserialize<'de> for NoDuplicateKeys {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        d.deserialize_any(NoDuplicateKeys)
    }
}

impl<'de> serde::de::Visitor<'de> for NoDuplicateKeys {
    type Value = NoDuplicateKeys;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("JSON")
    }
    fn visit_bool<E>(self, _: bool) -> Result<Self, E> {
        Ok(self)
    }
    fn visit_i64<E>(self, _: i64) -> Result<Self, E> {
        Ok(self)
    }
    fn visit_u64<E>(self, _: u64) -> Result<Self, E> {
        Ok(self)
    }
    fn visit_f64<E>(self, _: f64) -> Result<Self, E> {
        Ok(self)
    }
    fn visit_str<E>(self, _: &str) -> Result<Self, E> {
        Ok(self)
    }
    fn visit_unit<E>(self) -> Result<Self, E> {
        Ok(self)
    }
    fn visit_seq<A: serde::de::SeqAccess<'de>>(self, mut a: A) -> Result<Self, A::Error> {
        while a.next_element::<NoDuplicateKeys>()?.is_some() {}
        Ok(self)
    }
    fn visit_map<A: serde::de::MapAccess<'de>>(self, mut a: A) -> Result<Self, A::Error> {
        let mut keys = std::collections::HashSet::new();
        while let Some(k) = a.next_key::<String>()? {
            if !keys.insert(k) {
                return Err(serde::de::Error::custom("duplicate key"));
            }
            a.next_value::<NoDuplicateKeys>()?;
        }
        Ok(self)
    }
}

/// Parses and checks one message body. Gives the request `id` when the body has a valid one, so that an error
/// answer can carry it. Error details are fixed texts: a serde message can quote a value, for example a cookie.
pub fn parse(body: &[u8]) -> (Option<u64>, Result<Request, Refusal>) {
    if serde_json::from_slice::<NoDuplicateKeys>(body).is_err() {
        return (
            None,
            Err(invalid("not valid JSON, or a key is there twice")),
        );
    }
    let mut map: Map<String, Value> = match serde_json::from_slice(body) {
        Ok(m) => m,
        Err(_) => return (None, Err(invalid("not a JSON object"))),
    };
    let id = match map.remove("id").as_ref().and_then(Value::as_u64) {
        Some(id) => id,
        None => return (None, Err(invalid("id is missing or not a whole number"))),
    };
    if map.remove("v") != Some(Value::from(VERSION)) {
        return (Some(id), Err(invalid("v must be 1")));
    }
    let req = Request::deserialize(Value::Object(map))
        .map_err(|_| invalid("unknown type, unknown field, missing field or wrong JSON type"))
        .and_then(|mut r| r.check().map(|()| r));
    (Some(id), req)
}

/// A URL for a log: the scheme and the host only, then `/…`. A path, a query or a fragment can hold a token, and the
/// user part a password (ARCHITECTURE.md §8.2).
pub fn redact_url(url: &str) -> String {
    let Some((scheme, rest)) = url.split_once("://") else {
        return "…".into();
    };
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let (user, host) = match rest[..end].rfind('@') {
        Some(at) => ("…@", &rest[at + 1..end]),
        None => ("", &rest[..end]),
    };
    let tail = if end < rest.len() { "/…" } else { "" };
    format!("{scheme}://{user}{host}{tail}")
}

/// The log line of a request: the type, the stream kind and the header names. Never a URL or a header value.
pub fn log_line(id: u64, req: &Request) -> String {
    match req {
        Request::CastUrl { kind, headers, .. } => {
            format!("request {id} cast.url {kind:?} headers {headers:?}")
        }
        other => format!("request {id} {}", other.name()),
    }
}

/// A device row for the extension.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Device {
    pub id: String,
    pub name: String,
    pub protocol: String,
    pub playing: bool,
    /// The address of a device that the user added. A discovered device has none: its address comes from the network
    /// and proves nothing.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub address: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct TextTrack {
    pub id: String,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SessionState {
    pub session: String,
    /// The device ID of the session (`Session1.Device`), as in the `devices` list.
    pub device: String,
    pub state: String,
    pub position: f64,
    pub duration: f64,
    pub live: bool,
    pub dvr_window: f64,
    pub text_tracks: Vec<TextTrack>,
    pub item: String,
    /// The titles after `item` in `Session1.Queue` (REQ-UI-002, "Up next"). The whole queue when `place` is 0.
    pub up_next: Vec<String>,
    /// The place of `item` in the queue, from 1. 0: no queue title is `item`.
    pub place: usize,
    /// A `Session1.Error` of sjuryggd, with its text from `sjurygg_dbus::error_text`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<Refusal>,
}

/// A message from the host.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type")]
pub enum Event {
    #[serde(rename = "result")]
    Result {
        id: Option<u64>,
        ok: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<Refusal>,
        /// The sjuryggd session of a `cast.url` that started, so the extension links it to its tab (§3.1).
        #[serde(skip_serializing_if = "Option::is_none")]
        session: Option<String>,
        /// The queue choice of that `cast.url` (§4.1): `append` when the item waits in the queue behind the item on
        /// the TV, `replace` when it plays now (a new session, or the queue replaced).
        #[serde(skip_serializing_if = "Option::is_none")]
        mode: Option<&'static str>,
    },
    /// The answer to `devices.list` has its `id`. A `DevicesChanged` push has none.
    #[serde(rename = "devices")]
    Devices {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<u64>,
        devices: Vec<Device>,
    },
    #[serde(rename = "session")]
    Session(SessionState),
    /// `Session1.Ended`: the session is gone (REQ-S2T-006).
    #[serde(rename = "session.ended")]
    SessionEnded {
        session: String,
        last_position: f64,
        /// `stopped`, `finished` or `error`.
        reason: &'static str,
        /// Only for `error`: the last `Session1.Error` of the session, or the `Ended` reason.
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<Refusal>,
    },
}

impl Event {
    pub fn answer(id: Option<u64>, r: Result<(), Refusal>) -> Self {
        Event::Result {
            id,
            ok: r.is_ok(),
            error: r.err(),
            session: None,
            mode: None,
        }
    }

    /// The JSON body, with `v`.
    pub fn to_json(&self) -> Vec<u8> {
        #[derive(Serialize)]
        struct Out<'a> {
            v: u8,
            #[serde(flatten)]
            event: &'a Event,
        }
        // ponytail: serialising these plain types cannot fail; an empty body would show the bug at the other end.
        serde_json::to_vec(&Out {
            v: VERSION,
            event: self,
        })
        .unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code(body: &str) -> &'static str {
        match parse(body.as_bytes()).1 {
            Ok(r) => panic!("accepted {body}: {r:?}"),
            Err(e) => e.code,
        }
    }

    fn ok(body: &str) -> Request {
        match parse(body.as_bytes()) {
            (Some(_), Ok(r)) => r,
            other => panic!("refused {body}: {other:?}"),
        }
    }

    const CAST: &str = r#""type":"cast.url","device":"d","kind":"hls","title":"t","page_url":"https://p/","start":1.5,"mode":"ask""#;

    fn cast(url: &str, headers: &str) -> String {
        let url = Value::from(url);
        format!(r#"{{"v":1,"id":7,{CAST},"url":{url},"headers":{headers}}}"#)
    }

    /// UT-HST-003: each bad message gives an error code (REQ-HST-003).
    #[test]
    fn ut_hst_003_bad_messages() {
        let long = format!("https://a/{}", "x".repeat(MAX_URL));
        let big = "A".repeat(MAX_CHUNK.div_ceil(3) * 4 + 4);
        let cases: Vec<(String, &str)> = vec![
            ("".into(), "invalid_message"),
            ("not json".into(), "invalid_message"),
            ("[1,2]".into(), "invalid_message"),
            (r#"{"v":1,"type":"hello"}"#.into(), "invalid_message"),
            (r#"{"v":1,"id":"1","type":"devices.list"}"#.into(), "invalid_message"),
            (r#"{"v":1,"id":-1,"type":"devices.list"}"#.into(), "invalid_message"),
            (r#"{"v":2,"id":1,"type":"devices.list"}"#.into(), "invalid_message"),
            (r#"{"id":1,"type":"devices.list"}"#.into(), "invalid_message"),
            (r#"{"v":1,"id":1}"#.into(), "invalid_message"),
            (r#"{"v":1,"id":1,"type":"rm -rf"}"#.into(), "invalid_message"),
            (r#"{"v":1,"id":1,"type":"devices.list","x":1}"#.into(), "invalid_message"),
            (r#"{"v":1,"id":1,"type":"hello","browser":"f"}"#.into(), "invalid_message"),
            (r#"{"v":1,"id":1,"type":"hello","browser":1,"extension_version":"1"}"#.into(), "invalid_message"),
            (cast("ftp://a/v.mp4", "{}"), "invalid_url"),
            (cast("file:///etc/passwd", "{}"), "invalid_url"),
            (cast("javascript:alert(1)", "{}"), "invalid_url"),
            (cast("https://", "{}"), "invalid_url"),
            (cast("https://a/b c", "{}"), "invalid_url"),
            (cast(&long, "{}"), "invalid_url"),
            (cast("https://a/v.m3u8", r#"{"Authorization":"x"}"#), "invalid_header"),
            (cast("https://a/v.m3u8", r#"{"Cookie":"a","cookie":"b"}"#), "invalid_header"),
            (cast("https://a/v.m3u8", r#"{"Cookie":"a\r\nX-Evil: 1"}"#), "invalid_header"),
            (cast("https://a/v.m3u8", r#"{"cookie":1}"#), "invalid_message"),
            (cast("https://a/v.m3u8", "{}").replace(r#""kind":"hls""#, r#""kind":"rtsp""#), "invalid_message"),
            (cast("https://a/v.m3u8", "{}").replace(r#""start":1.5"#, r#""start":-1"#), "invalid_message"),
            (cast("https://a/v.m3u8", "{}").replace(r#""mode":"ask""#, r#""mode":"Ask""#), "invalid_message"),
            (r#"{"v":1,"id":1,"type":"cast.youtube","device":"d","video_id":"../../etc/x","start":null,"title":"t","mode":"ask"}"#.into(), "invalid_message"),
            (format!(r#"{{"v":1,"id":1,"type":"capture.chunk","session":"1","data":"{big}"}}"#), "invalid_message"),
            (r#"{"v":1,"id":1,"type":"session.control","session":"1","action":"eject"}"#.into(), "invalid_message"),
            (r#"{"v":1,"id":1,"type":"session.control","session":"1","action":"volume","value":2}"#.into(), "invalid_message"),
            (r#"{"v":1,"id":1,"type":"session.control","session":"1","action":"seek","value":"10"}"#.into(), "invalid_message"),
            (r#"{"v":1,"id":1,"type":"session.control","session":"1","action":"pause","value":1}"#.into(), "invalid_message"),
            (r#"{"v":1,"id":1,"type":"session.control","action":"stop"}"#.into(), "invalid_message"),
            // The URL parser cases.
            (cast("https://user:pw@a/v.mp4", "{}"), "invalid_url"),
            (cast("https://@/v.mp4", "{}"), "invalid_url"),
            (cast("https://[::1/v.mp4", "{}"), "invalid_url"),
            (cast("https://a:99999999/v.mp4", "{}"), "invalid_url"),
            (cast("https://\u{430}pple.com\\@evil.example/\u{202e}4pm.v", "{}"), "invalid_url"),
            (cast("https://a/\u{202e}4pm.v", "{}"), "invalid_url"),
            // The length caps and control characters.
            (cast("https://a/v.mp4", "{}").replace(r#""title":"t""#, &format!(r#""title":"{}""#, "t".repeat(201))), "invalid_message"),
            (cast("https://a/v.mp4", "{}").replace(r#""title":"t""#, r#""title":"a\u0007b""#), "invalid_message"),
            (cast("https://a/v.mp4", "{}").replace(r#""device":"d""#, &format!(r#""device":"{}""#, "d".repeat(257))), "invalid_message"),
            (cast("https://a/v.mp4", "{}").replace(r#""page_url":"https://p/""#, r#""page_url":"https://p/\n""#), "invalid_message"),
            (cast("https://a/v.mp4", &format!(r#"{{"cookie":"{}"}}"#, "c".repeat(MAX_HEADER_VALUE + 1))), "invalid_header"),
            (cast("https://a/v.mp4", r#"{"cookie":"a\tb"}"#), "invalid_header"),
            (r#"{"v":1,"id":1,"type":"session.control","session":"1","action":"text_track","value":"a\u001bb"}"#.into(), "invalid_message"),
            (format!(r#"{{"v":1,"id":1,"type":"hello","browser":"{}","extension_version":"1"}}"#, "b".repeat(257)), "invalid_message"),
            // L3: the same key twice, in the headers and at the top.
            (cast("https://a/v.mp4", r#"{"cookie":"a","cookie":"b"}"#), "invalid_message"),
            (r#"{"v":1,"id":1,"type":"devices.list","type":"hello"}"#.into(), "invalid_message"),
            // queue.remember stores only a choice; a mode name in another case is refused.
            (r#"{"v":1,"id":1,"type":"queue.remember","mode":"ask"}"#.into(), "invalid_message"),
            (r#"{"v":1,"id":1,"type":"queue.remember","mode":"dialog"}"#.into(), "invalid_message"),
            (r#"{"v":1,"id":1,"type":"queue.remember"}"#.into(), "invalid_message"),
            (cast("https://a/v.mp4", "{}").replace(r#""mode":"ask""#, r#""mode":"Dialog""#), "invalid_message"),
            // dialog only for cast.url and cast.youtube; no control character (also NUL) in a short string.
            (r#"{"v":1,"id":1,"type":"capture.start","device":"d","mime":"video/webm","title":"t","mode":"dialog"}"#.into(), "invalid_message"),
            (cast("https://a/v.mp4", "{}").replace(r#""device":"d""#, r#""device":"d\u0000x""#), "invalid_message"),
            (r#"{"v":1,"id":1,"type":"hello","browser":"b\nx","extension_version":"1"}"#.into(), "invalid_message"),
            (r#"{"v":1,"id":1,"type":"session.control","session":"1\u001b","action":"pause"}"#.into(), "invalid_message"),
        ];
        assert!(cases.len() >= 20);
        for (body, want) in &cases {
            assert_eq!(code(body), *want, "{body:.200}");
        }
    }

    /// L1, L2: a detail never quotes the input, and is at most 200 bytes.
    #[test]
    fn details_are_fixed_and_short() {
        let body = cast("https://a/v.mp4", "{}").replace(r#""start":1.5"#, r#""start":"SECRET""#);
        let (_, r) = parse(body.as_bytes());
        assert!(
            r.as_ref().is_err_and(|e| !e.detail.contains("SECRET")),
            "{r:?}"
        );
        let e = Refusal::new("x", "\u{e9}".repeat(300));
        assert_eq!(e.detail.len(), MAX_DETAIL);
        let e = Refusal::new("x", format!("a{}", "\u{e9}".repeat(300)));
        assert!(e.detail.len() <= MAX_DETAIL && e.detail.len() > MAX_DETAIL - 2);
    }

    #[test]
    fn urls_in_the_form_of_the_browser() {
        for url in [
            "https://cdn.example/v.m3u8?x=1&y=a|b#t",
            "https://a",
            "http://a?x=@:y",
            "https://xn--pple-43d.com:8443/a@b:c/v%20w.mp4",
            "http://192.0.2.1:80/v",
            "https://4.cdn-1.example.:8443/v",
            "https://0x7z.example/v",
            "http://[::1]:8080/v",
            "http://[2001:db8::1]/v",
        ] {
            assert_eq!(check_url(url), Ok(()), "{url}");
        }
        for url in [
            "HTTPS://cdn.example/v",
            "https://CDN.example/v",
            "http://2130706433/v",
            "http://0x7f.1/v",
            "http://127.1/v",
            "http://1.2.3.4./v",
            "http://a.0x/v",
            "http://./v",
            "https:/a/v",
            "https:///v",
            "https://?v",
            "https://:80/v",
            "https://a:/v",
            "https://a:+80/v",
            "https://a:65536/v",
            "https://a:b/v",
            "https://a:1:2/v",
            "https://u@a/v",
            "https://a%2fb/v",
            "https://a[::1]/v",
            "http://::1/v",
            "http://[::1]x/v",
            "http://[::1]:/v",
            "http://[]/v",
            "http://[fe80::1%25eth0]/v",
            "https://\u{430}pple.com/v",
            "https://a/\u{e4}",
            "https://a/\\b",
            "https://a/b\tc",
        ] {
            let code = check_url(url).err().map(|e| e.code);
            assert_eq!(code, Some("invalid_url"), "{url}");
        }
    }

    #[test]
    fn the_id_comes_back_when_the_rest_is_bad() {
        let (id, r) = parse(br#"{"v":1,"id":42,"type":"nope"}"#);
        assert_eq!(id, Some(42));
        assert!(r.is_err());
    }

    #[test]
    fn good_messages() {
        assert_eq!(
            ok(r#"{"v":1,"id":1,"type":"devices.list"}"#),
            Request::DevicesList {}
        );
        assert!(matches!(
            ok(r#"{"v":1,"id":1,"type":"hello","browser":"firefox","extension_version":"0.1.0"}"#),
            Request::Hello { .. }
        ));
        let r = ok(&cast(
            "https://cdn.example/v.m3u8?token=1",
            r#"{"Cookie":"a=1","REFERER":"https://p/","Origin":"https://p","User-Agent":"UA"}"#,
        ));
        let Request::CastUrl { headers, .. } = r else {
            panic!("{r:?}")
        };
        assert_eq!(
            headers.0.keys().collect::<Vec<_>>(),
            ["cookie", "origin", "referer", "user-agent"]
        );
        assert_eq!(
            control(Action::Seek, &Value::from(12.5)),
            Ok(Control::Seek(12.5))
        );
        assert_eq!(
            control(Action::TextTrack, &Value::from("")),
            Ok(Control::TextTrack(String::new()))
        );
        assert_eq!(control(Action::Stop, &Value::Null), Ok(Control::Stop));
        assert!(matches!(
            ok(
                r#"{"v":1,"id":1,"type":"session.control","session":"3","action":"volume","value":0.5}"#
            ),
            Request::SessionControl { .. }
        ));
        assert!(matches!(
            ok(&cast("https://a/v.mp4", "{}").replace(r#""mode":"ask""#, r#""mode":"dialog""#)),
            Request::CastUrl {
                mode: Mode::Dialog,
                ..
            }
        ));
        assert_eq!(Mode::Dialog.dbus(), "ask");
        assert_eq!(
            ok(r#"{"v":1,"id":1,"type":"queue.remember","mode":"replace"}"#),
            Request::QueueRemember {
                mode: Mode::Replace
            }
        );
        assert!(matches!(
            ok(
                r#"{"v":1,"id":1,"type":"cast.youtube","device":"d","video_id":"dQw4w9WgXcQ","start":null,"title":"t","mode":"replace"}"#
            ),
            Request::CastYoutube { start: None, .. }
        ));
    }

    /// REQ-PRV-021, ARCHITECTURE.md §8.2: no header value, no cookie, no query in a log line or a `Debug` form.
    #[test]
    fn logs_have_no_secrets() {
        let r = ok(&cast(
            "https://cdn.example/v.m3u8?token=SECRET1#SECRET2",
            r#"{"Cookie":"sid=SECRET3","Referer":"https://p/?q=SECRET4"}"#,
        ));
        for line in [log_line(7, &r), format!("{r:?}")] {
            assert!(!line.contains("SECRET"), "{line}");
            assert!(!line.contains("v.m3u8"), "{line}");
            assert!(line.contains("cookie"), "{line}");
        }
        // L3: the log line has no host of the stream or the page.
        let line = log_line(7, &r);
        assert!(
            !line.contains("cdn.example") && !line.contains("://"),
            "{line}"
        );
        assert!(line.contains("Hls"), "{line}");
        assert_eq!(redact_url("https://a"), "https://a");
        assert_eq!(redact_url("https://a:8443/b"), "https://a:8443/…");
        assert_eq!(redact_url("https://a#x"), "https://a/…");
        assert_eq!(redact_url("https://a/@b?c"), "https://a/…");
        assert_eq!(redact_url("https://u:p@a/b"), "https://…@a/…");
        assert_eq!(redact_url("no-scheme/token"), "…");
    }

    #[test]
    fn events_have_v_and_type() -> Result<(), serde_json::Error> {
        let e = Event::answer(Some(3), Err(Refusal::new("unsupported", "x")));
        let v: Value = serde_json::from_slice(&e.to_json())?;
        assert_eq!(
            v,
            serde_json::json!({"v":1,"type":"result","id":3,"ok":false,"error":{"code":"unsupported","detail":"x"}})
        );
        let v: Value = serde_json::from_slice(
            &Event::Devices {
                id: None,
                devices: vec![],
            }
            .to_json(),
        )?;
        assert_eq!(v, serde_json::json!({"v":1,"type":"devices","devices":[]}));
        Ok(())
    }
}
