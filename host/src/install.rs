//! `install --browser vivaldi|chrome|firefox` and `uninstall [--browser …]` (REQ-HST-002, ARCHITECTURE.md §4.2).

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

pub const HOST_NAME: &str = "io.github.wireless_cable.sjurygg2go";
/// Fixed by the `key` in the Chromium manifest, for Vivaldi and Chrome (ARCHITECTURE.md §4.2).
pub const CHROMIUM_ID: &str = "hnaddddbofiokonjmjdighjipiflplok";
pub const FIREFOX_ID: &str = "sjurygg2go@wireless-cable.github.io";

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Browser {
    Vivaldi,
    Chrome,
    Firefox,
}

impl Browser {
    const ALL: [Browser; 3] = [Browser::Vivaldi, Browser::Chrome, Browser::Firefox];

    fn parse(s: &str) -> Option<Self> {
        match s {
            "vivaldi" => Some(Browser::Vivaldi),
            "chrome" => Some(Browser::Chrome),
            "firefox" => Some(Browser::Firefox),
            _ => None,
        }
    }

    /// The manifest path. Vivaldi and Chrome read `NativeMessagingHosts/` in their user-data folder:
    /// `$XDG_CONFIG_HOME/<name>`, else `~/.config/<name>`, with the name `vivaldi` or `google-chrome`
    /// (ARCHITECTURE.md §4.2). An empty or relative `xdg_config_home` is ignored, as the XDG
    /// Base Directory spec says. Firefox reads only `~/.mozilla/native-messaging-hosts/`.
    pub fn manifest_path(self, home: &Path, xdg_config_home: Option<&Path>) -> PathBuf {
        let config = xdg_config_home
            .filter(|x| x.is_absolute())
            .map_or_else(|| home.join(".config"), Path::to_path_buf);
        let dir = match self {
            Browser::Vivaldi => config.join("vivaldi/NativeMessagingHosts"),
            Browser::Chrome => config.join("google-chrome/NativeMessagingHosts"),
            Browser::Firefox => home.join(".mozilla/native-messaging-hosts"),
        };
        dir.join(format!("{HOST_NAME}.json"))
    }

    /// The manifest text. Only our extension ID is allowed (REQ-HST-004). `exe` is UTF-8, because JSON is.
    pub fn manifest(self, exe: &str) -> String {
        let (key, id) = match self {
            Browser::Vivaldi | Browser::Chrome => (
                "allowed_origins",
                format!("chrome-extension://{CHROMIUM_ID}/"),
            ),
            Browser::Firefox => ("allowed_extensions", FIREFOX_ID.to_owned()),
        };
        let m = serde_json::json!({
            "name": HOST_NAME,
            "description": "sjurygg2go native host",
            "path": exe,
            "type": "stdio",
            key: [id],
        });
        format!("{m:#}\n")
    }
}

/// Writes a temporary file in the same folder, with mode 0644, then renames it. No other file in the folder
/// changes: on an error, only a temporary file that this call made is removed.
fn write_atomic(path: &Path, text: &str) -> io::Result<()> {
    let dir = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
    fs::create_dir_all(dir)?;
    let tmp = dir.join(format!(".{HOST_NAME}.json.{}.tmp", std::process::id()));
    let mut f = fs::File::create_new(&tmp)?;
    let r = (|| {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            f.set_permissions(fs::Permissions::from_mode(0o644))?;
        }
        f.write_all(text.as_bytes())?;
        f.sync_all()?;
        fs::rename(&tmp, path)
    })();
    if r.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    r
}

/// Runs the command line `args` (after the program name). Gives the exit code. Never panics on an output error.
/// Reads `XDG_CONFIG_HOME` from the environment.
pub fn run(args: &[std::ffi::OsString], home: Option<&Path>) -> i32 {
    let xdg = std::env::var_os("XDG_CONFIG_HOME").map(PathBuf::from);
    let args: Option<Vec<String>> = args.iter().map(|a| a.to_str().map(str::to_owned)).collect();
    let r = args
        .ok_or_else(|| "an argument is not UTF-8".to_owned())
        .and_then(|a| run_inner(&a, home, xdg.as_deref()));
    match r {
        Ok(msg) => {
            let _ = writeln!(io::stdout(), "{msg}");
            0
        }
        Err(msg) => {
            let _ = writeln!(io::stderr(), "sjurygg2go-host: {msg}");
            2
        }
    }
}

