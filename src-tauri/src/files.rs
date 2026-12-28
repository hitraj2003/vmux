// Changing files from the explorer, watching open folders, and copies of unsaved text for after a crash.
use crate::workspace::{inside, plain};
use notify::{RecursiveMode, Watcher};
use serde::Serialize;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::sync::{mpsc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};

/// Changes closer together than this reach the page as one event.
const QUIET: Duration = Duration::from_millis(150);
/// A build or a branch switch touches thousands of files: past this the page reloads everything instead.
const MANY: usize = 400;

/// An existing file or folder in the open folder, without following a link in its last part: renaming or deleting
/// a link must act on the link and never on what it points to.
fn entry(root: &str, path: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(path.replace('/', "\\"));
    let target = place(root, &path)?;
    if std::fs::symlink_metadata(&target).is_err() { return Err(format!("{} no longer exists.", plain(&target))); }
    Ok(target)
}

/// Where a new entry goes: its parent must exist inside the open folder. The folder itself is never a target.
fn place(root: &str, path: &Path) -> Result<PathBuf, String> {
    let name = path.file_name().filter(|_| matches!(path.components().next_back(), Some(Component::Normal(_)))).ok_or("Select a file or folder.")?;
    check_name(&name.to_string_lossy())?;
    let parent = path.parent().ok_or("Select a file or folder inside the open folder.")?;
    Ok(inside(root, &parent.display().to_string())?.join(name))
}

fn check_name(name: &str) -> Result<(), String> {
    if name.contains(['<', '>', ':', '"', '|', '?', '*', '/', '\\']) || name.chars().any(|c| (c as u32) < 32) {
        return Err(r#"A name can't contain < > : " / \ | ? or *."#.into());
    }
    if name.ends_with(['.', ' ']) { return Err("A name can't end with a dot or a space.".into()); }
    let stem = name.split('.').next().unwrap_or("").to_ascii_uppercase();
    let device = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4 && (stem.starts_with("COM") || stem.starts_with("LPT")) && stem.ends_with(|c: char| c.is_ascii_digit() && c != '0'));
    if device { return Err(format!("Windows keeps the name {stem} for itself.")); }
    Ok(())
}

/// Creates a file or folder. The name may contain folders ("src/new/file.ts"); missing ones are made.
#[tauri::command]
pub async fn create_entry(root: String, parent: String, name: String, dir: bool) -> Result<String, String> {
    let parts: Vec<&str> = name.split(['/', '\\']).filter(|p| !p.is_empty()).collect();
    let (last, folders) = parts.split_last().ok_or("Type a name.")?;
    for part in &parts {
        if matches!(*part, "." | "..") { return Err("Type a name inside this folder.".into()); }
        check_name(part)?;
    }
    let mut at = inside(&root, &parent)?;
    for folder in folders { at.push(folder); }
    let target = at.join(last);
    if std::fs::symlink_metadata(&target).is_ok() { return Err(format!("{last} already exists here.")); }
    std::fs::create_dir_all(&at).map_err(|e| e.to_string())?;
    let at = inside(&root, &plain(&at))?;
    let target = at.join(last);
    if dir { std::fs::create_dir(&target) } else { std::fs::OpenOptions::new().write(true).create_new(true).open(&target).map(|_| ()) }
        .map_err(|e| e.to_string())?;
    Ok(plain(&target))
}

/// Renames or moves. to_root is the open folder that holds the new place, when it is another one.
#[tauri::command]
pub async fn move_entry(root: String, from: String, to_root: Option<String>, to: String) -> Result<String, String> {
    let from = entry(&root, &from)?;
    let to = place(to_root.as_deref().unwrap_or(&root), Path::new(&to.replace('/', "\\")))?;
    if from == to { return Ok(plain(&to)); }
    if to.starts_with(&from) { return Err("A folder can't move into itself.".into()); }
    let same = plain(&from).to_lowercase() == plain(&to).to_lowercase();
    if !same && std::fs::symlink_metadata(&to).is_ok() {
        return Err(format!("{} already exists there.", to.file_name().unwrap_or_default().to_string_lossy()));
    }
    std::fs::rename(&from, &to).map_err(|e| match e.raw_os_error() {
        Some(32 | 5) => "Another program is using it, or Windows does not allow it.".to_string(),
        Some(17) => "It is on another drive. Copy it instead.".to_string(),
        _ => e.to_string(),
    })?;
    Ok(plain(&to))
}

