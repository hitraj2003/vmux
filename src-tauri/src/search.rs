// Search and replace across the open folder.
use crate::workspace::inside;
use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, LazyLock, Mutex};

const MAX_MATCHES: usize = 5000;
const MAX_SIZE: u64 = 5 * 1024 * 1024;
/// Longest piece of a line that is shown.
const SHOWN: usize = 240;

#[derive(Deserialize, Clone, Default)]
#[serde(default)]
pub struct Query { text: String, case: bool, word: bool, regex: bool, include: String, exclude: String, replace: Option<String> }

#[derive(Serialize, Debug)]
pub struct Match {
    line: usize,
    /// Place in the line for the editor: counted from 1, in UTF-16 units.
    column: usize,
    before: String,
    text: String,
    after: String,
    /// What the match becomes, when replacing.
    replaced: Option<String>,
}
#[derive(Serialize, Debug)]
pub struct FileMatches { path: String, matches: Vec<Match> }
#[derive(Serialize, Debug)]
pub struct Found { files: Vec<FileMatches>, total: usize, truncated: bool }

fn pattern(query: &Query) -> Result<Regex, String> {
    if query.text.is_empty() { return Err("Type something to search for.".into()); }
    let mut text = if query.regex { query.text.clone() } else { regex::escape(&query.text) };
    if query.word { text = format!(r"\b(?:{text})\b"); }
    RegexBuilder::new(&text).case_insensitive(!query.case).build().map_err(|e| {
        // The parser draws a picture of the mistake; its last line says it in words.
        e.to_string().lines().last().unwrap_or("Not a valid regular expression.").trim_start_matches("error: ").to_string()
    })
}

/// "src, *.ts" as an editor reads it: a plain name means the file or everything in the folder of that name.
fn globs(root: &str, query: &Query) -> Result<ignore::overrides::Override, String> {
    let mut builder = ignore::overrides::OverrideBuilder::new(root);
    for (list, sign) in [(&query.include, ""), (&query.exclude, "!")] {
        for item in list.split(',').map(str::trim).filter(|s| !s.is_empty()) {
            let item = item.replace('\\', "/");
            let item = item.trim_start_matches("./").trim_end_matches('/').trim_start_matches('!');
            for glob in [item.to_string(), format!("{item}/**")] {
                builder.add(&format!("{sign}{glob}")).map_err(|e| e.to_string())?;
            }
        }
    }
    builder.build().map_err(|e| e.to_string())
}

fn cut_start(text: &str, keep: usize) -> String {
    let skip = text.chars().count().saturating_sub(keep);
    if skip == 0 { text.trim_start().to_string() } else { format!("…{}", text.chars().skip(skip).collect::<String>()) }
}
fn cut_end(text: &str, keep: usize) -> String { text.chars().take(keep).collect() }

fn read(file: &Path) -> Option<String> {
    if std::fs::metadata(file).ok()?.len() > MAX_SIZE { return None; }
    let bytes = std::fs::read(file).ok()?;
    if bytes.iter().take(8000).any(|b| *b == 0) { return None; }
    String::from_utf8(bytes).ok()
}

fn replaced(query: &Query, with: &str, captures: &regex::Captures) -> String {
    if !query.regex { return with.to_string(); }
    let mut out = String::new();
    captures.expand(with, &mut out);
    out
}

/// The number of the newest search in a lane.
fn lane(name: String) -> Arc<AtomicU64> {
    static LANES: LazyLock<Mutex<HashMap<String, Arc<AtomicU64>>>> = LazyLock::new(Default::default);
    LANES.lock().unwrap_or_else(|e| e.into_inner()).entry(name).or_default().clone()
}

/// Every match in the folder's text files, following .gitignore. A newer search stops an older one of the same
/// window and `purpose`: looking up a definition must not end the search the user is waiting for.
#[tauri::command]
pub async fn search_files(window: tauri::Webview, root: String, query: Query, purpose: Option<String>) -> Result<Found, String> {
    let latest = lane(format!("{}/{}", window.label(), purpose.unwrap_or_default()));
    let own = latest.fetch_add(1, Ordering::SeqCst) + 1;
    find_all(&root, &query, || latest.load(Ordering::SeqCst) != own)
}

