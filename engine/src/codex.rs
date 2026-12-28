//! One shared `codex app-server` process for all Codex chats. Each chat keeps one thread; every
//! prompt of the chat is a new turn on that thread until the chat is closed or cleared. Turn
//! settings (model, effort, sandbox, approvals) are sent with each turn, so changing them keeps the
//! thread. Messages from the server are routed to the turn of their thread.
use crate::{broker, provider::CodexTurn, util::*, State, Turn};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{BufReader, Write},
    process::{Child, ChildStdin, Stdio},
    sync::{
        atomic::{AtomicU64, Ordering},
        mpsc::{self, Receiver, RecvTimeoutError, Sender},
        Arc, Mutex,
    },
    time::Duration,
};

/// Writes whole lines under one lock, so turns on different threads never interleave.
#[derive(Clone)]
pub struct Line(Arc<Mutex<ChildStdin>>, Vec<u8>);
impl Write for Line {
    fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
        self.1.extend_from_slice(b);
        Ok(b.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        let data = std::mem::take(&mut self.1);
        let mut w = self.0.lock().map_err(|_| std::io::Error::other("lock"))?;
        w.write_all(&data)?;
        w.flush()
    }
}

pub struct Server {
    child: Mutex<Child>,
    input: Arc<Mutex<ChildStdin>>,
    next: AtomicU64,
    replies: Mutex<HashMap<u64, Sender<Value>>>,
    threads: Mutex<HashMap<String, Sender<Value>>>,
    alive: Arc<std::sync::atomic::AtomicBool>,
}

/// A chat's thread and the tool brokers its thread was started with.
pub struct Chat {
    pub thread: String,
    pub key: String,
    slot: broker::Slot,
    _brokers: Vec<broker::Broker>,
}

impl Server {
    fn start() -> Result<Arc<Server>, String> {
        let exe = which("codex").ok_or("codex was not found on PATH.")?;
        let mut c = command(exe);
        provider_env(&mut c);
        c.arg("app-server")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let mut child = c.spawn().map_err(|e| e.to_string())?;
        job_assign(&child);
        let input = Arc::new(Mutex::new(child.stdin.take().ok_or("Codex stdin unavailable.")?));
        let output = child.stdout.take().ok_or("Codex stdout unavailable.")?;
        let server = Arc::new(Server {
            child: Mutex::new(child),
            input,
            next: AtomicU64::new(10),
            replies: Mutex::new(HashMap::new()),
            threads: Mutex::new(HashMap::new()),
            alive: Arc::new(std::sync::atomic::AtomicBool::new(true)),
        });
        let reader = server.clone();
        std::thread::spawn(move || {
            for line in LossyLines(BufReader::new(output)) {
                let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
                let is_reply = v.get("method").is_none() && v.get("id").is_some();
                if is_reply {
                    let id = v["id"].as_u64().unwrap_or(0);
                    if let Some(tx) = reader.replies.lock().ok().and_then(|mut r| r.remove(&id)) {
                        let _ = tx.send(v);
                    }
                    continue;
                }
                let p = &v["params"];
                let thread = p["threadId"]
                    .as_str()
                    .or_else(|| p["thread"]["id"].as_str())
                    .or_else(|| p["turn"]["threadId"].as_str())
                    .unwrap_or_default()
                    .to_string();
                if let Some(tx) = reader.threads.lock().ok().and_then(|t| t.get(&thread).cloned()) {
                    let _ = tx.send(v);
                } else if v.get("id").is_some() {
                    // A request for a thread with no running turn: refuse it so the server moves on.
                    let mut w = reader.line();
                    let _ = writeln!(w, "{}", json!({"id":v["id"],"error":{"code":-32601,"message":"No turn is running."}}));
                    let _ = w.flush();
                }
            }
            reader.alive.store(false, Ordering::SeqCst);
            for (_, tx) in reader.replies.lock().map(|mut r| r.drain().collect::<Vec<_>>()).unwrap_or_default() {
                let _ = tx.send(json!({"error":{"message":"Codex app-server stopped."}}));
            }
            reader.threads.lock().map(|mut t| t.clear()).ok();
        });
        let s = server.clone();
        let init = s.call("initialize", json!({"clientInfo":{"name":"wmux","version":"0.1.0"}}))?;
        drop(init);
        let mut w = s.line();
        let _ = writeln!(w, "{}", json!({"method":"initialized"}));
        let _ = w.flush();
        Ok(server)
    }
    fn line(&self) -> Line {
        Line(self.input.clone(), vec![])
    }
    /// Send a request and wait for its reply.
    pub fn call(&self, method: &str, params: Value) -> Result<Value, String> {
        let id = self.next.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = mpsc::channel();
        if let Ok(mut r) = self.replies.lock() {
            r.insert(id, tx);
        }
        let mut w = self.line();
        let _ = writeln!(w, "{}", json!({"method":method,"id":id,"params":params}));
        w.flush().map_err(|e| e.to_string())?;
        let v = rx.recv_timeout(Duration::from_secs(120)).map_err(|_| format!("Codex did not answer {method}."))?;
        if let Some(e) = v.get("error") {
            return Err(e["message"].as_str().unwrap_or("Codex request failed.").into());
        }
        Ok(v["result"].clone())
    }
    fn kill(&self) {
        if let Ok(mut c) = self.child.lock() {
            kill(c.id());
            let _ = c.wait();
        }
    }
}

