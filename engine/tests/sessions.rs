//! Old chats of a folder: Vmux's own and the user's, without scripted runs.
use serde_json::{json, Value};
use std::{
    fs,
    io::{BufRead, BufReader, Write},
    path::Path,
    process::{Command, Stdio},
};

fn write(path: &Path, lines: &[Value]) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, lines.iter().map(|l| format!("{l}\n")).collect::<String>()).unwrap();
}

#[test]
fn lists_every_typed_chat_once() {
    let root = std::env::temp_dir().join(format!("wmux-sessions-{}", uuid::Uuid::new_v4()));
    let folder = root.join("project");
    fs::create_dir_all(&folder).unwrap();
    let real = fs::canonicalize(&folder).unwrap().to_string_lossy().trim_start_matches(r"\\?\").to_string();
    let name: String = real.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    let (vmux, claude, codex) = (root.join(".vmux"), root.join("claude"), root.join("codex"));
    let chat = |home: &Path, id: &str, by: &str, text: &str| {
        write(&home.join("projects").join(&name).join(format!("{id}.jsonl")), &[
            json!({"type":"queue-operation"}),
            json!({"type":"user","entrypoint":by,"message":{"content":text}}),
        ]);
    };
    for n in 0..40 {
        chat(&claude, &format!("typed-{n}"), "cli", &format!("Typed {n}"));
    }
    chat(&claude, "script", "sdk-cli", "Scripted");
    chat(&claude, "code", "claude-vscode", "From VS Code");
    chat(&claude, "both", "cli", "In both");
    chat(&vmux.join(".claude"), "both", "sdk-cli", "In both");
    let thread = |id: &str, cwd: &str, by: &str, source: Value| {
        write(&codex.join(format!("sessions/2026/12/16/rollout-{id}.jsonl")), &[
            json!({"type":"session_meta","payload":{"id":id,"cwd":cwd,"originator":by,"source":source}}),
            json!({"payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"# AGENTS.md instructions"}]}}),
            json!({"payload":{"type":"message","role":"user","content":[{"type":"input_text","text":format!("Codex {id}")}]}}),
        ]);
    };
    thread("tui", &real, "codex-tui", json!("cli"));
    thread("exec", &real, "codex_exec", json!("exec"));
    thread("agent", &real, "codex-tui", json!({"subagent":{}}));
    thread("elsewhere", &root.to_string_lossy(), "codex-tui", json!("cli"));

    let mut engine = Command::new(env!("CARGO_BIN_EXE_wmux-engine"))
        .env("WMUX_PROVIDER_ROOT", &vmux)
        .env("CLAUDE_CONFIG_DIR", &claude)
        .env("CODEX_HOME", &codex)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let mut input = engine.stdin.take().unwrap();
    writeln!(input, "{}", json!({"op":"sessions","folder":real})).unwrap();
    let mut events = BufReader::new(engine.stdout.take().unwrap()).lines().map(|l| serde_json::from_str::<Value>(&l.unwrap()).unwrap());
    let list = events
        .find(|e| e["kind"] == "sessions")
        .unwrap()["sessions"]
        .as_array()
        .unwrap()
        .clone();
    let line = |uuid: &str, after: Value, role: &str, text: &str| json!({"type":role,"uuid":uuid,"parentUuid":after,"timestamp":"2026-12-16T12:00:00Z","message":{"content":text}});
    let mut compacted = line("5", Value::Null, "user", "Summary");
    compacted["logicalParentUuid"] = json!("4");
    compacted["isCompactSummary"] = json!(true);
    write(&claude.join("projects").join(&name).join("talk.jsonl"), &[
        line("1", Value::Null, "user", "First"),
        line("2", json!("1"), "assistant", "Answer"),
        line("3", json!("2"), "user", "Taken back"),
        line("4", json!("2"), "user", "Second\n\nRules for files in C:\\x:\nrule"),
        compacted,
        line("6", json!("5"), "assistant", "Last"),
    ]);
    write(&claude.join("projects").join(&name).join("long.jsonl"), &[
        line("1", Value::Null, "user", "Too old"),
        line("2", json!("1"), "assistant", &"x".repeat(149_999)),
    ]);
    let mut history = |provider: &str, session: &str| {
        writeln!(input, "{}", json!({"op":"history","id":"t","provider":provider,"session":session,"folder":real})).unwrap();
        let event = events.find(|e| e["kind"] == "history").unwrap();
        let texts: Vec<String> = event["messages"].as_array().unwrap().iter().map(|m| m["text"].as_str().unwrap().into()).collect();
        (texts, event["more"] == true)
    };
    let shown = |texts: &[&str]| (texts.iter().map(|t| t.to_string()).collect::<Vec<_>>(), false);
    assert_eq!(history("Claude Code", "talk"), shown(&["First", "Answer", "Second", "Last"]));
    assert_eq!(history("Codex", "tui"), shown(&["Codex tui"]));
    assert_eq!(history("Claude Code", "../talk"), shown(&[]));
    let long = history("Claude Code", "long");
    assert!(long.1 && long.0.len() == 1, "the newest message stays, the older one is left out");
    drop(input);
    engine.wait().unwrap();
    let _ = fs::remove_dir_all(&root);
    let source = |id: &str| list.iter().filter(|v| v["id"] == id).map(|v| v["source"].as_str().unwrap()).collect::<Vec<_>>();
    assert_eq!(list.len(), 43, "40 typed, VS Code, one in both places, one Codex");
    assert_eq!(source("typed-0"), ["Terminal"]);
    assert_eq!(source("code"), ["VS Code"]);
    assert_eq!(source("both"), ["Vmux"]);
    assert_eq!(source("tui"), ["Terminal"]);
    for hidden in ["script", "exec", "agent", "elsewhere"] {
        assert!(source(hidden).is_empty(), "{hidden}");
    }
}