fn find_all(root: &str, query: &Query, stale: impl Fn() -> bool + Sync) -> Result<Found, String> {
    let find = pattern(query)?;
    let files: Mutex<Vec<FileMatches>> = Mutex::new(Vec::new());
    let total = AtomicUsize::new(0);
    let base = Path::new(root);
    ignore::WalkBuilder::new(base)
        .hidden(false)
        .overrides(globs(root, query)?)
        .filter_entry(|e| e.file_name() != ".git")
        .build_parallel()
        .run(|| {
            let (find, files, total, stale) = (&find, &files, &total, &stale);
            Box::new(move |item| {
                if total.load(Ordering::Relaxed) >= MAX_MATCHES || stale() { return ignore::WalkState::Quit; }
                let Ok(item) = item else { return ignore::WalkState::Continue };
                if !item.file_type().is_some_and(|t| t.is_file()) { return ignore::WalkState::Continue; }
                let Some(text) = read(item.path()) else { return ignore::WalkState::Continue };
                let mut matches = Vec::new();
                for (index, line) in text.lines().enumerate() {
                    for captures in find.captures_iter(line) {
                        let at = captures.get(0).unwrap();
                        if at.is_empty() { continue; }
                        matches.push(Match {
                            line: index + 1, column: line[..at.start()].encode_utf16().count() + 1,
                            before: cut_start(&line[..at.start()], 40), text: cut_end(at.as_str(), SHOWN), after: cut_end(&line[at.end()..], SHOWN),
                            replaced: query.replace.as_ref().map(|with| cut_end(&replaced(query, with, &captures), SHOWN)),
                        });
                    }
                    if matches.len() >= MAX_MATCHES { break; }
                }
                if !matches.is_empty() {
                    total.fetch_add(matches.len(), Ordering::Relaxed);
                    let path = item.path().strip_prefix(base).unwrap_or(item.path()).display().to_string();
                    if let Ok(mut files) = files.lock() { files.push(FileMatches { path, matches }); }
                }
                ignore::WalkState::Continue
            })
        });
    if stale() { return Err("STALE".into()); }
    let mut files = files.into_inner().map_err(|e| e.to_string())?;
    files.sort_by_key(|f| f.path.to_lowercase());
    let total = total.into_inner();
    Ok(Found { files, total, truncated: total >= MAX_MATCHES })
}

#[derive(Serialize, Debug)]
pub struct Replaced { path: String, before: String, after: String, count: usize }

