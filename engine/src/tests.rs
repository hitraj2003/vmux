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
            claims: Default::default(),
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
    let base = review::begin(root.to_str().unwrap());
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
    let expired = provider::provider_error("Claude Code", "Failed to authenticate: OAuth session expired and could not be refreshed");
    assert!(expired.contains("claude auth login"));
    let revoked = provider::provider_error("Codex", "Your access token could not be refreshed because your refresh token was revoked. Please log out and sign in again.");
    assert!(revoked.contains("codex login"));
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
    let base = review::begin(dir);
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

#[test]
fn going_back_restores_files_and_keeps_hand_edits() {
    let temp = Temp::new();
    let (root, store) = (temp.0.join("plain"), temp.0.join("reviews"));
    fs::create_dir_all(&root).unwrap();
    let file = |name: &str| root.join(name);
    let read = |name: &str| fs::read_to_string(file(name)).ok();
    for name in ["a.txt", "hand.txt", "between.txt", "gone.txt"] {
        fs::write(file(name), "0").unwrap();
    }
    // Two turns in a folder without Git, each with the copies the hook makes before an edit.
    let (state, _rx) = state();
    let turn = |names: &[&str], text: &str| {
        let mut base = review::begin(root.to_str().unwrap());
        state.claims.begin("t", "Chat", "");
        for name in names {
            state.claims.take("t", file(name).to_str().unwrap()).unwrap();
            if text.is_empty() { fs::remove_file(file(name)).unwrap() } else { fs::write(file(name), text).unwrap() }
        }
        base.copied = state.claims.copies("t");
        state.claims.end("t");
        let names: Vec<String> = names.iter().map(|n| n.to_string()).collect();
        s(&review::finish_in(&base, &names, &store).unwrap().unwrap()["review"]).to_string()
    };
    let one = turn(&["a.txt", "new.txt", "hand.txt", "between.txt"], "1");
    fs::write(file("between.txt"), "mine").unwrap();
    let two = turn(&["a.txt", "between.txt"], "2");
    let three = turn(&["gone.txt"], "");
    fs::write(file("hand.txt"), "mine").unwrap();

    let steps = [json!({"review":one}), json!({"review":two}), json!({"review":three})];
    let states = |v: &Value| arr(&v["files"]).iter().map(|f| format!("{}={}", s(&f["name"]), s(&f["state"]))).collect::<Vec<_>>().join(" ");
    let look = review::restore(&steps, true, false, &store).unwrap();
    assert_eq!(states(&look), "a.txt=ready new.txt=ready hand.txt=changed between.txt=changed gone.txt=ready");
    assert_eq!(read("a.txt").unwrap(), "2", "a check writes nothing");

    let done = review::restore(&steps, false, false, &store).unwrap();
    assert_eq!(states(&done), "a.txt=restored new.txt=restored hand.txt=changed between.txt=changed gone.txt=restored");
    assert_eq!((read("a.txt").unwrap(), read("new.txt"), read("hand.txt").unwrap(), read("gone.txt").unwrap()), ("0".into(), None, "mine".into(), "0".into()));

    // The replaced content comes back, hand edits included.
    let undo = [json!({"review":done["undo"]})];
    review::restore(&undo, false, false, &store).unwrap();
    assert_eq!((read("a.txt").unwrap(), read("new.txt").unwrap(), read("gone.txt")), ("2".into(), "1".into(), None));
    let all = review::restore(&steps, false, true, &store).unwrap();
    assert_eq!((read("hand.txt").unwrap(), read("between.txt").unwrap()), ("0".into(), "0".into()));
    review::restore(&[json!({"review":all["undo"]})], false, false, &store).unwrap();
    assert_eq!((read("hand.txt").unwrap(), read("between.txt").unwrap()), ("mine".into(), "2".into()));

    let lost = review::restore(&[json!({"review":"0".repeat(32)}), json!({"review":"../x"})], true, false, &store).unwrap();
    assert_eq!((lost["missing"].as_i64(), arr(&lost["files"]).len()), (Some(2), 0));
    let skipped = review::restore(&[json!({"review":one,"skip":["new.txt","hand.txt","between.txt"]})], true, false, &store).unwrap();
    assert_eq!(states(&skipped), "a.txt=changed");
}

