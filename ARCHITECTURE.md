# sjurygg2go — Architecture

This document states the parts of sjurygg2go, how they connect, and the rules that keep them apart. It implements
[REQUIREMENTS.md](REQUIREMENTS.md). A requirement identifier in this text (`REQ-…`) names the requirement that a part
satisfies.

| | |
|---|---|
| **Diagrams** | Mermaid. GitHub shows them. A pandoc export shows them as code blocks. |

## Contents

<!-- TOC -->
- [1. Context](#1-context)
- [2. Repository and build units](#2-repository-and-build-units)
- [3. Extension](#3-extension)
  - [3.1 Parts](#31-parts)
  - [3.2 Detection](#32-detection)
  - [3.3 Context menu](#33-context-menu)
  - [3.4 Tab video control](#34-tab-video-control)
  - [3.5 Capture](#35-capture)
- [4. Native host](#4-native-host)
  - [4.1 Message protocol](#41-message-protocol)
  - [4.2 Install](#42-install)
  - [4.3 Concurrency](#43-concurrency)
- [5. sjuryggd interface](#5-sjuryggd-interface)
  - [5.1 New methods on `…Sjurygg.Daemon1`](#51-new-methods-on-sjuryggdaemon1)
  - [5.2 `Session1` additions](#52-session1-additions)
  - [5.3 How sjuryggd handles a URL](#53-how-sjuryggd-handles-a-url)
- [6. Cast flow](#6-cast-flow)
- [7. Trust boundaries](#7-trust-boundaries)
- [8. Cross-cutting rules](#8-cross-cutting-rules)
  - [8.1 Errors](#81-errors)
  - [8.2 Logging](#82-logging)
  - [8.3 Settings](#83-settings)
- [9. Test architecture](#9-test-architecture)
- [10. Design decisions](#10-design-decisions)
<!-- /TOC -->

## 1. Context

```mermaid
flowchart LR
  subgraph Browser["Vivaldi, Chrome or Firefox"]
    CS["Content script<br/>(each page and frame)"]
    BG["Background<br/>(service worker or event page)"]
    PU["Popup, first-run page,<br/>settings page"]
  end
  H["sjurygg2go-host<br/>(native host, Rust)"]
  D["sjuryggd<br/>(sjurygg daemon)"]
  W["Web servers<br/>(the site, its CDN)"]
  R["Receiver<br/>Google Cast or FCast"]
  CS <-- "runtime port" --> BG
  PU <-- "runtime port" --> BG
  BG <-- "native messaging<br/>(stdin/stdout JSON)" --> H
  H <-- "D-Bus session bus" --> D
  D -- "Cast / FCast control" --> R
  D -- "proxy: fetches the video<br/>(address check, headers)" --> W
  R -- "token URL: fetches from sjuryggd" --> D
  R -- "YouTube app only" --> W
```

| Rule | Requirement |
|---|---|
| Only `sjuryggd` talks to receivers. The extension and the host never do. | REQ-ARC-001 |
| Only the host talks to `sjuryggd`. The extension talks only to the host. | REQ-HST-001 |
| The host keeps no state on disk. It ends when the browser closes the port. | REQ-PRV-021 |
| The extension sends no data to any server. | REQ-PRV-030 |

## 2. Repository and build units

```
sjurygg2go/
  package.json              esbuild, typescript, addons-linter (dev only)
  tsconfig.json
  extension/
    src/
      background/           one entry for both browsers
      content/              detection, tab video control, capture
      popup/  pages/        popup, first-run page, settings page (plain DOM, no framework)
      shared/               message types, source choice, header filter, YouTube ID (pure, unit-tested)
      platform.ts           the only module that knows the browser (REQ-ARC-002)
    static/                 HTML, CSS, icons, _locales/{en,de,zh_TW}
    manifest.base.json      the common manifest
    build.mjs               esbuild, then writes dist/chromium and dist/firefox with their manifests
    test/                   node --test unit tests
  host/                     Cargo package sjurygg2go-host
    src/main.rs             native-messaging framing and dispatch
    src/proto.rs            message types (serde), limits, checks
    src/sjurygg.rs          the only Linux part: D-Bus client through sjurygg-dbus
    src/install.rs          install / uninstall of the native-messaging manifests
  tests/                    integration harness: Xvfb browsers, test pages, test server, fake host
  docs/design/              mockups
```

| Unit | Responsibility | Main dependencies |
|---|---|---|
| `extension` | Detection, popup, context menu, tab video control, capture | `esbuild`, `typescript`, `@types/firefox-webext-browser` or `chrome-types` (dev only). No runtime dependency. |
| `sjurygg2go-host` | Native messaging, checks, D-Bus calls, session events | `serde`, `serde_json`, `tokio`, `sjurygg-dbus` (git dependency, pinned to a release tag) |

Rules:

1. The extension has no runtime npm dependency. The build output contains only our code.
2. `shared/` has no browser API call, so `node --test` runs it.
3. The code uses an API that is the same in both browsers (for example `chrome.i18n`) directly. Only a difference
   between the browsers goes through `platform.ts` (`extraHeaders`, menu events, the browser name for
   `install --browser`). `build.mjs` writes the manifest differences (background type, browser ID, key). The Chromium
   build serves Vivaldi and Chrome (REQ-ARC-010). `platform.ts` tells Vivaldi from Chrome by the field
   `vivExtData` that Vivaldi adds to each window (`chrome.windows.getCurrent`). The brands of
   `navigator.userAgentData` do not tell: Vivaldi 8.2 also gives `Google Chrome` (probe).
4. Only `host/src/sjurygg.rs` uses D-Bus (REQ-ARC-003). A Windows build replaces this file.
5. The host depends on `sjurygg-dbus` only. It never depends on `sjuryggd`, `castv2` or the FCast SDK (sjurygg
   ARCHITECTURE.md §2.1, rule 2).

## 3. Extension

### 3.1 Parts

| Part | Does |
|---|---|
| Content script | Lists the `<video>` elements of its frame (REQ-DET-001), with size, duration, position, `paused`, `currentSrc`, and DRM (`mediaKeys`, REQ-DET-004). Pauses, seeks and plays the tab video on order (REQ-CST-002, REQ-CST-020). Runs the capture (REQ-SRC-040). Reads the HLS and DASH playlist URLs in `performance.getEntriesByType('resource')` of its frame (REQ-DET-002). These URLs have `.m3u8` or `.mpd` at the end of the path or the query (the rule of `classify`). A `PerformanceObserver` finds the new ones. It sends at most 10 per frame in the frame report, each with the start time of its request. Reads the host names of other sites (REQ-PRV-003). In each frame, these are the hosts of the `<video>` and `<source>` `src`. The host of a playlist is not one of them. Then, in the top frame only, the hosts of the `<iframe>` `src`, when the frame is visible and has the size of a video (REQ-DET-001). Thus ad frames do not show, and they cannot push the video hosts out. It sends at most 10 host names per frame with the frame report. Never reads page data other than these, the video elements and the page URL. |
| Background | Holds the per-tab state: videos, stream URLs (REQ-DET-002) and the cast of the tab. Watches `webRequest`. Owns the context menu. Holds the one native-messaging port. Picks the source (REQ-DET-006). Gives the cast its title (rule below). |
| Popup | Shows the background state for the active tab and sends user actions. Holds no state of its own. Lists the other hosts of the frame reports that have no grant, and asks the browser for them on "Allow these sites too" (REQ-PRV-003). It shows only the session that a cast of the tab started (mockup 2A). Then the lists fold under "Cast another video from this page". On `ask_user` it shows the busy-TV sheet (REQ-UI-020, mockup 4A) and casts again with `append` or `replace`. |
| First-run and settings pages | Site-access mode, private windows, the stop setting, connection checks (REQ-UI-030, REQ-UI-040). Settings live in `storage.local`. |

The title of a video is its `title` or `aria-label`, then the title of the document of its frame, then the host name.
For a video in a subframe with no `title` and no `aria-label`, the title of the tab can come first. This needs a frame
and a top page of the same site (`geo.dailymotion.com` in `www.dailymotion.com`). The document of a player frame often
has the name of the player as its title. An embed from another site keeps the title of its frame, because the tab then
has the title of an article. The same site means that the last two labels of the host names are equal, or the full IP
address. Thus two sites under a suffix such as `co.uk` count as one. This rule selects only a text to show. The popup
and the background read the title of the tab at the time of use (`withTitle` in `detect.ts`), because it can change
after the frame report. The browser gives it only with a grant for the top site or after a click on the extension
(`activeTab`). Without it, the frame title stays. For a page with no title,
the browser gives the URL of the page as the title of the tab. The URL can hold a token, so a title that looks like a
URL does not count (`isUrlTitle`).

The background of Vivaldi is a service worker and can stop when idle. The per-tab state is kept in
`storage.session`, so a restart of the worker loses nothing. An open native-messaging port keeps the worker alive
while a cast runs. This is **Documented** for Chrome 116 and later.

The host state is in `storage.session` under the key `host`. It has the connection state, the error text, the
devices, the last known names of the newest 256 devices, and the sjurygg sessions. The popup and the pages read it.
`storage.onChanged` tells them each change. They send two runtime messages to the background:

- `refresh` sends a new `devices.list`. The answer is the new host state.
- `control` sends `session.control` for one session. The answer is the error code, or an empty code.
- `cast` has the host that the popup showed for the source (`sourceKey`). When the page changed the source to another host, the
  background casts nothing and answers `source_changed`. Else it sends `cast.url` or `cast.youtube` with the mode `ask`, `append` or `replace`, and with `remember` true it then sends
  `queue.remember`. The answer is the error code, or an empty code and the session.

Session-to-tab link: the answer to a `cast.url` or `cast.youtube` that started has the session number. The background keeps the link in
`storage.session` under `casts`: session number → tab, frame, video ID, page URL, `live`, `follow` and `paused`.
`follow` is false when the result `mode` is `append` ([§4.1](#41-message-protocol)): the item plays later, so the tab
video goes on. An `append` keeps the link of that session, so the end of the item on the TV still resumes its tab
video. A new cast of a tab removes the links of that tab to other sessions. The first `playing` state of a linked
session pauses the tab video ([§3.4](#34-tab-video-control)). `session.ended` removes the link and resumes the tab
video, only when the background paused it and the tab still shows the same page. A `session.ended` with the reason
`error` of a session that was never `playing` is a failed cast. The background shows its `error` as for a failed menu
cast: the badge "!", the button title and the red line in the popup. It does not touch the tab video. A closed tab, `unknown_session` on a
control, and `no_daemon` (also the push when sjuryggd stops) remove links. A new sjuryggd numbers its sessions again from the start.

Each answer to `devices.list` clears the sessions. The `session` pushes after the answer fill them again. A control
with the answer `unknown_session` removes that session.

### 3.2 Detection

```mermaid
flowchart TB
  A["Video element in the page"] --> Y{"YouTube page or embed?"}
  Y -- yes --> YT["Source: YouTube ID"]
  Y -- no --> DRM{"mediaKeys set?"}
  DRM -- yes --> X["DRM: cannot cast"]
  DRM -- no --> S{"Stream URL matched?<br/>(webRequest or resource list)"}
  S -- yes --> ST["Source: HLS or DASH URL"]
  S -- no --> F{"currentSrc is http(s)?"}
  F -- yes --> DF["Source: direct file URL"]
  F -- no --> C{"Capture allowed<br/>and not cross-origin?"}
  C -- yes --> CP["Source: capture"]
  C -- no --> N["Cannot cast"]
```

- `webRequest.onBeforeSendHeaders` with the types `media`, `xmlhttprequest` and `other`. A URL is a stream when its
  path or its query ends in `.m3u8` or `.mpd`, or when `onHeadersReceived` shows `application/vnd.apple.mpegurl`,
  `application/x-mpegurl` or `application/dash+xml`. On Vivaldi the listener has `extraHeaders`. On Firefox it does
  not, because Firefox refuses it (PF-2). `platform.ts` tests for it.
- The query counts because a real player loads its playlist as `/cdns/<id>?t.m3u8&v.m3u8` with the type
  `image/jpeg`. Its segments have no ending and the same type, so they are not streams.
- Host patterns never contain a port, because Firefox does not match them (PF-2).
- Match rule (REQ-DET-003): a stream of the document of the video. Of these, the last one
  that loaded before the video started. The content script sets the start time at the first `playing` event, or
  before it when it sees the video not paused (`play()`). An MSE player can request its playlist after `play()`, so a
  stream that starts at most 2 s after the start time counts too (`AFTER_PLAY`). A player can play the next video
  in the same element. Thus, at each `loadstart` event of the element, the content script clears the start time.
  This event occurs for each new source, also for a new `blob:` URL of an MSE player.
- The document of a stream (`sameDoc`): the frame ID, and the `documentId` that the browser gives for the request and
  for the sender of the frame report. The frame ID stays the same when a frame goes to another page. The old page
  can send requests until the next page is there. Firefox 142 to 152 give no `documentId`
  (**Documented** by MDN, not run). There, the origin of the request (`documentUrl`) must be the origin of the frame,
  and two pages of the same origin count as one document. A document with no origin of its own (sandbox, `srcdoc`)
  passes there. The list has one entry for each URL and frame.
- A master playlist beats its media playlists. The extension does not read a playlist. Thus, a master is an earlier
  playlist of the same kind and origin that loaded at most 5 s before. The folder is not used: a master
  can give its media playlists in a different folder of the host (Vimeo: `../../../<id>/avf/<id>/`). A playlist
  with `audio` in its path or query has only sound. It is never the stream, or a master, when the frame has a
  different playlist.
- An `http` video of an `https` page: `currentSrc` keeps `http`, but the browser requests `https`, except for an IP
  address or `localhost`. The cast uses the `https` URL (`requestedUrl`). A request that `webRequest` saw decides first. Known limit: on
  an `http` page, the browser can also change the request to `https` (HSTS, or `upgrade-insecure-requests`). Without a
  grant for the video host, the extension cannot see this, and sjuryggd uses the `http` URL.
- Resource list (REQ-DET-002): a frame of an allowed site can load its playlist by XHR from a site with no grant.
  The host can change on each load. Then `webRequest` sees nothing. The content script of the frame sends
  the playlist URLs of its resource list. The background takes them only when the site of the frame has a grant
  (`activeTab` alone is not one, REQ-PRV-002). It adds each one as a stream of the sender frame (`hls` or `dash`,
  `list` true). The stream has the request time of the resource entry, so the match rule above applies. The headers
  of such a stream are only `Referer` (the frame origin and `/`, as the browser sends it by default) and `Origin`
  (the frame origin). They never have the path or the query of the frame, or a cookie (REQ-PRV-020). The background
  drops a playlist with a request time before the last new page of the tab: the old page can report late. It does
  this only for a port that a frame opened before that new page. The time of a new page is the `timeStamp` of its
  `main_frame` request, or the time when the background receives `tabs.onUpdated` (a site with no grant). The
  background receives these events in order, but later than they occur, so a port of the new page keeps all its
  playlists. A stream that `webRequest` also saw keeps the `webRequest` entry, because it has the headers of the real
  request.
- The background keeps the newest 20 stream URLs of the top frame, and 20 of all other frames together. When the
  other frames have more, each site (the last two labels of the host name) has an equal share (`fairShare`). The
  videos have the same rule: 50 of the top frame, and 50 of all other frames. The state has at most 50 frames, and
  the top frame always has its place.

### 3.3 Context menu

One item "Cast video to" with `contexts: ["video"]` and one child per device. The children are built from the
cached device list and rebuilt on each `DevicesChanged` event from the host (REQ-UI-010). Chromium has no event
when the menu opens, so the list can be a few seconds old. Firefox has `menus.onShown`. `platform.ts` uses it to
refresh. The click gives `srcUrl` and the frame. The background asks the content script of that frame for the video
with that `currentSrc`.

### 3.4 Tab video control

| Event | Content script action | Requirement |
|---|---|---|
| Cast plays on the TV (first `playing` state) | `video.pause()` (not for capture) | REQ-CST-002 |
| Capture starts | `video.muted = true`. The sound on the PC is open point 1 of REQUIREMENTS.md. | REQ-SRC-040 |
| Session ends, the tab is open | `video.currentTime = last TV position`, then `play()` or stay paused (setting) | REQ-CST-020, REQ-CST-021 |
| End of the video on the TV | Seek to the end, stay paused | REQ-CST-021 |
| Live stream ends | No seek. `play()` or stay paused | REQ-CST-020 |

A page can change the video element during the cast (a new element, a new `src`). Then the content script does no
seek. It logs the change and does nothing.

In a frame with no user activation (a player frame of another site), the browser can refuse `play()` with sound
(`NotAllowedError`). Then the content script plays the video muted and answers `muted` to the `tabVideo` order. The
background sets `muted` in the tab state, and the popup tells the user to unmute the video in the player of the
page. The next cast of the tab removes `muted`.

The background sends these orders to the frame of the cast (`tabVideo` with the video ID). The `session.ended`
reason `error` acts as a stop. For an `append` cast (the item waits in the queue), the background does not pause and does not resume the tab video. A menu cast
with the dialog pauses the tab video also for "Add to the queue", because the extension does not know the choice.

### 3.5 Capture

1. The content script calls `video.captureStream()` (both browsers, PF-3).
2. `MediaRecorder` with `video/mp4;codecs=avc1,opus` when `isTypeSupported` says yes (Vivaldi), else
   `video/webm;codecs=vp8,opus` (Firefox). Time slice 500 ms.
3. Each chunk goes through the runtime port to the background, then base64 in a native message to the host
   (`capture.chunk`).
4. The host writes the bytes to a pipe. It gave the read end of the pipe to `sjuryggd` at the start (`CastStream`,
   [sjuryggd interface](#5-sjuryggd-interface)).
5. `sjuryggd` transcodes the pipe input to live HLS for the receiver.

A `SecurityError` from `captureStream` or from `MediaRecorder.start` ends the capture with REQ-SRC-041. The capture
ends when the tab closes, the page navigates, or the user stops it.

## 4. Native host

### 4.1 Message protocol

Native messaging: each message is a 32-bit length in native byte order, then UTF-8 JSON. The host reads stdin and
writes stdout. It logs to stderr, which the browser sends to its own log. Logs never contain header values or
cookies (REQ-PRV-021).

Every message has `v` (protocol version, 1), `id` (number, set by the extension for requests) and `type`.

| Direction | `type` | Fields |
|---|---|---|
| ext → host | `hello` | `browser`, `extension_version` |
| ext → host | `devices.list` | none |
| ext → host | `cast.url` | `device`, `url`, `kind` (`file`, `hls`, `dash`), `title`, `page_url`, `start` (seconds or null for live), `headers` (object, only the 4 names of REQ-PRV-020), `mode` (`ask`, `append`, `replace`, `dialog`). `dialog` is for the context menu: on `AskUser` the host runs the sjurygg dialog ([§5.1](#51-new-methods-on-sjuryggdaemon1)). |
| ext → host | `queue.remember` | `mode` (`append` or `replace`): "Remember my choice" of the popup sheet. The host calls `SetSetting("already_playing", mode)` (REQ-UI-020, REQ-S2T-007). |
| ext → host | `cast.youtube` | `device`, `video_id` (11 characters of `A-Z a-z 0-9 _ -`), `start`, `title`, `mode` (as in `cast.url`, also `dialog`) |
| ext → host | `capture.start` | `device`, `mime`, `title`, `mode` (not `dialog`) |
| ext → host | `capture.chunk` | `session`, `data` (base64, at most 1 MiB decoded) |
| ext → host | `capture.end` | `session` |
| ext → host | `session.control` | `session`, `action` (`pause`, `resume`, `stop`, `seek`, `volume`, `text_track`), `value` |
| host → ext | `result` | `id`, `ok`, `error` (`code`, `detail`), `session` and `mode` (only for a `cast.url` or `cast.youtube` that started: the session number, and `append` or `replace`) |
| host → ext | `devices` | `id` (only in the answer to `devices.list`), list of `id`, `name`, `protocol`, `playing`, `address` (optional: only for a device that the user added in sjurygg). These devices come first. |
| host → ext | `session` | `session`, `device`, `state`, `position`, `duration`, `live`, `dvr_window`, `text_tracks`, `item`, `up_next`, `place`, `error` (optional: `code`, `detail`) |
| host → ext | `session.ended` | `session`, `last_position`, `reason` (`stopped`, `finished`, `error`), `error` (only for `error`: `code`, `detail`) |

Answers:

- The host answers each request one time, with its `id`. The answer to `devices.list` is a `devices` message. The answer to
  each other request is a `result` message.
- A `devices` message without `id` is a push. The host sends it on `DevicesChanged` and when `sjuryggd` starts.
- When `sjuryggd` stops (`NameOwnerChanged` with no new owner), the host sends one `result` push: `id` null, error
  `no_daemon`. The extension then removes all sessions and all session-to-tab links. A new `sjuryggd` starts its
  session numbers again from the start, so an old link must not follow a new session with the same number.
- `mode` of a `cast.url` result is what `sjuryggd` did. `append`: the item is in the queue after the item that plays
  on the TV. `replace`: the item plays now, in a new session or in place of the queue. `CastUrl` does not give this.
  Thus the host reads the `playing` field of the device in `ListDevices` before the call. A free device gives
  `replace`. On a busy device, the mode is the dialog word, or the `mode` of the request, or for `ask` the setting
  `already_playing` (`GetSettings`) after the call. The extension pauses the tab video only for `replace`
  (REQ-CST-002). A session that starts or stops between the read and the call can give the wrong word (accepted).
- After the answer to `devices.list`, the host sends one `session` push for each sjuryggd session that exists
  (`GetManagedObjects` on the `Daemon1` path), at most 64. Thus a new popup or a restarted background knows the
  sessions that started before it. The host sends each push when it reads that session. Thus an older snapshot
  cannot follow a newer push. The whole step has the 20 s limit.
- The host cuts each string from sjuryggd to 1 KiB. This applies to the device ID, name and address, the protocol, the state,
  the item, the track ID and label, and the error text. The host sends at most 64 text tracks for each session.
- `up_next` of a `session` message is the list of the titles after `item` in `Session1.Queue`, at most 64. `place`
  is the place of `item` in the queue, from 1. `Session1` has no index of the current item, so the host takes the
  first queue title that is the same as `item`, as sjurygg does. When no title is the same, `place` is 0 and
  `up_next` is the full queue. The popup shows `up_next` under "Up next" (mockup 2A). The list has no controls:
  `Session1` has no command for one queue item.
- `device` of a `session` message is the device ID of the session (`Session1.Device`), as in the `devices` list.
- `session` is the decimal number `n` of the sjuryggd session, with no sign and no leading zero. Each other value
  gives `unknown_session`.
- The `error` of a `session` message is a `Session1.Error` of `sjuryggd`. Its `detail` is the user text of
  `sjurygg_dbus::error_text`. It never contains the title of an item, because the page chooses the title (C1). The host
  puts "an item" in place of the title when it receives the signal, so the `error` of `session.ended` has no title too.
  In `ItemFailed`, `ItemStopped`, `ConnectFailed` and `DeviceLost`, the receiver can write the reason. The host shows it only when it has at most
  120 characters and no address or link in it (`plain_reason`), else "no reason given".

Limits and checks (REQ-HST-003):

| Item | Limit or check | Error code |
|---|---|---|
| Message to the host | At most 2 MiB | `invalid_message` |
| Message to the browser | At most 1 MiB (the browser limit, **Documented**) | none (the host does not send it) |
| JSON | Unknown `type`, unknown field, missing field, wrong JSON type, a key two times in one object | `invalid_message` |
| `url` | The form that the browser gives: `http` or `https`, a host, a valid port, no user name or password, at most 8 KiB. Only printable ASCII, and no `\`. The host refuses each other form and does not change the URL. sjuryggd parses the URL and checks it again. | `invalid_url` |
| `headers` | Only the 4 names of REQ-PRV-020, without case, each one time. A value is at most 16 KiB and has no control character. | `invalid_header` |
| `page_url` | At most 8 KiB, no control character. The scheme is not checked: a `file://` page can show an `http` video. | `invalid_message` |
| `title` | At most 200 characters, no control character | `invalid_message` |
| `device`, `mime`, `browser`, `extension_version`, `session`, `text_track` | At most 256 bytes, no control character (also no NUL) | `invalid_message` |
| `start`, `value` | `start` is 0 or more. `seek` is 0 or more, `volume` is 0 to 1. `pause`, `resume` and `stop` take no value. | `invalid_message` |
| `capture.chunk` `data` | At most 1 MiB decoded | `invalid_message` |
| `error.detail` | At most 200 bytes. For a refused message, a fixed text that never contains a part of the message. | |

After an error the host goes on. Error codes of the host:

| Code | Cause |
|---|---|
| `invalid_message`, `invalid_url`, `invalid_header` | The checks above |
| `unsupported` | `capture.*`: `sjuryggd` does not have the method yet ([§5.1](#51-new-methods-on-sjuryggdaemon1)). `cast.youtube`: the sjuryggd error `Unsupported`: the device cannot play a YouTube video (an FCast device, or no YouTube app). The detail is the reason of `sjuryggd`. |
| `youtube_unavailable` | `cast.youtube`: the sjuryggd error `YouTubeUnavailable`. The YouTube interface refused the cast or did not answer in time. The detail is a fixed text of `sjuryggd`. |
| `cancelled` | `cast.url` or `cast.youtube` with `dialog`: the user cancelled the sjurygg dialog, or it ended with another word, exit code or output, or after 300 s. The extension shows no error. |
| `no_session_bus` | The host cannot connect to the D-Bus session bus |
| `no_daemon` | `sjuryggd` does not run |
| `unavailable` | `sjuryggd` did not answer in 20 s (`CastYouTube`: 30 s), or the sjuryggd error `Unavailable` |
| `unknown_session` | No such session (a `Session1` call) |
| `old_daemon` | A `Daemon1` call fails with `UnknownMethod`, `UnknownInterface` or `UnknownObject`. The `sjuryggd` that runs is older than the host, for example without `CastUrl`. The popup gives the command that stops it. D-Bus then starts the new `sjuryggd` on the next call. |
| `unknown_device`, `ask_user`, `invalid_argument`, `url_refused` | The sjuryggd errors `UnknownDevice`, `AskUser`, `InvalidArgument`, `UrlRefused`. `cast.url` with `kind` `dash` gives `url_refused` until sjurygg REQ-WEB-080. |
| `sjurygg_error` | Another sjuryggd error |
| `connect_failed`, `device_lost`, `item_failed`, `item_stopped`, `ffmpeg_missing` | Only in `session.error`: the `Session1.Error` codes `ConnectFailed`, `DeviceLost`, `ItemFailed`, `ItemStopped`, `FfmpegMissing`. `ItemStopped` (sjurygg 4da68de): the TV stopped an item that played. The session goes on with the next item. |

### 4.2 Install

`sjurygg2go-host install --browser vivaldi|chrome|firefox` writes one manifest:

| Browser | Path | Allow key |
|---|---|---|
| Vivaldi | `<config>/vivaldi/NativeMessagingHosts/io.github.wireless_cable.sjurygg2go.json` | `allowed_origins: ["chrome-extension://<id>/"]` |
| Chrome | `<config>/google-chrome/NativeMessagingHosts/io.github.wireless_cable.sjurygg2go.json` | `allowed_origins: ["chrome-extension://<id>/"]`, the same ID |
| Firefox | `~/.mozilla/native-messaging-hosts/io.github.wireless_cable.sjurygg2go.json` | `allowed_extensions: ["sjurygg2go@wireless-cable.github.io"]` |

`<config>` is `$XDG_CONFIG_HOME` when it is an absolute path, else `~/.config`. The command ignores an empty or
relative `XDG_CONFIG_HOME`, as the XDG Base Directory spec says. Vivaldi and Chrome read `NativeMessagingHosts/` in
their user-data folder, and Chromium finds that folder with the same rule (`GetDefaultUserDataDirectory` in
`chrome/common/chrome_paths_linux.cc`, `GetXDGDirectory` in `base/nix/xdg_util.cc`). Two differences stay:
Chromium uses `$CHROME_CONFIG_HOME` before `$XDG_CONFIG_HOME`, and it uses a relative `XDG_CONFIG_HOME` relative to
its working folder. The command follows neither. With `--user-data-dir`, the browser reads the manifest from that
folder. Chrome paths (**Documented**, not run in Chrome): `~/.config/google-chrome/NativeMessagingHosts/` on
<https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging>, and `$XDG_CONFIG_HOME` in place of
`~/.config` on <https://chromium.googlesource.com/chromium/src/+/main/docs/user_data_dir.md>.
Firefox has no XDG path for native-messaging manifests (PF-1).

The manifest `path` is the absolute path of the installed binary. `HOME` must be an absolute path. The command
writes a temporary file with mode 0644 and renames it. It never touches another file in the folder. On an error it
removes only the temporary file that it made. `uninstall` without `--browser` removes the manifest of each browser.
When the first argument is not `install` or `uninstall`, the binary runs as the host. Each browser gives its own
arguments: the extension origin, or the manifest path and the extension ID. A `key` in the Chromium manifest fixes
the extension ID. The unpacked build has the same ID in Vivaldi and in Chrome, on each machine. The names are design
decision AD-B5.

### 4.3 Concurrency

One host process per browser. A tokio runtime with two tasks: stdin reader and stdout writer, joined by channels.
The host subscribes to the D-Bus signals of `sjuryggd` before it reads the first request. They go to the writer.
The host exits when stdin closes, and then ends all capture sessions it started. Casts of other kinds go on
(REQ-CST-003).

- At most 16 requests run at the same time. The reader waits for a free place, so the input backs up into the
  browser. A `cast.url` or `cast.youtube` gives back its place before the sjurygg dialog. Requests can end in a different order. Capture chunks of one session must go through one ordered task.
- Each D-Bus call has a time limit of 20 s. `CastYouTube` has a limit of 30 s, because `sjuryggd` waits up to 23 s
  for the YouTube app. Then the answer is `unavailable`. The sjurygg dialog of `dialog` has a limit of 300 s, then
  the host stops it (`cancelled`). For such a request the extension waits 375 s. For a `cast.youtube` it waits 40 s,
  else 15 s.
- The host keeps the unique bus name of the owner of `io.github.wireless_cable.Sjurygg`. It updates the name on
  `NameOwnerChanged`. It drops a signal from a sender that is not the current owner.
- The host sends the events of all sjuryggd sessions of the user, also of sessions that another client started.
  MPRIS gives the same data to each client on the session bus, so this adds no risk.

## 5. sjuryggd interface

sjurygg owns this interface. The sjurygg requirements are REQ-WEB-001 … REQ-WEB-090 (sjurygg REQUIREMENTS.md, section *Web casts*). Names follow sjurygg
ARCHITECTURE.md §4.

- `CastUrl`, `Ended`, `UrlRefused`, `SetSetting` and the session error `ItemStopped` exist in sjurygg. `CastYouTube`
  and its errors `YouTubeUnavailable` and `Unsupported` exist in sjurygg 1.1.0. The host pins `sjurygg-dbus` to a
  sjurygg release (`host/Cargo.toml`).
- `CastStream` is a proposal of sjurygg2go. sjurygg sets the final name.

### 5.1 New methods on `…Sjurygg.Daemon1`

| Member | Signature | Purpose |
|---|---|---|
| `CastUrl` | `(s url, s kind, a{ss} headers, a{sv} options, s device_id, s mode) → o session` | REQ-S2T-001, REQ-S2T-002 (sjurygg REQ-WEB-001). `kind`: `file` or `hls`. `dash` gives `UrlRefused` (sjurygg REQ-WEB-080). `headers`: only `Cookie`, `Referer`, `Origin`, `User-Agent`. `options`: only `title` (s), `page_url` (s), `start` (d, absent for live). Another key gives `InvalidArgument`. |
| `CastYouTube` | `(s video_id, a{sv} options, s device_id, s mode) → o session` | REQ-S2T-003 (sjurygg REQ-WEB-050), Google Cast only. `video_id`: 11 characters of `A-Z a-z 0-9 _ -`. `options`: only `title` (s) and `start` (d, 0 to 10⁷, absent gives 0). Another key gives `InvalidArgument`. When the item plays now, the call waits until the YouTube app plays it, at most 23 s. A failure of the YouTube interface gives `YouTubeUnavailable`. An FCast device, or a device that cannot play the video, gives `Unsupported`. The session then works as a `CastUrl` session. FCast comes later: REQ-S2T-004 (sjurygg REQ-WEB-090). |
| `CastStream` | `(h fd, s mime, a{sv} options, s device_id, s mode) → o session` | Proposal. REQ-S2T-005 (sjurygg REQ-WEB-040). `fd` is the read end of a pipe. EOF ends the stream. |

`mode` and the error `AskUser` work as in `Cast`. `sjuryggd` shows no dialog (sjurygg REQ-WEB-060). From the popup,
the popup asks (REQ-UI-020) and calls again with `append` or `replace`. From the context menu, the caller starts the
sjurygg dialog `sjurygg-gtk` (sjurygg REQ-CST-021, REQ-S2T-007). The URL and the headers never go on a command line
(sjurygg REQ-WEB-030). Thus the host starts `sjurygg-gtk --ask-queue --device <ID> --print-choice`, with no file and
no URL. The dialog prints one word and a newline on stdout: `replace`, `append` or `cancel`, with exit code 0. Any
other exit code or output means `cancel`. The host gives `replace` or `append` to the cast call as the mode, unchanged.
A menu cast has the mode `dialog` in `cast.url` or `cast.youtube`. The host calls `CastUrl` or `CastYouTube` with
`ask`. With `ask`, `sjuryggd` follows its setting `already_playing` on a busy device. Only when that setting is
`ask` does it answer `AskUser`. Then the host runs the dialog and makes the same call again with the word. Thus a fixed choice in sjurygg applies without a
dialog. "Remember my choice" stays in the dialog. Exit code 1 with no output means that `sjuryggd` did not answer, and
exit code 2 is a usage error: the host treats both as `cancel` (`cancelled`). The host reads at most 16 bytes of the
output, then closes the pipe and waits for the exit. The host finds `sjurygg-gtk` only with
`sjurygg_dbus::locate_in(…, &search_dirs())`: the folder of the host program, then the absolute entries of `PATH`.
It never starts the dialog by a bare name. When the dialog is not there or does not start, the answer is
`sjurygg_error`. Before the dialog, the request gives back its task permit ([§4.3](#43-concurrency)), because the
dialog waits for the user for up to 300 s. The host starts the dialog with `G_MESSAGES_DEBUG` unset, because GLib can write debug text
to stdout (sjurygg REQ-WEB-060).

New errors: `io.github.wireless_cable.Sjurygg.Error.UrlRefused` (a fixed English reason that never contains the URL),
`InvalidArgument` and the errors of `Cast`. `CastYouTube` adds `YouTubeUnavailable` (a fixed English text that says
that YouTube casts can stop without notice) and `Unsupported` (the reason in English). The errors of `CastStream` are
proposals: `StreamFormat`, and later `YtDlpMissing`.

### 5.2 `Session1` additions

| Member | Status | Purpose |
|---|---|---|
| signal `Ended(s reason, d last_position)` | In sjurygg | REQ-S2T-006, REQ-CST-020 (sjurygg REQ-WEB-002). `reason`: `finished`, `item_failed`, `stopped`, `connect_failed`, `device_lost`. `last_position` is the last `Position`. There is no `LastPosition` property. |
| property `Live` (b), `DvrWindow` (d, 0 when none) | Not in sjurygg | REQ-UI-002. Until then, the host sends `live` true when `Duration` is below 0 (a Google Cast receiver gives -1 for a live stream), and `duration` 0 in that case. FCast gives no such value: its live stream has `Duration` 0, so `live` stays false. The host sends `dvr_window` 0. The popup rules for DVR stay, for later. |
| a property for the volume and one for the current text track | Not in sjurygg | REQ-UI-002, REQ-UI-003. `SetVolume` and `SetTextTrack` exist, but the popup cannot read the current values. A web item has no text tracks in sjurygg today. The popup rules stay, for later. |

The other session members (`Pause`, `Seek`, `SetVolume`, `SetTextTrack`, `Stop`, the state and position properties) exist in sjurygg today and do
not change. The host maps the `Ended` reasons `item_failed`, `connect_failed` and `device_lost` to the
`session.ended` reason `error`. The `error` of that push is the last `Error` signal of the session. For `KeyChanged`
(the device ID), `ConnectFailed`, `DeviceLost` and `FetchBlocked`, the `detail` is the arguments of the signal. For
each other code, it is the name of the code: the arguments can contain the item title, which the page chooses. With no
`Error` signal, it is the `Ended` reason. sjuryggd can remove a session right after its `Error`: then the `session`
push of the error has no snapshot, and only `session.ended` has the error.

### 5.3 How sjuryggd handles a URL

```mermaid
flowchart TB
  U["CastUrl"] --> C{"URL checks"}
  C -- fail --> E["UrlRefused"]
  C -- pass --> T["Receiver receives a token URL of sjuryggd"]
  T --> F["Proxy: sjuryggd fetches each request<br/>(address check on each hop, TLS check,<br/>headers only to the video origin)"]
  F --> W["Web server"]
```

- No relay through `ffmpeg`. `sjuryggd` fetches the video itself, through its proxy (`webfetch`, `webrelay`), and
  serves it to the receiver on a token URL (sjurygg REQ-WEB-010). The receiver never receives the web URL. `ffmpeg` and
  `ffprobe` do not run for a web item and have no network access.
- A file passes through with a byte `Range`. For an HLS playlist, `sjuryggd` changes each URI to a name under the same
  token, so each segment goes through the proxy too.
- Address check on each request and each redirect: `sjuryggd` resolves the host and checks each address. It refuses
  loopback, link-local, unspecified, multicast and reserved addresses. From sjuryggd 1.2.0, it also refuses each
  address of an interface of this PC. It connects to the address that it checked. It follows at most 5 redirects
  (sjurygg REQ-WEB-011). TLS certificates are always checked (sjurygg REQ-WEB-012). An `https` video or playlist that
  redirects to, or lists, an `http` address is refused.
- Home network: `sjuryggd` accepts a private address only when the page is on the home network too (sjurygg
  REQ-WEB-020). From sjuryggd 1.2.0, each address in the subnet of an interface of the PC is private. This includes
  global IPv6 addresses and public IPv4 addresses. From sjuryggd 1.2.1, a global IPv6 address in the /56 of this PC is
  private too. sjurygg accepts one risk here. Some providers give a home less than a /56. Then a page on the literal
  IPv6 address of a neighbour also counts as on the home network. When a redirect or a playlist gives a private
  address, the server that sent it must also have a private address. Rule: the page counts as on the home network only
  when the host of `page_url` is a literal IP address that is private. A page on an address of this PC does not count. sjurygg2go does
  not send `webRequest` `details.ip`: with a proxy, `details.ip` is the address of the proxy, and it can be missing.
- Cookies: `sjuryggd` keeps the headers in memory, for that cast only. It sends them only to the origin of the video
  (scheme, host and port). It does not send them after a redirect to another origin, or to the receiver (sjurygg
  REQ-WEB-030).
  Known limit: a site that needs the cookie on a second server does not play.
- Later: DASH with cookies, and web videos that need a conversion (sjurygg REQ-WEB-080).
- YouTube on Cast: `castv2` starts app `233637DE` and uses the lounge API (PF-4, sjurygg REQ-WEB-050). YouTube on
  FCast with `yt-dlp` comes later (PF-5, sjurygg REQ-WEB-090).
- `sjuryggd` gives no URL and no video ID to a subprocess (sjurygg REQ-WEB-010). `yt-dlp` is not used now.

## 6. Cast flow

```mermaid
sequenceDiagram
  participant U as User
  participant P as Popup
  participant B as Background
  participant C as Content script
  participant H as sjurygg2go-host
  participant D as sjuryggd
  participant R as Receiver
  U->>P: click device
  P->>B: cast(video, device)
  B->>B: pick source (REQ-DET-006)
  B->>H: cast.url (url, headers, start)
  H->>D: CastUrl(...)
  D-->>H: session path, or AskUser
  H-->>B: result
  D->>R: LOAD (token URL of sjuryggd)
  R->>D: GET token URL
  D->>D: proxy fetch (address check, headers)
  R-->>D: PLAYING
  D-->>H: PropertiesChanged
  H-->>B: session (playing)
  B->>C: pause video
  U->>R: stop on the TV remote
  D-->>H: Ended(stopped, 312.4)
  H-->>B: session.ended
  B->>C: seek 312.4, play
```

## 7. Trust boundaries

```mermaid
flowchart LR
  subgraph Page["Untrusted: the web page"]
    PG["Page script and DOM"]
  end
  subgraph Ext["Trusted: the extension"]
    CS["Content script"]
    BG["Background"]
  end
  subgraph User["Trusted: the user's session"]
    H["sjurygg2go-host"]
    D["sjuryggd"]
  end
  W[("Web servers<br/>untrusted")]
  PG -- "C1: DOM, video element" --> CS
  CS -- "C2: runtime messages" --> BG
  BG -- "C3: native messages" --> H
  H -- "C4: D-Bus calls with headers" --> D
  W -- "C5: proxy input" --> D
  D -- "C6: token URL, no headers" --> R[("Receiver")]
```

| Boundary | Threat | Control |
|---|---|---|
| C1 | The page fakes a video element, a `src` or a title to cast a URL of its choice, for example an address in the LAN. | A cast starts only on a user click in the popup or the menu. The popup shows the host name of the URL, and the background casts only a source of that host. The page can change the selected source or move the device buttons. Then a device click in the next 0.5 s casts nothing and shows a note. A new device below the others and a video that the user selects do not cause this wait. Accepted: a page that changes its list all the time can block the device clicks for its own tab. The context menu still casts. The title is plain text with no control or format character, cut to 200 characters. The same rule applies to the title of the tab. A top page of another site does not change the title of a frame. A tab title that is a URL never goes to the popup or the host. sjuryggd checks each address on each hop. sjuryggd accepts a private (LAN) address only when the page is on the home network too (sjurygg REQ-WEB-020). Rule: the `page_url` host is a literal IP address that is private, and not an address of this PC. ([§5.3](#53-how-sjuryggd-handles-a-url)) |
| C1 | The page chooses which hosts appear in "Allow these sites too" (REQ-PRV-003), so that the user grants a host of its choice. | The popup lists each host as plain text before the click. The browser prompt lists them again. The request has exactly the shown hosts, as `*://host/*`. After each change of the list, the button is off for 1.5 s, so the page cannot change the list under a click. Only http and https host names pass, never an IP address. A name has a dot, and its last label starts with a letter (`hostName` in `detect.ts`, UT-PRV-003). A name that resolves to a LAN or loopback address passes this rule (the tests use `*.localhost`). The grant gives access for the extension only. A cast to such an address still goes through the address check of sjuryggd. At most 10 hosts per frame report, and at most 3 hosts per click, so that the browser prompt shows each host. The user can remove the grant of such a host. Then the background stops the content script in the frames of that host and forgets these frames and their streams. The origin that the browser gives for the frame decides, not the URL in its report. |
| C1 | The page reads data of the extension. | The content script runs in its isolated world. It never puts extension data into the page DOM. |
| C2 | A content script of a hostile frame sends forged messages. | The background trusts only `sender.tab` and `sender.frameId` from the browser, never IDs in the message. It accepts only the message types of the content script. It accepts a report when the site of the frame has a grant now (`mayReport`). With no such grant, the browser must show it the page (`activeTab`). The frame must also have the origin of the page, or no origin of its own. So a page from the back/forward cache cannot report after the user removed its site. It keeps only the other hosts of a frame report that pass `hostName`, once each, at most 10, and not the host of the sender frame. |
| C2 | A page that goes away sends requests or reports until the next page is there. Its video or stream then counts as one of the next page. | A stream counts only for a video of the document that requested it (`sameDoc`, [§3.2](#32-detection), UT-DET-003, IT-DET-003). A report of a closed port writes nothing. The first report of a new top document removes the other frames, and the frames of the page report again. Thus a page in the back/forward cache of Firefox leaves no frame when the next page reports. Accepted: a next page with no grant does not report, so the frames of the old page stay. Accepted: Firefox 142 to 152 give no `documentId` (**Documented** by MDN, not run). There, an old page of the same origin, or one in a sandboxed frame, passes. |
| C2 | A hostile frame sends playlist URLs of its choice (REQ-DET-002, resource list). Examples: an address in the LAN, or many URLs that push out the other streams. | The background keeps only `http` and `https` URLs that `classify` gives as `hls` or `dash` (`cleanPlaylists`, UT-DET-002). Each URL has at most 4096 characters and passes once. At most 10 pass per frame report, and only from a frame of a site with a grant. Such a stream belongs to the sender frame only. Its headers are only the `Referer` (origin and `/`) and the `Origin` of that frame, never its path or query and never a cookie. A cast starts only on a user click, and the popup shows the host of the URL. sjuryggd applies its own URL and address rules ([§5.3](#53-how-sjuryggd-handles-a-url)). A page can also make the extension record streams of its choice through `webRequest`: the shares of [§3.2](#32-detection) apply to both. |
| C2 | A frame, for example an ad, fills a limit of the tab state, so that the video of another frame does not show. | The top frame has its own limits. The other frames share theirs by site, so more frames or more hosts of one site give no larger share. A stream with no origin counts for the site of its frame. Accepted: each IP address counts as a site. Accepted: more than 20 different sites with a grant in one tab can still push out a stream. |
| C2 | A page fills `storage.session` (10 MB for all tabs), so that the extension stops in the other tabs. | A header value of more than 16 KiB is not kept: the host refuses it. URLs, titles, frames, videos and streams have limits. When the storage is full, the background removes the largest tab state and writes again (`setSession`). |
| C3 | Another extension or program talks to the host. | `allowed_origins` and `allowed_extensions` list only our IDs (REQ-HST-004). Input checks of REQ-HST-003. |
| C3 | Cookies leak. | Only 4 header names. The extension keeps them in memory (`storage.session`) for at most 40 detected streams per tab. It sends them to the host only for the cast URL. The host keeps them in memory and passes them only in `CastUrl`. Never in a log (REQ-PRV-020, REQ-PRV-021). |
| C4 | Another session-bus client uses `CastUrl` to make sjuryggd fetch a URL with cookies. | Only a client of the same user can call it. Such a client can read the browser cookies already. No new risk (inferred). sjuryggd applies the same address check to each caller. |
| C4 | sjuryggd leaks the cookies. | sjuryggd keeps the headers in memory for that cast only. It sends them only to the origin of the video, never after a redirect to another origin, never to the receiver (sjurygg REQ-WEB-030). It never writes them to a file, a log, a command line or a subprocess. It gives no URL and no video ID to a subprocess (sjurygg REQ-WEB-010). |
| C4 | The host starts `sjurygg-gtk` for the menu dialog. The dialog has the environment of the browser (except `G_MESSAGES_DEBUG`), for example `DISPLAY` and `PATH`. | No new risk. The browser, the host and the dialog are all in the trust zone of the user. The host looks for the program in this order: the folder of the host program, then each absolute `PATH` entry (`sjurygg_dbus::search_dirs`). It ignores relative `PATH` entries and never starts a bare name ([§5.1](#51-new-methods-on-sjuryggdaemon1)). Thus, only the user must be able to write the folder of the host. The command line has only the device ID. |
| C4 | A session-bus peer of the same user sends a false method reply to the host before sjuryggd answers. zbus finds the call of a reply by its serial. | Accepted: such a peer is inside the trusted zone of the user (above). The host checks the shape of each reply. |
| C5 | A hostile server sends a redirect or a DNS answer to an address in the LAN or on this PC, or a false certificate. | The proxy checks the address on each request and each redirect. It connects to the checked address, follows at most 5 redirects and always checks TLS (sjurygg REQ-WEB-011, REQ-WEB-012, REQ-WEB-020). The refusal of the addresses of this PC and the private class of its subnets need sjuryggd 1.2.0. The check of the server that sent a redirect or a playlist needs sjuryggd 1.2.1. sjuryggd 1.1.0 refuses only the loopback addresses of this PC. It reads a global IPv6 address in the LAN as public. |
| C5 | A hostile server attacks a parser through the stream data. | `ffmpeg` and `ffprobe` do not run for a web item and have no network access (sjurygg REQ-WEB-010). sjuryggd writes each HLS playlist of at most 2 MiB again, from a list of permitted tags. Each URI becomes a name under the token. |
| C6 | A LAN device announces the name of a device that the user added, so that the user casts to it. | The host sends an address only for an added device, and lists these devices first. The popup shows the address in the line under the name. A device cannot write in that line. The context menu shows it after the name. A name can look like a name with an address, so the menu has a separator between the added and the discovered devices. |
| C6 | The receiver or another LAN device receives the cookies or the web URL. | The receiver receives only the token URL. Only `Content-Length`, `Content-Range` and `Accept-Ranges` pass to it. sjuryggd sets `Content-Type` itself (sjurygg REQ-WEB-030). sjuryggd 1.2.0 also writes a playlist behind Unicode white space again. sjuryggd 1.1.0 sends it to the receiver with its web URLs. |

## 8. Cross-cutting rules

### 8.1 Errors

Each error that the user sees has a code in the host protocol and a text in `_locales`. The texts that give a fix
contain the exact command (REQ-UI-060). Each command is run before it goes in a text.

### 8.2 Logging

The extension logs to the browser console with the prefix `sjurygg2go:`. The host logs to stderr. No log contains a
header value, a cookie, a URL path or a URL query string. A URL in a log has only the scheme, the host and the port,
then `/…`, because a path can contain a token. The log shows header names, never values. For a refused message, the host logs only the
error code. A failed write to stderr or stdout does not stop the host.

### 8.3 Settings

| Key | Values | Default |
|---|---|---|
| `siteAccess` | `perSite`, `allSites` | `perSite` (asked on the first-run page) |
| `privateWindows` | boolean | false |
| `onStop` | `playOn`, `stayPaused` | `playOn` |
| `subtitlesDefault` | `off`, `pageTrack` | `off` |
| `allowCapture` | boolean | true |

The queue choice ("Remember my choice") is a sjurygg setting (REQ-S2T-007), not an extension setting.

## 9. Test architecture

| Level | What | Tool |
|---|---|---|
| Unit, extension | `shared/`: source choice, stream match, header filter, YouTube IDs, message checks. `background/state.ts`: a full `storage.session` | `node --test` on the TypeScript sources (Node type stripping, `erasableSyntaxOnly` in tsconfig) |
| Unit, host | Framing, limits, message checks, install file content | `cargo test` |
| Integration | Vivaldi and Firefox (Chrome when `/opt/google/chrome/chrome` exists) with empty profiles on Xvfb (`HOME` and `--user-data-dir` in a temporary folder, PF-1). Local test server: direct files, HLS, DASH, live, MSE, cookie and Referer checks, CORS, Clear Key. A fake host or the real host with a fake `sjuryggd` on a private `dbus-run-session`. | `tests/browser/run.zsh` and `tests/browser/drive.mjs` |
| Integration with sjurygg | The real host, the real `sjuryggd`, the sjurygg fake receiver and the FCast test receiver on Xvfb | `tests/e2e/relay.zsh` (optional, not in the gate): a cast with the page cookie and Referer through the relay |
| Device | A real TV (Google Cast and FCast) | Approval of the device owner for each run (REQ-TST-030) |
| Windows | Microsoft Edge on Windows 11 | Later Windows work (REQ-TST-040) |

The repository has no CI on push. The checks of CONTRIBUTING.md are the local gate: run them before each push.

The browser integration tests are a separate command, because they need Xvfb and take minutes.

## 10. Design decisions

| ID | Decision |
|---|---|
| AD-B1 | sjuryggd does the cast. The extensions reach it through a Rust native host. |
| AD-B2 | TypeScript with esbuild, no framework, no runtime npm dependency (PF-6 in REQUIREMENTS.md). |
| AD-B3 | One manifest base. Firefox event page, Chromium (Vivaldi and Chrome) service worker. |
| AD-B4 | The host uses `sjurygg-dbus` as a git dependency pinned to a release tag. The repository is public on GitHub (`wireless-cable/sjurygg-cast`). |
| AD-B5 | Names: host `io.github.wireless_cable.sjurygg2go`, Firefox ID `sjurygg2go@wireless-cable.github.io`, binary `sjurygg2go-host`. |
| AD-B7 | Capture data goes as base64 native messages to the host, then through a pipe passed to sjuryggd as a file descriptor. |
| AD-B8 | Flatpak and Snap browsers are not supported in release 1. |
| AD-B9 | sjuryggd fetches each web video itself through a small proxy with an address check on each hop, and serves it on a token URL. `ffmpeg` has no network. Cookies stay in memory and go only to the video origin. A LAN address only from a page on the home network. DASH with cookies and conversions come later. |