/// Copies next to the original ("name copy.ext"), or into another folder when one is given.
#[tauri::command]
pub async fn copy_entry(root: String, from: String, to_root: Option<String>, into: Option<String>) -> Result<String, String> {
    let from = entry(&root, &from)?;
    let folder = match into {
        Some(into) => inside(to_root.as_deref().unwrap_or(&root), &into)?,
        None => from.parent().ok_or("No parent folder.")?.to_path_buf(),
    };
    if folder.starts_with(&from) { return Err("A folder can't be copied into itself.".into()); }
    let name = from.file_name().unwrap_or_default().to_string_lossy().into_owned();
    let (stem, ext) = match name.rfind('.').filter(|i| *i > 0 && from.is_file()) { Some(i) => name.split_at(i), None => (name.as_str(), "") };
    let target = std::iter::once(name.clone())
        .chain(std::iter::once(format!("{stem} copy{ext}")))
        .chain((2..1000).map(|n| format!("{stem} copy {n}{ext}")))
        .map(|n| folder.join(n))
        .find(|p| std::fs::symlink_metadata(p).is_err())
        .ok_or("Too many copies here.")?;
    copy_all(&from, &target).map_err(|e| e.to_string())?;
    Ok(plain(&target))
}

fn copy_all(from: &Path, to: &Path) -> std::io::Result<()> {
    let kind = std::fs::symlink_metadata(from)?;
    // A link could lead out of the folder, or back into itself.
    if kind.is_symlink() { return Ok(()); }
    if !kind.is_dir() { return std::fs::copy(from, to).map(|_| ()); }
    std::fs::create_dir(to)?;
    for item in std::fs::read_dir(from)? {
        let item = item?;
        copy_all(&item.path(), &to.join(item.file_name()))?;
    }
    Ok(())
}

/// Moves files and folders to the Recycle Bin.
#[tauri::command]
pub async fn trash_entries(root: String, paths: Vec<String>) -> Result<(), String> {
    let paths = paths.iter().map(|p| entry(&root, p)).collect::<Result<Vec<_>, _>>()?;
    if paths.is_empty() { return Ok(()); }
    // The shell call wants a thread of its own with COM started the old way.
    std::thread::spawn(move || trash(&paths)).join().map_err(|_| "Windows could not move it to the Recycle Bin.".to_string())?
}

#[cfg(windows)]
fn trash(paths: &[PathBuf]) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED};
    use windows::Win32::UI::Shell::{SHFileOperationW, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, FOF_WANTNUKEWARNING, FO_DELETE, SHFILEOPSTRUCTW};
    // A list of names, each ended by a zero, with one more zero at the end.
    let mut names: Vec<u16> = Vec::new();
    for path in paths { names.extend(std::ffi::OsString::from(plain(path)).encode_wide()); names.push(0); }
    names.push(0);
    // Something the Recycle Bin can't hold would be deleted for good: Windows asks before that.
    let flags = (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT | FOF_WANTNUKEWARNING).0 as u16;
    let mut operation = SHFILEOPSTRUCTW { wFunc: FO_DELETE, pFrom: PCWSTR(names.as_ptr()), fFlags: flags, ..Default::default() };
    let (code, stopped) = unsafe {
        let started = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
        let code = SHFileOperationW(&mut operation);
        if started { CoUninitialize(); }
        (code, operation.fAnyOperationsAborted.as_bool())
    };
    if stopped { return Err("Not deleted.".into()); }
    if code != 0 { return Err("Could not delete it. Another program may be using it.".into()); }
    Ok(())
}

