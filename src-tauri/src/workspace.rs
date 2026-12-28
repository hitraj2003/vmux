// Folder, file and git commands for the explorer, Go to file and source control views.
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::collections::HashSet;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

const MAX_FILES: usize = 50_000;
/// The editor stays quick well past this; the page and the shell exchange the whole text.
const MAX_TEXT: u64 = 10 * 1024 * 1024;
const MAX_PREVIEW: u64 = 2 * 1024 * 1024;

#[derive(Serialize)]
pub struct Entry {
    name: String,
    path: String,
    dir: bool,
}

pub fn inside(root: &str, path: &str) -> Result<PathBuf, String> {
    let root = std::fs::canonicalize(root).map_err(|e| e.to_string())?;
    let path = std::fs::canonicalize(path).map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound { format!("FILE_NOT_FOUND: {e}") } else { e.to_string() }
    })?;
    if path.starts_with(&root) { Ok(path) } else { Err("Path is outside the open folder.".into()) }
}

/// The path as people and other programs write it, without the prefix Windows adds to a resolved path.
pub fn plain(path: &Path) -> String {
    let text = path.display().to_string();
    match text.strip_prefix(r"\\?\UNC\") {
        Some(share) => format!(r"\\{share}"),
        None => text.strip_prefix(r"\\?\").unwrap_or(&text).to_string(),
    }
}

#[test]
fn plain_paths_keep_network_shares() {
    assert_eq!(plain(Path::new(r"\\?\C:\a\b.txt")), r"C:\a\b.txt");
    assert_eq!(plain(Path::new(r"\\?\UNC\server\share\a.txt")), r"\\server\share\a.txt");
    assert_eq!(plain(Path::new(r"\\server\share\a.txt")), r"\\server\share\a.txt");
}

/// One directory level, folders first. Hidden and ignored entries follow .gitignore.
#[tauri::command]
pub async fn list_dir(root: String, path: String) -> Result<Vec<Entry>, String> {
    let dir = inside(&root, &path)?;
    let mut entries: Vec<Entry> = ignore::WalkBuilder::new(&dir)
        .max_depth(Some(1))
        .hidden(false)
        .filter_entry(|e| e.file_name() != ".git")
        .build()
        .filter_map(Result::ok)
        .filter(|e| e.depth() == 1)
        .map(|e| Entry {
            name: e.file_name().to_string_lossy().into_owned(),
            path: plain(e.path()),
            dir: e.file_type().is_some_and(|t| t.is_dir()),
        })
        .collect();
    entries.sort_by(|a, b| b.dir.cmp(&a.dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(entries)
}

/// Every file in the folder, relative paths, respecting .gitignore. Used by Go to file.
#[tauri::command]
pub async fn list_files(root: String) -> Result<Vec<String>, String> {
    let base = PathBuf::from(&root);
    let files = ignore::WalkBuilder::new(&base)
        .hidden(false)
        .filter_entry(|e| e.file_name() != ".git")
        .build()
        .filter_map(Result::ok)
        .filter(|e| e.file_type().is_some_and(|t| t.is_file()))
        .take(MAX_FILES)
        .filter_map(|e| e.path().strip_prefix(&base).ok().map(|p| p.display().to_string()))
        .collect();
    Ok(files)
}

/// Image as a data URL for the image viewer. Up to 50 MB.
#[tauri::command]
pub async fn read_image(root: String, path: String) -> Result<String, String> {
    let file = inside(&root, &path)?;
    let size = std::fs::metadata(&file).map_err(|e| e.to_string())?.len();
    if size > 50 * 1024 * 1024 {
        return Err(format!("Image is {} MB. The viewer opens images up to 50 MB.", size / 1024 / 1024));
    }
    let bytes = std::fs::read(&file).map_err(|e| e.to_string())?;
    let ext = file.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    let mime = match ext.as_str() {
        "png" => "image/png", "jpg" | "jpeg" | "jfif" => "image/jpeg", "gif" => "image/gif", "webp" => "image/webp",
        "svg" => "image/svg+xml", "bmp" => "image/bmp", "ico" => "image/x-icon", "avif" => "image/avif", "tif" | "tiff" => "image/tiff",
        _ => "application/octet-stream",
    };
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len() * 4 / 3 + 64);
    out.push_str("data:"); out.push_str(mime); out.push_str(";base64,");
    for chunk in bytes.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = ((b[0] as u32) << 16) | ((b[1] as u32) << 8) | b[2] as u32;
        out.push(TABLE[(n >> 18) as usize & 63] as char);
        out.push(TABLE[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { TABLE[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[n as usize & 63] as char } else { '=' });
    }
    Ok(out)
}

#[tauri::command]
pub async fn read_text(root: String, path: String) -> Result<String, String> {
    let file = inside(&root, &path)?;
    let size = std::fs::metadata(&file).map_err(|e| e.to_string())?.len();
    if size > MAX_TEXT {
        return Err(format!("File is {} MB. The editor opens files up to 10 MB.", size / 1024 / 1024));
    }
    let bytes = std::fs::read(&file).map_err(|e| e.to_string())?;
    if bytes.iter().take(8000).any(|b| *b == 0) {
        return Err("Binary file. Open it with another app.".into());
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

#[derive(Serialize)]
pub struct Source { path: String, real: String, text: String }
#[derive(Serialize, Default)]
pub struct Sources { files: Vec<Source>, dirs: Vec<(String, Vec<String>)> }

/// Many small text files at once, for the TypeScript service: it asks for every place a dependency's types could be,
/// so a path that is not a file is left out and is not an error. `dirs` lists the folders inside each given folder.
#[tauri::command]
pub async fn read_files(root: String, paths: Vec<String>, dirs: Vec<String>) -> Result<Sources, String> {
    const MAX_SOURCE: u64 = 4 * 1024 * 1024;
    let root = std::fs::canonicalize(root).map_err(|e| e.to_string())?;
    let mut found = Sources::default();
    for path in paths {
        let Ok(real) = std::fs::canonicalize(&path) else { continue };
        if !real.starts_with(&root) || !std::fs::metadata(&real).is_ok_and(|m| m.is_file() && m.len() <= MAX_SOURCE) { continue; }
        let Ok(text) = std::fs::read_to_string(&real) else { continue };
        found.files.push(Source { path, real: plain(&real), text });
    }
    for dir in dirs {
        let Ok(real) = std::fs::canonicalize(&dir) else { continue };
        if !real.starts_with(&root) { continue; }
        let Ok(entries) = std::fs::read_dir(&real) else { continue };
        let names = entries.flatten().filter(|e| e.path().is_dir()).map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        found.dirs.push((dir, names));
    }
    Ok(found)
}

/// Creates a new folder (and parents) for a new session.
#[tauri::command]
pub fn create_folder(path: String) -> Result<String, String> {
    let dir = PathBuf::from(&path);
    if dir.exists() {
        return Err("That folder already exists.".into());
    }
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::fs::canonicalize(&dir).map(|p| plain(&p)).map_err(|e| e.to_string())
}

/// Creates a file (and its folders) inside the open folder. An existing file is left alone.
#[tauri::command]
pub fn create_file(root: String, path: String, text: String) -> Result<(), String> {
    let relative = Path::new(&path);
    if !relative.components().all(|c| matches!(c, std::path::Component::Normal(_))) {
        return Err("Path is outside the open folder.".into());
    }
    let file = Path::new(&root).join(relative);
    if file.exists() {
        return Ok(());
    }
    let parent = file.parent().ok_or("No parent folder.")?;
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    inside(&root, &parent.display().to_string())?;
    std::fs::write(&file, text).map_err(|e| e.to_string())
}

/// Opens a file in the app Windows uses for its type.
#[tauri::command]
pub fn open_external(path: String) -> Result<(), String> {
    let path = path.replace('/', "\\");
    if !PathBuf::from(&path).is_file() {
        return Err("File not found.".into());
    }
    let mut command = Command::new("explorer");
    #[cfg(windows)]
    command.raw_arg(format!("\"{path}\""));
    #[cfg(not(windows))]
    command.arg(path);
    command.spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn reveal(path: String) -> Result<(), String> {
    let mut command = Command::new("explorer");
    // Explorer wants only the path quoted; arg() would quote the whole "/select,..." when it has spaces.
    let path = path.replace('/', "\\");
    #[cfg(windows)]
    command.raw_arg(format!("/select,\"{path}\""));
    #[cfg(not(windows))]
    command.arg(path);
    command.spawn().map(|_| ()).map_err(|e| e.to_string())
}

fn git(root: &str, args: &[&str]) -> Result<String, String> {
    let mut command = Command::new("git");
    command.args(args).current_dir(root);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let out = command.output().map_err(|e| format!("git: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

/// Where git keeps this folder's state; None outside a repository.
pub fn git_dir(root: &str) -> Option<PathBuf> {
    git(root, &["rev-parse", "--absolute-git-dir"]).ok().map(|dir| PathBuf::from(dir.trim().replace('/', "\\")))
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Blame { hash: String, author: String, time: i64, subject: String }

/// Who last changed one line of the text in the editor, saved or not. None for a line that is not committed yet.
#[tauri::command]
pub async fn git_blame(root: String, path: String, line: u32, text: String) -> Result<Option<Blame>, String> {
    let file = inside(&root, &path)?;
    let folder = file.parent().ok_or("No parent folder.")?;
    let name = file.file_name().unwrap_or_default().to_string_lossy().into_owned();
    let mut command = Command::new("git");
    command.current_dir(plain(folder)).args(["--literal-pathspecs", "blame", "--porcelain", "--contents", "-", "-L", &format!("{line},{line}"), "--", &name]);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let out = crate::format::run(command, "git", text)?;
    let field = |key: &str| out.lines().find_map(|l| l.strip_prefix(key)).unwrap_or("").to_string();
    let hash = out.split_whitespace().next().unwrap_or("").to_string();
    if hash.is_empty() || hash.chars().all(|c| c == '0') { return Ok(None); }
    Ok(Some(Blame { hash, author: field("author "), time: field("author-time ").parse().unwrap_or(0), subject: field("summary ") }))
}

// Generate the patch on the server, then apply only a selected, unchanged hunk to the index.
fn working_patch(root: &str, path: &str) -> Result<String, String> {
    if !Path::new(path).components().all(|c| matches!(c, std::path::Component::Normal(_))) {
        return Err("Select a path inside the open folder.".into());
    }
    let tracked = !git(root, &["--literal-pathspecs", "ls-files", "--", path])?.is_empty();
    let mut command = Command::new("git");
    command.current_dir(root).args(["--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "--unified=0", "--relative"]);
    if tracked { command.args(["--", path]); }
    else {
        inside(root, &Path::new(root).join(path).display().to_string())?;
        command.args(["--no-index", "--", "/dev/null", path]);
    }
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let out = command.output().map_err(|e| e.to_string())?;
    if !out.status.success() && (tracked || out.status.code() != Some(1)) {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    String::from_utf8(out.stdout).map_err(|_| "Patch is not UTF-8 text.".into())
}

fn select_hunk(patch: &str, index: usize) -> Result<String, String> {
    let starts: Vec<usize> = patch.match_indices("\n@@ ").map(|(i, _)| i + 1).collect();
    let start = *starts.get(index).ok_or("Selected hunk is unavailable.")?;
    let end = starts.get(index + 1).copied().unwrap_or(patch.len());
    if patch.lines().filter(|line| line.starts_with("diff --git ")).count() != 1
        || patch.lines().any(|line| line == "GIT binary patch" || line.starts_with("old mode 120000") || line.starts_with("new mode 120000") || line.starts_with("new file mode 120000") || line.starts_with("deleted file mode 120000")) {
        return Err("Only a text file hunk can be staged.".into());
    }
    Ok(format!("{}{}", &patch[..starts[0]], &patch[start..end]))
}

fn apply_index_patch(root: &str, patch: &str) -> Result<(), String> {
    use std::io::Write;
    use std::process::Stdio;
    let mut command = Command::new("git");
    command.current_dir(root).args(["apply", "--cached", "--unidiff-zero", "--whitespace=nowarn", "-"])
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let mut child = command.spawn().map_err(|e| e.to_string())?;
    let written = child.stdin.take().ok_or("Patch input unavailable.")?.write_all(patch.as_bytes());
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    written.map_err(|e| e.to_string())?;
    if out.status.success() { Ok(()) } else { Err(String::from_utf8_lossy(&out.stderr).trim().into()) }
}

static GIT_MUTATIONS: OnceLock<Mutex<HashSet<PathBuf>>> = OnceLock::new();
struct GitMutation(PathBuf);
impl Drop for GitMutation {
    fn drop(&mut self) {
        if let Ok(mut active) = GIT_MUTATIONS.get_or_init(Default::default).lock() { active.remove(&self.0); }
    }
}
fn git_mutation(root: &str) -> Result<GitMutation, String> {
    let directory = git(root, &["rev-parse", "--path-format=absolute", "--git-common-dir"])?;
    let directory = std::fs::canonicalize(directory.trim()).map_err(|e| e.to_string())?;
    let mut active = GIT_MUTATIONS.get_or_init(Default::default).lock().map_err(|e| e.to_string())?;
    if !active.insert(directory.clone()) { return Err("Another Git operation is running. Try again when it finishes.".into()); }
    Ok(GitMutation(directory))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    path: String,
    /// Two-letter porcelain code: index then worktree, e.g. "M ", " M", "??".
    code: String,
    added: u32,
    removed: u32,
    staged_added: u32,
    staged_removed: u32,
    unstaged_added: u32,
    unstaged_removed: u32,
}

#[derive(Serialize)]
pub struct GitStatus {
    repo: bool,
    branch: String,
    ahead: u32,
    behind: u32,
    changes: Vec<Change>,
}

fn parse_numstat(out: &str) -> std::collections::HashMap<String, (u32, u32)> {
    let mut counts = std::collections::HashMap::new();
    let mut records = out.split('\0');
    while let Some(record) = records.next() {
        let mut cols = record.splitn(3, '\t');
        if let (Some(added), Some(removed), Some(path)) = (cols.next(), cols.next(), cols.next()) {
            let path = if path.is_empty() {
                records.next(); // Rename source; numstat counts belong to the destination.
                match records.next() { Some(path) => path, None => break }
            } else { path };
            counts.insert(path.to_string(), (added.parse().unwrap_or(0), removed.parse().unwrap_or(0)));
        }
    }
    counts
}

#[test]
fn numstat_keeps_rename_destinations_and_binary_counts() {
    let counts = parse_numstat("2\t1\tplain.ts\0");
    assert_eq!(counts.get("plain.ts"), Some(&(2, 1)));
    let counts = parse_numstat("3\t4\t\0old name.ts\0new name.ts\0-\t-\timage.png\0");
    assert_eq!(counts.get("new name.ts"), Some(&(3, 4)));
    assert_eq!(counts.get("image.png"), Some(&(0, 0)));
    assert!(!counts.contains_key("old name.ts"));
}

#[tauri::command]
pub async fn git_status(root: String) -> Result<GitStatus, String> {
    // The open folder can sit inside a bigger repository (e.g. C:\Fig\projects\Vmux in C:\Fig). Porcelain paths are
    // relative to the repository root, so limit status to this folder and strip the folder's prefix: every path
    // the UI gets is relative to the open folder, which is what diff, stage and the file viewer expect.
    let prefix = git(&root, &["rev-parse", "--show-prefix"]).map(|p| p.trim().to_string()).unwrap_or_default();
    let out = match git(&root, &["--no-optional-locks", "status", "--porcelain=v1", "--branch", "-uall", "-z", "--", "."]) {
        Ok(out) => out,
        Err(error) if error.contains("not a git repository") => return Ok(GitStatus { repo: false, branch: String::new(), ahead: 0, behind: 0, changes: vec![] }),
        Err(error) => return Err(error),
    };
    let mut status = GitStatus { repo: true, branch: String::new(), ahead: 0, behind: 0, changes: vec![] };
    let mut parts = out.split('\0').filter(|s| !s.is_empty()).peekable();
    while let Some(part) = parts.next() {
        if let Some(head) = part.strip_prefix("## ") {
            let (name, rest) = head.split_once("...").map_or((head, ""), |(n, r)| (n, r));
            status.branch = name.trim_start_matches("No commits yet on ").to_string();
            for (key, field) in [("ahead ", &mut status.ahead), ("behind ", &mut status.behind)] {
                if let Some(i) = rest.find(key) {
                    *field = rest[i + key.len()..].chars().take_while(char::is_ascii_digit).collect::<String>().parse().unwrap_or(0);
                }
            }
            continue;
        }
        if part.len() < 4 { continue; }
        let code = part[..2].to_string();
        let path = part[3..].strip_prefix(prefix.as_str()).unwrap_or(&part[3..]).to_string();
        if code.starts_with('R') || code.starts_with('C') {
            parts.next(); // original path of a rename
        }
        status.changes.push(Change { path, code, added: 0, removed: 0, staged_added: 0, staged_removed: 0, unstaged_added: 0, unstaged_removed: 0 });
    }
    // Keep the index and working-tree comparisons separate, including rename destinations.
    let unstaged = git(&root, &["diff", "--numstat", "-z", "--relative"]).map(|out| parse_numstat(&out)).unwrap_or_default();
    let staged = git(&root, &["diff", "--cached", "--numstat", "-z", "--relative"]).map(|out| parse_numstat(&out)).unwrap_or_default();
    for change in &mut status.changes {
        let (a, r) = unstaged.get(&change.path).copied().unwrap_or_default();
        (change.unstaged_added, change.unstaged_removed) = (a, r);
        let (a, r) = staged.get(&change.path).copied().unwrap_or_default();
        (change.staged_added, change.staged_removed) = (a, r);
        if change.code == "??" {
            let file = Path::new(&root).join(&change.path);
            if std::fs::metadata(&file).is_ok_and(|m| m.len() < 1024 * 1024) {
                change.unstaged_added = std::fs::read(&file).map(|b| b.iter().filter(|c| **c == b'\n').count() as u32 + u32::from(!b.is_empty() && b.last() != Some(&b'\n'))).unwrap_or(0);
            }
        }
        change.added = change.staged_added + change.unstaged_added;
        change.removed = change.staged_removed + change.unstaged_removed;
    }
    Ok(status)
}

#[tauri::command]
pub async fn git_diff(root: String, path: String, staged: bool) -> Result<String, String> {
    if !staged { return working_patch(&root, &path); }
    git(&root, &["--literal-pathspecs", "diff", "--no-color", "--cached", "--", path.as_str()])
}

#[derive(Deserialize)]
pub struct StageHunk { patch: String, index: usize, before: String, after: String }

#[tauri::command]
pub async fn git_stage(root: String, mut paths: Vec<String>, stage: bool, hunk: Option<StageHunk>) -> Result<(), String> {
    let _operation = git_mutation(&root)?;
    if let Some(hunk) = hunk {
        if !stage || paths.len() != 1 { return Err("Select one working file to stage a hunk.".into()); }
        let patch = working_patch(&root, &paths[0])?;
        if patch != hunk.patch { return Err("Changes moved. Refresh the diff before staging.".into()); }
        let before = git_show(root.clone(), paths[0].clone(), String::new()).await?;
        let after = match std::fs::read_to_string(Path::new(&root).join(&paths[0])) {
            Ok(text) => text,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
            Err(e) => return Err(e.to_string()),
        };
        if before.replace("\r\n", "\n") != hunk.before.replace("\r\n", "\n") || after.replace("\r\n", "\n") != hunk.after.replace("\r\n", "\n") {
            return Err("Changes moved. Refresh the diff before staging.".into());
        }
        let selected = select_hunk(&patch, hunk.index)?;
        return apply_index_patch(&root, &selected);
    }
    if !stage {
        // Resolve both sides here so every caller, including old windows, unstages renames safely.
        let prefix = git(&root, &["rev-parse", "--show-prefix"])?;
        let prefix = prefix.trim();
        let status = git(&root, &["status", "--porcelain=v1", "-z", "--untracked-files=no"])?;
        let mut records = status.split('\0');
        while let Some(record) = records.next() {
            if record.starts_with('R') || record.starts_with('C') {
                if let Some(original) = records.next() {
                    let destination = record.get(3..).unwrap_or("");
                    if paths.iter().any(|p| format!("{prefix}{}", p.replace('\\', "/")) == destination) {
                        // Root-relative pathspec also handles a rename across the open folder boundary.
                        paths.push(format!(":(top,literal){original}"));
                    }
                }
            }
        }
    }
    // Without this Git reads "[id].tsx" as a pattern that also fits "i.tsx".
    for path in paths.iter_mut().filter(|p| !p.starts_with(":(top,literal)")) { path.insert_str(0, ":(literal)"); }
    let mut args: Vec<&str> = if stage { vec!["add", "--"] } else { vec!["restore", "--staged", "--"] };
    args.extend(paths.iter().map(String::as_str));
    git(&root, &args).map(|_| ())
}

#[tauri::command]
pub async fn git_commit(root: String, message: String, all: bool, amend: Option<bool>) -> Result<String, String> {
    let _operation = git_mutation(&root)?;
    let amend = amend.unwrap_or(false);
    if message.trim().is_empty() && !amend {
        return Err("Write a commit message first.".into());
    }
    let mut args = vec!["commit"];
    if all { args.push("-a"); }
    if amend { args.push("--amend"); }
    if message.trim().is_empty() { args.push("--no-edit"); } else { args.extend(["-m", message.as_str()]); }
    git(&root, &args)
}

#[tauri::command]
pub async fn git_staged_diff(root: String) -> Result<String, String> {
    let staged = git(&root, &["diff", "--cached", "--no-color", "--stat", "--patch", "--relative"])?;
    if !staged.trim().is_empty() { return Ok(staged); }
    git(&root, &["diff", "--no-color", "--stat", "--patch", "--relative"])
}

/// Saves a text file inside the open folder (used by the Markdown editor).
#[tauri::command]
pub fn write_text(root: String, path: String, text: String, expected: Option<String>) -> Result<(), String> {
    static WRITES: Mutex<()> = Mutex::new(());
    let _write = WRITES.lock().map_err(|e| e.to_string())?;
    let file = inside(&root, &path)?;
    if let Some(expected) = expected {
        let actual = std::fs::read_to_string(&file).map_err(|e| e.to_string())?;
        if actual != expected { return Err("File changed on disk. Reload or explicitly overwrite.".into()); }
    }
    std::fs::write(&file, text).map_err(|e| e.to_string())
}

/// Settings file: the user's (`%APPDATA%\Vmux\settings.json`) or a folder's (`<folder>\.vmux\settings.json`).
fn settings_file(folder: &Option<String>) -> Result<PathBuf, String> {
    match folder.as_deref().filter(|f| !f.is_empty()) {
        Some(folder) => {
            let folder = PathBuf::from(folder);
            crate::migrate_dir(&folder.join(".wmux"), &folder.join(".vmux"));
            Ok(folder.join(".vmux").join("settings.json"))
        }
        None => {
            let base = PathBuf::from(std::env::var_os("APPDATA").ok_or("APPDATA is not set.")?);
            // Windows names are case-insensitive, so the old folder moves only when it is still named Wmux.
            if std::fs::read_dir(&base).map(|d| d.flatten().any(|e| e.file_name() == "Wmux")).unwrap_or(false) {
                crate::migrate_dir(&base.join("Wmux"), &base.join("Vmux.tmp"));
                crate::migrate_dir(&base.join("Vmux.tmp"), &base.join("Vmux"));
            }
            Ok(base.join("Vmux").join("settings.json"))
        }
    }
}

/// Reads a settings file; a missing file reads as an empty object.
#[tauri::command]
pub fn settings_read(folder: Option<String>) -> Result<String, String> {
    let file = settings_file(&folder)?;
    match std::fs::read_to_string(&file) {
        Ok(text) => Ok(text),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok("{}".into()),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
pub fn settings_write(folder: Option<String>, text: String) -> Result<String, String> {
    let file = settings_file(&folder)?;
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(&file, text).map_err(|e| e.to_string())?;
    Ok(file.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn settings_path(folder: Option<String>) -> Result<String, String> {
    Ok(settings_file(&folder)?.to_string_lossy().into_owned())
}

/// A file's text at a git revision: "HEAD" for the last commit, "" for the staged (index) copy.
/// Missing in that revision (new file) reads as empty.
#[tauri::command]
pub async fn git_show(root: String, path: String, rev: String) -> Result<String, String> {
    if rev.starts_with('-') { return Err("Invalid revision.".into()); }
    let spec = format!("{}:./{}", rev, path.replace(char::from(92), "/"));
    if rev.is_empty() {
        if git(&root, &["--literal-pathspecs", "ls-files", "--stage", "--", &path])?.is_empty() { return Ok(String::new()); }
    } else {
        // Only an unborn HEAD is an absent revision. Invalid refs and repository errors remain errors.
        if git(&root, &["rev-parse", "--verify", &rev]).is_err() {
            if rev == "HEAD" && git(&root, &["symbolic-ref", "HEAD"]).is_ok()
                && git(&root, &["rev-list", "--all"] )?.trim().is_empty() { return Ok(String::new()); }
            return Err(format!("Revision is unavailable: {rev}"));
        }
        if git(&root, &["ls-tree", "-z", &rev, "--", &path])?.is_empty() { return Ok(String::new()); }
    }
    let text = git(&root, &["show", &spec])?;
    if text.len() as u64 > MAX_PREVIEW { return Err("Revision preview is limited to 2 MB.".into()); }
    if text.contains('\0') || text.contains('\u{fffd}') { return Err("Revision is not UTF-8 text.".into()); }
    Ok(text)
}

// ---------- Source control beyond status and commit: branches, sync, discard, stash, history. ----------

#[derive(Serialize)]
pub struct Branch {
    name: String,
    remote: bool,
    current: bool,
    upstream: String,
}

/// Local and remote branches. Remote HEAD aliases are skipped.
#[tauri::command]
pub async fn git_branches(root: String) -> Result<Vec<Branch>, String> {
    let out = git(&root, &["branch", "-a", "--format=%(HEAD)\x1f%(refname)\x1f%(refname:short)\x1f%(upstream:short)"])?;
    Ok(out
        .lines()
        .filter_map(|line| {
            let mut cols = line.split('\x1f');
            let (head, full, short, upstream) = (cols.next()?, cols.next()?, cols.next()?, cols.next().unwrap_or(""));
            if full.ends_with("/HEAD") || short.is_empty() || short.starts_with('(') {
                return None;
            }
            Some(Branch {
                name: short.to_string(),
                remote: full.starts_with("refs/remotes/"),
                current: head == "*",
                upstream: upstream.to_string(),
            })
        })
        .collect())
}

/// Switches branch. `create` makes a new branch from the current commit. A remote branch such as
/// origin/feature switches to a local feature that tracks it, as VS Code does.
#[tauri::command]
pub async fn git_switch(root: String, name: String, create: bool) -> Result<String, String> {
    let _operation = git_mutation(&root)?;
    if create {
        return git(&root, &["switch", "-c", &name]);
    }
    let local = name.split_once('/').filter(|_| {
        git(&root, &["show-ref", "--verify", "--quiet", &format!("refs/remotes/{name}")]).is_ok()
    });
    match local {
        Some((_, branch)) => git(&root, &["switch", branch]).or_else(|_| git(&root, &["switch", "--track", &name])),
        None => git(&root, &["switch", &name]),
    }
}

/// fetch, pull or push. Push sets the upstream the first time.
#[tauri::command]
pub async fn git_sync(root: String, action: String) -> Result<String, String> {
    let _operation = git_mutation(&root)?;
    match action.as_str() {
        "fetch" => git(&root, &["fetch", "--all", "--prune"]),
        "pull" => git(&root, &["pull", "--ff-only"]),
        "push" => {
            let has_upstream = git(&root, &["rev-parse", "--abbrev-ref", "@{u}"]).is_ok();
            if has_upstream { git(&root, &["push"]) } else { git(&root, &["push", "-u", "origin", "HEAD"]) }
        }
        _ => Err(format!("Unknown action: {action}")),
    }
}

/// Throws away working-tree changes. Tracked files go back to their staged or committed copy;
/// untracked files are deleted.
#[tauri::command]
pub async fn git_discard(root: String, paths: Vec<String>, untracked: Vec<String>) -> Result<(), String> {
    let _operation = git_mutation(&root)?;
    if !paths.is_empty() {
        let mut args = vec!["--literal-pathspecs", "restore", "--worktree", "--"];
        args.extend(paths.iter().map(String::as_str));
        git(&root, &args)?;
    }
    if !untracked.is_empty() {
        let mut args = vec!["--literal-pathspecs", "clean", "-f", "--"];
        args.extend(untracked.iter().map(String::as_str));
        git(&root, &args)?;
    }
    Ok(())
}

/// Stash: "push" (with optional message, including untracked files), "pop", or "list".
#[tauri::command]
pub async fn git_stash(root: String, action: String, message: String) -> Result<String, String> {
    let _operation = if action == "list" { None } else { Some(git_mutation(&root)?) };
    match action.as_str() {
        "push" if message.trim().is_empty() => git(&root, &["stash", "push", "-u"]),
        "push" => git(&root, &["stash", "push", "-u", "-m", &message]),
        "pop" => git(&root, &["stash", "pop"]),
        "list" => git(&root, &["stash", "list", "--format=%gd\x1f%s\x1f%cr"]),
        _ => Err(format!("Unknown action: {action}")),
    }
}

#[derive(Serialize)]
pub struct Commit {
    hash: String,
    short: String,
    author: String,
    when: String,
    subject: String,
    refs: String,
    parents: Vec<String>,
}

/// Recent commits that touch the open folder.
#[tauri::command]
pub async fn git_log(root: String, limit: u32, skip: Option<u32>, revision: Option<String>) -> Result<Vec<Commit>, String> {
    let count = format!("-n{}", limit.clamp(1, 500));
    let skip = format!("--skip={}", skip.unwrap_or(0));
    let revision = revision.as_deref().unwrap_or("HEAD");
    if revision.starts_with('-') { return Err("Invalid history revision.".into()); }
    let out = git(&root, &["log", &count, &skip, "--format=%H\x1f%h\x1f%an\x1f%cr\x1f%s\x1f%D\x1f%P", revision, "--", "."])?;
    Ok(out
        .lines()
        .filter_map(|line| {
            let c: Vec<&str> = line.split('\x1f').collect();
            (c.len() >= 6).then(|| Commit {
                hash: c[0].into(), short: c[1].into(), author: c[2].into(), when: c[3].into(), subject: c[4].into(), refs: c[5].into(),
                parents: c.get(6).unwrap_or(&"").split_whitespace().map(String::from).collect(),
            })
        })
        .collect())
}

/// Files changed against the first parent, limited to the open folder; NUL-delimited status and paths.
#[tauri::command]
pub async fn git_commit_files(root: String, hash: String) -> Result<String, String> {
    if hash.starts_with('-') { return Err("Invalid commit.".into()); }
    git(&root, &["show", "--root", "--first-parent", "--diff-merges=first-parent", "-M", "--name-status", "-z", "--format=", "--relative", &hash, "--", "."])
}

/// Undo the last commit, keeping its changes staged (VS Code's "Undo Last Commit").
#[tauri::command]
pub async fn git_undo_commit(root: String) -> Result<String, String> {
    let _operation = git_mutation(&root)?;
    git(&root, &["reset", "--soft", "HEAD~1"])
}

#[cfg(test)]
mod audit_tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("wmux-w3-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
            std::fs::create_dir(&path).unwrap();
            Self(path)
        }
        fn root(&self) -> String { self.0.to_string_lossy().into_owned() }
        fn git(&self, args: &[&str]) -> String { git(&self.root(), args).unwrap() }
    }
    impl Drop for Fixture { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); } }

    #[test]
    fn stale_file_write_is_rejected() {
        let fixture = Fixture::new();
        let path = fixture.0.join("note.md").to_string_lossy().into_owned();
        std::fs::write(&path, "outside").unwrap();
        assert!(write_text(fixture.root(), path.clone(), "local".into(), Some("old".into())).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "outside");
        write_text(fixture.root(), path.clone(), "local".into(), Some("outside".into())).unwrap();
        assert_eq!(std::fs::read_to_string(path).unwrap(), "local");
    }

    #[test]
    fn blame_reads_unsaved_text() {
        let fixture = Fixture::new();
        fixture.git(&["init"]);
        fixture.git(&["config", "user.name", "W3 test"]);
        fixture.git(&["config", "user.email", "w3@example.invalid"]);
        let path = fixture.0.join("a.txt").to_string_lossy().into_owned();
        std::fs::write(&path, "one\ntwo\n").unwrap();
        fixture.git(&["add", "."]); fixture.git(&["commit", "-m", "first words"]);
        let at = |line| tauri::async_runtime::block_on(git_blame(fixture.root(), path.clone(), line, "new\none\ntwo\n".into())).unwrap();
        assert_eq!(at(1), None);
        assert_eq!(at(2).map(|b| (b.author, b.subject)), Some(("W3 test".into(), "first words".into())));
        assert!(git_dir(&fixture.root()).unwrap().ends_with(".git"));
    }

    #[test]
    fn rename_unstage_and_missing_revision() {
        let fixture = Fixture::new();
        fixture.git(&["init"]);
        fixture.git(&["config", "user.name", "W3 test"]);
        fixture.git(&["config", "user.email", "w3@example.invalid"]);
        std::fs::write(fixture.0.join("old.ts"), "original\n").unwrap();
        fixture.git(&["add", "."]);
        fixture.git(&["commit", "-m", "initial"]);
        fixture.git(&["mv", "old.ts", "new.ts"]);
        tauri::async_runtime::block_on(git_stage(fixture.root(), vec!["new.ts".into()], false, None)).unwrap();
        assert!(fixture.git(&["diff", "--cached", "--name-only"]).is_empty());
        assert_eq!(tauri::async_runtime::block_on(git_show(fixture.root(), "missing.ts".into(), "HEAD".into())).unwrap(), "");
        assert!(tauri::async_runtime::block_on(git_show(fixture.root(), "old.ts".into(), "bad-ref".into())).is_err());
        let guard = git_mutation(&fixture.root()).unwrap();
        assert!(git_mutation(&fixture.root()).is_err());
        drop(guard);
        assert!(git_mutation(&fixture.root()).is_ok());
    }

    /// Next.js names files like "[id].tsx"; to Git that is also a pattern for "i.tsx" and "d.tsx".
    #[test]
    fn names_with_brackets_touch_only_their_own_file() {
        let fixture = Fixture::new();
        let run = tauri::async_runtime::block_on::<std::pin::Pin<Box<dyn std::future::Future<Output = Result<(), String>>>>>;
        let read = |name: &str| std::fs::read_to_string(fixture.0.join(name)).ok();
        let write = |text: &str| for name in ["[id].tsx", "i.tsx"] { std::fs::write(fixture.0.join(name), text).unwrap(); };
        fixture.git(&["init"]);
        fixture.git(&["config", "user.name", "W3 test"]);
        fixture.git(&["config", "user.email", "w3@example.invalid"]);
        fixture.git(&["config", "core.autocrlf", "false"]);
        write("old\n");
        fixture.git(&["add", "."]); fixture.git(&["commit", "-m", "initial"]);
        write("work\n");
        let name = || vec!["[id].tsx".to_string()];
        run(Box::pin(git_stage(fixture.root(), name(), true, None))).unwrap();
        assert_eq!(fixture.git(&["diff", "--cached", "--name-only"]).trim(), "[id].tsx");
        let shown = tauri::async_runtime::block_on(git_diff(fixture.root(), "[id].tsx".into(), true)).unwrap();
        assert!(shown.contains("+work") && !shown.contains("b/i.tsx"));
        fixture.git(&["add", "."]);
        run(Box::pin(git_stage(fixture.root(), name(), false, None))).unwrap();
        assert_eq!(fixture.git(&["diff", "--cached", "--name-only"]).trim(), "i.tsx");
        fixture.git(&["reset"]);
        run(Box::pin(git_discard(fixture.root(), name(), vec![]))).unwrap();
        assert_eq!((read("[id].tsx").unwrap().as_str(), read("i.tsx").unwrap().as_str()), ("old\n", "work\n"));
        std::fs::write(fixture.0.join("[ab].txt"), "x").unwrap();
        std::fs::write(fixture.0.join("a.txt"), "x").unwrap();
        run(Box::pin(git_discard(fixture.root(), vec![], vec!["[ab].txt".into()]))).unwrap();
        assert_eq!((read("[ab].txt"), read("a.txt").is_some()), (None, true));
        run(Box::pin(git_stage(fixture.root(), vec![".".into()], true, None))).unwrap();
    }

    #[test]
    fn selected_hunk_and_stale_patch() {
        let fixture = Fixture::new();
        fixture.git(&["init"]);
        fixture.git(&["config", "user.name", "W3 test"]);
        fixture.git(&["config", "user.email", "w3@example.invalid"]);
        fixture.git(&["config", "core.autocrlf", "false"]);
        let before = (1..=20).map(|i| format!("line {i}\n")).collect::<String>();
        let after = before.replace("line 2\n", "first change\n").replace("line 18\n", "second change\n");
        std::fs::write(fixture.0.join("file.txt"), &before).unwrap();
        fixture.git(&["add", "."]); fixture.git(&["commit", "-m", "initial"]);
        std::fs::write(fixture.0.join("file.txt"), &after).unwrap();
        let patch = working_patch(&fixture.root(), "file.txt").unwrap();
        let hunk = StageHunk { patch: patch.clone(), index: 1, before: before.clone(), after: after.clone() };
        tauri::async_runtime::block_on(git_stage(fixture.root(), vec!["file.txt".into()], true, Some(hunk))).unwrap();
        assert_eq!(fixture.git(&["show", ":file.txt"]), before.replace("line 18\n", "second change\n"));
        assert_eq!(std::fs::read_to_string(fixture.0.join("file.txt")).unwrap(), after);
        let stale = StageHunk { patch, index: 0, before, after };
        assert!(tauri::async_runtime::block_on(git_stage(fixture.root(), vec!["file.txt".into()], true, Some(stale))).is_err());
        std::fs::write(fixture.0.join("new.txt"), "new file\n").unwrap();
        let patch = working_patch(&fixture.root(), "new.txt").unwrap();
        apply_index_patch(&fixture.root(), &select_hunk(&patch, 0).unwrap()).unwrap();
        assert_eq!(fixture.git(&["show", ":new.txt"]), "new file\n");
    }

    #[test]
    fn history_pages_and_renamed_revision_paths() {
        let fixture = Fixture::new();
        fixture.git(&["init"]);
        fixture.git(&["config", "user.name", "W3 test"]);
        fixture.git(&["config", "user.email", "w3@example.invalid"]);
        std::fs::write(fixture.0.join("old.ts"), "export const price = 1;\n").unwrap();
        fixture.git(&["add", "."]); fixture.git(&["commit", "-m", "initial"]);
        fixture.git(&["mv", "old.ts", "new.ts"]); fixture.git(&["commit", "-m", "rename"]);
        let first = tauri::async_runtime::block_on(git_log(fixture.root(), 1, Some(0), None)).unwrap();
        let older = tauri::async_runtime::block_on(git_log(fixture.root(), 1, Some(1), Some(first[0].hash.clone()))).unwrap();
        assert_eq!(first[0].parents, vec![older[0].hash.clone()]);
        assert!(older[0].parents.is_empty());
        let files = tauri::async_runtime::block_on(git_commit_files(fixture.root(), first[0].hash.clone())).unwrap();
        assert!(files.contains("R100\0old.ts\0new.ts\0"));
        let before = tauri::async_runtime::block_on(git_show(fixture.root(), "old.ts".into(), older[0].hash.clone())).unwrap();
        let after = tauri::async_runtime::block_on(git_show(fixture.root(), "new.ts".into(), first[0].hash.clone())).unwrap();
        assert_eq!(before, after);
    }
}

#[test]
fn reads_only_files_inside_the_folder() {
    let base = std::env::temp_dir().join(format!("vmux-read-{}", std::process::id()));
    let root = base.join("root");
    std::fs::create_dir_all(root.join("types/a")).unwrap();
    std::fs::write(root.join("x.ts"), "x").unwrap();
    std::fs::write(base.join("secret.ts"), "no").unwrap();
    let at = |p: &str| root.join(p).display().to_string();
    let found = tauri::async_runtime::block_on(read_files(root.display().to_string(), vec![at("x.ts"), at("missing.ts"), at("types"), at("../secret.ts")], vec![at("types"), at("..")])).unwrap();
    assert_eq!(found.files.iter().map(|f| f.text.as_str()).collect::<Vec<_>>(), ["x"]);
    assert_eq!(found.dirs, [(at("types"), vec!["a".to_string()])]);
    std::fs::remove_dir_all(&base).unwrap();
}
