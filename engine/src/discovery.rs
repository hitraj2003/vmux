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

fn messages(path: &Path, claude: bool, limit: usize) -> Vec<(String, String)> {
    let mut out = vec![];
    for e in lines(path, limit) {
        if claude {
            if ["user", "assistant"].contains(&s(&e["type"])) && e["isMeta"] != true {
                let t = text(&e["message"]["content"]);
                if !t.trim().is_empty() {
                    out.push((s(&e["type"]).into(), t));
                }
            }
        } else {
            let p = &e["payload"];
            if p["type"] == "message" && ["user", "assistant"].contains(&s(&p["role"])) {
                let t = text(&p["content"]);
                if !t.trim().is_empty() {
                    out.push((s(&p["role"]).into(), t));
                }
            }
        }
    }
    out
}
fn is_prompt(t: &str) -> bool {
    let t = t.trim();
    !t.is_empty() && !t.starts_with('<') && !cut(t, 200).contains("AGENTS.md")
}
fn title(path: &Path, claude: bool) -> String {
    messages(path, claude, 400)
        .into_iter()
        .find(|(r, t)| r == "user" && is_prompt(t))
        .map(|(_, t)| cut(&t.split_whitespace().collect::<Vec<_>>().join(" "), 140))
        .unwrap_or_default()
}
fn newest(mut paths: Vec<PathBuf>, limit: usize) -> Vec<PathBuf> {
    paths.sort_by(|a, b| modified(b).total_cmp(&modified(a)));
    paths.truncate(limit);
    paths
}
pub fn sessions(folder: &str) -> Value {
    let mut out = vec![];
    for p in newest(
        entries(claude_dir(folder))
            .into_iter()
            .filter(|p| p.extension().is_some_and(|e| e == "jsonl"))
            .collect(),
        30,
    ) {
        let t = title(&p, true);
        if !t.is_empty() {
            out.push(json!({"provider":"Claude Code","id":p.file_stem().unwrap_or_default().to_string_lossy(),"title":t,"updated":modified(&p)}));
        }
    }
    for p in newest(walk(&codex_home().join("sessions"), "jsonl"), 400) {
        let m = lines(&p, 1).first().cloned().unwrap_or_default()["payload"].clone();
        let a = resolved(s(&m["cwd"])).to_string_lossy().to_string();
        let b = resolved(folder).to_string_lossy().to_string();
        if if cfg!(windows) {
            a.to_lowercase() != b.to_lowercase()
        } else {
            a != b
        } {
            continue;
        }
        let t = title(&p, false);
        if !t.is_empty() && !s(&m["id"]).is_empty() {
            out.push(json!({"provider":"Codex","id":m["id"],"title":t,"updated":modified(&p)}));
        }
        if out.len() >= 60 {
            break;
        }
    }
    out.sort_by(|a, b| {
        b["updated"]
            .as_f64()
            .unwrap_or(0.)
            .total_cmp(&a["updated"].as_f64().unwrap_or(0.))
    });
    out.truncate(30);
    json!(out)
}
fn codex_transcript(root: &Path, session: &str) -> Option<PathBuf> {
    let suffix = format!("-{session}.jsonl");
    walk(&root.join("sessions"), "jsonl").into_iter().find(|path| {
        path.file_name().is_some_and(|name| name.to_string_lossy().ends_with(&suffix))
    })
}

/// Import a single session requested by a saved Vmux task. Personal sessions are
/// otherwise invisible to Vmux and their files are never modified.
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
    copy().map_err(|e| format!("Could not import the earlier Vmux session: {e}"))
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