fn run_inner(args: &[String], home: Option<&Path>, xdg: Option<&Path>) -> Result<String, String> {
    const USAGE: &str = "usage: sjurygg2go-host install --browser vivaldi|chrome|firefox\n       \
                         sjurygg2go-host uninstall [--browser vivaldi|chrome|firefox]";
    let home = home
        .filter(|h| h.is_absolute())
        .ok_or("HOME is not set or not an absolute path")?;
    let browser = match &args[1..] {
        [] => None,
        [flag, b] if flag == "--browser" => Some(Browser::parse(b).ok_or(USAGE)?),
        _ => return Err(USAGE.into()),
    };
    match (args[0].as_str(), browser) {
        ("install", Some(b)) => {
            let exe = std::env::current_exe()
                .and_then(fs::canonicalize)
                .map_err(|e| format!("cannot find the path of this program: {e}"))?;
            let exe = exe
                .to_str()
                .ok_or("the path of this program is not UTF-8")?;
            let path = b.manifest_path(home, xdg);
            write_atomic(&path, &b.manifest(exe))
                .map_err(|e| format!("cannot write {}: {e}", path.display()))?;
            Ok(format!("wrote {}", path.display()))
        }
        ("uninstall", b) => {
            let mut done = Vec::new();
            for b in b.map_or(Browser::ALL.to_vec(), |b| vec![b]) {
                let path = b.manifest_path(home, xdg);
                match fs::remove_file(&path) {
                    Ok(()) => done.push(format!("removed {}", path.display())),
                    Err(e) if e.kind() == io::ErrorKind::NotFound => {}
                    Err(e) => return Err(format!("cannot remove {}: {e}", path.display())),
                }
            }
            Ok(if done.is_empty() {
                "no manifest to remove".into()
            } else {
                done.join("\n")
            })
        }
        _ => Err(USAGE.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[test]
    fn manifest_content() -> Result<(), serde_json::Error> {
        let v: Value =
            serde_json::from_str(&Browser::Vivaldi.manifest("/opt/b2t/sjurygg2go-host"))?;
        assert_eq!(
            v,
            serde_json::json!({"name": HOST_NAME, "description": "sjurygg2go native host",
                "path": "/opt/b2t/sjurygg2go-host", "type": "stdio",
                "allowed_origins": ["chrome-extension://hnaddddbofiokonjmjdighjipiflplok/"]})
        );
        // Chrome: the same manifest as Vivaldi, with the same extension ID.
        assert_eq!(
            Browser::Chrome.manifest("/opt/b2t/sjurygg2go-host"),
            Browser::Vivaldi.manifest("/opt/b2t/sjurygg2go-host")
        );
        let v: Value = serde_json::from_str(&Browser::Firefox.manifest("/x"))?;
        assert_eq!(
            v["allowed_extensions"],
            serde_json::json!(["sjurygg2go@wireless-cable.github.io"])
        );
        assert!(v.get("allowed_origins").is_none());
        Ok(())
    }

    #[test]
    fn paths() {
        let h = Path::new("/h/t");
        let viv =
            "/h/t/.config/vivaldi/NativeMessagingHosts/io.github.wireless_cable.sjurygg2go.json";
        let chr = "/h/t/.config/google-chrome/NativeMessagingHosts/io.github.wireless_cable.sjurygg2go.json";
        let ff = "/h/t/.mozilla/native-messaging-hosts/io.github.wireless_cable.sjurygg2go.json";
        // No, empty or relative XDG_CONFIG_HOME: the default under HOME.
        for x in [None, Some(""), Some("rel/cfg")] {
            let x = x.map(Path::new);
            assert_eq!(
                Browser::Vivaldi.manifest_path(h, x),
                Path::new(viv),
                "{x:?}"
            );
            assert_eq!(Browser::Chrome.manifest_path(h, x), Path::new(chr), "{x:?}");
            assert_eq!(Browser::Firefox.manifest_path(h, x), Path::new(ff), "{x:?}");
        }
        let x = Some(Path::new("/x/cfg"));
        assert_eq!(
            Browser::Vivaldi.manifest_path(h, x),
            Path::new(
                "/x/cfg/vivaldi/NativeMessagingHosts/io.github.wireless_cable.sjurygg2go.json"
            )
        );
        assert_eq!(
            Browser::Chrome.manifest_path(h, x),
            Path::new(
                "/x/cfg/google-chrome/NativeMessagingHosts/io.github.wireless_cable.sjurygg2go.json"
            )
        );
        assert_eq!(Browser::Firefox.manifest_path(h, x), Path::new(ff));
    }

    #[test]
    fn bad_command_lines() {
        let h = Some(Path::new("/nonexistent-home-for-test"));
        for args in [
            &["install"][..],
            &["install", "--browser"],
            &["install", "--browser", "chromium"],
            &["install", "--browser", "Chrome"],
            &["install", "--browser", "firefox", "x"],
            &["uninstall", "firefox"],
        ] {
            let args: Vec<String> = args.iter().map(|s| (*s).to_owned()).collect();
            assert!(run_inner(&args, h, None).is_err(), "{args:?}");
        }
        assert!(run_inner(&["uninstall".into()], None, None).is_err());
        assert!(
            run_inner(
                &["uninstall".into()],
                Some(Path::new("relative/home")),
                None
            )
            .is_err()
        );
    }
}
