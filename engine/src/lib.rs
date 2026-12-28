//! Headless Vmux engine. Hosts exchange JSON values over channels; the CLI uses JSON lines.
pub mod broker;
pub mod claims;
pub mod codex;
pub mod cli;
pub mod discovery;
pub mod events;
pub mod login;
pub mod models;
pub mod provider;
pub mod review;
#[cfg(test)]
mod tests;
pub mod util;
pub mod workers;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering},
        mpsc::{self, Receiver, Sender},
        Arc, Mutex,
    },
    time::Duration,
};
use util::*;
#[derive(Default)]
pub struct Turn {
    pub cancelled: AtomicBool,
    pub pid: AtomicU32,
    approval: Mutex<()>,
}
type Pending = (String, String, Sender<Value>);
pub struct State {
    events: Sender<Value>,
    pending: Mutex<HashMap<String, Pending>>,
    running: Mutex<HashMap<String, Arc<Turn>>>,
    worker_runs: Mutex<HashMap<String, Arc<Turn>>>,
    edited: Mutex<HashMap<String, Vec<String>>>,
    requests: AtomicU64,
    pub stopping: AtomicBool,
    pub replay: AtomicBool,
    live: Mutex<HashMap<String, provider::Live>>,
    spare: Mutex<Option<provider::Live>>,
    closing: Mutex<std::collections::HashSet<String>>,
    pub codex: Mutex<Option<Arc<codex::Server>>>,
    codex_chats: Mutex<HashMap<String, codex::Chat>>,
    pub claims: claims::Claims,
}
impl State {
    pub fn emit(&self, v: Value) {
        let _ = self.events.send(v);
    }
    pub fn task_emit(&self, task: &str, mut v: Value) {
        if v.get("id").is_none() {
            v["id"] = json!(task);
        }
        if v["kind"] == "files" {
            for path in arr(&v["files"]) {
                self.claims.note(task, s(&path));
            }
            if let Ok(mut edited) = self.edited.lock() {
                edited
                    .entry(task.into())
                    .or_default()
                    .extend(arr(&v["files"]).iter().map(|p| s(p).to_string()));
            }
        }
        self.emit(v);
    }
    pub fn take_live(&self, task: &str) -> Option<provider::Live> {
        self.live.lock().ok()?.remove(task)
    }
    fn closed(&self, task: &str) -> bool {
        self.stopping.load(Ordering::SeqCst) || self.closing.lock().map(|mut c| c.remove(task)).unwrap_or(false)
    }
    pub fn put_live(&self, task: &str, live: provider::Live) {
        if self.closed(task) {
            return live.kill();
        }
        if let Ok(mut l) = self.live.lock() {
            if let Some(old) = l.insert(task.into(), live) {
                old.kill();
            }
        }
    }
    /// The ready, empty Claude process, if it was started with the same settings.
    pub fn take_spare(&self, key: &str) -> Option<provider::Live> {
        let mut spare = self.spare.lock().ok()?;
        if spare.as_ref().is_some_and(|l| l.key == key) {
            spare.take()
        } else {
            None
        }
    }
    pub fn put_spare(&self, live: provider::Live) {
        if self.stopping.load(Ordering::SeqCst) {
            return live.kill();
        }
        if let Ok(mut spare) = self.spare.lock() {
            if let Some(old) = spare.replace(live) {
                old.kill();
            }
        }
    }
    pub fn take_codex_chat(&self, task: &str) -> Option<codex::Chat> {
        self.codex_chats.lock().ok()?.remove(task)
    }
    pub fn put_codex_chat(&self, task: &str, chat: codex::Chat) {
        if self.closed(task) {
            return;
        }
        if let Ok(mut c) = self.codex_chats.lock() {
            c.insert(task.into(), chat);
        }
    }
    /// End a chat's live process or thread: the chat was closed or cleared. A running turn ends
    /// it when the turn finishes.
    pub fn close(&self, task: &str) {
        if self.running.lock().map(|r| r.contains_key(task)).unwrap_or(false) {
            if let Ok(mut c) = self.closing.lock() {
                c.insert(task.into());
            }
        }
        if let Some(live) = self.take_live(task) {
            live.kill();
        }
        drop(self.take_codex_chat(task));
    }
    pub fn limits(&self) {
        if let Some(mut v) = events::codex_limits() {
            v["id"] = json!("");
            v["kind"] = json!("limits");
            self.emit(v);
        }
    }
    pub fn request(
        &self,
        task: &str,
        prefix: &str,
        mut event: Value,
        turn: &Turn,
        stopped: &AtomicBool,
    ) -> Value {
        let request = format!("{prefix}{}", self.requests.fetch_add(1, Ordering::SeqCst));
        let (tx, rx) = mpsc::channel();
        if let Ok(mut pending) = self.pending.lock() {
            pending.insert(request.clone(), (task.into(), prefix.into(), tx));
        }
        event["request"] = json!(request);
        self.task_emit(task, event);
        let result = loop {
            if self.stopping.load(Ordering::SeqCst)
                || turn.cancelled.load(Ordering::SeqCst)
                || stopped.load(Ordering::SeqCst)
            {
                break match prefix {
                    "a" => json!(false),
                    "d" => {
                        json!({"result":if turn.cancelled.load(Ordering::SeqCst){"The user stopped this turn."}else{"The parent turn has ended."},"failed":true})
                    }
                    _ => broker::failure("The turn has ended."),
                };
            }
            match rx.recv_timeout(Duration::from_millis(100)) {
                Ok(v) => break v,
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(_) => break Value::Null,
            }
        };
        if let Ok(mut pending) = self.pending.lock() {
            pending.remove(&request);
        }
        result
    }
    pub fn approve(&self, task: &str, description: &str, turn: &Turn) -> bool {
        let Ok(_guard) = turn.approval.lock() else {
            return false;
        };
        let mut event = json!({"kind":"approval","description":description});
        if let Some(file) = review::preview(description) {
            event["file"] = file;
        }
        self.request(task, "a", event, turn, &AtomicBool::new(false)) == true
    }
    pub fn cancel(&self, id: &str) {
        if let Some(t) = self.running.lock().ok().and_then(|r| r.get(id).cloned()) {
            t.cancelled.store(true, Ordering::SeqCst);
            let pid = t.pid.load(Ordering::SeqCst);
            if pid != 0 {
                kill(pid);
            }
        }
    }
    pub fn done(&self, task: &str, error: &str, turn: &Turn, baseline: Option<review::Baseline>) {
        if let Ok(mut running) = self.running.lock() {
            running.remove(task);
        }
        let files = self
            .edited
            .lock()
            .ok()
            .and_then(|mut e| e.remove(task))
            .unwrap_or_default();
        if let Some(mut base) = baseline {
            base.copied = self.claims.copies(task);
            if !files.is_empty() {
                match review::finish(&base, &files) {
                    Ok(Some(mut event)) => {
                        event["kind"] = json!("review");
                        self.task_emit(task, event);
                    }
                    Err(e) => eprintln!("review failed: {e}"),
                    _ => {}
                }
            }
        }
        // Only now may a waiting chat change these files: the review above read what this turn left.
        self.claims.end(task);
        if let Ok(mut p) = self.pending.lock() {
            p.retain(|_, (owner, _, _)| owner != task);
        }
        let stopped = turn.cancelled.load(Ordering::SeqCst);
        let mut v = json!({"kind":"done","error":if stopped{""}else{error}});
        if stopped {
            v["stopped"] = json!(true);
        }
        self.task_emit(task, v);
    }
    fn register(&self, id: &str) -> Arc<Turn> {
        let turn = Arc::new(Turn::default());
        if let Ok(mut running) = self.running.lock() {
            running.insert(id.into(), turn.clone());
        }
        turn
    }
    pub fn handle(self: &Arc<Self>, c: Value) {
        if !c.is_object() {
            self.emit(json!({"id":"", "kind":"error", "text":"Bad command: expected an object"}));
            return;
        }
        let op = s(&c["op"]);
        if op == "__bad_json" {
            self.emit(json!({"id":"", "kind":"error", "text":format!("Bad command: {}", s(&c["_error"]))}));
            return;
        }
        let required: &[&str] = match op {
            "run" => &["id", "model", "permission", "folder"],
            "ask" => &["id", "model", "folder", "prompt"],
            "cancel" | "close" => &["id"],
            "review" => &["id", "review", "path", "rejected"],
            "restore" => &["id", "request", "steps"],
            "attach" => &["id", "name", "data"],
            "approve" | "delegate_result" => &["request"],
            "browser_result" => &["request", "result"],
            "commit_message" => &["id", "folder"],
            "sessions" | "status" => &["folder"],
            "history" => &["id", "provider", "session", "folder"],
            "worker_reply" | "worker_stop" => &["worker"],
            "references" => &["id", "name", "folder"],
            "agent_action" => &["id", "action", "agent"],
            "login" | "login_open" | "logout" => &["provider"],
            "instructions" => &["use"],
            "login_code" => &["provider", "code"],
            _ => &[],
        };
        if let Some(key) = required.iter().find(|k| c.get(**k).is_none()) {
            self.emit(json!({"id":"", "kind":"error", "text":format!("Bad command: '{key}'")}));
            return;
        }
        match op {
            "meta" => {
                self.emit(models::meta());
                let state = self.clone();
                std::thread::spawn(move || state.limits());
            }
            "run" => {
                let resolved = models::resolve(s(&c["model"])).and_then(|(provider, model)| {
                    models::permission(s(&c["permission"]), &provider)
                        .map(|mode| (provider, model, mode))
                });
                match resolved {
                    Ok((provider, model, mode)) => {
                        login::sync_instructions();
                        let task = s(&c["id"]);
                        let turn = self.register(task);
                        self.claims.begin(task, s(&c["title"]), s(&c["parent"]));
                        self.task_emit(task, json!({"kind":"started", "provider":provider}));
                        let state = self.clone();
                        std::thread::spawn(move || provider::run(state, c, turn, provider, model, mode));
                    }
                    Err(error) => self.task_emit(s(&c["id"]), json!({"kind":"done", "error":error})),
                }
            }
            "auth_status" => {
                let state = self.clone();
                std::thread::spawn(move || login::status(&state));
            }
            "login" => {
                let provider = s(&c["provider"]).to_string();
                let id = login::id(&provider);
                if provider != "Claude Code" && provider != "Codex" {
                    return self.emit(json!({"id":id, "kind":"login", "provider":provider, "error":"Unknown provider.", "stopped":false}));
                }
                if self.running.lock().map(|r| r.contains_key(&id)).unwrap_or(true) {
                    return;
                }
                let turn = self.register(&id);
                let state = self.clone();
                std::thread::spawn(move || login::login(state, provider, turn));
            }
            "logout" => {
                let provider = s(&c["provider"]).to_string();
                if provider != "Claude Code" && provider != "Codex" {
                    return self.emit(json!({"id":login::id(&provider), "kind":"logout", "provider":provider, "error":"Unknown provider."}));
                }
                if self.running.lock().map(|r| r.contains_key(&login::id(&provider))).unwrap_or(true) {
                    return;
                }
                let state = self.clone();
                std::thread::spawn(move || login::logout(state, provider));
            }
            "instructions" => login::set_instructions(c["use"].as_bool().unwrap_or(false)),
            "login_open" | "login_code" => {
                let provider = s(&c["provider"]);
                let result = if op == "login_open" { login::open(provider) } else { login::code(provider, s(&c["code"])) };
                if let Err(error) = result {
                    self.emit(json!({"id":login::id(provider), "kind":"login_problem", "provider":provider, "error":error}));
                }
            }
            "close" => {
                let state = self.clone();
                std::thread::spawn(move || state.close(s(&c["id"])));
            }
            "cancel" => {
                let state = self.clone();
                std::thread::spawn(move || state.cancel(s(&c["id"])));
            }
            "ask" => {
                let turn = self.register(s(&c["id"]));
                let state = self.clone();
                std::thread::spawn(move || state.ask(c, turn));
            }
            "review" => {
                let error = review::decide(s(&c["review"]), s(&c["path"]), c["rejected"] == true)
                    .err().unwrap_or_default();
                self.task_emit(s(&c["id"]), json!({"kind":"reviewed", "review":c["review"], "path":c["path"], "rejected":c["rejected"] == true, "error":error}));
            }
            "restore" => {
                let state = self.clone();
                std::thread::spawn(move || {
                    let mut event = review::restore(&arr(&c["steps"]), c["check"] == true, c["overwrite"] == true, &review::store())
                        .unwrap_or_else(|error| json!({"error":error}));
                    event["kind"] = json!("restored");
                    event["request"] = c["request"].clone();
                    state.task_emit(s(&c["id"]), event);
                });
            }
            "attach" => {
                let event = match events::save_workspace_attachment(s(&c["name"]), s(&c["data"]), s(&c["folder"])) {
                    Ok(path) => json!({"kind":"attached", "path":path}),
                    Err(error) => json!({"kind":"attached", "path":"", "error":error}),
                };
                self.task_emit(s(&c["id"]), event);
            }
            "approve" | "delegate_result" | "browser_result" => {
                let pending = self.pending.lock().ok().and_then(|mut p| p.remove(s(&c["request"])));
                if let Some((_, _, tx)) = pending {
                    let reply = match op {
                        "approve" => json!(c["allow"] == true),
                        "delegate_result" => json!({"result":c.get("result").cloned().unwrap_or(json!("")), "failed":c["failed"] == true}),
                        _ => c["result"].clone(),
                    };
                    let _ = tx.send(reply);
                }
            }
            "workers" => self.replay.store(true, Ordering::SeqCst),
            "worker_reply" => {
                if let Err(error) = workers::reply(self.clone(), s(&c["worker"]), s(&c["text"])) {
                    self.emit(json!({"id":"", "kind":"worker_reply_error", "worker":c["worker"], "error":error}));
                }
            }
            "worker_stop" => {
                let state = self.clone();
                std::thread::spawn(move || {
                    if let Err(error) = workers::stop(&state, s(&c["worker"])) {
                        state.emit(json!({"id":"", "kind":"worker_reply_error", "worker":c["worker"], "error":error}));
                    }
                });
            }
            "status" => self.emit(json!({"id":"", "kind":"status", "folder":c["folder"], "status":git_status(s(&c["folder"]))})),
            "skills" | "sessions" | "history" | "agents" | "agent_action" | "references" | "commit_message" => {
                let state = self.clone();
                std::thread::spawn(move || state.background(c));
            }
            _ => {
                let op = c.get("op").filter(|v| !v.is_null()).map(s).unwrap_or("None");
                self.emit(json!({"id":c.get("id").cloned().unwrap_or(json!("")), "kind":"error", "text":format!("Unknown op: {op}")}));
            }
        }
    }
    fn background(&self, c: Value) {
        let folder = s(&c["folder"]);
        match s(&c["op"]) {
            "skills" => self.emit(json!({
            "id":"",
            "kind":"skills",
            "folder":folder,
            "skills":discovery::skills(folder)}
            )),
            "sessions" => self.emit(json!({
            "id":"",
            "kind":"sessions",
            "folder":folder,
            "sessions":discovery::sessions(folder)}
            )),
            "history" => {
                let (messages, more) = discovery::history(s(&c["provider"]), s(&c["session"]), folder);
                self.emit(json!({"id":c["id"], "kind":"history", "messages":messages, "more":more}));
            }
            "agents" => self.agents(folder),
            "agent_action" => {
                let (code, text) = discovery::agent_action(&c);
                self.task_emit(
                    s(&c["id"]),
                    json!({
                    "kind":"agent_action",
                    "ok":code==0,
                    "text":tail(&text,
                    2000)}
                    ),
                );
                self.agents(folder);
            }
            "references" => self.references(c),
            "commit_message" => self.commit_message(c),
            _ => {}
        }
    }
    fn agents(&self, folder: &str) {
        let mut v = discovery::agent_info(folder);
        v["id"] = json!("");
        v["kind"] = json!("agents");
        self.emit(v);
    }
    fn ask(&self, c: Value, turn: Arc<Turn>) {
        let result = (|| {
            let (p, m) = models::resolve(s(&c["model"]))?;
            let mut args = if p == "Claude Code" {
                strings(&[
                    "claude",
                    "-p",
                    "--tools",
                    "",
                    "--no-session-persistence",
                    "--permission-prompts",
                    "none",
                ])
            } else {
                strings(&[
                    "codex",
                    "exec",
                    "--skip-git-repo-check",
                    "--ephemeral",
                    "--sandbox",
                    "read-only",
                ])
            };
            if m != models::DEFAULT {
                args.extend(strings(&["--model", &m]));
            }
            if p == "Codex" {
                args.push("-".into());
            }
            let result = run_turn(&args, s(&c["folder"]), s(&c["prompt"]), 170, Some(&turn))
                .map_err(|e| {
                    if e == "Command timed out." {
                        "The model took too long.".into()
                    } else {
                        e
                    }
                })?;
            if turn.cancelled.load(Ordering::SeqCst) {
                return Err("Stopped.".into());
            }
            let text = String::from_utf8_lossy(&result.stdout).into_owned();
            let problem = String::from_utf8_lossy(&result.stderr);
            if !result.status.success() || text.trim().is_empty() {
                let e = if !problem.trim().is_empty() {
                    problem.trim()
                } else {
                    text.trim()
                };
                return Err(if e.is_empty() {
                    "The model returned nothing.".into()
                } else {
                    tail(e, 300)
                });
            }
            Ok(text)
        })();
        let event = match result {
            Ok(text) => json!({"kind":"asked","text":text}),
            Err(e) => json!({"kind":"asked","text":"","error":e}),
        };
        if let Ok(mut running) = self.running.lock() {
            running.remove(s(&c["id"]));
        }
        self.task_emit(s(&c["id"]), event);
    }
    fn commit_message(&self, c: Value) {
        let prompt="Write a git commit message for the diff on stdin. First line: imperative summary under 72 characters. Then a blank line and up to 4 short lines on what changed and why, only if useful. Reply with the message only, no code fences or commentary.";

        let diff = cut(s(&c["diff"]), 60000);
        let attempts = [
            strings(&[
                "claude",
                "-p",
                "--model",
                "haiku",
                "--permission-prompts",
                "none",
                prompt,
            ]),
            strings(&[
                "codex",
                "exec",
                "--skip-git-repo-check",
                "--sandbox",
                "read-only",
                &format!("{prompt}\n\n{diff}"),
            ]),
        ];
        let mut error = "Neither claude nor codex was found on PATH.".to_string();
        for args in attempts {
            if which(&args[0]).is_none() {
                continue;
            }
            match run(
                &args,
                s(&c["folder"]),
                if args[0] == "claude" { &diff } else { "" },
                120,
            ) {
                Ok(o) => {
                    let text = String::from_utf8_lossy(&o.stdout)
                        .trim()
                        .trim_matches('`')
                        .trim()
                        .to_string();
                    if o.status.success() && !text.is_empty() {
                        self.task_emit(s(&c["id"]), json!({"kind":"commit_message","text":text}));
                        return;
                    }
                    error = tail(String::from_utf8_lossy(&o.stderr).trim(), 300);
                    if error.is_empty() {
                        error = "The model returned no message.".into();
                    }
                }
                Err(e) => error = e,
            }
        }
        self.task_emit(
            s(&c["id"]),
            json!({"kind":"commit_message","text":"","error":error}),
        );
    }
    fn references(&self, c: Value) {
        let flags = c.get("flags").filter(|f| truthy(f));
        let mut base = strings(&[
            "git",
            "grep",
            "-n",
            "-I",
            if flags.is_some_and(|f| f["regex"] == true) {
                "-E"
            } else {
                "-F"
            },
            "-z",
            "--no-color",
        ]);
        if flags.is_some_and(|f| f["case"] != true) {
            base.push("-i".into());
        }
        if flags.is_some_and(|f| f["word"] == true) {
            base.push("-w".into());
        }
        let mut hits = vec![];
        let mut error = String::new();
        for extra in [
            vec!["--untracked"],
            vec!["--no-index", "--exclude-standard"],
        ] {
            let mut args = base.clone();
            args.extend(strings(&extra));
            args.extend(strings(&["-e", s(&c["name"]), "--", "."]));
            match run(&args, s(&c["folder"]), "", 10) {
                Ok(o) => {
                    if matches!(o.status.code(), Some(0 | 1)) {
                        error.clear();
                        for l in String::from_utf8_lossy(&o.stdout).split('\n') {
                            let parts = l.splitn(3, '\0').collect::<Vec<_>>();
                            if parts.len() == 3 {
                                if let Ok(n) = parts[1].parse::<u64>() {
                                    hits.push(json!({"path":parts[0],"line":n,"text":cut(parts[2].trim(),300)}));
                                }
                            }
                        }
                        break;
                    }
                    error = tail(String::from_utf8_lossy(&o.stderr).trim(), 300);
                    if error.is_empty() {
                        error = "Search failed.".into();
                    }
                }
                Err(e) => {
                    error = e;
                    break;
                }
            }
        }
        let total = hits.len();
        hits.truncate(500);
        self.task_emit(
            s(&c["id"]),
            json!({"kind":"references","hits":hits,"total":total,"error":error}),
        );
    }
}
/// Start one engine instance. Dropping the command sender cancels its turns and stops its watcher.
pub fn start() -> (Sender<Value>, Receiver<Value>) {
    login::create_profiles();
    let (commands, input) = mpsc::channel();
    let (events, output) = mpsc::channel();
    let state = Arc::new(State {
        events,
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
    });
    let watcher = state.clone();
    std::thread::spawn(move || workers::watch(watcher));
    std::thread::spawn(review::clean);
    std::thread::spawn(move || {
        for command in input {
            state.handle(command);
        }
        state.stopping.store(true, Ordering::SeqCst);
        let tasks = state
            .running
            .lock()
            .map(|r| r.keys().cloned().collect::<Vec<_>>())
            .unwrap_or_default();
        for task in tasks {
            state.cancel(&task);
        }
        let live = state.live.lock().map(|mut l| l.drain().map(|(_, v)| v).collect::<Vec<_>>()).unwrap_or_default();
        for l in live {
            l.kill();
        }
        if let Some(l) = state.spare.lock().ok().and_then(|mut s| s.take()) {
            l.kill();
        }
        state.codex_chats.lock().map(|mut c| c.clear()).ok();
        codex::shutdown(&state);
    });
    (commands, output)
}
