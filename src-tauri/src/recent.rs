// Projects opened in other editors, read from the recent-project lists those editors keep. Nothing is written.
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const MAX_PROJECTS: usize = 60;

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Project {
    path: String,
    editor: String,
    /// Last use in that editor, in milliseconds since 1970.
    opened: u64,
}

/// VS Code and the editors built on it (Cursor, Windsurf, VSCodium and others) share one storage layout; Zed has its own.
#[tauri::command]
pub async fn editor_projects() -> Vec<Project> {
    let folder = |name: &str| std::env::var_os(name).map(PathBuf::from);
    let mut found = folder("APPDATA").map(|dir| vscode_family(&dir)).unwrap_or_default();
    if let Some(local) = folder("LOCALAPPDATA") {
        for (channel, name) in [("stable", "Zed"), ("preview", "Zed Preview")] {
            found.extend(zed::projects(&local.join(format!(r"Zed\db\0-{channel}\db.sqlite")), name));
        }
    }
    newest(found)
}

/// One entry per folder that still exists, most recent first.
fn newest(mut found: Vec<Project>) -> Vec<Project> {
    found.sort_by_key(|p| std::cmp::Reverse(p.opened));
    let mut seen = std::collections::HashSet::new();
    found.retain(|p| seen.insert(p.path.to_lowercase()));
    found.into_iter().filter(|p| Path::new(&p.path).is_dir()).take(MAX_PROJECTS).collect()
}

fn vscode_family(roaming: &Path) -> Vec<Project> {
    let mut found: HashMap<(String, String), u64> = HashMap::new();
    for app in std::fs::read_dir(roaming).into_iter().flatten().flatten() {
        let Ok(storage) = std::fs::read_dir(app.path().join(r"User\workspaceStorage")) else { continue };
        let dir = app.file_name().to_string_lossy().into_owned();
        let editor = match dir.strip_prefix("Code") { Some(rest) => format!("VS Code{}", rest.replace(" - ", " ")), None => dir };
        for entry in storage.flatten() {
            let file = entry.path().join("workspace.json");
            let Some(path) = std::fs::read_to_string(&file).ok()
                .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
                .and_then(|value| local_path(value.get("folder")?.as_str()?)) else { continue };
            // The state file changes on use; workspace.json only when the folder was first opened.
            let used = modified(&entry.path().join("state.vscdb")).or_else(|| modified(&file)).unwrap_or(0);
            let last = found.entry((path, editor.clone())).or_default();
            *last = used.max(*last);
        }
    }
    found.into_iter().map(|((path, editor), opened)| Project { path, editor, opened }).collect()
}

fn modified(path: &Path) -> Option<u64> {
    let time: SystemTime = std::fs::metadata(path).ok()?.modified().ok()?;
    Some(time.duration_since(UNIX_EPOCH).unwrap_or(Duration::ZERO).as_millis() as u64)
}

/// `file:///c%3A/Work/My%20App` as a Windows path. Remote folders and network shares are left out.
fn local_path(uri: &str) -> Option<String> {
    let raw = uri.strip_prefix("file:///")?.as_bytes();
    let mut bytes = Vec::with_capacity(raw.len());
    let mut i = 0;
    while i < raw.len() {
        let code = (raw[i] == b'%').then(|| raw.get(i + 1..i + 3)).flatten()
            .and_then(|hex| std::str::from_utf8(hex).ok()).and_then(|hex| u8::from_str_radix(hex, 16).ok());
        bytes.push(code.unwrap_or(raw[i]));
        i += if code.is_some() { 3 } else { 1 };
    }
    drive_path(&String::from_utf8(bytes).ok()?)
}