#[cfg(not(windows))]
fn trash(_: &[PathBuf]) -> Result<(), String> { Err("Only on Windows.".into()) }

// ---------- Watching ----------

struct Watched {
    _watcher: notify::RecommendedWatcher,
    windows: HashSet<String>,
}
#[derive(Default)]
pub struct Watchers(Mutex<HashMap<String, Watched>>);

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Changed {
    root: String,
    /// Changed files and folders, full paths. Empty with many set: reload everything.
    paths: Vec<String>,
    many: bool,
    /// The branch, the index or the refs changed.
    git: bool,
}

/// The folders this window has open, all of them: folders missing from the list are no longer watched for it.
#[tauri::command]
pub async fn watch_folders(app: AppHandle, window: tauri::Webview, state: State<'_, Watchers>, roots: Vec<String>) -> Result<(), String> {
    let label = window.label().to_string();
    let missing: Vec<String> = {
        let mut watched = state.0.lock().map_err(|e| e.to_string())?;
        for (root, entry) in watched.iter_mut() {
            if roots.contains(root) { entry.windows.insert(label.clone()); } else { entry.windows.remove(&label); }
        }
        watched.retain(|_, entry| !entry.windows.is_empty());
        roots.into_iter().filter(|root| !watched.contains_key(root)).collect()
    };
    for root in missing {
        let app = app.clone();
        let watcher = watch(&root, move |changed| { let _ = app.emit("files-changed", changed); })?;
        state.0.lock().map_err(|e| e.to_string())?.entry(root)
            .or_insert(Watched { _watcher: watcher, windows: HashSet::new() }).windows.insert(label.clone());
    }
    Ok(())
}

pub fn close_window(state: &Watchers, label: &str) {
    if let Ok(mut watched) = state.0.lock() {
        watched.values_mut().for_each(|entry| { entry.windows.remove(label); });
        watched.retain(|_, entry| !entry.windows.is_empty());
    }
}

/// What a changed path means for the page: a file, a git state change, or nothing (build output, packages, git's objects).
#[derive(PartialEq, Debug)]
enum Kind { File, Git, Skip }
fn kind(path: &Path, git_dir: Option<&Path>) -> Kind {
    let in_git = git_dir.and_then(|g| path.strip_prefix(g).ok()).map(Path::to_path_buf).or_else(|| {
        let mut parts = path.components();
        parts.by_ref().any(|c| c.as_os_str() == ".git").then(|| parts.as_path().to_path_buf())
    });
    if let Some(rest) = in_git {
        let first = rest.components().next().map(|c| c.as_os_str().to_string_lossy().into_owned()).unwrap_or_default();
        let lock = path.extension().is_some_and(|e| e == "lock");
        return if !lock && matches!(first.as_str(), "HEAD" | "index" | "refs" | "packed-refs" | "MERGE_HEAD" | "FETCH_HEAD") { Kind::Git } else { Kind::Skip };
    }
    if path.components().any(|c| matches!(c.as_os_str().to_str(), Some("node_modules" | "target" | "__pycache__"))) { return Kind::Skip; }
    Kind::File
}

