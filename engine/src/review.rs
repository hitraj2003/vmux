use crate::util::*;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
};
const MAX_FILE: u64 = 2 * 1024 * 1024;
const MAX_TOTAL: u64 = 40 * 1024 * 1024;
const MAX_LINES: usize = 600;
pub fn store() -> PathBuf {
    std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("Wmux/reviews")
}
#[derive(Clone)]
pub struct Baseline {
    folder: String,
    head: String,
    copies: HashMap<String, Option<Option<Vec<u8>>>>,
    started: f64,
}
fn read(p: &Path) -> Result<Option<Vec<u8>>, String> {
    match fs::read(p) {
        Ok(b) => Ok(Some(b)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}
pub fn begin(folder: &str) -> Option<Baseline> {
    let started = now();
    let head = git(folder, &["rev-parse", "--verify", "-q", "HEAD"]).ok()?;
    let prefix = git(folder, &["rev-parse", "--show-prefix"]).ok()?;
    let status = git(
        folder,
        &[
            "status",
            "--porcelain=v1",
            "-uall",
            "-z",
            "--no-renames",
            "--",
            ".",
        ],
    )
    .ok()?;
    if !prefix.status.success() || !status.status.success() {
        return None;
    }
    let skip = String::from_utf8_lossy(&prefix.stdout).trim().len();
    let mut copies = HashMap::new();
    let mut total = 0;
    for e in status.stdout.split(|b| *b == 0).filter(|e| !e.is_empty()) {
        let name = String::from_utf8_lossy(e.get(3 + skip..)?).into_owned();
        let path = Path::new(folder).join(&name);
        let size = if path.is_file() {
            path.metadata().ok()?.len()
        } else {
            0
        };
        let copy = if !name.ends_with('/') && size <= MAX_FILE && total + size <= MAX_TOTAL {
            total += size;
            Some(read(&path).ok()?)
        } else {
            None
        };
        copies.insert(name, copy);
    }
    Some(Baseline {
        folder: folder.into(),
        head: String::from_utf8_lossy(&head.stdout).trim().into(),
        copies,
        started,
    })
}
fn before(base: &Baseline, name: &str) -> Result<Option<Option<Vec<u8>>>, String> {
    if let Some(copy) = base.copies.get(name) {
        return Ok(copy.clone());
    }
    if base
        .copies
        .keys()
        .any(|k| k.ends_with('/') && name.starts_with(k))
    {
        return Ok(None);
    }
    if !base.head.is_empty() {
        let listed = git(
            &base.folder,
            &["ls-tree", "--name-only", &base.head, "--", name],
        )?;
        if !listed.status.success() {
            return Ok(None);
        }
        if !listed.stdout.is_empty() {
            let shown = git(
                &base.folder,
                &["cat-file", "--filters", &format!("{}:./{name}", base.head)],
            )?;
            return Ok(if shown.status.success() {
                Some(Some(shown.stdout))
            } else {
                None
            });
        }
    }
    let path = Path::new(&base.folder).join(name);
    if git(&base.folder, &["check-ignore", "-q", "--", name])?
        .status
        .code()
        != Some(1)
    {
        return Ok(None);
    }
    if let Ok(m) = path.metadata() {
        let created = m
            .created()
            .or_else(|_| m.modified())
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|t| t.as_secs_f64())
            .unwrap_or(0.);
        if created < base.started - 2. {
            return Ok(None);
        }
    }
    Ok(Some(None))
}
pub fn parse(diff: &str, mut room: usize) -> (Vec<Value>, usize) {
    let mut out: Vec<Value> = vec![];
    for l in diff.split('\n') {
        if l.starts_with("@@ -") {
            if let Some(n) = l
                .split(" +")
                .nth(1)
                .and_then(|s| s.split([',', ' ']).next())
                .and_then(|s| s.parse::<u64>().ok())
            {
                out.push(json!({"start":n,"lines":[]}));
            }
        } else if !out.is_empty() && l.starts_with(['+', '-', ' ']) {
            if room == 0 {
                break;
            }
            room -= 1;
            let kind = match l.as_bytes()[0] {
                b'+' => "add",
                b'-' => "remove",
                _ => "context",
            };
            if let Some(lines) = out.last_mut().and_then(|v| v["lines"].as_array_mut()) {
                lines.push(json!({"type":kind,"text":cut(l[1..].trim_end_matches('\r'),400)}));
            }
        }
    }
    out.retain(|p| p["lines"].as_array().is_some_and(|a| !a.is_empty()));
    (out, room)
}
pub fn hunks(
    old: Option<&[u8]>,
    new: Option<&[u8]>,
    room: usize,
) -> Result<(Vec<Value>, usize), String> {
    let dir = std::env::temp_dir().join(format!("wmux-diff-{}", id()));
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let result = (|| {
        fs::write(dir.join("a"), old.unwrap_or_default()).map_err(|e| e.to_string())?;
        fs::write(dir.join("b"), new.unwrap_or_default()).map_err(|e| e.to_string())?;
        let out = git(
            &dir.to_string_lossy(),
            &[
                "diff",
                "--no-index",
                "--no-color",
                "--no-ext-diff",
                "-U3",
                "--",
                "a",
                "b",
            ],
        )?;
        Ok(parse(&String::from_utf8_lossy(&out.stdout), room))
    })();
    let _ = fs::remove_dir_all(&dir);
    result
}
pub fn finish(base: &Baseline, reported: &[String]) -> Result<Option<Value>, String> {
    finish_in(base, reported, &store())
}
pub fn finish_in(
    base: &Baseline,
    reported: &[String],
    store: &Path,
) -> Result<Option<Value>, String> {
    let root = resolved(&base.folder);
    let folder = store.join(id());
    let mut kept = vec![];
    let mut files = vec![];
    let mut room = MAX_LINES;
    for item in reported {
        let path = resolved(root.join(item));
        let Ok(rel) = path.strip_prefix(&root) else {
            continue;
        };
        let name = rel.to_string_lossy().replace('\\', "/");
        if name.starts_with(".vmux/attachments/") || name.starts_with(".wmux/attachments/") { continue; }
        if kept.iter().any(|e: &Value| e["path"] == name) {
            continue;
        }
        let Some(old) = before(base, &name)? else {
            continue;
        };
        if path.exists()
            && (!path.is_file() || path.metadata().map_err(|e| e.to_string())?.len() > MAX_FILE)
        {
            continue;
        }
        let new = read(&path)?;
        if old == new {
            continue;
        }
        fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
        for (side, bytes) in [("before", &old), ("after", &new)] {
            if let Some(b) = bytes {
                fs::write(folder.join(format!("{}.{side}", kept.len())), b)
                    .map_err(|e| e.to_string())?;
            }
        }
        kept.push(json!({"path":name,"before":old.is_some(),"after":new.is_some()}));
        let (parts, left) = hunks(old.as_deref(), new.as_deref(), room)?;
        room = left;
        files.push(json!({"path":name,"created":old.is_none(),"hunks":parts}));
    }
    if kept.is_empty() {
        return Ok(None);
    }
    write_json(
        folder.join("review.json"),
        &json!({"root":root.to_string_lossy(),"files":kept}),
    )?;
    Ok(Some(
        json!({"review":folder.file_name().unwrap_or_default().to_string_lossy(),"files":files,"cut":room==0}),
    ))
}
pub fn preview(description: &str) -> Option<Value> {
    let (head, body) = description.split_once("\n\n")?;
    let request: Value = serde_json::from_str(body).ok()?;
    let name;
    let created;
    let (parts, room) = if head == "File changes" {
        if request
            .as_object()?
            .keys()
            .any(|k| k != "changes" && k != "reason")
            || request["changes"].as_array()?.len() != 1
        {
            return None;
        }
        let change = &request["changes"][0];
        name = change["path"].as_str()?;
        let kind = if change["kind"].is_object() {
            if !change["kind"]["move_path"].is_null() {
                return None;
            }
            change["kind"]["type"].as_str()?
        } else {
            change["kind"].as_str()?
        };
        created = kind == "add";
        let diff = change["diff"].as_str()?;
        let result = if kind == "update" {
            parse(diff, MAX_LINES)
        } else {
            hunks(
                Some(if created { b"" } else { diff.as_bytes() }),
                Some(if created { diff.as_bytes() } else { b"" }),
                MAX_LINES,
            )
            .ok()?
        };
        (result.0, result.1)
    } else if ["Edit", "MultiEdit", "Write"].contains(&head) {
        name = request["file_path"].as_str()?;
        let p = Path::new(name);
        if p.metadata().is_ok_and(|m| m.len() > MAX_FILE) {
            return None;
        }
        let bytes = read(p).ok()?;
        created = bytes.is_none();
        let old = String::from_utf8(bytes.unwrap_or_default())
            .ok()?
            .replace("\r\n", "\n");
        let mut new = if head == "Write" {
            request["content"].as_str()?.to_string()
        } else {
            old.clone()
        };
        if head != "Write" {
            let edits = if request["edits"].as_array().is_some_and(|a| !a.is_empty()) {
                arr(&request["edits"])
            } else {
                vec![request.clone()]
            };
            for e in edits {
                let a = e["old_string"].as_str()?;
                let b = e["new_string"].as_str()?;
                if a.is_empty() && new.is_empty() {
                    new = b.into();
                } else if a.is_empty() || !new.contains(a) {
                    return None;
                } else {
                    new = new.replacen(
                        a,
                        b,
                        if e["replace_all"] == true {
                            usize::MAX
                        } else {
                            1
                        },
                    );
                }
            }
        }
        let result = hunks(
            Some(old.as_bytes()),
            Some(new.replace("\r\n", "\n").as_bytes()),
            MAX_LINES,
        )
        .ok()?;
        (result.0, result.1)
    } else {
        return None;
    };
    if parts.is_empty()
        || room == 0
        || parts
            .iter()
            .flat_map(|p| arr(&p["lines"]))
            .any(|l| s(&l["text"]).chars().count() >= 400)
    {
        return None;
    }
    Some(json!({"path":name,"created":created,"hunks":parts}))
}
pub fn decide(review: &str, name: &str, rejected: bool) -> Result<(), String> {
    decide_in(review, name, rejected, &store())
}
pub fn decide_in(review: &str, name: &str, rejected: bool, store: &Path) -> Result<(), String> {
    if review.len() != 32
        || !review
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err("Unknown review.".into());
    }
    let folder = store.join(review);
    let data = read_json(folder.join("review.json"));
    let files = arr(&data["files"]);
    let Some((number, e)) = files.iter().enumerate().find(|(_, e)| e["path"] == name) else {
        return Err("The saved copies of this turn are gone.".into());
    };
    let mut content = HashMap::new();
    for side in ["before", "after"] {
        let b = if e[side] == true {
            Some(
                fs::read(folder.join(format!("{number}.{side}")))
                    .map_err(|_| "The saved copies of this turn are gone.".to_string())?,
            )
        } else {
            None
        };
        content.insert(side, b);
    }
    let (now, then) = if rejected {
        ("after", "before")
    } else {
        ("before", "after")
    };
    let path = Path::new(s(&data["root"])).join(name);
    if resolved(&path) != absolute(&path) || read(&path)? != content[now] {
        return Err(format!(
            "{name} changed after this turn, so it was left alone."
        ));
    }
    if let Some(bytes) = &content[then] {
        if let Some(p) = path.parent() {
            fs::create_dir_all(p).map_err(|e| e.to_string())?;
        }
        fs::write(path, bytes).map_err(|e| e.to_string())?;
    } else {
        fs::remove_file(path).map_err(|e| e.to_string())?;
    }
    Ok(())
}
pub fn clean() {
    for p in entries(store()) {
        if p.is_dir() && modified(&p) < now() - 30. * 86400. {
            let _ = fs::remove_dir_all(p);
        }
    }
}
