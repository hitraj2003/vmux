use crate::util::*;
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
};
fn frontmatter(text: &str) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    let mut lines = text.lines();
    if lines.next().unwrap_or("").trim() != "---" {
        return out;
    }
    for l in lines {
        if l.trim() == "---" {
            break;
        }
        if !l.starts_with([' ', '\t']) {
            if let Some((k, v)) = l.split_once(':') {
                if !v.is_empty() {
                    out.insert(
                        k.trim().into(),
                        v.trim().trim_matches('"').trim_matches('\'').into(),
                    );
                }
            }
        }
    }
    out
}
pub fn skills(folder: &str) -> Value {
    let h = home();
    let mut roots = vec![
        (
            h.join(".agents/skills"),
            "user",
            vec!["Claude Code", "Codex"],
        ),
        (claude_home().join("skills"), "user", vec!["Claude Code"]),
        (codex_home().join("skills"), "user", vec!["Codex"]),
    ];
    if !folder.is_empty() {
        roots.push((
            Path::new(folder).join(".agents/skills"),
            "folder",
            vec!["Claude Code", "Codex"],
        ));
        roots.push((
            Path::new(folder).join(".claude/skills"),
            "folder",
            vec!["Claude Code"],
        ));
    }
    let mut found = BTreeMap::<String, Value>::new();
    for (root, scope, providers) in roots {
        for dir in entries(root) {
            let Ok(bytes) = fs::read(dir.join("SKILL.md")) else {
                continue;
            };
            let txt = String::from_utf8_lossy(&bytes);
            let meta = frontmatter(&cut(&txt, 4000));
            let name = dir
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .to_string();
            let e = found.entry(name.clone()).or_insert_with(|| {
                json!({
                "name":name,
                "codexName":meta.get("name").filter(|n|!n.is_empty()).unwrap_or(&name),
                "description":cut(meta.get("description").map(String::as_str).unwrap_or(""),
                300),
                "scope":scope,
                "providers":[],
                "kind":"skill"}
                )
            });

            let mut ps = arr(&e["providers"]);
            for p in providers.iter() {
                if !ps.iter().any(|v| v == p) {
                    ps.push(json!(p));
                }
            }
            ps.sort_by(|a, b| s(a).cmp(s(b)));
            e["providers"] = json!(ps);
        }
    }
    let mut roots = vec![(claude_home().join("commands"), "user")];
    if !folder.is_empty() {
        roots.push((Path::new(folder).join(".claude/commands"), "folder"));
    }
    for (root, scope) in roots {
        for file in walk(&root, "md") {
            let name = file
                .strip_prefix(&root)
                .unwrap_or(&file)
                .with_extension("")
                .iter()
                .map(|s| s.to_string_lossy().to_string())
                .collect::<Vec<_>>()
                .join(":");
            if found.contains_key(&name) {
                continue;
            }
            let Ok(bytes) = fs::read(&file) else { continue };
            let text = cut(&String::from_utf8_lossy(&bytes), 2000);
            let meta = frontmatter(&text);
            let body = if let Some(stripped) = text.strip_prefix("---") {
                stripped
                    .find("---")
                    .map(|n| &text[n + 6..])
                    .unwrap_or(&text)
            } else {
                &text
            };
            let first = body
                .lines()
                .map(str::trim)
                .find(|s| !s.is_empty())
                .unwrap_or("");
            let desc = meta
                .get("description")
                .map(String::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or(first);
            found.insert(name.clone(),json!({"name":name,"description":cut(desc,300),"scope":scope,"providers":["Claude Code"],"kind":"command"}));
        }
    }
    json!(found.values().collect::<Vec<_>>())
}
pub fn claude_dir(folder: &str) -> PathBuf {
    claude_project(&claude_home(), folder)
}
fn claude_project(root: &Path, folder: &str) -> PathBuf {
    let dir = resolved(folder)
        .to_string_lossy()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect::<String>();
    root.join("projects").join(dir)
}
fn lines(path: &Path, limit: usize) -> Vec<Value> {
    let Ok(file) = fs::File::open(path) else {
        return vec![];
    };
    BufReader::new(file)
        .lines()
        .take(limit)
        .map_while(Result::ok)
        .filter_map(|l| serde_json::from_str(&l).ok())
        .collect()
}

/// One chat line of a saved session file: who wrote it and the text.
fn message(e: &Value, claude: bool) -> Option<(String, String)> {
    let (role, content) = if claude {
        if e["isMeta"] == true {
            return None;
        }
        (s(&e["type"]), &e["message"]["content"])
    } else {
        let p = &e["payload"];
        if p["type"] != "message" {
            return None;
        }
        (s(&p["role"]), &p["content"])
    };
    if !["user", "assistant"].contains(&role) {
        return None;
    }
    let t = text(content);
    (!t.trim().is_empty()).then(|| (role.into(), t))
}
fn messages(path: &Path, claude: bool, limit: usize) -> Vec<(String, String)> {
    lines(path, limit).iter().filter_map(|e| message(e, claude)).collect()
}
fn is_prompt(t: &str) -> bool {
    let t = t.trim();
    !t.is_empty() && !t.starts_with('<') && !cut(t, 200).contains("AGENTS.md")
}
/// The first prompt of a session file, and the program that wrote it. Stops reading once both are known.
fn about(path: &Path, claude: bool) -> (String, String) {
    let Ok(file) = fs::File::open(path) else {
        return Default::default();
    };
    let mut by = String::new();
    for e in BufReader::new(file).lines().take(400).map_while(Result::ok).filter_map(|l| serde_json::from_str::<Value>(&l).ok()) {
        if by.is_empty() {
            by = if e["isSidechain"] == true { "sidechain" } else { s(&e["entrypoint"]) }.into();
        }
        if let Some((_, t)) = message(&e, claude).filter(|(r, t)| r == "user" && is_prompt(t)) {
            return (cut(&t.split_whitespace().collect::<Vec<_>>().join(" "), 140), by);
        }
    }
    (String::new(), by)
}
/// Every saved chat of a folder, newest first: Vmux's own, then those of the user's Claude Code and Codex.
/// Scripted runs outside Vmux (`claude -p`, `codex exec`, subagents) are left out: nobody typed them.
pub fn sessions(folder: &str) -> Value {
    let own = personal_claude_home();
    let mut out = claude_sessions(&claude_home(), folder, claude_home() == own);
    out.extend(codex_sessions(&codex_home(), folder, codex_home() == personal_codex_home()));
    if claude_home() != own {
        out.extend(claude_sessions(&own, folder, true));
    }
    if codex_home() != personal_codex_home() {
        out.extend(codex_sessions(&personal_codex_home(), folder, true));
    }
    // A chat continued in Vmux is in both places; Vmux's copy came first and is the one kept.
    let mut seen = std::collections::HashSet::new();
    out.retain(|v| seen.insert(format!("{} {}", s(&v["provider"]), s(&v["id"]))));
    out.sort_by(|a, b| b["updated"].as_f64().unwrap_or(0.).total_cmp(&a["updated"].as_f64().unwrap_or(0.)));
    json!(out)
}
fn claude_sessions(root: &Path, folder: &str, personal: bool) -> Vec<Value> {
    entries(claude_project(root, folder))
        .into_iter()
        .filter(|p| p.extension().is_some_and(|e| e == "jsonl"))
        .filter_map(|p| {
            let (title, by) = about(&p, true);
            if title.is_empty() || personal && (by.starts_with("sdk") || by == "sidechain") {
                return None;
            }
            let source = match by.as_str() {
                _ if !personal => "Vmux",
                "claude-vscode" => "VS Code",
                "claude-desktop" => "Claude app",
                _ => "Terminal",
            };
            Some(json!({"provider":"Claude Code","id":p.file_stem().unwrap_or_default().to_string_lossy(),"title":title,"updated":modified(&p),"source":source}))
        })
        .collect()
}
fn codex_sessions(root: &Path, folder: &str, personal: bool) -> Vec<Value> {
    let key = |p: &str| {
        let p = resolved(p).to_string_lossy().to_string();
        if cfg!(windows) { p.to_lowercase() } else { p }
    };
    let wanted = key(folder);
    walk(&root.join("sessions"), "jsonl")
        .into_iter()
        .filter_map(|p| {
            let m = lines(&p, 1).first()?["payload"].clone();
            let by = s(&m["originator"]);
            if s(&m["id"]).is_empty() || personal && (by == "codex_exec" || m["source"].is_object()) || key(s(&m["cwd"])) != wanted {
                return None;
            }
            let title = about(&p, false).0;
            let source = if !personal || by == "wmux" { "Vmux" } else { "Terminal" };
            (!title.is_empty()).then(|| json!({"provider":"Codex","id":m["id"],"title":title,"updated":modified(&p),"source":source}))
        })
        .collect()
}
fn codex_transcript(root: &Path, session: &str) -> Option<PathBuf> {
    let suffix = format!("-{session}.jsonl");
    walk(&root.join("sessions"), "jsonl").into_iter().find(|path| {
        path.file_name().is_some_and(|name| name.to_string_lossy().ends_with(&suffix))
    })
}

/// Copy one of the user's own sessions into the Vmux profile when a chat continues it.
/// The original file is never modified.
pub fn import_session(provider: &str, session: &str, folder: &str) -> Result<(), String> {
    if wmux_profiles().is_none()
        || !matches!(provider, "Claude Code" | "Codex")
        || uuid::Uuid::parse_str(session).is_err()
    {
        return Ok(());
    }
    let (source, target) = if provider == "Claude Code" {
        let name = format!("{session}.jsonl");
        let target = claude_dir(folder).join(&name);
        if target.is_file() {
            return Ok(());
        }
        (claude_project(&personal_claude_home(), folder).join(name), target)
    } else {
        let target_root = codex_home();
        if codex_transcript(&target_root, session).is_some() {
            return Ok(());
        }
        let source_root = personal_codex_home();
        let Some(source) = codex_transcript(&source_root, session) else { return Ok(()); };
        let relative = source.strip_prefix(&source_root).map_err(|e| e.to_string())?;
        let target = target_root.join(relative);
        (source, target)
    };
    if !source.is_file() {
        return Ok(());
    }
    let copy = || -> std::io::Result<()> {
        fs::create_dir_all(target.parent().unwrap())?;
        let temporary = target.with_extension(format!("{}.tmp", id()));
        let result = fs::copy(source, &temporary).and_then(|_| fs::hard_link(&temporary, &target));
        let _ = fs::remove_file(temporary);
        match result {
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => Ok(()),
            result => result,
        }
    };
    copy().map_err(|e| format!("Could not copy the earlier chat into Vmux: {e}"))
}
/// How much text of an old chat is shown. Vmux saves shown messages, and its storage is small.
const SHOWN: usize = 150_000;
/// The messages of a saved chat for the screen: `{role, text, at}`, oldest first, and whether older ones were left out.
pub fn history(provider: &str, session: &str, folder: &str) -> (Vec<Value>, bool) {
    if session.is_empty() || !session.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return (vec![], false);
    }
    let claude = provider == "Claude Code";
    let path = if claude {
        let name = format!("{session}.jsonl");
        [claude_home(), personal_claude_home()].iter().map(|root| claude_project(root, folder).join(&name)).find(|p| p.is_file())
    } else {
        codex_transcript(&codex_home(), session).or_else(|| codex_transcript(&personal_codex_home(), session))
    };
    let Some(file) = path.and_then(|p| fs::File::open(p).ok()) else {
        return (vec![], false);
    };
    // One entry per line: its id, the line it follows, and the message if it is one.
    let mut chain: Vec<(String, String, Option<Value>)> = vec![];
    for e in BufReader::new(file).lines().map_while(Result::ok).filter_map(|l| serde_json::from_str::<Value>(&l).ok()) {
        if e["isSidechain"] == true || claude && s(&e["uuid"]).is_empty() {
            continue;
        }
        let shown = message(&e, claude).filter(|(role, t)| e["isCompactSummary"] != true && (role == "assistant" || is_prompt(t))).map(|(role, t)| {
            let t = if role == "user" { t.split("\n\nRules for files in ").next().unwrap_or_default() } else { &t };
            json!({"role":role,"text":t.trim(),"at":e["timestamp"]})
        });
        let after = e["parentUuid"].as_str().or(e["logicalParentUuid"].as_str()).unwrap_or_default();
        chain.push((s(&e["uuid"]).into(), after.into(), shown));
    }
    // Claude keeps parts the user went back from in the same file: follow the links from the last line.
    if claude {
        let at: std::collections::HashMap<&str, usize> = chain.iter().enumerate().map(|(i, l)| (l.0.as_str(), i)).collect();
        let mut keep = vec![false; chain.len()];
        let mut next = chain.len().checked_sub(1);
        while let Some(i) = next {
            keep[i] = true;
            next = at.get(chain[i].1.as_str()).copied().filter(|n| *n < i);
        }
        let mut kept = keep.into_iter();
        chain.retain(|_| kept.next() == Some(true));
    }
    let mut out: Vec<Value> = vec![];
    let mut size = 0;
    let mut more = false;
    for m in chain.into_iter().rev().filter_map(|l| l.2) {
        size += s(&m["text"]).len();
        if size > SHOWN && !out.is_empty() {
            more = true;
            break;
        }
        out.push(m);
    }
    out.reverse();
    (out, more)
}
pub fn transcript(provider: &str, session: &str, folder: &str) -> String {
    let claude = provider == "Claude Code";
    let path = if claude {
        claude_dir(folder).join(format!("{session}.jsonl"))
    } else {
        codex_transcript(&codex_home(), session).unwrap_or_default()
    };
    let history = messages(&path, claude, usize::MAX)
        .into_iter()
        .filter(|(r, t)| r == "assistant" || is_prompt(t))
        .map(|(r, t)| {
            format!(
                "{}: {}",
                if r == "user" { "User" } else { provider },
                t.trim()
            )
        })
        .collect::<Vec<_>>()
        .join("\n\n");
    if history.is_empty() {
        "The earlier session could not be read.".into()
    } else {
        tail(&history, 20000)
    }
}
fn describe(name: &str, spec: &Value, scope: &str, codex: bool) -> Value {
    let target = if !s(&spec["url"]).is_empty() {
        s(&spec["url"]).to_owned()
    } else {
        let mut parts = vec![s(&spec["command"]).to_owned()];
        parts.extend(arr(&spec["args"]).iter().map(|v| s(v).to_owned()));
        parts.join(" ").trim().to_string()
    };
    let mut out = json!({"name":name,"transport":if !s(&spec["url"]).is_empty(){spec["type"].as_str().unwrap_or("http")}else{"stdio"},"target":target,"scope":scope});
    if codex {
        out["enabled"] = spec.get("enabled").cloned().unwrap_or(json!(true));
    }
    // Enough to add the same server to the other agent.
    let headers = if codex { &spec["http_headers"] } else { &spec["headers"] };
    out["config"] = json!({"command":spec["command"],"args":spec["args"],"env":spec["env"],"url":spec["url"],
        "headers":headers,"bearer":spec["bearer_token_env_var"]});
    out
}
fn servers(out: &mut Vec<Value>, spec: &Value, scope: &str, codex: bool) {
    if let Some(o) = spec.as_object() {
        for (n, spec) in o {
            out.push(describe(n, spec, scope, codex));
        }
    }
}
pub fn agent_info(folder: &str) -> Value {
    let mut agents = vec![];
    for (name, exe, package, docs) in [
        (
            "Claude Code",
            "claude",
            "@anthropic-ai/claude-code",
            "https://docs.claude.com/en/docs/claude-code",
        ),
        (
            "Codex",
            "codex",
            "@openai/codex",
            "https://developers.openai.com/codex/cli",
        ),
    ] {
        let path = which(exe);
        let mut mcp = vec![];
        if path.is_some() {
            if name == "Claude Code" {
                let config_dir = if wmux_profiles().is_some() || std::env::var_os("CLAUDE_CONFIG_DIR").is_some() {
                    claude_home()
                } else {
                    home()
                };
                let data = read_json(config_dir.join(".claude.json"));
                servers(&mut mcp, &data["mcpServers"], "user", false);
                if !folder.is_empty() {
                    if let Some(projects) = data["projects"].as_object() {
                        let norm = |p: &str| absolute(p).to_string_lossy().to_lowercase();
                        if let Some((_, project)) =
                            projects.iter().find(|(k, _)| norm(k) == norm(folder))
                        {
                            servers(&mut mcp, &project["mcpServers"], "local", false);
                        }
                    }
                    servers(
                        &mut mcp,
                        &read_json(Path::new(folder).join(".mcp.json"))["mcpServers"],
                        "project",
                        false,
                    );
                }
            } else {
                let data = fs::read_to_string(codex_home().join("config.toml"))
                    .ok()
                    .and_then(|t| toml::from_str::<toml::Value>(&t).ok())
                    .and_then(|v| serde_json::to_value(v).ok())
                    .unwrap_or_default();
                servers(&mut mcp, &data["mcp_servers"], "user", true);
            }
        }
        let version = if path.is_some() {
            agent_run(&strings(&[exe, "--version"]), "", 20)
                .ok()
                .filter(|(c, _)| *c == 0)
                .and_then(|(_, o)| o.lines().next().map(String::from))
                .unwrap_or_default()
        } else {
            String::new()
        };
        agents.push(json!({"name":name,"command":exe,"package":package,"docs":docs,"installed":path.is_some(),"path":path.map(|p|p.to_string_lossy().to_string()).unwrap_or_default(),"version":version,"mcp":mcp}));
    }
    json!({"agents":agents,"npm":which("npm").is_some()})
}
pub fn agent_run(args: &[String], folder: &str, timeout: u64) -> Result<(i32, String), String> {
    if which(&args[0]).is_none() {
        return Ok((127, format!("{} was not found on PATH.", args[0])));
    }
    let o = run(args, folder, "", timeout)?;
    Ok((
        o.status.code().unwrap_or(-1),
        format!(
            "{}{}",
            String::from_utf8_lossy(&o.stdout),
            String::from_utf8_lossy(&o.stderr)
        )
        .trim()
        .into(),
    ))
}
pub fn agent_action(c: &Value) -> (i32, String) {
    let claude = c["agent"] == "Claude Code";
    let exe = if claude { "claude" } else { "codex" };
    let folder = if claude { s(&c["folder"]) } else { "" };
    let scope = c["scope"]
        .as_str()
        .filter(|s| !s.is_empty())
        .unwrap_or("user");
    let name = s(&c["name"]);
    let mut a;
    let timeout = if c["action"] == "install" { 600 } else { 60 };
    match s(&c["action"]) {
        "install" => {
            a = strings(&[
                "npm",
                "install",
                "-g",
                if claude {
                    "@anthropic-ai/claude-code@latest"
                } else {
                    "@openai/codex@latest"
                },
            ])
        }
        "add_mcp" => {
            a = strings(&[exe, "mcp", "add"]);
            if claude {
                a.extend(strings(&["--scope", scope]));
            }
            let pairs = |v: &Value| -> Vec<(String, String)> {
                v.as_object().map(|o| o.iter().map(|(k, v)| (k.clone(), v.as_str().map(String::from).unwrap_or_else(|| v.to_string()))).collect()).unwrap_or_default()
            };
            let headers = pairs(&c["headers"]);
            if !headers.is_empty() && !claude {
                return (1, "Codex cannot take headers through `codex mcp add`. Add them under http_headers in ~/.codex/config.toml.".into());
            }
            if !s(&c["url"]).is_empty() {
                if claude {
                    a.extend(strings(&["--transport", "http", name, s(&c["url"])]));
                    for (k, v) in headers {
                        a.extend(["-H".into(), format!("{k}: {v}")]);
                    }
                } else {
                    a.extend(strings(&[name, "--url", s(&c["url"])]));
                }
            } else {
                // After the name: Claude's -e takes several values and would swallow it.
                a.push(name.into());
                for (k, v) in pairs(&c["env"]) {
                    a.extend([if claude { "-e" } else { "--env" }.into(), format!("{k}={v}")]);
                }
                a.extend(strings(&["--", s(&c["command"])]));
                a.extend(arr(&c["args"]).iter().map(|v| s(v).into()));
            }
        }
        "remove_mcp" => {
            a = strings(&[exe, "mcp", "remove"]);
            if claude {
                a.extend(strings(&["--scope", scope]));
            }
            a.push(name.into());
        }
        _ => return (1, format!("Unknown action: {}", s(&c["action"]))),
    }
    agent_run(&a, folder, timeout).unwrap_or_else(|e| (1, e))
}
