//! The agent browser: Chrome headless shell, from Google's Chrome for Testing downloads. Vmux fetches it when an agent
//! first opens a page and looks for a newer one every week, because an old browser misses security fixes.
use std::{
    fs,
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
    time::Duration,
};

const LATEST: &str = "https://googlechromelabs.github.io/chrome-for-testing/LATEST_RELEASE_STABLE";
const FILES: &str = "https://storage.googleapis.com/chrome-for-testing-public";
const NAME: &str = "chrome-headless-shell-win64";
const WEEK: Duration = Duration::from_secs(7 * 24 * 60 * 60);

static INSTALL: Mutex<()> = Mutex::new(());

/// "159.0.8154.112" as numbers. Anything else is not a version and never becomes part of an address or a path.
fn version(name: &str) -> Option<Vec<u32>> {
    let parts: Vec<_> = name.split('.').map(|part| part.parse().ok()).collect::<Option<_>>()?;
    (parts.len() == 4 && name.bytes().all(|b| b.is_ascii_digit() || b == b'.')).then_some(parts)
}

fn program(folder: &Path, version: &str) -> PathBuf {
    folder.join(version).join("chrome-headless-shell.exe")
}

/// The versions on disk, newest first.
fn installed(folder: &Path) -> Vec<String> {
    let mut found: Vec<_> = fs::read_dir(folder)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|name| version(name).is_some() && program(folder, name).is_file())
        .collect();
    found.sort_by_key(|name| std::cmp::Reverse(version(name)));
    found
}

/// Deletes a folder nobody uses. Windows refuses to rename one with open files, so a browser that runs keeps all of its files.
fn discard(folder: &Path, name: &str) {
    let old = folder.join(format!("old-{name}"));
    if name.starts_with("old-") {
        let _ = fs::remove_dir_all(folder.join(name));
    } else if fs::rename(folder.join(name), &old).is_ok() {
        let _ = fs::remove_dir_all(old);
    }
}

/// Runs a program that comes with Windows.
fn windows_tool(name: &str, arguments: &[&str]) -> Result<Vec<u8>, String> {
    let root = std::env::var_os("SystemRoot").ok_or("The Windows folder is unknown.")?;
    let output = Command::new(PathBuf::from(root).join("System32").join(name))
        .args(arguments)
        .stdin(Stdio::null())
        .creation_flags(0x0800_0000)
        .output()
        .map_err(|e| format!("{name}: {e}"))?;
    if output.status.success() {
        Ok(output.stdout)
    } else {
        Err(String::from_utf8_lossy(&output.stderr).trim().into())
    }
}

fn fetch(address: &str, extra: &[&str]) -> Result<Vec<u8>, String> {
    let mut arguments = vec!["-q", "--fail", "--silent", "--show-error", "--proto", "=https", "--connect-timeout", "20"];
    arguments.extend(extra);
    arguments.push(address);
    windows_tool("curl.exe", &arguments)
}

fn update(folder: &Path) -> Result<(), String> {
    fs::create_dir_all(folder).map_err(|e| e.to_string())?;
    let latest = String::from_utf8_lossy(&fetch(LATEST, &["--max-time", "30"])?).trim().to_owned();
    version(&latest).ok_or("Google did not name a version.")?;
    if !program(folder, &latest).is_file() {
        // Unpacked beside its final place and renamed at the end, so a stopped download never looks installed.
        let work = format!("new-{}", std::process::id());
        let path = folder.join(&work);
        let _ = fs::remove_dir_all(&path);
        fs::create_dir(&path).map_err(|e| e.to_string())?;
        let result = (|| {
            let (zip, into) = (path.join("shell.zip"), path.to_string_lossy());
            fetch(&format!("{FILES}/{latest}/win64/{NAME}.zip"), &["--max-time", "1800", "-o", &zip.to_string_lossy()])?;
            windows_tool("tar.exe", &["-xf", &zip.to_string_lossy(), "-C", &into])?;
            if !path.join(NAME).join("chrome-headless-shell.exe").is_file() {
                return Err("The download is not complete.".into());
            }
            let _ = fs::remove_dir_all(folder.join(&latest));
            fs::rename(path.join(NAME), folder.join(&latest)).map_err(|e| e.to_string())
        })();
        let _ = fs::remove_dir_all(&path);
        result?;
    }
    fs::write(folder.join("checked"), &latest).map_err(|e| e.to_string())
}

/// The browser to start. Downloads it when there is none; a newer one is fetched in the background for the next start.
pub fn ready(folder: &Path) -> Result<PathBuf, String> {
    let _one = INSTALL.lock().unwrap_or_else(|e| e.into_inner());
    if installed(folder).is_empty() {
        update(folder).map_err(|e| format!("Could not download the agent browser. Check the internet connection and retry. {e}"))?;
    }
    let found = installed(folder);
    let newest = found.first().ok_or("The agent browser is missing. Retry to download it again.")?;
    for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if entry.path().is_dir() && name != *newest && (version(&name).is_some() || name.starts_with("new-") || name.starts_with("old-")) {
            discard(folder, &name);
        }
    }
    let fresh = fs::metadata(folder.join("checked"))
        .and_then(|file| file.modified())
        .is_ok_and(|time| time.elapsed().is_ok_and(|age| age < WEEK));
    if !fresh {
        let folder = folder.to_owned();
        std::thread::spawn(move || {
            let _one = INSTALL.lock().unwrap_or_else(|e| e.into_inner());
            let _ = update(&folder);
        });
    }
    Ok(program(folder, newest))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let folder = std::env::temp_dir().join(format!("vmux-shell-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(&folder).unwrap();
        folder
    }

    #[test]
    fn the_newest_version_is_used_and_the_rest_removed() {
        let folder = folder("newest");
        for name in ["99.0.1.2", "159.0.8154.112", "159.0.8154.20", "..", "new-1", "mine"] {
            let _ = fs::create_dir(folder.join(name));
        }
        for name in ["99.0.1.2", "159.0.8154.112", "159.0.8154.20"] {
            fs::write(program(&folder, name), "").unwrap();
        }
        fs::create_dir(folder.join("200.0.0.0")).unwrap(); // Without its program.
        fs::write(folder.join("checked"), "").unwrap();
        let busy = fs::File::open(program(&folder, "99.0.1.2")).unwrap();
        assert_eq!(ready(&folder).unwrap(), program(&folder, "159.0.8154.112"));
        assert!(program(&folder, "99.0.1.2").is_file(), "a version in use stays whole");
        assert!(!folder.join("159.0.8154.20").exists() && !folder.join("new-1").exists());
        assert!(folder.join("mine").exists());
        drop(busy);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn only_versions_are_versions() {
        for bad in ["", "1.2.3", "1.2.3.4.5", "../1.2.3", "1.2.3.x", "+1.2.3.4", "<!DOCTYPE html>"] {
            assert!(version(bad).is_none(), "{bad}");
        }
    }

    #[test]
    #[ignore = "downloads 130 MB from Google"]
    fn download() {
        let folder = folder("download");
        let program = ready(&folder).unwrap();
        assert!(program.is_file());
        assert_eq!(ready(&folder).unwrap(), program);
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 2, "only the version and the checked file stay");
        fs::remove_dir_all(folder).unwrap();
    }
}