#[test]
fn chats_in_one_folder_wait_for_each_others_files() {
    let temp = Temp::new();
    let path = temp.0.join("Shared.txt");
    fs::write(&path, "x").unwrap();
    let (path, other) = (path.to_str().unwrap().to_string(), path.to_str().unwrap().to_uppercase());
    let (state, rx) = state();
    let short = Duration::from_millis(300);
    state.claims.begin("a", "First chat", "");
    state.claims.begin("b", "Second chat", "");
    assert_eq!(claims::wait(&state, "a", &path, short), None);
    assert_eq!(claims::wait(&state, "b", &other, short).as_deref(), Some("First chat"));
    let told = rx.recv_timeout(Duration::from_secs(1)).unwrap();
    assert_eq!((s(&told["id"]), s(&told["text"])), ("b", "Waiting for SHARED.TXT"));
    // An agent the first chat started works for it, and gives the file back.
    state.claims.begin("child", "Agent", "a");
    assert_eq!(claims::wait(&state, "child", &path, short), None);
    state.claims.end("child");
    assert!(claims::wait(&state, "b", &path, short).is_some());
    // The file is free as soon as the turn ends.
    let later = state.clone();
    let end = std::thread::spawn(move || { std::thread::sleep(Duration::from_millis(100)); later.claims.end("a"); });
    assert_eq!(claims::wait(&state, "b", &path, Duration::from_secs(5)), None);
    end.join().unwrap();
    // Unknown chats are never held up.
    assert_eq!(claims::wait(&state, "nobody", &path, short), None);

    // The real hook program against the real listener.
    let exe = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/debug/wmux-engine.exe");
    if !exe.is_file() { return; }
    state.claims.begin("c", "Third chat", "");
    let (address, token) = claims::server(&state).unwrap();
    let ask = |task: &str, token: &str, path: &str| {
        let mut child = std::process::Command::new(&exe).args(["claim-hook", "edit"]).env_remove("WMUX_TASK_FILE")
            .env("WMUX_TASK_ID", task).env("WMUX_CLAIMS", &address).env("WMUX_CLAIMS_TOKEN", token)
            .stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).spawn().unwrap();
        child.stdin.take().unwrap().write_all(json!({"tool_input":{"file_path":path}}).to_string().as_bytes()).unwrap();
        String::from_utf8(child.wait_with_output().unwrap().stdout).unwrap()
    };
    let free = temp.0.join("free.txt");
    assert_eq!(ask("c", &token, free.to_str().unwrap()), "");
    assert_eq!(ask("c", "wrong", &path), "", "a problem lets the edit through");
    state.stopping.store(true, Ordering::SeqCst); // ends the wait at once
    let answer: Value = serde_json::from_str(&ask("c", &token, &path)).unwrap();
    assert_eq!(answer["hookSpecificOutput"]["permissionDecision"], "deny");
    assert!(s(&answer["hookSpecificOutput"]["permissionDecisionReason"]).contains("Second chat"));
}

/// Two chats in one Git folder: each review holds only its own chat's work.
#[test]
fn a_review_leaves_out_the_work_of_another_chat() {
    let (_temp, root, _) = repo();
    let path = root.join("clean.txt");
    let file = path.to_str().unwrap().to_string();
    let (state, rx) = state();
    let folder = root.to_str().unwrap();
    // Chat A starts, B edits the file and ends, then A edits it.
    let base = review::begin(folder);
    state.claims.begin("a", "A", "");
    state.claims.begin("b", "B", "");
    state.claims.take("b", &file).unwrap();
    fs::write(&path, "from b\r\n").unwrap();
    state.claims.end("b");
    state.claims.take("a", &file).unwrap();
    fs::write(&path, "from b\r\nfrom a\r\n").unwrap();
    // C waits for the file while A's turn ends: it may not write before A's review has read it.
    state.claims.begin("c", "C", "");
    let (waiting, at) = (state.clone(), file.clone());
    let c = std::thread::spawn(move || {
        while waiting.claims.take("c", &at).is_err() { std::thread::yield_now(); }
        fs::write(&at, "from c\r\n").unwrap();
    });
    state.task_emit("a", json!({"kind":"files","files":[file]}));
    state.done("a", "", &Turn::default(), Some(base));
    c.join().unwrap();
    let event = rx.try_iter().find(|e| e["kind"] == "review").unwrap();
    let folder = review::store().join(s(&event["review"]));
    let side = |side: &str| fs::read_to_string(folder.join(format!("0.{side}"))).unwrap();
    let (before, after) = (side("before"), side("after"));
    let _ = fs::remove_dir_all(&folder);
    assert_eq!((before.as_str(), after.as_str()), ("from b\r\n", "from b\r\nfrom a\r\n"));
}

