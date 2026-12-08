//! IT-HST-002: install and uninstall in a test HOME and a test XDG_CONFIG_HOME (REQ-HST-002, REQ-HST-004). Never
//! the real HOME.

use serde_json::Value;
use std::error::Error;
use std::fs;
use std::path::Path;
use std::process::Command;

type R = Result<(), Box<dyn Error>>;

const EXE: &str = env!("CARGO_BIN_EXE_sjurygg2go-host");
const NAME: &str = "io.github.wireless_cable.sjurygg2go.json";

fn run(home: &Path, args: &[&str]) -> Result<bool, Box<dyn Error>> {
    Ok(Command::new(EXE)
        .args(args)
        .env_clear()
        .env("HOME", home)
        .status()?
        .success())
}

/// A full stdout does not panic, and a relative HOME is refused.
#[test]
fn full_stdout_and_relative_home() -> R {
    let home =
        Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("home-full-{}", std::process::id()));
    let full = fs::OpenOptions::new().write(true).open("/dev/full")?;
    let s = Command::new(EXE)
        .args(["uninstall"])
        .env_clear()
        .env("HOME", &home)
        .stdout(full)
        .status()?;
    assert_eq!(s.code(), Some(0));
    let s = Command::new(EXE)
        .args(["uninstall"])
        .env_clear()
        .env("HOME", "relative-home")
        .status()?;
    assert_eq!(s.code(), Some(2));
    assert!(!Path::new("relative-home").exists());
    Ok(())
}

#[test]
fn it_hst_002_install_and_uninstall() -> R {
    let home = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("home-{}", std::process::id()));
    let _ = fs::remove_dir_all(&home);
    let dirs = [
        (
            "vivaldi",
            home.join(".config/vivaldi/NativeMessagingHosts"),
            "allowed_origins",
            "chrome-extension://hnaddddbofiokonjmjdighjipiflplok/",
        ),
        (
            "chrome",
            home.join(".config/google-chrome/NativeMessagingHosts"),
            "allowed_origins",
            "chrome-extension://hnaddddbofiokonjmjdighjipiflplok/",
        ),
        (
            "firefox",
            home.join(".mozilla/native-messaging-hosts"),
            "allowed_extensions",
            "sjurygg2go@wireless-cable.github.io",
        ),
    ];
    // The manifest of another program is in the folder of one browser; the other folder does not exist yet.
    fs::create_dir_all(&dirs[0].1)?;
    let other = dirs[0].1.join("org.example.other.json");
    fs::write(&other, "{\"name\":\"other\"}")?;

    for (browser, dir, key, id) in &dirs {
        assert!(run(&home, &["install", "--browser", browser])?);
        let m: Value = serde_json::from_str(&fs::read_to_string(dir.join(NAME))?)?;
        assert_eq!(m["name"], "io.github.wireless_cable.sjurygg2go");
        assert_eq!(m["type"], "stdio");
        assert_eq!(
            Path::new(m["path"].as_str().ok_or("no path")?),
            fs::canonicalize(EXE)?
        );
        assert_eq!(m[*key], serde_json::json!([id]));
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            fs::metadata(dir.join(NAME))?.permissions().mode() & 0o777,
            0o644
        );
        // Again: the file is replaced, and no temporary file stays.
        assert!(run(&home, &["install", "--browser", browser])?);
        let mut names: Vec<_> = fs::read_dir(dir)?
            .map(|e| e.map(|e| e.file_name()))
            .collect::<Result<_, _>>()?;
        names.sort();
        let want: &[&str] = if *browser == "vivaldi" {
            &[
                "io.github.wireless_cable.sjurygg2go.json",
                "org.example.other.json",
            ]
        } else {
            &[NAME]
        };
        assert_eq!(names, want);
    }
    assert_eq!(fs::read_to_string(&other)?, "{\"name\":\"other\"}");

    assert!(!run(&home, &["install", "--browser", "chromium"])?);
    assert!(run(&home, &["uninstall", "--browser", "firefox"])?);
    assert!(!dirs[2].1.join(NAME).exists());
    assert!(dirs[0].1.join(NAME).exists());
    assert!(dirs[1].1.join(NAME).exists());
    // Without --browser: all three. Vivaldi and Chrome here, Firefox is gone already.
    assert!(run(&home, &["uninstall"])?);
    assert!(!dirs[0].1.join(NAME).exists());
    assert!(!dirs[1].1.join(NAME).exists());
    assert_eq!(fs::read_to_string(&other)?, "{\"name\":\"other\"}");
    assert!(run(&home, &["uninstall"])?);
    fs::remove_dir_all(&home)?;
    Ok(())
}

fn run_xdg(home: &Path, xdg: &std::ffi::OsStr, args: &[&str]) -> Result<bool, Box<dyn Error>> {
    Ok(Command::new(EXE)
        .args(args)
        .env_clear()
        .env("HOME", home)
        .env("XDG_CONFIG_HOME", xdg)
        .status()?
        .success())
}

/// An absolute XDG_CONFIG_HOME moves the Vivaldi and Chrome manifests, as it moves their user-data folders. Firefox does
/// not change. An empty or relative XDG_CONFIG_HOME is ignored.
#[test]
fn it_hst_002_xdg_config_home() -> R {
    let root = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("xdg-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    let (home, xdg) = (root.join("home"), root.join("cfg"));
    let viv_xdg = xdg.join("vivaldi/NativeMessagingHosts").join(NAME);
    let viv_home = home.join(".config/vivaldi/NativeMessagingHosts").join(NAME);
    let chr_xdg = xdg.join("google-chrome/NativeMessagingHosts").join(NAME);
    let chr_home = home
        .join(".config/google-chrome/NativeMessagingHosts")
        .join(NAME);
    let ff = home.join(".mozilla/native-messaging-hosts").join(NAME);

    for b in ["vivaldi", "chrome", "firefox"] {
        assert!(run_xdg(
            &home,
            xdg.as_os_str(),
            &["install", "--browser", b]
        )?);
    }
    assert!(viv_xdg.exists());
    assert!(!viv_home.exists());
    assert!(chr_xdg.exists());
    assert!(!chr_home.exists());
    assert!(ff.exists());
    assert!(run_xdg(&home, xdg.as_os_str(), &["uninstall"])?);
    assert!(!viv_xdg.exists());
    assert!(!chr_xdg.exists());
    assert!(!ff.exists());

    // The relative value must not make a folder in the working folder of the test.
    for x in ["", "relative-xdg-for-test"] {
        for (b, path) in [("vivaldi", &viv_home), ("chrome", &chr_home)] {
            assert!(run_xdg(&home, x.as_ref(), &["install", "--browser", b])?);
            assert!(path.exists(), "{b} {x:?}");
            assert!(run_xdg(&home, x.as_ref(), &["uninstall", "--browser", b])?);
            assert!(!path.exists(), "{b} {x:?}");
        }
    }
    assert!(!Path::new("relative-xdg-for-test").exists());
    fs::remove_dir_all(&root)?;
    Ok(())
}
