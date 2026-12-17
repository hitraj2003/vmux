use super::*;
use std::{fs, io::Write, path::PathBuf, time::Duration};
struct Temp(PathBuf);
impl Temp {
    fn new() -> Self {
        let p = std::env::temp_dir().join(format!("wmux-test-{}", id()));
        fs::create_dir_all(&p).unwrap();
        Self(p)
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn state() -> (Arc<State>, Receiver<Value>) {
    let (tx, rx) = mpsc::channel();
    (
        Arc::new(State {
            events: tx,
            pending: Mutex::new(HashMap::new()),
            running: Mutex::new(HashMap::new()),
            worker_runs: Mutex::new(HashMap::new()),
            edited: Mutex::new(HashMap::new()),
            requests: AtomicU64::new(1),
            stopping: AtomicBool::new(false),
            replay: AtomicBool::new(false),
            live: Mutex::new(HashMap::new()),
            spare: Mutex::new(None),
            closing: Mutex::new(Default::default()),
            codex: Mutex::new(None),
            codex_chats: Mutex::new(HashMap::new()),
        }),
        rx,
    )
}
fn fixture(name: &str) -> String {
    let v: Value = serde_json::from_str(include_str!("../tests/providers.json")).unwrap();
    s(&v[name]).into()
}
fn git_ok(folder: &str, args: &[&str]) {
    let mut a = strings(&["git", "-c", "user.name=t", "-c", "user.email=t@t"]);
    a.extend(strings(args));
    let o = run(&a, folder, "", 20).unwrap();
    assert!(o.status.success(), "{}", String::from_utf8_lossy(&o.stderr));
}
fn repo() -> (Temp, PathBuf, review::Baseline) {
    let temp = Temp::new();
    let repo = temp.0.join("repo");
    let root = repo.join("sub dir");
    fs::create_dir_all(&root).unwrap();
    let dir = repo.to_str().unwrap();
    git_ok(dir, &["init"]);
    git_ok(dir, &["config", "core.autocrlf", "true"]);
    for (name, bytes) in [
        ("clean.txt", &b"one\r\ntwo\r\n"[..]),
        ("dirty.txt", b"base\r\n"),
        (".gitignore", b"secret.env\r\n"),
        ("gone.txt", b"x\r\n"),
    ] {
        fs::write(root.join(name), bytes).unwrap();
    }
    git_ok(dir, &["add", "."]);
    git_ok(dir, &["commit", "-m", "x"]);
    fs::write(root.join("dirty.txt"), b"base\r\nuser work\r\n").unwrap();
    fs::write(root.join("untracked é.txt"), b"mine\n").unwrap();
    fs::write(root.join("secret.env"), b"key\n").unwrap();
    let base = review::begin(root.to_str().unwrap()).unwrap();
    (temp, root, base)
}
#[test]
fn provider_errors_explain_install_and_sign_in() {
    let missing = provider::provider_error("Claude Code", "claude was not found on PATH.");
    assert!(missing.contains("Install Claude Code") && missing.contains("restart Vmux"));
    let signed_out = provider::provider_error("Codex", "unexpected status 401 Unauthorized");
    assert!(signed_out.contains("codex login"));
    let signed_out = provider::provider_error("Claude Code", "Not logged in. Please run /login.");
    assert!(signed_out.contains("claude auth login"));
    let limited = "You've hit your usage limit.";
    assert_eq!(provider::provider_error("Claude Code", limited), limited);
    assert!(provider::provider_error("Codex", "").is_empty());
}

#[test]
fn provider_arguments() {
    assert_eq!(
        models::resolve("Opus").unwrap(),
        ("Claude Code".into(), "opus".into())
    );
    assert_eq!(
        models::resolve("Astra").unwrap(),
        ("Codex".into(), "gpt-6.2-astra".into())
    );
    assert_eq!(
        models::resolve("Codex: custom-model").unwrap(),
        ("Codex".into(), "custom-model".into())
    );
    assert!(
        !models::provider_command("Claude Code", "", models::DEFAULT)
            .contains(&"--permission-mode".into())
    );
    let c = models::provider_command("Claude Code", "Accept edits", "sonnet");
    assert!(c.contains(&"acceptEdits".into()) && c.contains(&"--model=sonnet".into()));
    let c = models::provider_command("Codex", "Workspace write", "gpt-6.2-sol");
    assert!(c.contains(&"workspace-write".into()) && c.contains(&"--model=gpt-6.2-sol".into()));
    assert_eq!(c.last().unwrap(), "-");
    assert!(models::resolve("bad").is_err());
}
#[test]
fn interactive_approvals() {
    for (provider, mode, name, expected, allow) in [
        (
            "Claude Code",
            "Manual",
            "CLAUDE_APPROVAL",
            "marker.txt",
            false,
        ),
        ("Codex", "On request", "CODEX_APPROVAL", "git status", true),
    ] {
        let folder = Temp::new();
        let (state, rx) = state();
        let turn = state.register("test");
        let st = state.clone();
        let cwd = folder.0.to_string_lossy().into_owned();
        let args = vec![
            which("python").unwrap().to_string_lossy().into(),
            "-c".into(),
            fixture(name),
        ];
        let worker = std::thread::spawn(move || {
            provider::stream(
                &st,
                &turn,
                "test",
                &cwd,
                "Test approval",
                provider,
                mode,
                models::DEFAULT,
                &args,
                vec![],
            )
        });
        let event = rx.recv_timeout(Duration::from_secs(10)).unwrap();
        assert_eq!(event["kind"], "approval");
        assert!(s(&event["description"]).contains(expected));
        state.handle(json!({"op":"approve","request":event["request"],"allow":allow}));
        assert_eq!(worker.join().unwrap(), "");
    }
}
#[test]
fn subprocess_handoff_same_workspace() {
    let folder = Temp::new();
    let dir = folder.0.to_str().unwrap();
    git_ok(dir, &["init", "-q"]);
    let (st, rx) = state();
    let args = strings(&["python", "-c", &fixture("CLAUDE")]);
    assert_eq!(
        provider::stream(
            &st,
            &Turn::default(),
            "t",
            dir,
            "Explain the workspace.",
            "Claude Code",
            "",
            models::DEFAULT,
            &args,
            vec![]
        ),
        ""
    );
    let checkpoint = rx.recv().unwrap();
    assert_eq!(checkpoint["kind"], "output");
    let prompt = handoff(
        "Explain the workspace.",
        "Claude Code",
        s(&checkpoint["text"]),
        &git_status(dir),
    );
    let args = strings(&["python", "-c", &fixture("CODEX")]);
    assert_eq!(
        provider::stream(
            &st,
            &Turn::default(),
            "t",
            dir,
            &prompt,
            "Codex",
            "Workspace write",
            models::DEFAULT,
            &args,
            vec![]
        ),
        ""
    );
    let events: Vec<_> = rx.try_iter().collect();
    assert!(events
        .iter()
        .any(|v| v["text"] == "Finished from the Claude checkpoint.\n"));
    assert!(!events
        .iter()
        .any(|v| s(&v["text"]).contains("raw shell dump")));
}
#[test]
fn reject_keeps_user_work() {
    let (temp, root, base) = repo();
    let store = temp.0.join("store");
    let before: HashMap<_, _> = entries(&root)
        .into_iter()
        .map(|p| (p.file_name().unwrap().to_owned(), fs::read(p).unwrap()))
        .collect();
    for name in ["clean.txt", "dirty.txt", "untracked é.txt", "secret.env"] {
        let mut f = fs::OpenOptions::new()
            .append(true)
            .open(root.join(name))
            .unwrap();
        f.write_all(b"agent\n").unwrap();
    }
    fs::write(root.join("new.txt"), b"agent\n").unwrap();
    fs::remove_file(root.join("gone.txt")).unwrap();
    let names = vec![
        "clean.txt".into(),
        root.join("dirty.txt").to_string_lossy().to_string(),
        "untracked é.txt".into(),
        "secret.env".into(),
        "new.txt".into(),
        "gone.txt".into(),
        "../../outside.txt".into(),
    ];
    let result = review::finish_in(&base, &names, &store).unwrap().unwrap();
    let paths: Vec<_> = arr(&result["files"])
        .iter()
        .map(|v| s(&v["path"]).to_string())
        .collect();
    assert_eq!(
        paths,
        [
            "clean.txt",
            "dirty.txt",
            "untracked é.txt",
            "new.txt",
            "gone.txt"
        ]
    );
    for f in arr(&result["files"]) {
        review::decide_in(s(&result["review"]), s(&f["path"]), true, &store).unwrap();
    }
    for (name, bytes) in before {
        let got = fs::read(root.join(&name)).unwrap();
        if name == "secret.env" {
            assert_eq!(got, b"key\nagent\n");
        } else {
            assert_eq!(got, bytes);
        }
    }
    review::decide_in(s(&result["review"]), "new.txt", false, &store).unwrap();
    assert_eq!(fs::read(root.join("new.txt")).unwrap(), b"agent\n");
}
#[test]
fn repository_without_commits() {
    let t = Temp::new();
    let dir = t.0.to_str().unwrap();
    git_ok(dir, &["init"]);
    fs::write(t.0.join("mine.txt"), "mine").unwrap();
    let base = review::begin(dir).unwrap();
    fs::write(t.0.join("mine.txt"), "agent").unwrap();
    fs::write(t.0.join("new.txt"), "agent").unwrap();
    let store = t.0.join("store");
    let r = review::finish_in(&base, &strings(&["mine.txt", "new.txt"]), &store)
        .unwrap()
        .unwrap();
    for f in arr(&r["files"]) {
        review::decide_in(s(&r["review"]), s(&f["path"]), true, &store).unwrap();
    }
    assert_eq!(fs::read(t.0.join("mine.txt")).unwrap(), b"mine");
    assert!(!t.0.join("new.txt").exists());
}
#[test]
fn approval_previews() {
    let temp = Temp::new();
    let path = temp.0.join("ask.txt");
    fs::write(&path, b"one\r\ntwo\r\n").unwrap();
    let ask = |head: &str, v: Value| review::preview(&format!("{head}\n\n{v}"));
    let r = ask(
        "Edit",
        json!({"file_path":path.to_string_lossy(),"old_string":"two\n","new_string":"2\n"}),
    )
    .unwrap();
    let lines: Vec<_> = arr(&r["hunks"])
        .iter()
        .flat_map(|h| arr(&h["lines"]))
        .map(|v| (s(&v["type"]).to_owned(), s(&v["text"]).to_owned()))
        .collect();
    assert_eq!(
        lines,
        vec![
            ("context".into(), "one".into()),
            ("remove".into(), "two".into()),
            ("add".into(), "2".into())
        ]
    );
    assert!(
        ask(
            "Write",
            json!({"file_path":temp.0.join("made.txt").to_string_lossy(),"content":"a\n\nb"})
        )
        .unwrap()["created"]
            == true
    );
    for v in [
        json!({"file_path":path.to_string_lossy(),"old_string":"missing","new_string":"x"}),
        json!({"file_path":path.to_string_lossy(),"content":"x".repeat(500)}),
        json!({"file_path":path.to_string_lossy(),"content":"x\n".repeat(700)}),
    ] {
        assert!(ask(
            if v.get("old_string").is_some() {
                "Edit"
            } else {
                "Write"
            },
            v
        )
        .is_none());
    }
    assert!(ask("Bash", json!({"command":"ls"})).is_none());
    let change = json!({"path":path.to_string_lossy(),"kind":{"type":"update","move_path":null},"diff":"@@ -1 +1 @@\n-one\n+1\n"});
    assert_eq!(
        ask("File changes", json!({"changes":[change]})).unwrap()["hunks"][0]["lines"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert!(ask(
        "File changes",
        json!({"changes":[change],"grantRoot":"C:/"})
    )
    .is_none());
}
#[test]
fn later_change_is_left_alone() {
    let (temp, root, base) = repo();
    fs::write(root.join("clean.txt"), "agent\n").unwrap();
    let store = temp.0.join("store");
    let r = review::finish_in(&base, &strings(&["clean.txt"]), &store)
        .unwrap()
        .unwrap();
    fs::write(root.join("clean.txt"), "user again\n").unwrap();
    assert!(review::decide_in(s(&r["review"]), "clean.txt", true, &store).is_err());
    assert_eq!(fs::read(root.join("clean.txt")).unwrap(), b"user again\n");
    for bad in ["../x", "..", ""] {
        assert!(review::decide_in(bad, "clean.txt", true, &store).is_err());
    }
}
#[test]
fn delegate_and_browser_brokers() {
    let (state, rx) = state();
    let turn = state.register("parent");
    for browser in [false, true] {
        let broker = broker::start(state.clone(), broker::slot("parent", turn.clone()), browser).unwrap();
        let cfg = broker.config.clone();
        let request = if browser {
            json!({"name":"browser_snapshot","arguments":{}})
        } else {
            json!({"name":"delegate_task","arguments":{"assignment":"Review parser","model":"Astra"}})
        };
        let t = std::thread::spawn(move || {
            broker::mcp_answer(
                "tools/call",
                &request,
                s(&cfg["args"][1]),
                s(&cfg["env"][if browser {
                    "WMUX_BROWSER_TOKEN"
                } else {
                    "WMUX_DELEGATION_TOKEN"
                }]),
                browser,
            )
            .unwrap()
        });
        let e = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(e["id"], "parent");
        if browser {
            assert_eq!(e["kind"], "browser");
            state.handle(json!({"op":"browser_result","request":e["request"],"result":{"ask":"Allow browser?"}}));
            let e = rx.recv_timeout(Duration::from_secs(5)).unwrap();
            assert_eq!(e["kind"], "approval");
            state.handle(json!({"op":"approve","request":e["request"],"allow":false}));
            assert_eq!(t.join().unwrap()["isError"], true);
        } else {
            assert_eq!(e["kind"], "delegate");
            state.handle(json!({"op":"delegate_result","request":e["request"],"result":"Parser findings","failed":false}));
            let r = t.join().unwrap();
            assert_eq!(r["isError"], false);
            assert_eq!(r["content"][0]["text"], "Parser findings");
        }
    }
}
#[test]
fn cancel_pending_approval() {
    let (state, rx) = state();
    let turn = state.register("cancel");
    let st = state.clone();
    let t = std::thread::spawn(move || st.approve("cancel", "Bash\n\n{}", &turn));
    assert_eq!(
        rx.recv_timeout(Duration::from_secs(5)).unwrap()["kind"],
        "approval"
    );
    state.cancel("cancel");
    assert!(!t.join().unwrap());
}
#[test]
fn event_fields_and_output_deduplication() {
    let mut parser = events::Parser::default();
    let delta = parser.event(
        &json!({"type":"stream_event","event":{"delta":{"type":"text_delta","text":"Hello"}}}),
    );
    assert_eq!(delta[0], json!({"kind":"output","text":"Hello"}));
    let events=parser.event(&json!({"type":"assistant","message":{"model":"m","usage":{"input_tokens":1,"cache_creation_input_tokens":2,"cache_read_input_tokens":3,"output_tokens":4},"content":[{"type":"text","text":"Hello"}]}}));
    assert_eq!(events, vec![json!({"kind":"output","text":"\n"})]);
    assert_eq!(
        parser.event(&json!({"type":"result","modelUsage":{"m":{"contextWindow":100}}})),
        vec![json!({"kind":"usage","cached":3,"fresh":3,"output":4,"limit":100})]
    );
    let mut parser = events::Parser::default();
    assert_eq!(
        parser.event(&json!({"type":"result","total_cost_usd":0.25,"usage":{"input_tokens":10,"cache_creation_input_tokens":5,"cache_read_input_tokens":100,"output_tokens":7}})),
        vec![json!({"kind":"spent","input":15,"cached":100,"output":7,"cost":0.25})]
    );
}

#[test]
fn codex_turn_spent_is_the_thread_total_difference() {
    let mut turn = provider::CodexTurn::new("", "", "", vec![]);
    let usage = |total: i64, cached: i64, out: i64, last: i64| json!({"tokenUsage":{
        "total":{"inputTokens":total,"cachedInputTokens":cached,"outputTokens":out},
        "last":{"inputTokens":last,"cachedInputTokens":0,"outputTokens":0}}});
    turn.track(&usage(1000, 400, 50, 300));
    turn.track(&usage(1500, 600, 80, 500));
    // Before the turn: 700 input, 400 cached, 50 output. After: 1500, 600, 80.
    // Codex counts cached tokens inside input, so fresh input is 800 - 200.
    assert_eq!(turn.spent(), Some(json!({"kind":"spent","input":600,"cached":200,"output":30})));
}

#[test]
fn attachments_are_staged_ignored_and_scoped_to_the_workspace() {
    let temp = Temp::new();
    let root = temp.0.to_str().unwrap();
    git_ok(root, &["init"]);
    let name = "outside name.txt";
    let path = events::save_workspace_attachment(name, "Zmlyc3QgbGluZQo=", root).unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"first line\n");
    assert!(resolved(&path).starts_with(resolved(temp.0.join(".vmux/attachments"))));
    let prompt = format!("Read this.\n\nAttached files:\n- {path}");
    assert_eq!(events::attached_in(&prompt, root), vec![path.clone()]);
    let other = Temp::new();
    assert!(events::attached_in(&prompt, other.0.to_str().unwrap()).is_empty());
    // A chat saved before the .wmux to .vmux rename still finds its file.
    let legacy = path.replacen(".vmux", ".wmux", 1);
    assert_eq!(events::attached_in(&format!("Attached files:\n- {legacy}"), root), vec![path.clone()]);
    assert!(git(root, &["check-ignore", "-q", "--", &path]).unwrap().status.success());
    assert!(git_status(root).contains("Clean"));
    assert!(events::save_workspace_attachment(name, "invalid!", root).is_err());
    assert!(events::save_workspace_attachment(name, "eA==", "").is_err());
    assert!(events::save_workspace_attachment(name, "eA==", &path).is_err());
    let blocked = Temp::new();
    fs::write(blocked.0.join(".vmux"), "file").unwrap();
    assert!(events::save_workspace_attachment(name, "eA==", blocked.0.to_str().unwrap()).is_err());
}

#[test]
fn generated_attachment_changes_are_excluded_from_review() {
    let (_temp, root, base) = repo();
    let attachment = events::save_workspace_attachment("sample.txt", "eA==", root.to_str().unwrap()).unwrap();
    assert!(review::finish_in(&base, &[attachment], &root.join("reviews")).unwrap().is_none());
}
