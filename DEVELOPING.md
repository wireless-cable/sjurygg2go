# Developing sjurygg2go

[REQUIREMENTS.md](REQUIREMENTS.md) tells what sjurygg2go must do. [ARCHITECTURE.md](ARCHITECTURE.md) tells how it
is built. [CONTRIBUTING.md](CONTRIBUTING.md) has the rules for pull requests.

## Build

The build commands are in [Build](README.md#build).

## Tests

The repository has no CI. Run the checks of CONTRIBUTING.md before each push. The unit tests:

```sh
npm test
cargo test --manifest-path host/Cargo.toml --locked
```

### Browser tests

The browser tests are in `tests/browser/`. They need Xvfb, ffmpeg, libXtst, python3 with PyGObject, dbus-daemon,
Node.js, Vivaldi in `/opt/vivaldi`, and Firefox in `/opt/firefox` with the de and zh-TW language packs. Each browser uses a new, empty profile and a test `HOME` in
the scratch folder. It talks to a fake sjuryggd on a private session bus, and opens only local test pages. Build first:

```sh
npm run build
cargo build --release --manifest-path host/Cargo.toml
zsh tests/browser/run.zsh
```

- The scratch folder is `~/Projects/sjurygg2go-audit/browser-test`. `B2TV_SCRATCH` sets another one. It must be
  a folder directly in a folder `<name>-audit/`, because the script deletes files in it.
- Give `vivaldi`, `chrome` or `firefox` to test one browser. `chrome` needs `/opt/google/chrome/chrome`. Without
  it, the script prints `SKIP chrome`.
- `B2TV_MODES="main de"` runs only some modes. The header of `tests/browser/drive.mjs` lists what each mode checks.
- Firefox uses one theme for each run. `B2TV_FF_SCHEME=0` gives the dark theme.
- Each check prints one `PASS` or `FAIL` line. Screenshots go to the folder `shots/` in the scratch folder.

### Relay end-to-end test

`tests/e2e/relay.zsh` casts a video that needs the page cookie and Referer, with a real sjuryggd and the FCast
Receiver Desktop on Xvfb. It is optional and not in the checks of CONTRIBUTING.md. The header of the script lists what it needs.

## Repository layout

| Path | Content |
|---|---|
| `extension/src/` | The extension in TypeScript: background, content script, popup, pages, and `shared/` (no browser API) |
| `extension/static/` | HTML, CSS, icons and the translations (`_locales/`) |
| `extension/build.mjs` | The esbuild build. It writes `extension/dist/chromium/` and `extension/dist/firefox/`. |
| `extension/test/` | Unit tests (`node --test`) |
| `host/` | The native host `sjurygg2go-host` (Rust): native messaging, input checks, D-Bus calls to sjuryggd, install |
| `tests/browser/` | Browser tests: Vivaldi, Chrome and Firefox with empty profiles on Xvfb, a test server and a fake sjuryggd |
| `tests/e2e/` | The relay end-to-end test |
| `packaging/` | The release script and the third-party licence list |
| `docs/design/` | UI mockups |