/// Replaces every match in these files. The page keeps the old text for Undo.
#[tauri::command]
pub async fn replace_files(root: String, query: Query, paths: Vec<String>) -> Result<Vec<Replaced>, String> {
    let find = pattern(&query)?;
    let with = query.replace.clone().unwrap_or_default();
    // Every file is read and changed in memory first: a file that can't be read stops the whole replacement.
    let mut plans = Vec::new();
    for path in paths {
        let file = inside(&root, &Path::new(&root).join(&path).display().to_string())?;
        let before = read(&file).ok_or_else(|| format!("{path} can't be read as text."))?;
        let (mut after, mut count) = (String::with_capacity(before.len()), 0);
        for whole in before.split_inclusive('\n') {
            let line = whole.trim_end_matches('\n').trim_end_matches('\r');
            let mut end = 0;
            for captures in find.captures_iter(line) {
                let at = captures.get(0).unwrap();
                if at.is_empty() { continue; }
                after.push_str(&line[end..at.start()]);
                after.push_str(&replaced(&query, &with, &captures));
                end = at.end();
                count += 1;
            }
            after.push_str(&whole[end..]);
        }
        if count > 0 { plans.push((file, Replaced { path, before, after, count })); }
    }
    let mut done = Vec::new();
    for (file, plan) in plans {
        if let Err(e) = std::fs::write(&file, &plan.after) {
            let names: Vec<&str> = done.iter().map(|d: &Replaced| d.path.as_str()).collect();
            return Err(format!("{} could not be written: {e}. {}", plan.path, if names.is_empty() { "Nothing was changed.".into() } else { format!("Already changed: {}.", names.join(", ")) }));
        }
        done.push(plan);
    }
    Ok(done)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn folder(name: &str) -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!("vmux-search-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(path.join("src/deep")).unwrap();
        std::fs::create_dir_all(path.join("docs")).unwrap();
        std::fs::write(path.join("src/a.ts"), "const Price = 1;\r\nprice(\"é\", price);\r\n").unwrap();
        std::fs::write(path.join("src/deep/b.js"), "price\npricey\n").unwrap();
        std::fs::write(path.join("docs/c.md"), "price\n").unwrap();
        std::fs::write(path.join("d.bin"), b"price\0").unwrap();
        path
    }
    fn paths(found: &Found) -> Vec<String> { found.files.iter().map(|f| f.path.replace('\\', "/")).collect() }

    #[test]
    fn finds_with_options_and_globs() {
        let dir = folder("find");
        let root = dir.display().to_string();
        let all = find_all(&root, &Query { text: "price".into(), ..Default::default() }, || false).unwrap();
        assert_eq!((all.total, paths(&all)), (6, vec!["docs/c.md".to_string(), "src/a.ts".into(), "src/deep/b.js".into()]));
        let second = &all.files[1].matches[2];
        assert_eq!((second.line, second.column, second.before.as_str(), second.after.as_str()), (2, 12, "price(\"é\", ", ");"));
        let word = find_all(&root, &Query { text: "price".into(), word: true, case: true, ..Default::default() }, || false).unwrap();
        assert_eq!(word.total, 4);
        let only = |include: &str, exclude: &str| paths(&find_all(&root, &Query { text: "price".into(), include: include.into(), exclude: exclude.into(), ..Default::default() }, || false).unwrap());
        assert_eq!(only("src", ""), ["src/a.ts", "src/deep/b.js"]);
        assert_eq!(only("*.ts, *.md", ""), ["docs/c.md", "src/a.ts"]);
        assert_eq!(only("", "src/deep, *.md"), ["src/a.ts"]);
        assert!(find_all(&root, &Query { text: "(".into(), regex: true, ..Default::default() }, || false).is_err());
        assert_eq!(find_all(&root, &Query { text: "price".into(), ..Default::default() }, || true).unwrap_err(), "STALE");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn searches_of_another_purpose_do_not_stop_each_other() {
        let view = lane("test/".into());
        let own = view.fetch_add(1, Ordering::SeqCst) + 1;
        lane("test/definition".into()).fetch_add(1, Ordering::SeqCst);
        assert_eq!(view.load(Ordering::SeqCst), own);
        lane("test/".into()).fetch_add(1, Ordering::SeqCst);
        assert_ne!(view.load(Ordering::SeqCst), own);
    }

    #[test]
    fn replaces_and_keeps_line_ends() {
        let dir = folder("replace");
        let root = dir.display().to_string();
        let query = Query { text: r"(p)rice\b".into(), regex: true, case: true, replace: Some("${1}aid".into()), ..Default::default() };
        let found = find_all(&root, &query, || false).unwrap();
        assert_eq!(found.files[0].matches[0].replaced.as_deref(), Some("paid"));
        let done = tauri::async_runtime::block_on(replace_files(root.clone(), query, vec!["src/a.ts".into()])).unwrap();
        assert_eq!(done[0].count, 2);
        assert_eq!(std::fs::read_to_string(dir.join("src/a.ts")).unwrap(), "const Price = 1;\r\npaid(\"é\", paid);\r\n");
        assert_eq!(std::fs::read_to_string(dir.join("src/deep/b.js")).unwrap(), "price\npricey\n");
        // Without regex, a dollar sign is only a dollar sign.
        let query = Query { text: "paid".into(), replace: Some("$1".into()), ..Default::default() };
        tauri::async_runtime::block_on(replace_files(root.clone(), query.clone(), vec!["src/a.ts".into()])).unwrap();
        assert!(std::fs::read_to_string(dir.join("src/a.ts")).unwrap().contains("$1(\"é\", $1)"));
        assert!(tauri::async_runtime::block_on(replace_files(root, query, vec!["../x".into()])).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