fn watch(root: &str, mut send: impl FnMut(Changed) + Send + 'static) -> Result<notify::RecommendedWatcher, String> {
    let (tx, rx) = mpsc::channel::<notify::Result<notify::Event>>();
    let mut watcher = notify::recommended_watcher(tx).map_err(|e| e.to_string())?;
    watcher.watch(Path::new(root), RecursiveMode::Recursive).map_err(|e| e.to_string())?;
    // An open folder can sit deep inside its repository; the branch and the index live further up.
    let git_dir = crate::workspace::git_dir(root);
    if let Some(dir) = git_dir.as_ref().filter(|dir| !dir.starts_with(root)) {
        let _ = watcher.watch(dir, RecursiveMode::NonRecursive);
        let _ = watcher.watch(&dir.join("refs"), RecursiveMode::Recursive);
    }
    let root = root.to_string();
    std::thread::spawn(move || {
        while let Ok(first) = rx.recv() {
            let mut paths = BTreeSet::new();
            let (mut git, mut lost) = (false, false);
            let mut add = |event: notify::Result<notify::Event>| match event {
                Ok(event) if event.kind.is_access() => {}
                Ok(event) => {
                    lost |= event.need_rescan();
                    for path in event.paths {
                        match kind(&path, git_dir.as_deref()) {
                            Kind::File => { if paths.len() <= MANY { paths.insert(plain(&path)); } }
                            Kind::Git => git = true,
                            Kind::Skip => {}
                        }
                    }
                }
                Err(_) => lost = true,
            };
            add(first);
            // A steady stream still reports about once a second.
            let limit = std::time::Instant::now() + Duration::from_secs(1);
            while std::time::Instant::now() < limit {
                match rx.recv_timeout(QUIET) { Ok(event) => add(event), Err(_) => break }
            }
            let many = lost || paths.len() > MANY;
            if git || many || !paths.is_empty() {
                send(Changed { root: root.clone(), paths: if many { vec![] } else { paths.into_iter().collect() }, many, git });
            }
        }
    });
    Ok(watcher)
}

// ---------- Unsaved text, kept for after a crash ----------

fn backup_file(path: &str) -> Result<PathBuf, String> {
    let base = std::env::var_os("LOCALAPPDATA").ok_or("LOCALAPPDATA is not set.")?;
    // FNV-1a: only a stable file name for the path, nothing secret.
    let hash = path.replace('/', "\\").to_lowercase().bytes().fold(0xcbf2_9ce4_8422_2325u64, |h, b| (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3));
    Ok(PathBuf::from(base).join("Vmux").join("backups").join(format!("{hash:016x}.json")))
}