fn drive_path(path: &str) -> Option<String> {
    let path = path.replace('/', "\\");
    let bytes = path.as_bytes();
    if bytes.len() < 3 || !bytes[0].is_ascii_alphabetic() || bytes[1] != b':' || bytes[2] != b'\\' { return None; }
    let rest = path[1..].trim_end_matches('\\');
    Some(format!("{}{}{}", bytes[0].to_ascii_uppercase() as char, rest, if rest == ":" { "\\" } else { "" }))
}

#[cfg(not(windows))]
mod zed {
    pub fn projects(_: &std::path::Path, _: &str) -> Vec<super::Project> { Vec::new() }
}

/// Zed keeps its projects in a SQLite file. Windows ships SQLite (winsqlite3.dll), so no library is added for it.
#[cfg(windows)]
mod zed {
    use super::{drive_path, Project};
    use std::ffi::{c_char, c_int, c_void, CStr, CString};
    use std::path::Path;
    use std::ptr::{null, null_mut};

    #[link(name = "winsqlite3", kind = "raw-dylib")]
    extern "system" {
        fn sqlite3_open_v2(file: *const c_char, db: *mut *mut c_void, flags: c_int, vfs: *const c_char) -> c_int;
        fn sqlite3_busy_timeout(db: *mut c_void, ms: c_int) -> c_int;
        fn sqlite3_prepare_v2(db: *mut c_void, sql: *const c_char, len: c_int, statement: *mut *mut c_void, tail: *mut *const c_char) -> c_int;
        fn sqlite3_step(statement: *mut c_void) -> c_int;
        fn sqlite3_column_text(statement: *mut c_void, column: c_int) -> *const c_char;
        fn sqlite3_column_int64(statement: *mut c_void, column: c_int) -> i64;
        fn sqlite3_finalize(statement: *mut c_void) -> c_int;
        fn sqlite3_close(db: *mut c_void) -> c_int;
    }
    const OK: c_int = 0;
    const ROW: c_int = 100;
    const READ_ONLY: c_int = 1;

    pub fn projects(file: &Path, editor: &str) -> Vec<Project> {
        let mut found = Vec::new();
        let Some(name) = file.to_str().and_then(|path| CString::new(path).ok()) else { return found };
        if !file.is_file() { return found; }
        // SAFETY: every pointer comes from SQLite and is used only between open and close, on this thread.
        unsafe {
            let mut db = null_mut();
            if sqlite3_open_v2(name.as_ptr(), &mut db, READ_ONLY, null()) == OK {
                sqlite3_busy_timeout(db, 500);
                // Remote projects are left out. The column for them changed its name between Zed versions.
                for remote in ["remote_connection_id", "ssh_connection_id"] {
                    let sql = CString::new(format!("SELECT paths, CAST(strftime('%s', timestamp) AS INTEGER) FROM workspaces WHERE paths <> '' AND {remote} IS NULL")).unwrap_or_default();
                    let mut statement = null_mut();
                    if sqlite3_prepare_v2(db, sql.as_ptr(), -1, &mut statement, null_mut()) != OK { continue; }
                    while sqlite3_step(statement) == ROW {
                        let text = sqlite3_column_text(statement, 0);
                        if text.is_null() { continue; }
                        let opened = sqlite3_column_int64(statement, 1).max(0) as u64 * 1000;
                        // One project can hold several folders, one per line.
                        found.extend(CStr::from_ptr(text).to_string_lossy().lines().filter_map(drive_path)
                            .map(|path| Project { path, editor: editor.into(), opened }));
                    }
                    sqlite3_finalize(statement);
                    break;
                }
            }
            sqlite3_close(db);
        }
        found
    }

