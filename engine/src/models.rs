use crate::util::*;
use serde_json::{json, Value};
pub const DEFAULT: &str = "Provider default";
pub const PERMISSIONS: [&str; 5] = [
    "Ask for approval",
    "Read only",
    "Edit mode",
    "Auto mode",
    "God mode",
];
pub fn catalog() -> Value {
    serde_json::from_str(include_str!("catalog.json")).unwrap_or_default()
}
pub fn resolve(selection: &str) -> Result<(String, String), String> {
    let name = selection.trim();
    for m in arr(&catalog()["models"]) {
        if s(&m[0]) == name {
            return Ok((s(&m[1]).into(), s(&m[2]).into()));
        }
    }
    if name.starts_with("claude-") {
        return Ok(("Claude Code".into(), name.into()));
    }
    // "Sol 6.1" is how Vmux shows the Codex ID gpt-6.1-sol.
    if let Some((word, version)) = name.split_once(' ') {
        if !word.is_empty() && version.chars().all(|c| c.is_ascii_digit() || c == '.') && version.starts_with(|c: char| c.is_ascii_digit()) {
            return Ok(("Codex".into(), format!("gpt-{version}-{}", word.to_lowercase())));
        }
    }
    if name.starts_with("gpt-") || name.starts_with("codex-") {
        return Ok(("Codex".into(), name.into()));
    }
    if let Some((p, m)) = name.split_once(':') {
        let p = match p.trim().to_lowercase().as_str() {
            "claude" => "Claude Code",
            "codex" => "Codex",
            _ => "",
        };
        if !p.is_empty() && !m.trim().is_empty() {
            return Ok((p.into(), m.trim().into()));
        }
    }
    Err("Choose a model or enter a Claude or Codex model ID.".into())
}
pub fn permission(name: &str, provider: &str) -> Result<String, String> {
    catalog()["permissions"][name][provider]
        .as_str()
        .map(String::from)
        .ok_or_else(|| format!("'{name}'"))
}
pub fn codex_models() -> Vec<Value> {
    arr(&read_json(codex_home().join("models_cache.json"))["models"])
}
pub fn efforts(name: &str) -> Vec<String> {
    let Ok((p, m)) = resolve(name) else {
        return vec![];
    };
    if p == "Codex" {
        for e in codex_models() {
            if s(&e["slug"]) == m {
                return arr(&e["supported_reasoning_levels"])
                    .iter()
                    .map(|e| s(&e["effort"]).into())
                    .collect();
            }
        }
        strings(&["low", "medium", "high", "xhigh"])
    } else if m == "haiku" || m == "claude-haiku-4-5" {
        vec![]
    } else {
        strings(&["low", "medium", "high", "xhigh", "max"])
    }
}
pub fn meta() -> Value {
    let mut models = Vec::new();
    let entries = arr(&catalog()["models"]);
    let mut ids = std::collections::HashSet::new();
    for m in &entries {
        if ![DEFAULT, "opus", "sonnet", "haiku"].contains(&s(&m[2])) && ids.insert(s(&m[2]).to_string()) {
            models.push(json!({"name":m[0],"provider":m[1],"efforts":efforts(s(&m[0]))}));
        }
    }
    for m in codex_models() {
        let name = s(&m["slug"]);
        if m["visibility"] == "list" && !entries.iter().any(|e| s(&e[2]) == name) {
            models.push(json!({"name":pretty(name),"provider":"Codex","efforts":efforts(name)}));
        }
    }
    json!({"id":"","kind":"meta","models":models,"permissions":PERMISSIONS})
}
pub fn provider_command(provider: &str, permission: &str, model: &str) -> Vec<String> {
    if provider == "Codex" && permission == "On request" {
        return strings(&["codex", "app-server"]);
    }
    let mut a = if provider == "Claude Code" {
        strings(&[
            "claude",
            "-p",
            "--verbose",
            "--output-format",
            "stream-json",
            "--include-partial-messages",
        ])
    } else {
        strings(&["codex", "exec", "--json", "--skip-git-repo-check"])
    };
    if provider == "Claude Code" {
        let mode = match permission {
            "Manual" => "manual",
            "Plan" => "plan",
            "Accept edits" => "acceptEdits",
            "Auto" => "auto",
            "Don't ask" => "dontAsk",
            "Bypass permissions" => "bypassPermissions",
            _ => "",
        };
        if !mode.is_empty() {
            a.extend(strings(&["--permission-mode", mode]));
        }
        a.extend(if permission == "Manual" {
            strings(&[
                "--input-format",
                "stream-json",
                "--permission-prompts",
                "host",
                "--permission-prompt-tool",
                "stdio",
            ])
        } else {
            strings(&["--permission-prompts", "none"])
        });
    } else {
        match permission {
            "Read only" | "Workspace write" | "Full access" => {
                let mode = match permission {
                    "Workspace write" => "workspace-write",
                    "Full access" => "danger-full-access",
                    _ => "read-only",
                };
                a.extend(strings(&[
                    "--sandbox",
                    mode,
                    "-c",
                    "approval_policy=\"never\"",
                ]));
            }
            "Approve for me" => a.push("--approve-for-me".into()),
            _ => {}
        }
    }
    if !model.is_empty() && model != DEFAULT {
        a.push(format!("--model={model}"));
    }
    if provider == "Codex" {
        a.push("-".into());
    }
    a
}

/// A Codex ID as Vmux shows it: gpt-6.1-sol becomes "Sol 6.1". Other IDs stay as they are.
pub fn pretty(id: &str) -> String {
    let parts: Vec<&str> = id.split('-').collect();
    if parts.len() == 3 && parts[0] == "gpt" && parts[1].starts_with(|c: char| c.is_ascii_digit()) {
        let mut word = parts[2].chars();
        if let Some(first) = word.next() {
            return format!("{}{} {}", first.to_uppercase(), word.as_str(), parts[1]);
        }
    }
    id.into()
}