/// Keeps the unsaved text of a file. None drops the copy: the file was saved or its changes were discarded.
#[tauri::command]
pub async fn backup_write(path: String, text: Option<String>) -> Result<(), String> {
    let file = backup_file(&path)?;
    let Some(text) = text else { let _ = std::fs::remove_file(file); return Ok(()); };
    if let Some(dir) = file.parent() { std::fs::create_dir_all(dir).map_err(|e| e.to_string())?; }
    // Written beside and then renamed, so a crash in the middle leaves the last whole copy.
    let fresh = file.with_extension("tmp");
    std::fs::write(&fresh, serde_json::json!({ "path": path, "text": text }).to_string()).map_err(|e| e.to_string())?;
    std::fs::rename(&fresh, &file).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn backup_read(path: String) -> Result<Option<String>, String> {
    let Ok(text) = std::fs::read_to_string(backup_file(&path)?) else { return Ok(None) };
    let value: serde_json::Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    let same = value["path"].as_str().is_some_and(|p| p.replace('/', "\\").eq_ignore_ascii_case(&path.replace('/', "\\")));
    Ok(value["text"].as_str().filter(|_| same).map(String::from))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};
    use tauri::async_runtime::block_on;
    static NEXT: AtomicU32 = AtomicU32::new(0);
    struct Folder(PathBuf);
    impl Folder {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("vmux-files-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
            std::fs::create_dir(&path).unwrap();
            Self(PathBuf::from(plain(&std::fs::canonicalize(path).unwrap())))
        }
        fn root(&self) -> String { self.0.display().to_string() }
        fn at(&self, path: &str) -> String { self.0.join(path).display().to_string() }
    }
    impl Drop for Folder { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); } }

    #[test]
    fn creates_moves_and_copies_only_inside_the_folder() {
        let f = Folder::new();
        let made = block_on(create_entry(f.root(), f.root(), "src/deep/a.ts".into(), false)).unwrap();
        assert_eq!(made, f.at("src\\deep\\a.ts"));
        assert!(block_on(create_entry(f.root(), f.root(), "src/deep/a.ts".into(), false)).is_err());
        for bad in ["../out.ts", "", "a:b", "con.txt", "end."] {
            assert!(block_on(create_entry(f.root(), f.root(), bad.into(), false)).is_err(), "{bad}");
        }
        std::fs::write(&made, "one").unwrap();
        let copy = block_on(copy_entry(f.root(), made.clone(), None, None)).unwrap();
        assert_eq!(copy, f.at("src\\deep\\a copy.ts"));
        assert_eq!(std::fs::read_to_string(&copy).unwrap(), "one");
        // Never over another file, but a change of case only is a rename.
        assert!(block_on(move_entry(f.root(), copy, None, made.clone())).is_err());
        let upper = block_on(move_entry(f.root(), made, None, f.at("src\\deep\\A.ts"))).unwrap();
        assert!(std::fs::read_dir(f.0.join("src\\deep")).unwrap().flatten().any(|e| e.file_name() == "A.ts"), "{upper}");
        assert!(block_on(move_entry(f.root(), f.at("src"), None, f.at("src\\deep\\src"))).is_err());
        assert!(block_on(move_entry(f.root(), upper, None, std::env::temp_dir().join("out.ts").display().to_string())).is_err());
        let folder = block_on(copy_entry(f.root(), f.at("src"), None, None)).unwrap();
        assert!(Path::new(&folder).join("deep\\A.ts").is_file());
        assert!(block_on(copy_entry(f.root(), f.at("src"), None, Some(f.at("src\\deep")))).is_err());
        assert!(block_on(trash_entries(f.root(), vec![f.root()])).is_err());
    }

    #[test]
    fn deletes_to_the_recycle_bin() {
        let f = Folder::new();
        std::fs::write(f.0.join("bye bye.txt"), "x").unwrap();
        std::fs::create_dir(f.0.join("folder")).unwrap();
        block_on(trash_entries(f.root(), vec![f.at("bye bye.txt"), f.at("folder")])).unwrap();
        assert!(!f.0.join("bye bye.txt").exists() && !f.0.join("folder").exists());
        assert!(block_on(trash_entries(f.root(), vec![f.at("bye bye.txt")])).is_err());
    }

    #[test]
    fn reports_changes_together_and_skips_noise() {
        let f = Folder::new();
        for dir in ["node_modules", ".git", "src"] { std::fs::create_dir(f.0.join(dir)).unwrap(); }
        let (tx, rx) = mpsc::channel();
        let _watcher = watch(&f.root(), move |changed| { let _ = tx.send(changed); }).unwrap();
        std::fs::write(f.0.join("node_modules\\x.js"), "x").unwrap();
        std::fs::write(f.0.join("src\\a.ts"), "x").unwrap();
        std::fs::write(f.0.join("src\\b.ts"), "x").unwrap();
        std::fs::write(f.0.join(".git\\HEAD"), "ref").unwrap();
        let changed = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(changed.git && !changed.many);
        assert!(changed.paths.contains(&f.at("src\\a.ts")) && changed.paths.contains(&f.at("src\\b.ts")));
        assert!(!changed.paths.iter().any(|p| p.contains("node_modules") || p.contains(".git")));
        for i in 0..MANY + 50 { std::fs::write(f.0.join(format!("src\\n{i}")), "x").unwrap(); }
        assert!((0..4).any(|_| rx.recv_timeout(Duration::from_secs(5)).is_ok_and(|c| c.many && c.paths.is_empty())));
    }

    #[test]
    fn unsaved_text_survives_and_can_be_dropped() {
        let path = format!("C:/vmux-test/{}.md", std::process::id());
        block_on(backup_write(path.clone(), Some("draft".into()))).unwrap();
        assert_eq!(block_on(backup_read(path.replace('/', "\\"))).unwrap().as_deref(), Some("draft"));
        block_on(backup_write(path.clone(), None)).unwrap();
        assert_eq!(block_on(backup_read(path)).unwrap(), None);
    }
}
