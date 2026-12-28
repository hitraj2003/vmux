use crate::util::*;
use base64::Engine;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};
pub fn detail(a: &Value) -> String {
    let keys = [
        "file_path",
        "notebook_path",
        "command",
        "pattern",
        "url",
        "query",
        "path",
        "skill",
        "description",
        "assignment",
        "prompt",
    ];
    for k in keys.iter().copied().chain(
        a.as_object()
            .into_iter()
            .flat_map(|o| o.keys().map(String::as_str)),
    ) {
        if let Some(t) = a[k].as_str() {
            if !t.trim().is_empty() {
                return cut(t.trim().lines().next().unwrap_or(""), 200);
            }
        }
    }
    String::new()
}
fn content(v: &Value) -> String {
    if v.is_array() {
        arr(v)
            .iter()
            .filter_map(|p| p["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n")
    } else if v.is_null() {
        String::new()
    } else if let Some(t) = v.as_str() {
        t.into()
    } else {
        v.to_string()
    }
}
pub fn short(v: &Value) -> String {
    let text = content(v);
    let lines: Vec<_> = text
        .trim()
        .lines()
        .filter(|l| !l.trim().is_empty())
        .collect();
    if lines.len() == 1 && lines[0].chars().count() <= 40 {
        lines[0].trim().into()
    } else if lines.is_empty() {
        String::new()
    } else {
        format!(
            "{} line{}",
            lines.len(),
            if lines.len() > 1 { "s" } else { "" }
        )
    }
}
pub fn first(v: &Value) -> String {
    cut(
        content(v)
            .trim()
            .lines()
            .next()
            .filter(|s| !s.is_empty())
            .unwrap_or("Failed"),
        80,
    )
}
pub fn tool(
    call: &Value,
    name: &str,
    state: &str,
    detail: &str,
    result: &str,
    error: &str,
) -> Value {
    let mut v = json!({"kind":"tool","call":call,"tool":name,"state":state});
    for (k, t) in [("detail", detail), ("result", result), ("error", error)] {
        if !t.is_empty() {
            v[k] = json!(t);
        }
    }
    v
}
/// Keep bounded diagnostics in events; larger records remain available in a saved log.
fn diagnostic(event: &mut Value, key: &str, text: &str) {
    const LIMIT: usize = 64 * 1024;
    if text.is_empty() { return; }
    event[key] = json!(text.chars().take(LIMIT).collect::<String>());
    if text.chars().count() > LIMIT {
        event["truncated"] = json!(true);
        let dir = std::env::temp_dir().join("wmux-tool-logs");
        let path = event["logPath"].as_str().map(PathBuf::from)
            .unwrap_or_else(|| dir.join(format!("{}.txt", uuid::Uuid::new_v4())));
        use std::io::Write;
        match fs::create_dir_all(&dir).and_then(|_| {
            let mut file = fs::OpenOptions::new().create(true).append(true).open(&path)?;
            writeln!(file, "{key}:\n{text}")
        }) {
            Ok(()) => { event["logPath"] = json!(path.to_string_lossy()); }
            Err(e) => { event["logError"] = json!(format!("Could not save full log: {e}")); }
        }
    }
}

#[cfg(test)]
mod diagnostic_tests {
    use super::*;

    #[test]
    fn codex_retains_full_command_and_failure_output() {
        let command = format!("echo {}", "long path / \u{03bb}".repeat(100));
        let output = "first line\nactual failure: permission denied\n";
        let events = codex_item(&json!({"id":"one", "type":"command_execution", "command":command,
            "aggregated_output":output, "exit_code":-1}), true);
        assert_eq!(events[0]["input"], command);
        assert_eq!(events[0]["output"], output);
        assert_eq!(events[0]["result"], "2 lines");
        assert_eq!(events[0]["state"], "output-error");
    }

    #[test]
    fn claude_retains_full_input_and_error() {
        let mut parser = Parser::default();
        let input = json!({"command":"echo first\necho second"});
        let events = parser.event(&json!({"type":"assistant", "message":{"content":[
            {"type":"tool_use", "id":"one", "name":"Bash", "input":input} ]}}));
        assert!(events.iter().any(|event| event["input"].as_str() == Some(input.to_string().as_str())));
        let events = parser.event(&json!({"type":"user", "message":{"content":[
            {"tool_use_id":"one", "is_error":true, "content":"failed\nfull explanation"} ]}}));
        assert_eq!(events[0]["errorText"], "failed\nfull explanation");
    }

    #[test]
    fn oversized_unicode_diagnostics_are_bounded_with_full_saved_log() {
        let text = "\u{03bb}".repeat(70_000);
        let mut event = json!({});
        diagnostic(&mut event, "output", &text);
        assert_eq!(event["output"].as_str().unwrap().chars().count(), 64 * 1024);
        assert_eq!(event["truncated"], true);
        let path = event["logPath"].as_str().unwrap();
        assert_eq!(fs::read_to_string(path).unwrap(), format!("output:\n{text}\n"));
        fs::remove_file(path).unwrap();
    }
}
pub fn codex_item(item: &Value, done: bool) -> Vec<Value> {
    let get = |a: &str, b: &str| {
        item.get(a)
            .or_else(|| item.get(b))
            .cloned()
            .unwrap_or_default()
    };
    let kind = s(&item["type"]).replace('_', "").to_lowercase();
    let code = get("exit_code", "exitCode");
    let failed = done
        && (matches!(s(&item["status"]), "failed" | "declined")
            || truthy(&item["error"])
            || !code.is_null() && code != 0);
    let state = if !done {
        "input-available"
    } else if failed {
        "output-error"
    } else {
        "output-available"
    };
    let call = item.get("id").cloned().unwrap_or(json!(""));
    let d;
    let r;
    let e;
    let name = match kind.as_str() {
        "reasoning" if done => {
            let summary = if !s(&item["text"]).is_empty() {
                s(&item["text"]).to_string()
            } else {
                arr(&item["summary"])
                    .iter()
                    .filter_map(Value::as_str)
                    .collect::<Vec<_>>()
                    .join("\n\n")
            };
            let re = regex::Regex::new(r"\*\*(.+?)\*\*").ok();
            let summary = re
                .map(|r| r.replace_all(&summary, "$1").to_string())
                .unwrap_or(summary);
            return if summary.trim().is_empty() {
                vec![]
            } else {
                vec![json!({"kind":"thinking","text":summary.trim(),"tokens":0})]
            };
        }
        "commandexecution" => {
            d = cut(s(&item["command"]), 200);
            r = if done {
                short(&get("aggregated_output", "aggregatedOutput"))
            } else {
                String::new()
            };
            e = if failed {
                if item["status"] == "declined" {
                    "Declined".into()
                } else {
                    format!(
                        "Exit code {}",
                        if code.is_null() {
                            "None".into()
                        } else {
                            code.to_string()
                        }
                    )
                }
            } else {
                String::new()
            };
            "Bash".into()
        }
        "mcptoolcall" => {
            d = detail(&item["arguments"]);
            r = String::new();
            e = if failed {
                first(&item["error"]["message"])
            } else {
                String::new()
            };
            format!("mcp__{}__{}", s(&item["server"]), s(&item["tool"]))
        }
        "filechange" => {
            d = cut(
                &arr(&item["changes"])
                    .iter()
                    .map(|c| {
                        Path::new(s(&c["path"]))
                            .file_name()
                            .unwrap_or_default()
                            .to_string_lossy()
                            .to_string()
                    })
                    .collect::<Vec<_>>()
                    .join(", "),
                200,
            );
            r = String::new();
            e = String::new();
            "Edit".into()
        }
        "websearch" => {
            d = cut(s(&item["query"]), 200);
            r = String::new();
            e = String::new();
            "WebSearch".into()
        }
        _ => return vec![],
    };
    let mut event = tool(&call, &name, state, &d, &r, &e);
    match kind.as_str() {
        "commandexecution" => {
            diagnostic(&mut event, "input", s(&item["command"]));
            diagnostic(&mut event, "output", &content(&get("aggregated_output", "aggregatedOutput")));
            diagnostic(&mut event, "errorText", &content(&item["error"]));
        }
        "mcptoolcall" => {
            diagnostic(&mut event, "input", &content(&item["arguments"]));
            diagnostic(&mut event, "output", &content(&item["result"]));
            diagnostic(&mut event, "errorText", &content(&item["error"]));
        }
        _ => {}
    }
    vec![event]
}
pub fn attachments() -> PathBuf {
    std::env::temp_dir().join("wmux-attachments")
}
pub fn save_attachment(name: &str, data: &str) -> Result<String, String> {
    save_attachment_at(name, data, &attachments())
}
pub fn save_workspace_attachment(name: &str, data: &str, workspace: &str) -> Result<String, String> {
    if workspace.is_empty() { return Err("Choose a workspace folder before attaching files.".into()); }
    let root = fs::canonicalize(workspace).map_err(|e| e.to_string())?;
    if !root.is_dir() { return Err("The attachment workspace is not a folder.".into()); }
    let mut storage = root.clone();
    for part in [".vmux", "attachments"] {
        storage.push(part);
        if let Ok(meta) = fs::symlink_metadata(&storage) {
            if meta.file_type().is_symlink() || !meta.is_dir() {
                return Err("Attachment storage must be a workspace directory, not a link.".into());
            }
        } else { fs::create_dir(&storage).map_err(|e| format!("Cannot stage attachments in this workspace: {e}"))?; }
        if !fs::canonicalize(&storage).map_err(|e| e.to_string())?.starts_with(&root) {
            return Err("Attachment storage is outside the workspace.".into());
        }
    }
    // A local exclude keeps generated copies out of SCM without changing the user's .gitignore.
    if let Ok(prefix) = git(workspace, &["rev-parse", "--show-prefix"]) {
        if prefix.status.success() {
            let location = git(workspace, &["rev-parse", "--git-path", "info/exclude"])?;
            if !location.status.success() { return Err("Cannot exclude generated attachments from Git.".into()); }
            let exclude = root.join(String::from_utf8_lossy(&location.stdout).trim());
            let pattern = format!("/{}.vmux/attachments/", String::from_utf8_lossy(&prefix.stdout).trim());
            let saved = match fs::read_to_string(&exclude) {
                Ok(text) => text,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
                Err(error) => return Err(error.to_string()),
            };
            if !saved.lines().any(|line| line == pattern) {
                use std::io::Write;
                if let Some(parent) = exclude.parent() { fs::create_dir_all(parent).map_err(|e| e.to_string())?; }
                let mut file = fs::OpenOptions::new().create(true).append(true).open(exclude).map_err(|e| e.to_string())?;
                write!(file, "\n{pattern}\n").map_err(|e| e.to_string())?;
            }
        }
    }
    save_attachment_at(name, data, &storage)
}
fn save_attachment_at(name: &str, data: &str, storage: &Path) -> Result<String, String> {
    const MAX_FILE: usize = 20 * 1024 * 1024;
    if data.len() > MAX_FILE.div_ceil(3) * 4 { return Err("Attachment is larger than 20 MB.".into()); }
    let bytes = base64::engine::general_purpose::STANDARD.decode(data).map_err(|e| e.to_string())?;
    if bytes.len() > MAX_FILE { return Err("Attachment is larger than 20 MB.".into()); }
    let folder = storage.join(id());
    fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let clean: String = name
        .chars()
        .map(|c| {
            if c < ' ' || "<>:\"/\\|?*".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let clean = tail(clean.trim_matches(['.', ' ']), 120);
    let p = folder.join(if clean.is_empty() { "file" } else { &clean });
    fs::write(&p, bytes).map_err(|e| e.to_string())?;
    Ok(resolved(p).to_string_lossy().into())
}
pub fn attached(prompt: &str) -> Vec<String> {
    attached_in(prompt, "")
}
/// Chats saved before the rename list files under `.wmux/attachments`; Vmux moved that folder to `.vmux`.
fn legacy_attachment(p: &str) -> Option<String> {
    if Path::new(p).is_file() { return None; }
    let moved = [("/.wmux/attachments/", "/.vmux/attachments/"), ("\\.wmux\\attachments\\", "\\.vmux\\attachments\\")]
        .iter().find(|(old, _)| p.contains(old)).map(|(old, new)| p.replacen(old, new, 1))?;
    Path::new(&moved).is_file().then_some(moved)
}
pub fn attached_in(prompt: &str, workspace: &str) -> Vec<String> {
    let mut roots = vec![attachments()];
    if !workspace.is_empty() { roots.push(Path::new(workspace).join(".vmux/attachments")); }
    let mut found = vec![];
    for l in prompt.lines() {
        if let Some(p) = l.strip_prefix("- ") {
            let moved = legacy_attachment(p);
            let p = moved.as_deref().unwrap_or(p);
            for root in &roots {
            let path = resolved(p);
            if let Ok(rel) = path.strip_prefix(resolved(root)) {
                let parts: Vec<_> = rel.components().collect();
                if parts.len() == 2
                    && parts[0].as_os_str().to_string_lossy().len() == 32
                    && parts[0]
                        .as_os_str()
                        .to_string_lossy()
                        .chars()
                        .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
                    && Path::new(p).is_file()
                    && fs::canonicalize(p).ok().zip(fs::canonicalize(root).ok()).is_some_and(|(path, root)| path.starts_with(root))
                    && !found.iter().any(|f| f == p)
                {
                    found.push(p.to_string());
                }
            }
            }
        }
    }
    found
}
pub fn codex_limits() -> Option<Value> {
    let mut days = Vec::new();
    for y in entries(codex_home().join("sessions")) {
        for m in entries(y) {
            days.extend(entries(m));
        }
    }
    days.sort();
    days.reverse();
    let mut files: Vec<_> = days
        .into_iter()
        .take(7)
        .flat_map(entries)
        .filter(|p| p.extension().is_some_and(|e| e == "jsonl"))
        .collect();
    files.sort_by(|a, b| modified(b).total_cmp(&modified(a)));
    for p in files.into_iter().take(10) {
        let Ok(mut file) = fs::File::open(&p) else {
            continue;
        };
        let size = file.metadata().map(|m| m.len()).unwrap_or(0);
        if file
            .seek(SeekFrom::Start(size.saturating_sub(300_000)))
            .is_err()
        {
            continue;
        }
        let mut bytes = vec![];
        if file.read_to_end(&mut bytes).is_err() {
            continue;
        }
        let txt = String::from_utf8_lossy(&bytes);
        for l in txt.lines().rev() {
            if !l.contains("\"rate_limits\":{") {
                continue;
            }
            let Ok(v) = serde_json::from_str::<Value>(l) else {
                continue;
            };
            let limits = &v["payload"]["rate_limits"];
            if limits.get("limit_id").is_some_and(|v| v != "codex") {
                continue;
            }
            let mut out = json!({"provider":"Codex"});
            for w in ["primary", "secondary"] {
                let window = &limits[w];
                let name = match window["window_minutes"].as_i64() {
                    Some(300) => "five",
                    Some(10080) => "week",
                    _ => continue,
                };
                if window["resets_at"].as_f64().unwrap_or(0.) != 0. {
                    out[name] = json!({"used":window["used_percent"],"resets":window["resets_at"]});
                }
            }
            if out.as_object().is_some_and(|o| o.len() > 1) {
                return Some(out);
            }
        }
    }
    None
}
#[derive(Default)]
pub struct Parser {
    claude_text: bool,
    edits: HashMap<String, String>,
    tools: HashMap<String, String>,
    context: Value,
    pub result: bool,
    pub failure: String,
    thought: String,
    tokens: u64,
}
/// What the agent does right now, for the working line: its own words for a tool call when it
/// gave any (Bash description), else a verb and the target, plus the raw command below.
pub fn now_tool(name: &str, input: &Value) -> Value {
    let short = |p: &str| p.rsplit(['/', '\\']).next().unwrap_or(p).to_string();
    let get = |k: &str| s(&input[k]).trim().to_string();
    let (text, sub) = match name {
        "Bash" | "PowerShell" => (
            if get("description").is_empty() { "Running a command".into() } else { get("description") },
            get("command"),
        ),
        "Read" => (format!("Reading {}", short(&get("file_path"))), String::new()),
        "Edit" | "MultiEdit" => (format!("Editing {}", short(&get("file_path"))), String::new()),
        "Write" => (format!("Writing {}", short(&get("file_path"))), String::new()),
        "Grep" => (format!("Searching for {}", cut(&get("pattern"), 60)), get("path")),
        "Glob" => (format!("Finding files {}", cut(&get("pattern"), 60)), String::new()),
        "WebSearch" => (format!("Searching the web: {}", cut(&get("query"), 60)), String::new()),
        "WebFetch" => (format!("Reading {}", cut(&get("url"), 80)), String::new()),
        "Agent" | "Task" => (
            if get("description").is_empty() { "Starting a subagent".into() } else { get("description") },
            String::new(),
        ),
        "TodoWrite" => ("Updating the plan".into(), String::new()),
        "Skill" => (format!("Using skill {}", get("skill")), String::new()),
        n if n.starts_with("mcp__") => (format!("Using {}", n.rsplit("__").next().unwrap_or(n).replace('_', " ")), detail(input)),
        n => (format!("Using {n}"), detail(input)),
    };
    json!({"kind":"now","text":cut(&text, 120),"sub":cut(sub.lines().next().unwrap_or(""), 200)})
}
impl Parser {
    pub fn event(&mut self, v: &Value) -> Vec<Value> {
        let mut out = vec![];
        let kind = s(&v["type"]);
        if kind == "system" && v["subtype"] == "init" && v["parent_tool_use_id"].is_null() {
            out.push(json!({"kind":"now","text":"Thinking","sub":""}));
        }
        if kind == "system" && v["subtype"] == "init" {
            if !s(&v["session_id"]).is_empty() {
                out.push(json!({"kind":"session","session":v["session_id"]}));
            }
            if v["slash_commands"]
                .as_array()
                .is_some_and(|a| !a.is_empty())
            {
                out.push(json!({"id":"","kind":"claude_commands","commands":v["slash_commands"]}));
            }
        }
        if kind == "thread.started" && !s(&v["thread_id"]).is_empty() {
            out.push(json!({"kind":"session","session":v["thread_id"]}));
        }
        if kind == "system"
            && v["subtype"] == "thinking_tokens"
            && v["parent_tool_use_id"].is_null()
            && v["estimated_tokens"].as_u64().unwrap_or(0) > 0
        {
            out.push(json!({"kind":"thinking","text":"","tokens":v["estimated_tokens"]}));
        }
        if kind == "rate_limit_event" {
            let mut limits = json!({"id":"","kind":"limits","provider":"Claude Code"});
            for (n, k) in [("five", "five_hour"), ("week", "seven_day")] {
                let w = &v["rate_limit_info"]["unifiedWindows"][k];
                if let Some(u) = w["utilization"].as_f64() {
                    if !w["resetsAt"].is_null() {
                        limits[n] = json!({"used":u*100.,"resets":w["resetsAt"]});
                    }
                }
            }
            if limits.as_object().is_some_and(|o| o.len() > 3) {
                out.push(limits);
            }
        }
        match kind {
            "stream_event" => {
                let d = &v["event"]["delta"];
                if d["type"] == "thinking_delta" && v["parent_tool_use_id"].is_null() {
                    self.thought.push_str(s(&d["thinking"]));
                    let line = self.thought.trim_end().lines().last().unwrap_or("").trim();
                    if !line.is_empty() {
                        out.push(json!({"kind":"now","text":cut(line, 120),"sub":"","thinking":true}));
                    }
                    if self.thought.len() > 4000 {
                        let at = self.thought.ceil_char_boundary(self.thought.len() - 1000);
                        self.thought.drain(..at);
                    }
                }
                if v["event"]["type"] == "message_delta" && v["parent_tool_use_id"].is_null() {
                    if let Some(n) = v["event"]["usage"]["output_tokens"].as_u64() {
                        self.tokens += n;
                        out.push(json!({"kind":"now","tokens":self.tokens}));
                    }
                }
                if d["type"] == "text_delta" {
                    out.push(json!({
                    "kind":"output",
                    "text":d["text"]}
                    ));
                    self.claude_text = true;
                }
            }
            "assistant" => {
                if v["parent_tool_use_id"].is_null() {
                    self.context = v["message"].clone();
                }
                for b in arr(&v["message"]["content"]) {
                    if b["type"] == "tool_use" {
                        let name = s(&b["name"]);
                        self.tools.insert(s(&b["id"]).into(), name.into());
                        if v["parent_tool_use_id"].is_null() {
                            out.push(now_tool(name, &b["input"]));
                        }
                        let mut event = tool(
                            &b["id"],
                            name,
                            "input-available",
                            &detail(&b["input"]),
                            "",
                            "",
                        );
                        diagnostic(&mut event, "input", &content(&b["input"]));
                        out.push(event);
                        if ["Edit", "Write", "MultiEdit"].contains(&name)
                            && !s(&b["input"]["file_path"]).is_empty()
                        {
                            self.edits
                                .insert(s(&b["id"]).into(), s(&b["input"]["file_path"]).into());
                        }
                    } else if b["type"] == "text" && !self.claude_text {
                        out.push(json!({
                        "kind":"output",
                        "text":b["text"]}
                        ));
                    }
                }
                self.claude_text = false;
                out.push(json!({
                "kind":"output",
                "text":"\n"}
                ));
            }
            "user" => {
                for b in arr(&v["message"]["content"]) {
                    let call = s(&b["tool_use_id"]);
                    let failed = b["is_error"] == true;
                    if let Some(name) = self.tools.remove(call) {
                        let mut event = tool(
                            &b["tool_use_id"],
                            &name,
                            if failed {
                                "output-error"
                            } else {
                                "output-available"
                            },
                            "",
                            &if failed {
                                String::new()
                            } else {
                                short(&b["content"])
                            },
                            &if failed {
                                first(&b["content"])
                            } else {
                                String::new()
                            },
                        );
                        diagnostic(&mut event, if failed { "errorText" } else { "output" }, &content(&b["content"]));
                        out.push(event);
                    }

                    if let Some(p) = self.edits.remove(call) {
                        if !failed {
                            out.push(json!({
                            "kind":"files",
                            "files":[p]}
                            ));
                        }
                    }
                }
            }
            "item.started" => out.extend(codex_item(&v["item"], false)),
            "item.completed" => {
                let item = &v["item"];
                out.extend(codex_item(item, true));
                if item["type"] == "agent_message" {
                    out.push(json!({
                    "kind":"output",
                    "text":format!("{}\n",
                    s(&item["text"]))}
                    ));
                } else if item["type"] == "file_change" && item["status"] == "completed" {
                    out.push(json!({
"kind":"files",
"files":arr(&item["changes"]).iter().map(|c|c["path"].clone()).collect::<Vec<_>>()}
));
                }
            }
            "turn.failed" => {
                self.failure = v["error"]["message"]
                    .as_str()
                    .unwrap_or("Turn failed.")
                    .into()
            }
            "error" => out.push(json!({
            "kind":"output",
            "text":format!("{}\n",
            v["message"].as_str().unwrap_or("Provider error."))}
            )),
            "result" => {
                self.result = true;
                let usage = &self.context["usage"];
                let windows = &v["modelUsage"];
                let window = windows
                    .get(s(&self.context["model"]))
                    .cloned()
                    .or_else(|| {
                        windows
                            .as_object()
                            .and_then(|o| {
                                o.values()
                                    .max_by_key(|w| w["inputTokens"].as_i64().unwrap_or(0))
                            })
                            .cloned()
                    })
                    .unwrap_or_default();
                if window["contextWindow"].as_u64().unwrap_or(0) > 0 {
                    out.push(json!({
"kind":"usage",
"cached":usage["cache_read_input_tokens"].as_i64().unwrap_or(0),
"fresh":usage["input_tokens"].as_i64().unwrap_or(0)+usage["cache_creation_input_tokens"].as_i64().unwrap_or(0),
"output":usage["output_tokens"].as_i64().unwrap_or(0),
"limit":window["contextWindow"]}
));
                }
                // The whole turn's tokens, and Claude Code's own cost estimate at API prices.
                let turn = &v["usage"];
                if turn.is_object() {
                    let n = |k: &str| turn[k].as_i64().unwrap_or(0);
                    out.push(json!({"kind":"spent","input":n("input_tokens")+n("cache_creation_input_tokens"),
                        "cached":n("cache_read_input_tokens"),"output":n("output_tokens"),"cost":v["total_cost_usd"]}));
                }

                if v["is_error"] == true {
                    self.failure = if !s(&v["result"]).is_empty() {
                        s(&v["result"]).into()
                    } else {
                        let e = arr(&v["errors"])
                            .iter()
                            .filter_map(Value::as_str)
                            .collect::<Vec<_>>()
                            .join("; ");
                        if e.is_empty() {
                            "Turn failed.".into()
                        } else {
                            e
                        }
                    };
                }
            }
            _ => {}
        }
        out
    }
}