/// The shared server, started on first use and again if it stopped.
pub fn server(state: &State) -> Result<Arc<Server>, String> {
    let mut slot = state.codex.lock().map_err(|_| "lock")?;
    if let Some(s) = slot.as_ref().filter(|s| s.alive.load(Ordering::SeqCst)) {
        return Ok(s.clone());
    }
    let s = Server::start()?;
    *slot = Some(s.clone());
    Ok(s)
}
pub fn shutdown(state: &State) {
    if let Some(s) = state.codex.lock().ok().and_then(|mut s| s.take()) {
        s.kill();
    }
}

/// Turn settings for a Vmux Codex permission.
fn policy(permission: &str) -> (Value, &'static str, &'static str) {
    match permission {
        "Read only" => (json!({"type":"readOnly"}), "never", "user"),
        "Workspace write" => (json!({"type":"workspaceWrite"}), "never", "user"),
        "Full access" => (json!({"type":"dangerFullAccess"}), "never", "user"),
        "Approve for me" => (json!({"type":"workspaceWrite"}), "on-request", "auto_review"),
        _ => (json!({"type":"readOnly"}), "on-request", "user"),
    }
}

pub struct TurnInput<'a> {
    pub task: &'a str,
    pub folder: &'a str,
    pub prompt: &'a str,
    /// Rules of added folders, sent once with the first message of a thread or when they change.
    pub rules: &'a str,
    pub model: &'a str,
    pub effort: &'a str,
    pub permission: &'a str,
    pub images: Vec<String>,
    pub resume: &'a str,
    pub key: String,
    pub config: Value,
    pub brokers: Vec<broker::Broker>,
    pub slot: broker::Slot,
}

/// Run one Codex turn on the chat's thread. Returns the failure text, empty on success.
pub fn turn(state: &Arc<State>, turn: &Arc<Turn>, t: TurnInput) -> String {
    if state.codex.lock().map(|s| s.is_none()).unwrap_or(false) {
        state.task_emit(t.task, json!({"kind":"now","text":"Starting Codex","sub":""}));
    }
    let server = match server(state) {
        Ok(s) => s,
        Err(e) => return e,
    };
    let mut chat = state
        .take_codex_chat(t.task)
        .filter(|c| c.key == t.key && (t.resume.is_empty() || c.thread == t.resume));
    let rules = if chat.is_none() { t.rules } else { "" };
    if chat.is_none() {
        let mut params = json!({"cwd":t.folder,"config":t.config});
        if t.model != crate::models::DEFAULT {
            params["model"] = json!(t.model);
        }
        let started = if t.resume.is_empty() {
            server.call("thread/start", params)
        } else {
            params["threadId"] = json!(t.resume);
            server.call("thread/resume", params)
        };
        let thread = match started {
            Ok(v) => s(&v["thread"]["id"]).to_string(),
            Err(e) => return e,
        };
        chat = Some(Chat { thread, key: t.key.clone(), slot: t.slot, _brokers: t.brokers });
    }
    let chat = chat.expect("chat");
    if let Ok(mut s) = chat.slot.lock() {
        *s = (t.task.into(), turn.clone());
    }
    state.task_emit(t.task, json!({"kind":"session","session":chat.thread}));
    let (tx, rx): (Sender<Value>, Receiver<Value>) = mpsc::channel();
    if let Ok(mut th) = server.threads.lock() {
        th.insert(chat.thread.clone(), tx);
    }
    let mut input = vec![json!({"type":"text","text":format!("{}{rules}", t.prompt)})];
    input.extend(t.images.iter().map(|p| json!({"type":"localImage","path":p})));
    let (sandbox, approval, reviewer) = policy(t.permission);
    let mut params = json!({"threadId":chat.thread,"input":input,"cwd":t.folder,"sandboxPolicy":sandbox,"approvalPolicy":approval,"approvalsReviewer":reviewer,"summary":"auto"});
    if t.model != crate::models::DEFAULT {
        params["model"] = json!(t.model);
    }
    if !t.effort.is_empty() {
        params["effort"] = json!(t.effort);
    }
    let failure = match server.call("turn/start", params) {
        Err(e) => e,
        Ok(started) => {
            state.task_emit(t.task, json!({"kind":"now","text":"Thinking","sub":""}));
            let turn_id = s(&started["turn"]["id"]).to_string();
            let mut handler = CodexTurn::new(t.folder, t.prompt, t.model, vec![]);
            let mut w = server.line();
            let mut interrupted = false;
            loop {
                if turn.cancelled.load(Ordering::SeqCst) && !interrupted {
                    interrupted = true;
                    let s2 = server.clone();
                    let (thread, id) = (chat.thread.clone(), turn_id.clone());
                    std::thread::spawn(move || {
                        let _ = s2.call("turn/interrupt", json!({"threadId":thread,"turnId":id}));
                    });
                }
                match rx.recv_timeout(Duration::from_millis(100)) {
                    Ok(v) => {
                        if let Some(f) = handler.event(state, turn, t.task, &mut w, &v) {
                            break f;
                        }
                    }
                    Err(RecvTimeoutError::Timeout) => continue,
                    Err(RecvTimeoutError::Disconnected) => break "Codex app-server stopped.".into(),
                }
            }
        }
    };
    if let Ok(mut th) = server.threads.lock() {
        th.remove(&chat.thread);
    }
    if server.alive.load(Ordering::SeqCst) {
        state.put_codex_chat(t.task, chat);
    }
    failure
}
