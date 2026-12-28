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
#[derive(Clone, Default)]
pub struct Baseline {
    folder: String,
    head: String,
    copies: HashMap<String, Option<Option<Vec<u8>>>>,
    started: f64,
    /// Copies made just before each edit, by `claims::key`. They win over Git: another chat or the user may have
    /// changed the file after this turn started, and that work is not this turn's.
    pub copied: crate::claims::Copies,
}
fn read(p: &Path) -> Result<Option<Vec<u8>>, String> {
    match fs::read(p) {
        Ok(b) => Ok(Some(b)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}
/// What the folder looks like before a turn. Without Git only the copies made before each edit count.
pub fn begin(folder: &str) -> Baseline {
    with_git(folder).unwrap_or_else(|| Baseline { folder: folder.into(), started: now(), ..Default::default() })
}
fn with_git(folder: &str) -> Option<Baseline> {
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
        ..Default::default()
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
        let (at, old) = match base.copied.get(&crate::claims::key(&path)) {
            Some(copy) => copy.clone(),
            None => match before(base, &name)? {
                Some(old) => (base.started, old),
                None => continue,
            },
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
        kept.push(json!({"path":name,"before":old.is_some(),"after":new.is_some(),"at":at}));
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
/// One file in the saved copies of a turn.
struct Saved {
    root: PathBuf,
    name: String,
    /// When `before` was the content. Reviews of older versions and of a restore have none.
    at: Option<f64>,
    before: Option<Vec<u8>>,
    after: Option<Vec<u8>>,
}
fn known(review: &str) -> bool {
    review.len() == 32 && review.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
fn saved(review: &str, store: &Path) -> Option<Vec<Saved>> {
    let folder = store.join(known(review).then_some(review)?);
    let data = read_json(folder.join("review.json"));
    data["files"].as_array()?.iter().enumerate().map(|(number, e)| {
        let side = |side: &str| if e[side] == true { fs::read(folder.join(format!("{number}.{side}"))).ok().map(Some) } else { Some(None) };
        Some(Saved { root: PathBuf::from(s(&data["root"])), name: s(&e["path"]).into(), at: e["at"].as_f64(), before: side("before")?, after: side("after")? })
    }).collect()
}
/// Puts files back to how they were before the first of these turns. `steps` are `{review, skip}`, oldest first; `skip`
/// names files the user already rejected there. A file that does not look the way the last turn left it was changed by
/// someone else: it is reported as "changed" and only written with `overwrite`. What is replaced is saved as a review of
/// its own, so restoring that one brings everything back.
pub fn restore(steps: &[Value], check: bool, overwrite: bool, store: &Path) -> Result<Value, String> {
    struct Plan { root: PathBuf, name: String, path: PathBuf, then: Option<Vec<u8>>, last: Option<Vec<u8>>, mixed: bool, reviews: Vec<Value> }
    let mut plans: Vec<Plan> = vec![];
    let mut found: Vec<(String, Value, Saved)> = vec![];
    let mut missing = 0;
    for step in steps {
        let Some(files) = saved(s(&step["review"]), store) else {
            missing += 1;
            continue;
        };
        for f in files {
            if arr(&step["skip"]).iter().any(|n| *n == f.name) {
                continue;
            }
            found.push((crate::claims::key(f.root.join(&f.name)), step["review"].clone(), f));
        }
    }
    // An agent's turn ends before its parent's. When the parent changed the file first, the parent's copies already
    // reach over the agent's.
    let within: Vec<bool> = found.iter().enumerate().map(|(i, (key, _, f))| {
        found[i + 1..].iter().any(|(k, _, later)| k == key && later.at.zip(f.at).is_some_and(|(later, own)| later < own))
    }).collect();
    let mut inner = vec![];
    for ((key, review, f), within) in found.into_iter().zip(within) {
        if within {
            inner.push((key, review));
        } else if let Some(plan) = plans.iter_mut().find(|p| crate::claims::key(&p.path) == key) {
            // Changed by hand between two of the turns.
            plan.mixed |= plan.last != f.before;
            plan.last = f.after;
            plan.reviews.push(review);
        } else {
            let path = f.root.join(&f.name);
            plans.push(Plan { root: f.root, name: f.name, path, then: f.before, last: f.after, mixed: false, reviews: vec![review] });
        }
    }
    for (key, review) in inner {
        if let Some(plan) = plans.iter_mut().find(|p| crate::claims::key(&p.path) == key) {
            plan.reviews.push(review);
        }
    }
    let undo = store.join(id());
    let (mut files, mut kept) = (vec![], vec![]);
    for plan in &plans {
        let now = read(&plan.path);
        let linked = resolved(&plan.path) != absolute(&plan.path);
        let mut state = match &now {
            _ if linked => "failed",
            Err(_) => "failed",
            Ok(now) if *now == plan.then => "same",
            Ok(now) if *now != plan.last || plan.mixed => "changed",
            Ok(_) => "ready",
        };
        if !check && (state == "ready" || state == "changed" && overwrite) {
            let now = now.unwrap_or_default();
            // The path is absolute: agents of one chat can work in different folders.
            kept.push(json!({"path":plan.path.to_string_lossy(),"before":now.is_some(),"after":plan.then.is_some()}));
            // One file that fails must not hide the files already put back: they are only undone through the result.
            let copied = fs::create_dir_all(&undo).and_then(|_| {
                [("before", &now), ("after", &plan.then)].into_iter().filter_map(|(side, bytes)| Some((side, bytes.as_ref()?)))
                    .try_for_each(|(side, bytes)| fs::write(undo.join(format!("{}.{side}", kept.len() - 1)), bytes))
            }).map_err(|e| e.to_string())
                .and_then(|_| write_json(undo.join("review.json"), &json!({"root":plan.root.to_string_lossy(),"files":kept})));
            if copied.is_err() {
                kept.pop();
            }
            let written = copied.is_ok() && match &plan.then {
                Some(bytes) => plan.path.parent().map_or(Ok(()), fs::create_dir_all).and_then(|_| fs::write(&plan.path, bytes)),
                None => fs::remove_file(&plan.path),
            }.is_ok();
            state = if written { "restored" } else { "failed" };
        }
        files.push(json!({"path":plan.path.to_string_lossy(),"name":plan.name,"state":state,"reviews":plan.reviews}));
    }
    let mut result = json!({"files":files,"missing":missing});
    if !kept.is_empty() {
        result["undo"] = json!(undo.file_name().unwrap_or_default().to_string_lossy());
    }
    Ok(result)
}
pub fn decide(review: &str, name: &str, rejected: bool) -> Result<(), String> {
    decide_in(review, name, rejected, &store())
}
pub fn decide_in(review: &str, name: &str, rejected: bool, store: &Path) -> Result<(), String> {
    if !known(review) {
        return Err("Unknown review.".into());
    }
    let Some(file) = saved(review, store).into_iter().flatten().find(|f| f.name == name) else {
        return Err("The saved copies of this turn are gone.".into());
    };
    let (now, then) = if rejected { (file.after, file.before) } else { (file.before, file.after) };
    let path = file.root.join(name);
    if resolved(&path) != absolute(&path) || read(&path)? != now {
        return Err(format!(
            "{name} changed after this turn, so it was left alone."
        ));
    }
    if let Some(bytes) = &then {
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
