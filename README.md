# sjurygg2go

<img src="extension/static/icons/icon-128.png" width="64" height="64" alt="">

sjurygg2go casts the video of a web page from Vivaldi, Google Chrome and Firefox on Linux to Google Cast and FCast
receivers.

## What sjurygg2go does

You open a web page with a video, open the sjurygg2go popup in the toolbar, and select a device. Or you right-click
the video and select "Cast video to". Only the video goes to the TV. The page, the browser and the computer stay free
for you.

- A popup that lists the videos of the page and the devices on the network. Two clicks start a cast
  ([screenshot](#the-popup-with-the-videos-and-the-devices)).
- A "Cast video to" item in the context menu of a video.
- Direct files and HLS streams. sjurygg2go finds the stream URL of a video that plays through a `blob:` URL.
- The video loads with the cookies and the Referer of the page, so videos that need a login or a Referer play too.
- The tab video pauses while the TV plays. When the cast stops, the tab video goes to the TV position and plays on.
- Controls in the popup: play, pause, seek, volume, stop, and the "Up next" queue
  ([screenshot](#a-cast-with-the-up-next-queue)).
- When the TV already plays, the popup asks: "Replace" or "Add to queue" ([screenshot](#the-tv-already-plays)).
- Site access: "Only on sites I allow" (default) or "All sites". Private windows only when you allow them.
- English, German and Traditional Chinese. The popup and the pages follow the light or dark theme.

Not available yet:

- Tab capture, for a video with no stream URL.
- YouTube casts and DASH streams.
- A signed Firefox add-on that stays after a restart.

sjurygg2go does not talk to the receivers itself. A small native program, `sjurygg2go-host`, connects the extension
to `sjuryggd`, the daemon of [sjurygg](https://github.com/wireless-cable/sjurygg-cast). sjuryggd finds the devices and controls
the casts.

```mermaid
flowchart LR
  e["Extension<br/>(Vivaldi, Chrome or Firefox)"] -- "native messaging" --> h["sjurygg2go-host"]
  h -- "D-Bus, session bus" --> d["sjuryggd"]
  d -- "control: Cast or FCast" --> r["Receiver"]
```

## Screenshots

The screenshots show the popup in Vivaldi with the dark theme, with test pages and test devices.

### The popup with the videos and the devices

![The popup lists one HLS video of the page and three devices](docs/images/popup-videos.png)

### A cast with the "Up next" queue

![The popup shows a cast to Test FCast with its controls and two queued items](docs/images/popup-casting.png)

### The TV already plays

![The popup asks whether to add the video to the queue or to replace the video on the TV](docs/images/popup-busy-tv.png)

## Who made sjurygg2go

sjurygg2go is written entirely by Claude (Anthropic's AI model), directed by the project owner.

Designers and testers are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Requirements

| Kind | Requirement |
|---|---|
| System | Linux with a D-Bus session bus |
| Browsers | Vivaldi, Google Chrome (one Chromium build, Manifest V3) or Firefox. Flatpak and Snap browsers are not supported. The automatic tests run in all three browsers, with a simulated `sjuryggd`. No cast from Chrome to a real device was tested yet. |
| Receivers | The receivers of sjurygg: Google Cast, FCast |
| sjurygg | Installed into `~/.local` as its README tells you ([Install into ~/.local](https://github.com/wireless-cable/sjurygg-cast#install-into-local)). Without sjuryggd, the popup shows "sjurygg does not answer". Use sjuryggd 1.2.1 or later: it has security fixes for web videos and for the home network. It refuses a video from a web server on the same PC. |

## Install

The latest release is on the [releases page](https://github.com/wireless-cable/sjurygg2go/releases/latest).

You can install a release, or build sjurygg2go from the source code.

### Install a release

The releases are on the [releases page](https://github.com/wireless-cable/sjurygg2go/releases). Each release has a
zip file for each browser, the host for Linux x86_64, and `SHA256SUMS`.

1. Download the files of the release into a folder that stays. The host files of the browsers hold the path of
   `sjurygg2go-host` in this folder. Only your user must be able to write this folder: the host starts
   `sjurygg-gtk` from its own folder first. Do not use a shared folder such as `/tmp`.
2. Check and unpack the files. Replace `1.1.5` with the version of your release:

   ```sh
   V=1.1.5
   sha256sum -c SHA256SUMS
   tar -xzf "sjurygg2go-host-${V}-x86_64-linux.tar.gz"
   unzip -q "sjurygg2go-${V}-chromium.zip" -d chromium
   unzip -q "sjurygg2go-${V}-firefox.zip" -d firefox
   ```

   A release that GitHub Actions built has a build attestation. To check that a file comes from this repository,
   use the GitHub CLI:

   ```sh
   gh attestation verify "sjurygg2go-host-${V}-x86_64-linux.tar.gz" -R wireless-cable/sjurygg2go
   ```

3. Install the host for each browser that you use:

   ```sh
   "sjurygg2go-host-${V}-x86_64-linux/sjurygg2go-host" install --browser vivaldi
   "sjurygg2go-host-${V}-x86_64-linux/sjurygg2go-host" install --browser chrome
   "sjurygg2go-host-${V}-x86_64-linux/sjurygg2go-host" install --browser firefox
   ```

4. Load the extension as [Load the extension in Vivaldi](#load-the-extension-in-vivaldi),
   [Load the extension in Chrome](#load-the-extension-in-chrome) and [Load the extension in
   Firefox](#load-the-extension-in-firefox) tell you. Select the folder `chromium` in place of
   `extension/dist/chromium`, and the file `firefox/manifest.json` in place of `extension/dist/firefox/manifest.json`.

To uninstall, do the steps in [Uninstall](#uninstall) with `sjurygg2go-host-${V}-x86_64-linux/sjurygg2go-host` in
place of `host/target/release/sjurygg2go-host`.

### Build

To build from the source code, you need:

- Node.js 22.18 or later in the 22 line, or 23.6 or later.
- Rust 1.99 or later, and git. Cargo fetches the crate `sjurygg-dbus` from the public
  [sjurygg repository](https://github.com/wireless-cable/sjurygg-cast).

Run these commands in the top folder of the repository:

```sh
npm ci --ignore-scripts
npm run build
cargo build --release --manifest-path host/Cargo.toml
```

`npm run build` writes the extension to `extension/dist/chromium/` (Vivaldi and Chrome) and `extension/dist/firefox/`. Cargo writes the
host to `host/target/release/sjurygg2go-host`.

### Install the host

Install the host for each browser that you use:

```sh
host/target/release/sjurygg2go-host install --browser vivaldi
host/target/release/sjurygg2go-host install --browser chrome
host/target/release/sjurygg2go-host install --browser firefox
```

Each command writes one file, `io.github.wireless_cable.sjurygg2go.json`, and prints its path:

| Browser | Folder |
|---|---|
| Vivaldi | `$XDG_CONFIG_HOME/vivaldi/NativeMessagingHosts/`, or `~/.config/vivaldi/NativeMessagingHosts/` when `XDG_CONFIG_HOME` is not set |
| Chrome | `$XDG_CONFIG_HOME/google-chrome/NativeMessagingHosts/`, or `~/.config/google-chrome/NativeMessagingHosts/` when `XDG_CONFIG_HOME` is not set |
| Firefox | `~/.mozilla/native-messaging-hosts/` |

The command does not change the other files in the folder. The file holds the absolute path of
`sjurygg2go-host`. Thus, when you move or remove the repository folder, the browser cannot start the host. Run the
`install` command again after you move the folder.

If you start Vivaldi or Chrome with `--user-data-dir`, the browser reads the file from that folder. Copy the file into the
`NativeMessagingHosts/` folder of that user-data folder.

### Load the extension in Vivaldi

1. Open `vivaldi://extensions`.
2. Turn on "Developer mode".
3. Click "Load unpacked".
4. Select the folder `extension/dist/chromium`.

The extension stays after a restart. After a new `npm run build`, click the reload button of the extension.

### Load the extension in Chrome

1. Open `chrome://extensions`.
2. Turn on "Developer mode".
3. Click "Load unpacked".
4. Select the folder `extension/dist/chromium`.

The extension stays after a restart. After a new `npm run build`, click the reload button of the extension.

### Load the extension in Firefox

1. Open `about:debugging#/runtime/this-firefox`.
2. Click "Load Temporary Add-on…".
3. Select the file `extension/dist/firefox/manifest.json`.

Firefox removes a temporary add-on when it stops. Load it again after each restart of Firefox. A
signed add-on that stays is not available yet (REQ-PKG-002).


### Uninstall

1. Remove the extension in `vivaldi://extensions` or `chrome://extensions`. In Firefox, click "Remove" in `about:debugging`, or restart
   Firefox.
2. Remove the host files:

   ```sh
   host/target/release/sjurygg2go-host uninstall
   ```

   This command removes the file of each browser. To remove the file of one browser only, add
   `--browser vivaldi`, `--browser chrome` or `--browser firefox`. Use the same `XDG_CONFIG_HOME` as for `install`.

## Privacy and network

sjurygg2go sends no telemetry and no data to any server. The extension keeps the cookies of a cast in memory only,
and no log contains a cookie or a header value. The network and the local connections are:

- Native messaging from the extension to `sjurygg2go-host` on this computer.
- D-Bus calls on the session bus from `sjurygg2go-host` to `sjuryggd`.
- `sjuryggd` fetches the video from the web server, with the cookies and the Referer of the page, and serves it to
  the receiver. The receiver never receives the cookies or the web URL.

## Developing

See [CONTRIBUTING.md](CONTRIBUTING.md) for pull requests and the checks, and [DEVELOPING.md](DEVELOPING.md) for the
repository layout and the tests.

## Licence

GPL-3.0-or-later. See [LICENSE](LICENSE).

The host release archive `sjurygg2go-host-<version>-x86_64-linux.tar.gz` also has `THIRD-PARTY-LICENSES.txt`. This
file gives the licence and the licence texts of each Rust crate in `sjurygg2go-host`. `packaging/third-party.py` makes
it.