/// An agent edits a file its parent edited before and after it: going back reaches the parent's start.
#[test]
fn going_back_over_an_agents_edits_and_a_file_that_fails() {
    let temp = Temp::new();
    let (root, store) = (temp.0.join("plain"), temp.0.join("reviews"));
    fs::create_dir_all(&root).unwrap();
    let path = root.join("a.txt");
    let file = path.to_str().unwrap().to_string();
    fs::write(&path, "0").unwrap();
    let (state, _rx) = state();
    let folder = root.to_str().unwrap();
    let edit = |task: &str, text: &str| { std::thread::sleep(Duration::from_millis(2)); state.claims.take(task, &file).unwrap(); fs::write(&path, text).unwrap(); };
    let end = |task: &str, mut base: review::Baseline, name: &str| {
        base.copied = state.claims.copies(task);
        let v = review::finish_in(&base, &[name.into()], &store).unwrap().unwrap();
        state.claims.end(task);
        json!({"review":v["review"]})
    };
    let parent = review::begin(folder);
    state.claims.begin("p", "Parent", "");
    edit("p", "1");
    let child = review::begin(folder);
    state.claims.begin("c", "Agent", "p");
    edit("c", "2");
    let child = end("c", child, "a.txt");
    edit("p", "3");
    let parent = end("p", parent, "a.txt");
    let steps = [child.clone(), parent.clone()];
    let look = review::restore(&steps, true, false, &store).unwrap();
    assert_eq!((s(&look["files"][0]["state"]), arr(&look["files"][0]["reviews"]).len()), ("ready", 2));
    review::restore(&steps, false, false, &store).unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), "0");

    // Here the parent only edits after its agent: the agent's start is the first one.
    let late = review::begin(folder);
    state.claims.begin("p", "Parent", "");
    let agent = review::begin(folder);
    state.claims.begin("c", "Agent", "p");
    edit("c", "4");
    let agent = end("c", agent, "a.txt");
    edit("p", "5");
    let late = end("p", late, "a.txt");
    // A second file whose folder became a file cannot be written; the rest still goes back and can be undone.
    let sub = root.join("sub");
    fs::create_dir_all(&sub).unwrap();
    fs::write(sub.join("b.txt"), "b").unwrap();
    state.claims.begin("d", "D", "");
    let d = review::begin(folder);
    state.claims.take("d", sub.join("b.txt").to_str().unwrap()).unwrap();
    fs::remove_file(sub.join("b.txt")).unwrap();
    let d = end("d", d, "sub/b.txt");
    fs::remove_dir(&sub).unwrap();
    fs::write(&sub, "now a file").unwrap();
    let done = review::restore(&[agent, late, d], false, true, &store).unwrap();
    assert_eq!((s(&done["files"][0]["state"]), s(&done["files"][1]["state"])), ("restored", "failed"));
    assert_eq!(fs::read_to_string(&path).unwrap(), "0");
    review::restore(&[json!({"review":done["undo"]})], false, false, &store).unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), "5");
}

/// A wait that outlives its turn must not take the file for the chat's next turn.
#[test]
fn a_stopped_chat_stops_waiting() {
    let temp = Temp::new();
    let path = temp.0.join("a.txt").to_str().unwrap().to_string();
    let (state, rx) = state();
    state.claims.begin("a", "First", "");
    state.claims.begin("b", "Second", "");
    state.claims.take("a", &path).unwrap();
    let (waiting, at) = (state.clone(), path.clone());
    let wait = std::thread::spawn(move || claims::wait(&waiting, "b", &at, Duration::from_secs(5)));
    assert_eq!(s(&rx.recv_timeout(Duration::from_secs(2)).unwrap()["text"]), "Waiting for a.txt");
    state.claims.end("b");
    state.claims.begin("b", "Second", "");
    state.claims.end("a");
    assert_eq!(wait.join().unwrap().as_deref(), Some("First"));
    assert!(rx.try_recv().is_err(), "nothing says it is editing");
    state.claims.begin("c", "Third", "");
    assert!(state.claims.take("c", &path).is_ok());
}

/// npm puts a Unix script "tool" beside "tool.cmd"; Windows can only start the second.
#[cfg(windows)]
#[test]
fn programs_installed_with_npm_start() {
    let temp = Temp::new();
    let shim = temp.0.join("wmux-shim");
    fs::write(&shim, "#!/bin/sh\n").unwrap();
    fs::write(temp.0.join("wmux-shim.cmd"), "@echo ok %~1\r\n").unwrap();
    let path = shim.to_str().unwrap().to_string();
    let out = run(&[path, "two words".into()], "", "", 10).unwrap();
    assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "ok two words");
}
#[test]
fn rules_of_added_folders_go_with_a_codex_message() {
    let t = Temp::new();
    for (folder, file, text) in [("both", "AGENTS.md", "agents rule"), ("both", "CLAUDE.md", "claude rule"), ("one", "CLAUDE.md", "only rule"), ("none", "README.md", "no rule")] {
        fs::create_dir_all(t.0.join(folder)).unwrap();
        fs::write(t.0.join(folder).join(file), text).unwrap();
    }
    let dirs = json!(["both", "one", "none"].map(|d| t.0.join(d).to_string_lossy().to_string()));
    let rules = provider::added_rules("Codex", &dirs);
    assert!(rules.contains("agents rule") && rules.contains("only rule"), "{rules}");
    assert!(!rules.contains("claude rule") && !rules.contains("no rule"), "{rules}");
    assert_eq!(provider::added_rules("Codex", &json!(null)), "");
    assert_eq!(provider::added_rules("Claude Code", &dirs), "", "Claude Code reads CLAUDE.md itself");
    fs::remove_file(t.0.join("both/CLAUDE.md")).unwrap();
    assert!(provider::added_rules("Claude Code", &dirs).contains("agents rule"));
}
