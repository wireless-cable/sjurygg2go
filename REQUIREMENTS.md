# sjurygg2go — Requirements Specification

sjurygg2go casts the video of a web page from Vivaldi, Google Chrome and Firefox to Google Cast and FCast receivers. Only the video
goes to the TV. The page, the browser and the computer stay free for the user. The sjurygg daemon (`sjuryggd`) does the
discovery and the cast. sjurygg2go gives it the video.

| | |
|---|---|
| **Language** | TypeScript (extensions), Rust (native host) |
| **Licence** | GPL-3.0-or-later |
| **Repository** | `github.com/wireless-cable/sjurygg2go` |
| **Mockups** | `docs/design/canvas/project/*.dc.html` |
| **Depends on** | sjurygg (`github.com/wireless-cable/sjurygg-cast`). See [sjurygg dependency](#4-sjurygg-dependency). |
| **Keywords** | MUST / MUST NOT / SHOULD / MAY per RFC 2119 |

## Contents

<!-- TOC -->
- [1. How to read this document](#1-how-to-read-this-document)
  - [1.1 Requirement format](#11-requirement-format)
  - [1.2 Evidence classes](#12-evidence-classes)
  - [1.3 Areas](#13-areas)
- [2. Product goal](#2-product-goal)
  - [2.1 Scope of the first release](#21-scope-of-the-first-release)
  - [2.2 Non-goals for the first release](#22-non-goals-for-the-first-release)
- [3. Architecture and platform](#3-architecture-and-platform)
- [4. sjurygg dependency](#4-sjurygg-dependency)
- [5. Video detection](#5-video-detection)
- [6. Toolbar popup, context menu and pages](#6-toolbar-popup-context-menu-and-pages)
- [7. Cast start, control and stop](#7-cast-start-control-and-stop)
- [8. Video sources](#8-video-sources)
- [9. Site permissions, private windows and cookies](#9-site-permissions-private-windows-and-cookies)
- [10. Native host](#10-native-host)
- [11. Languages and accessibility](#11-languages-and-accessibility)
- [12. Packaging and installation](#12-packaging-and-installation)
- [13. Test strategy](#13-test-strategy)
- [14. Platform findings and open points](#14-platform-findings-and-open-points)
<!-- /TOC -->

## 1. How to read this document

### 1.1 Requirement format

Each requirement has a stable identifier `REQ-<AREA>-<NNN>`. An identifier is never reused or renumbered.
Section numbers can change. Requirement identifiers do not change.

> **REQ-XXX-000 (MUST)** — Short title.
> **Requirement:** what sjurygg2go must do.
> **Acceptance:** the observable criteria that decide pass or fail.
> **Tests:** the identifiers of the tests that exist.

Every MUST and MUST NOT has an Acceptance line. A block can also have a `**Rationale:**` line.

Numbers are allocated in blocks of ten for each sub-topic. A withdrawn requirement keeps its number and receives
the mark `withdrawn` with the date and the reason.

Test identifiers:

| Form | Meaning |
|---|---|
| `UT-<AREA>-<NNN>` | Unit test (`node --test` or `cargo test`, no network) |
| `IT-<AREA>-<NNN>` | Integration test: a test browser with an empty profile on Xvfb, local test pages, a fake sjuryggd or sjuryggd with a fake receiver |
| `DT-<AREA>-<NNN>` | Device test on a real receiver. Each run needs approval (REQ-TST-030). |
| `MV-<AREA>-<NNN>` | Manual check |

### 1.2 Evidence classes

| Class | Meaning |
|---|---|
| **Verified** | Read in source code, run, or probed. The source is named. |
| **Documented** | Taken from vendor documentation, not checked. |
| **Unverified** | Neither. Never the only basis for a MUST. |

The platform findings (PF-1 to PF-7) are in [Platform findings](#14-platform-findings-and-open-points).

### 1.3 Areas

| Prefix | Area |
|---|---|
| `ARC` | Architecture and platform |
| `S2T` | What sjurygg2go needs from sjurygg |
| `DET` | Video detection on the page |
| `UI` | Toolbar popup, context menu, first-run page, settings page |
| `CST` | Cast start, control, stop, and the tab video |
| `SRC` | Video sources: direct, stream, relay, YouTube, capture |
| `PRV` | Site permissions, private windows, cookies |
| `HST` | Native host |
| `L10N` | Languages and accessibility |
| `PKG` | Packaging and installation |
| `TST` | Test strategy |

## 2. Product goal

### 2.1 Scope of the first release

1. The user opens a web page with a video in Vivaldi, Google Chrome or Firefox on Linux.
2. The user opens the toolbar popup and selects a video and a device. Or the user right-clicks the video and selects
   "Cast video to", then a device.
3. The tab video pauses. The receiver plays the video.
4. The user controls playback from the popup, or from the sjurygg notification, player window and MPRIS controls.
5. When the cast stops, the tab video goes to the TV position and plays on (a setting can keep it paused).

The first release targets Linux with Vivaldi 8.2 and Firefox 158, installed from the distribution.
Google Chrome on Linux is also supported (REQ-ARC-010).
The extensions are installed by hand (unpacked or a temporary add-on). Store releases come later.

### 2.2 Non-goals for the first release

- Screen or tab mirroring. sjurygg2go casts only the video.
- Video with DRM (Encrypted Media Extensions). This is not possible. The popup says so.
- Windows and macOS. The architecture must allow Windows (REQ-ARC-003).
- Browsers in Flatpak or Snap. Their native-messaging paths differ and they cannot reach the session bus without
  extra permissions.
- Other Chromium browsers on Linux (Chromium, Brave, Edge). They probably work, because the code is the same.
  They are not tested in release 1.
- Windows. Microsoft Edge on Windows 11 is the Windows test browser for the later Windows work (REQ-TST-040).
- Store listings on addons.mozilla.org and the Chrome Web Store (later release).
- AirPlay, DLNA and Miracast receivers.
- Vivaldi's built-in "Cast tab". sjurygg2go does not use it and does not stop it.

## 3. Architecture and platform

> **REQ-ARC-001 (MUST)** — sjuryggd does the cast.
> **Requirement:** The extensions do not open a connection to a receiver. They send each cast request through the
> native host to `sjuryggd`. `sjuryggd` does the discovery, the cast session, the HTTP server, the relay and the
> transcode.
> **Acceptance:** With `sjuryggd` stopped, no cast starts, and the popup shows the error of REQ-UI-060.
> **Tests:** IT-ARC-001

> **REQ-ARC-002 (MUST)** — One source for both browsers.
> **Requirement:** One TypeScript source makes the Chromium build (Vivaldi and Chrome) and the Firefox build. The differences between the
> browsers are in one module.
> **Acceptance:** The build makes two folders from one source tree. `addons-linter` gives 0 errors on the Firefox
> build.
> **Tests:** UT-ARC-002

> **REQ-ARC-010 (MUST)** — Google Chrome on Linux.
> **Requirement:** Google Chrome on Linux is a supported browser, with Vivaldi and Firefox. The Chromium build
> (`extension/dist/chromium`) serves Vivaldi and Chrome. `sjurygg2go-host install --browser chrome` writes the
> manifest in the Chrome user-data folder: `$XDG_CONFIG_HOME/google-chrome/NativeMessagingHosts/`, else
> `~/.config/google-chrome/NativeMessagingHosts/` (Documented: the Chrome native-messaging page and the Chromium
> user-data-dir page).
> **Acceptance:** The Chromium build loads in Chrome in a new profile, and the popup receives the devices of the fake
> `sjuryggd` through the host.
> **Tests:** IT-HST-002

> **REQ-ARC-003 (SHOULD)** — Windows later.
> **Requirement:** The extension code and the message protocol between the extension and the native host contain no
> Linux-only part. Only the part of the native host that talks to `sjuryggd` is Linux-only.
> **Acceptance:** A review of the branch finds no path, D-Bus name or Linux call outside that part.

> **REQ-ARC-004 (MUST)** — Manifest V3.
> **Requirement:** Both builds use Manifest V3. Firefox uses `background.scripts` (event page). The Chromium build uses
> `background.service_worker`.
> **Acceptance:** Both builds load in a new profile with no warning about the manifest version.
> **Tests:** IT-ARC-004

## 4. sjurygg dependency

sjurygg2go needs these functions in sjurygg. sjurygg owns them. [ARCHITECTURE.md](ARCHITECTURE.md), section
*sjuryggd interface*, has the methods.

> **REQ-S2T-001 (MUST)** — Cast a web URL.
> **Requirement:** `sjuryggd` accepts an `http` or `https` URL of a direct file or an HLS playlist (sjurygg
> REQ-WEB-001). The call also gives a title, a start position, the page URL and the request headers of REQ-PRV-020. A
> DASH manifest comes in a later sjurygg release (sjurygg REQ-WEB-080). Until then, the popup shows the error.
> **Acceptance:** A cast of a public MP4 URL and of a public HLS URL plays on the fake receiver.
> **Tests:** IT-S2T-001

> **REQ-S2T-002 (MUST)** — sjuryggd fetches the video.
> **Requirement:** `sjuryggd` fetches each web video itself, through its proxy, and serves it to the receiver (relay).
> The receiver never receives the web URL or the headers. `ffmpeg` has no network access (sjurygg REQ-WEB-010 …
> REQ-WEB-030).
> **Acceptance:** A test server that refuses requests without a cookie: the cast plays through the relay. A test
> server with no checks: the receiver fetches from `sjuryggd`, not from the test server.
> **Tests:** IT-S2T-002

> **REQ-S2T-003 (SHOULD)** — YouTube on Google Cast.
> **Requirement:** For a YouTube video and a Google Cast device, `sjuryggd` starts the YouTube app on the device.
> It gives the app the video ID and the start position (sjurygg REQ-WEB-050).
> **Acceptance:** DT-S2T-003 on a real TV (REQ-TST-030).
> **Tests:** IT-S2T-003

> **REQ-S2T-004 (MAY)** — YouTube on FCast, in a later release.
> **Requirement:** In a later release, for a YouTube video and an FCast device, `sjuryggd` fetches the stream URLs with
> `yt-dlp` and casts them (sjurygg REQ-WEB-090). Without `yt-dlp`, the cast fails with an error that tells the user how
> to install it. Until then, the cast fails with an error.
> **Acceptance:** The FCast test receiver plays a public YouTube video. Without `yt-dlp` in `PATH`, the popup shows the
> install hint.

> **REQ-S2T-005 (MUST)** — Cast a live stream from the browser.
> **Requirement:** `sjuryggd` accepts a live media stream from the native host: WebM VP8 and Opus, or MP4 H.264 and
> Opus. It casts the stream as live HLS (capture, REQ-SRC-040).
> **Acceptance:** A capture of a local test video plays on the fake receiver with less than 10 s delay.

> **REQ-S2T-006 (MUST)** — Session events for the browser.
> **Requirement:** `sjuryggd` tells its clients the state, the position, the duration and the text tracks of each
> session. At the end of a session it tells the reason and the last position.
> **Acceptance:** The popup shows the TV position within 2 s of the TV.
> **Tests:** IT-S2T-006

> **REQ-S2T-007 (MUST)** — Shared queue question.
> **Requirement:** When the TV plays and the cast starts from the context menu, the caller starts the sjurygg
> Replace / Add to queue dialog (`sjurygg-gtk`, sjurygg REQ-CST-021). `sjuryggd` shows no dialog (sjurygg
> REQ-WEB-060). The "Remember my choice" setting is one setting for sjurygg and sjurygg2go.
> **Acceptance:** Mockup 4B. A stored choice made in sjurygg applies to a browser cast.
> **Tests:** IT-S2T-007

> **REQ-S2T-008 (SHOULD)** — Windows.
> **Requirement:** sjurygg plans a Windows build. sjurygg2go uses it when it exists.
> **Rationale:** sjurygg decides how.

## 5. Video detection

> **REQ-DET-001 (MUST)** — Videos in the page.
> **Requirement:** The extension lists each `<video>` element of the page and of its frames. It skips an element that
> is smaller than 160 × 90 px and has no duration. For each element, it records the source URL (when it is not a `blob:` URL), the size, the
> duration, the position and whether it plays.
> **Acceptance:** A test page with 3 videos and 1 tiny video shows 3 rows in the popup.
> **Tests:** UT-DET-001, IT-DET-001

> **REQ-DET-002 (MUST)** — Stream URLs from the network.
> **Requirement:** With access to the site, the extension watches the requests of the tab. It records each HLS
> playlist, DASH manifest and media file (by URL ending and by `Content-Type`), with the request headers of
> REQ-PRV-020.
>
> A frame of an allowed site can load a playlist from a site that is not allowed. Then the content script of that
> frame reads the playlist URL from the resource list of the frame. The URL has `.m3u8` or `.mpd` at the end of the
> path or the query. The content script sends at most 10 such URLs for each frame. The popup lists it as a stream. A
> cast of it sends the `Referer` and `Origin` of the frame, and no cookie.
>
> **Acceptance:** A test page that plays HLS through a `blob:` URL shows the HLS URL in the popup. A frame of an
> allowed site loads its playlist from a site that is not allowed. The popup shows the HLS URL, and the cast request
> has no cookie.
> **Tests:** UT-DET-002, IT-DET-002

> **REQ-DET-003 (MUST)** — Match a stream to a video.
> **Requirement:** The extension links a stream URL to the video element that plays it. When it cannot decide, it
> uses the stream that the page loaded last before the video started.
> **Acceptance:** A page with one video and one stream: the row shows the stream. The unit tests give the rule for two
> streams.
> **Tests:** UT-DET-003, IT-DET-003

> **REQ-DET-004 (MUST)** — DRM.
> **Requirement:** A video with media keys (`HTMLMediaElement.mediaKeys` not null) is marked DRM. It cannot be cast.
> **Acceptance:** Mockup 6D for a test page with Clear Key.
> **Tests:** IT-DET-004

> **REQ-DET-005 (MUST)** — YouTube.
> **Requirement:** On `www.youtube.com/watch`, `youtu.be`, `m.youtube.com`, YouTube Shorts
> (`youtube.com/shorts/<id>` on the hosts `www.youtube.com`, `youtube.com` and `m.youtube.com`) and YouTube embeds,
> the extension takes the video ID from the page URL or the embed URL. It does not need the stream URLs.
> **Acceptance:** The unit tests give the video ID for 13 URL forms, and no ID for 9 wrong forms.
> **Tests:** UT-DET-005

> **REQ-DET-006 (MUST)** — Choice of the source.
> **Requirement:** For each video the extension picks one source, in this order: YouTube ID, stream URL, direct file
> URL, capture. Capture is offered only when no other source exists and the video is not DRM.
> **Acceptance:** The unit tests give the order for each combination.
> **Tests:** UT-DET-006

## 6. Toolbar popup, context menu and pages

> **REQ-UI-001 (MUST)** — Popup: videos and devices.
> **Requirement:** The popup lists the videos of the tab (REQ-DET-001) and the devices of `sjuryggd`. The popup selects
> the largest video that plays. A click on a device casts the selected video to that device. Devices that the user
> added in sjurygg come first and show their address. The popup does not cast when the page changed the video source or
> moved the device buttons in the last 0.5 s. It then shows a note.
> **Acceptance:** Mockup 1. Two clicks from the toolbar start a cast.
> **Tests:** IT-DET-001, IT-UI-001

> **REQ-UI-002 (MUST)** — Popup: a cast plays.
> **Requirement:** When the tab has a cast, the popup shows the device, the title, the position and the duration. It
> has these controls: pause, resume, seek, volume, stop, subtitles, and the queue. A live stream with a DVR window has a seek bar
> in that window and "Go to live". A live stream with no DVR window has only Stop.
> **Acceptance:** Mockup 2 (2A, 2B, 2C).
> **Tests:** IT-UI-002

> **REQ-UI-003 (MUST)** — Subtitles.
> **Requirement:** The popup lists the text tracks of the cast. No track is on at the start. The user selects one.
> **Acceptance:** Mockup 2B. A test video with 2 WebVTT tracks: the TV shows the selected track.
> **Tests:** IT-UI-003

> **REQ-UI-010 (MUST)** — Context menu.
> **Requirement:** The context menu of a video has "Cast video to", with one item for each device from the last device
> list. The list refreshes in the background when the devices change. With no device, the item says "No device found"
> and is disabled. On a DRM video the item says that the video cannot be cast. Devices that the user added come first,
> show their address, and have a separator after them.
> **Acceptance:** Mockup 3, in Vivaldi and in Firefox.
> **Tests:** IT-UI-010

> **REQ-UI-020 (MUST)** — Busy TV from the popup.
> **Requirement:** When the TV plays and the cast starts from the popup, the popup asks "Replace" or "Add to queue",
> with "Remember my choice". It uses the shared setting of REQ-S2T-007.
> **Acceptance:** Mockup 4A.
> **Tests:** IT-UI-020

> **REQ-UI-030 (MUST)** — First-run page.
> **Requirement:** After the install, the extension opens a page in a tab. The page asks for the site-access mode
> (REQ-PRV-001) and the private-window setting (REQ-PRV-010). It checks the native host, `sjuryggd` and the devices,
> and shows the result of each check.
> **Acceptance:** Mockup 7.
> **Tests:** IT-UI-030

> **REQ-UI-040 (MUST)** — Settings page.
> **Requirement:** The settings page has these items:
> - The site-access mode and the list of allowed sites.
> - Private windows.
> - "When the cast stops" (REQ-CST-020).
> - The default subtitle state and "Allow capture".
> - The connection state and a link to the sjurygg preferences.
> **Acceptance:** Mockup 8.
> **Tests:** IT-UI-040

> **REQ-UI-050 (MUST)** — Theme.
> **Requirement:** The popup and the pages follow the browser theme, light or dark (`prefers-color-scheme`).
> **Acceptance:** Mockups 1, 2 and 10.
> **Tests:** IT-UI-050

> **REQ-UI-060 (MUST)** — Errors with a fix.
> **Requirement:** For each of these problems, the popup tells what is wrong. It gives the exact command or link that
> fixes it.
> - The native host is missing.
> - `sjuryggd` does not answer.
> - `sjuryggd` finds no device.
> - The video has DRM.
> - `yt-dlp` is missing (when REQ-S2T-004 is there).
> - The page has no video.
> **Acceptance:** Mockup 6, each panel. Each command on a panel was run, and the command works.
> **Tests:** IT-UI-060

## 7. Cast start, control and stop

> **REQ-CST-001 (MUST)** — Start at the tab position.
> **Requirement:** The cast starts at the position of the tab video. For a live stream it starts at the live edge.
> **Acceptance:** A video at 1:23 in the tab starts at 1:23 ± 2 s on the fake receiver.
> **Tests:** IT-CST-001

> **REQ-CST-002 (MUST)** — Pause the tab video.
> **Requirement:** When the receiver plays, the extension pauses the tab video. The rest of the page stays usable.
> **Acceptance:** After the cast starts, `paused` is true on the tab video, and the page answers clicks.
> **Tests:** IT-CST-002

> **REQ-CST-003 (MUST)** — The tab can close.
> **Requirement:** For a direct, stream, relay or YouTube cast, the cast goes on when the user closes the tab or the
> browser. For a capture, the cast stops when the tab closes.
> **Acceptance:** Close the tab during a stream cast: the fake receiver goes on playing.
> **Tests:** IT-CST-003

> **REQ-CST-010 (MUST)** — Controls.
> **Requirement:** Pause, resume, seek, volume, stop and the text track in the popup act on the `sjuryggd` session.
> The sjurygg notification, player window and MPRIS controls act on the same session.
> **Acceptance:** A pause in the popup shows as paused in `playerctl status`.
> **Tests:** IT-CST-010

> **REQ-CST-020 (MUST)** — Stop: back to the tab.
> **Requirement:** When the cast stops and the tab is still open, the tab video goes to the last TV position. Then it
> plays on (default) or stays paused (setting "When the cast stops").
> **Acceptance:** Stop at 2:00 on the TV: the tab video is at 2:00 ± 2 s and plays.
> **Tests:** IT-CST-020

> **REQ-CST-021 (MUST)** — Stop from the TV.
> **Requirement:** REQ-CST-020 applies also when the stop comes from the TV remote, the sjurygg windows, or the end of
> the video. At the end of the video the tab video stays paused at the end.
> **Acceptance:** A stop from `playerctl stop` gives the same result as a stop in the popup.
> **Tests:** IT-CST-021

## 8. Video sources

> **REQ-SRC-001 (MUST)** — Direct file.
> **Requirement:** A direct `http` or `https` media URL is cast with REQ-S2T-001.
> **Acceptance:** A local test page with an MP4 file plays on the fake receiver.
> **Tests:** IT-SRC-001

> **REQ-SRC-010 (MUST)** — HLS and DASH.
> **Requirement:** An HLS playlist is cast with REQ-S2T-001. Live streams are included. A DASH manifest is cast when
> sjurygg has it (REQ-S2T-001).
> **Acceptance:** Local HLS test streams (VOD and live) play on the fake receiver. A DASH test stream shows the error
> until sjurygg has DASH.
> **Tests:** IT-SRC-010

> **REQ-SRC-020 (MUST)** — Relay.
> **Requirement:** A video that needs the browser cookies or the Referer plays through the relay of REQ-S2T-002. The
> extension needs nothing more for this.
> **Acceptance:** IT-S2T-002.
> **Tests:** IT-SRC-020

> **REQ-SRC-030 (MUST)** — YouTube.
> **Requirement:** A YouTube video is cast by its video ID: on Google Cast with REQ-S2T-003, on FCast later with
> REQ-S2T-004.
> **Acceptance:** DT-S2T-003. IT-S2T-004 when REQ-S2T-004 is there.
> **Tests:** IT-S2T-003

> **REQ-SRC-040 (MUST)** — Capture as the last resort.
> **Requirement:** When a video has no usable URL, the popup offers capture. Before the start, it shows the limits:
> some seconds of delay, no seek, the tab must stay open, CPU cost. The capture records the video element and its
> sound and sends them to `sjuryggd` (REQ-S2T-005). The tab video plays on, muted, while the capture runs.
> **Acceptance:** Mockup 6E. A local MSE test page plays on the fake receiver.
> **Rationale:** The capture needs the tab video to play, so the rule of REQ-CST-002 does not apply.

> **REQ-SRC-041 (MUST)** — Capture refused.
> **Requirement:** For a video from another origin without CORS, the browser refuses the capture (PF-3). The popup
> says that this video cannot be cast.
> **Acceptance:** A local cross-origin test video without CORS shows the message, in both browsers.

## 9. Site permissions, private windows and cookies

> **REQ-PRV-001 (MUST)** — Site-access mode.
> **Requirement:** The user selects one mode on the first-run page: "Only on sites I allow" (default) or "All sites".
> The user can change the mode in the settings.
> **Acceptance:** Mockup 7. After the install the extension has no host permission until the user selects one.
> **Tests:** IT-PRV-001

> **REQ-PRV-002 (MUST)** — Toolbar click without a reload.
> **Requirement:** In the mode "Only on sites I allow", a click on the toolbar button gives access to the current
> tab (`activeTab`). The popup shows the videos at once. A stream URL that the page loaded before the click is not known.
> For that video the popup offers "Allow this site and reload" or capture.
> **Acceptance:** Mockup 5A and 5B.

> **REQ-PRV-003 (MUST)** — Allow a site.
> **Requirement:** "Allow this site" asks the browser for the host permission of that site. Then the context menu and
> the stream detection work on that site. The settings page lists the allowed sites. The user can remove each site.
>
> The video of the tab can play in a frame of another site, or load from another site. Then the popup shows the host
> name of each such site. A click on "Allow these sites too" asks the browser for the host permission of each shown
> site, in one request. The extension asks for no site that the popup did not show. A playlist that REQ-DET-002 found
> in the resource list of an allowed frame needs no permission for its site. The popup does not show that site.
>
> **Acceptance:** Mockup 5C, 5D and 8.
> **Tests:** IT-PRV-003, UT-PRV-003

> **REQ-PRV-010 (MUST)** — Private windows.
> **Requirement:** In a private window the extension does nothing until the user turns on "Allow in private windows".
> The browser also needs its own private-window permission for the extension. The first-run page tells how.
> **Acceptance:** Mockup 5E. With the setting off, the popup shows 5E in a private window.
> **Tests:** IT-PRV-010

> **REQ-PRV-020 (MUST)** — Cookies and headers.
> **Requirement:** For the cast video only, the extension sends these request headers to `sjuryggd`: `Cookie`,
> `Referer`, `Origin`, `User-Agent`. It sends no other cookie and no other header. In normal windows this is always
> on. In private windows it is on when REQ-PRV-010 is on.
> **Acceptance:** A unit test of the header filter. The native-host log shows no header values.
> **Tests:** UT-PRV-020, IT-DET-002, IT-PRV-020

> **REQ-PRV-021 (MUST)** — Nothing stored.
> **Requirement:** The extension, the native host and `sjuryggd` keep the headers only in memory, for the cast
> session. They never write them to disk or to a log.
> **Acceptance:** After a relay cast, `grep -r` for the test cookie value in the profile, `~/.config/sjurygg` and the
> journal finds nothing.
> **Tests:** IT-PRV-021

> **REQ-PRV-030 (MUST)** — No data leaves the PC.
> **Requirement:** The extensions send no data to any server. The only receivers of data are the native host on this
> PC and, through `sjuryggd`, the TV.
> **Acceptance:** A test run with a network log shows no request from the extension except to the page's own servers.
> **Tests:** UT-PRV-030, IT-PRV-030

## 10. Native host

> **REQ-HST-001 (MUST)** — One host for all browsers.
> **Requirement:** One Rust binary `sjurygg2go-host` serves Vivaldi, Chrome and Firefox through native messaging. It forwards
> requests to `sjuryggd` and forwards session events back.
> **Acceptance:** As in PF-1: the same binary answers both test browsers.
> **Tests:** IT-HST-001

> **REQ-HST-002 (MUST)** — Install command.
> **Requirement:** `sjurygg2go-host install --browser vivaldi|chrome|firefox` writes the native-messaging manifest
> for the user. `sjurygg2go-host uninstall` removes it. Without `--browser`, it removes the manifests of all three
> browsers. The command never changes the manifests of other programs.
> **Acceptance:** Run in a test `HOME`: the manifest exists, has the right path and extension ID, and the other files
> in the folder do not change.
> **Tests:** IT-HST-002
> **Rationale:** `chrome`: REQ-ARC-010.

> **REQ-HST-003 (MUST)** — Input checks.
> **Requirement:** The host refuses a message that is not valid JSON, is larger than the limit, or has an unknown type
> or field. It refuses a URL that is not `http` or `https`.
> **Acceptance:** Unit tests with 20 bad messages: each gives an error answer, and the host does not stop.
> **Tests:** UT-HST-003

> **REQ-HST-004 (MUST)** — Only our extensions.
> **Requirement:** The manifest allows only the sjurygg2go extension IDs.
> **Acceptance:** A test extension with another ID cannot connect.
> **Tests:** IT-HST-004

## 11. Languages and accessibility

> **REQ-L10N-001 (MUST)** — Languages.
> **Requirement:** The extensions are in English, German and Traditional Chinese (zh-TW). They use the browser i18n
> (`_locales`). The terms follow the sjurygg translations.
> **Acceptance:** Mockup 9. With the browser in each language, no English text shows in the popup.
> **Tests:** IT-L10N-001

> **REQ-L10N-010 (MUST)** — Keyboard and screen reader.
> **Requirement:** All controls of the popup and the pages work with the keyboard and have an accessible name.
> **Acceptance:** A check with the browser accessibility tree finds no control without a name. Tab reaches each control.
> **Tests:** IT-L10N-010

## 12. Packaging and installation

> **REQ-PKG-001 (MUST)** — Install procedure.
> **Requirement:** For release 1, a documented procedure installs the native host and loads the extensions in Vivaldi
> and Chrome (unpacked) and Firefox. Each command in it was run.
> **Acceptance:** A user follows `README.md` on a clean profile and casts.
> **Tests:** MV-PKG-001

> **REQ-PKG-002 (SHOULD)** — Firefox install that stays.
> **Requirement:** The Firefox build is signed as an unlisted add-on on addons.mozilla.org, so that it stays after a
> restart.
> **Rationale:** Firefox release builds do not keep an unsigned add-on after a restart. This is **Unverified** for
> `firefox-bin` 158.

> **REQ-PKG-003 (MAY)** — Store releases.
> **Requirement:** A later release is listed on addons.mozilla.org and the Chrome Web Store.

## 13. Test strategy

> **REQ-TST-001 (MUST)** — No user profile.
> **Requirement:** Tests use a new, empty browser profile in a temporary folder, on Xvfb. They never use the user's
> profiles or native-messaging folders.
> **Acceptance:** The test scripts set the profile and `HOME`. A review of each test script checks it.

> **REQ-TST-010 (MUST)** — Local test pages.
> **Requirement:** The integration tests use local test pages and a local test server. They cover direct files, HLS,
> DASH, live streams, MSE through `blob:`, cookie and Referer checks, CORS and no CORS, and Clear Key DRM.
> **Acceptance:** The gate runs them with no internet access.
> **Tests:** IT-TST-010

> **REQ-TST-020 (SHOULD)** — Real sites, by hand.
> **Requirement:** Before the release, a person checks these sites by hand:
> - YouTube.
> - ARD Mediathek, ZDF Mediathek, ORF ON, BBC iPlayer (videos without DRM).
> - Vimeo, Dailymotion, Twitch, PeerTube.
> **Acceptance:** One MV entry for each site, with the date, the browser and the result.

> **REQ-TST-030 (MUST)** — Real devices only with approval.
> **Requirement:** A test cast to a real device (a TV with Google Cast or FCast) needs the approval of the device owner
> for each run.
> **Acceptance:** Each DT entry names its approval.

> **REQ-TST-040 (SHOULD)** — Windows test browser.
> **Requirement:** For the Windows work, the Chromium build is tested in Microsoft Edge on Windows 11.
> **Acceptance:** Each Windows test names the Windows build and the Edge version.
> **Rationale:** On Linux, Vivaldi and Firefox on Xvfb work as test browsers (PF-1 to PF-3).

## 14. Platform findings and open points

| ID | Question | Result |
|---|---|---|
| PF-1 | Native messaging in Vivaldi 8.2 and Firefox 158 with a test profile | Works. One binary, two manifests (`allowed_origins`, `allowed_extensions`). Firefox has no profile path: tests set `HOME`. Verified. |
| PF-2 | Stream detection in MV3 | `webRequest` sees HLS, DASH and media in both browsers. Vivaldi needs `extraHeaders` for `Cookie` and `Referer`. Firefox refuses `extraHeaders`. A grant at run time sees new requests with no reload. Firefox match patterns with a port never match. Verified. |
| PF-3 | Capture | Works for same-origin, MSE and CORS video, also in a background tab. Fails for cross-origin video without CORS. Firefox records only WebM VP8/Opus. The stream has no duration. Verified. |
| PF-4 | YouTube on Google Cast | App `233637DE`, namespace `urn:x-cast:com.google.youtube.mdx`, lounge API. No maintained sender library. Token and bind calls verified by probe. Play on a real TV not verified. |
| PF-5 | yt-dlp | Video and audio are separate streams. URLs expire after about 6 h and are bound to the public IP. Play of a demuxed HLS master on the receivers not verified. |
| PF-6 | Bundler | esbuild and TypeScript: 5 packages. WXT: 129. Result: esbuild (AD-B2 in ARCHITECTURE.md). Verified. |
| PF-7 | Vivaldi built-in Cast | Vivaldi 8.2 has its own Cast. It can take the TV from `sjuryggd`. Not a conflict in the protocol (inferred). |

Open points:

1. The capture keeps the tab sound on the PC unless the extension mutes it. **Unverified** (PF-3).
2. Chromium pauses a video-only element in a background tab (PF-3, inferred).