    #[cfg(test)]
    pub fn run(file: &Path, sql: &str) {
        let (name, sql) = (CString::new(file.to_str().unwrap()).unwrap(), CString::new(sql).unwrap());
        unsafe {
            let mut db = null_mut();
            assert_eq!(sqlite3_open_v2(name.as_ptr(), &mut db, 2 | 4, null()), OK);
            let mut next = sql.as_ptr();
            while *next != 0 {
                let mut statement = null_mut();
                assert_eq!(sqlite3_prepare_v2(db, next, -1, &mut statement, &mut next), OK);
                assert_eq!(sqlite3_step(statement), 101);
                sqlite3_finalize(statement);
            }
            sqlite3_close(db);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("vmux-recent-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn reads_folder_addresses() {
        assert_eq!(local_path("file:///c%3A/Work/My%20App").as_deref(), Some(r"C:\Work\My App"));
        assert_eq!(local_path("file:///d%3A/%E0%AA%95/").as_deref(), Some("D:\\\u{a95}"));
        assert_eq!(local_path("file:///c%3A/").as_deref(), Some(r"C:\"));
        for other in ["vscode-remote://wsl%2Bubuntu/home/me", "file://server/share", "file:///home/me", "file:///%", ""] {
            assert_eq!(local_path(other), None, "{other}");
        }
    }

    #[test]
    fn finds_projects_of_every_editor_built_on_vs_code() {
        let root = folder("code");
        let project = root.join("My App");
        std::fs::create_dir_all(&project).unwrap();
        let uri = |path: &Path| format!("file:///{}", path.display().to_string().replace('\\', "/").replace(':', "%3A").replace(' ', "%20"));
        for (app, id, text) in [
            ("Code", "a", format!(r#"{{"folder":"{}"}}"#, uri(&project))),
            ("Cursor", "b", format!(r#"{{"folder":"{}"}}"#, uri(&root))),
            ("Code - Insiders", "c", format!(r#"{{"folder":"{}"}}"#, uri(&root.join("deleted")))),
            ("Cursor", "d", "not json".into()),
            ("Cursor", "e", r#"{"workspace":"file:///c%3A/x.code-workspace"}"#.into()),
        ] {
            let dir = root.join(app).join(r"User\workspaceStorage").join(id);
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("workspace.json"), text).unwrap();
        }
        let all = vscode_family(&root);
        assert_eq!(all.len(), 3, "{all:?}");
        assert!(all.iter().any(|p| p.editor == "VS Code Insiders"));
        let kept = newest(all);
        let mut editors: Vec<_> = kept.iter().map(|p| p.editor.as_str()).collect();
        editors.sort();
        assert_eq!(editors, ["Cursor", "VS Code"], "a deleted folder is left out");
        assert!(kept.iter().all(|p| p.opened > 0));
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn finds_zed_projects_in_old_and_new_databases() {
        let root = folder("zed");
        for remote in ["remote_connection_id", "ssh_connection_id"] {
            let file = root.join(format!("{remote}.sqlite"));
            zed::run(&file, &format!("CREATE TABLE workspaces(workspace_id INTEGER PRIMARY KEY, paths TEXT, {remote} INTEGER, timestamp TEXT);\
                INSERT INTO workspaces VALUES (1, 'C:\\One' || char(10) || 'C:\\Two', NULL, '2026-01-02 03:04:05');\
                INSERT INTO workspaces VALUES (2, '/home/me', 7, '2026-01-02 03:04:05');\
                INSERT INTO workspaces VALUES (3, NULL, NULL, '2026-01-02 03:04:05');"));
            let found = zed::projects(&file, "Zed");
            assert_eq!(found.iter().map(|p| p.path.as_str()).collect::<Vec<_>>(), [r"C:\One", r"C:\Two"], "{remote}");
            assert_eq!(found[0].opened, 1_767_323_045_000);
        }
        std::fs::write(root.join("broken.sqlite"), "not a database").unwrap();
        assert!(zed::projects(&root.join("broken.sqlite"), "Zed").is_empty());
        assert!(zed::projects(&root.join("none.sqlite"), "Zed").is_empty());
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    #[ignore = "reads this computer's own editors"]
    fn this_computer() { for p in tauri::async_runtime::block_on(editor_projects()) { println!("{} {} {}", p.editor, p.opened, p.path); } }
}
