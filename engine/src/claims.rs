//! Keeps chats that share a folder from overwriting each other, without a copy of the folder.
//! Claude Code asks here before every file edit (a PreToolUse hook that runs `claim-hook`). A file belongs to the
//! first chat that edits it until that chat's turn ends; another chat waits a while, then is told to do other work.
//! The same question is the moment to copy the file, so a turn can be undone in folders without Git too.
use crate::{broker, util::*, State};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::Read,
    net::{TcpListener, TcpStream},
    path::Path,
    sync::{atomic::Ordering, Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};
const WAIT: Duration = Duration::from_secs(45);
const MAX_COPY: u64 = 2 * 1024 * 1024;
/// When a turn first changed a file, and the content before that; None when there was no file.
pub type Copies = HashMap<String, (f64, Option<Vec<u8>>)>;
struct Chat {
    turn: u64,
    title: String,
    parent: String,
    copies: Copies,
}
#[derive(Default)]
struct Held {
    files: HashMap<String, String>,
    chats: HashMap<String, Chat>,
    turns: u64,
}
#[derive(Default)]
pub struct Claims {
    held: Mutex<Held>,
    server: OnceLock<Option<(String, String)>>,
}
/// One spelling per file, as Windows ignores case.
pub fn key(path: impl AsRef<Path>) -> String {
    let path = resolved(path).to_string_lossy().replace('\\', "/");
    if cfg!(windows) { path.to_lowercase() } else { path }
}
impl Claims {
    /// A chat's turn starts. `parent` is the chat that started this one as an agent.
    pub fn begin(&self, task: &str, title: &str, parent: &str) {
        if let Ok(mut held) = self.held.lock() {
            held.turns += 1;
            let turn = held.turns;
            held.chats.insert(task.into(), Chat { turn, title: title.into(), parent: parent.into(), copies: HashMap::new() });
        }
    }
    /// The turn ended: its files are free, or go back to the chat that started this agent.
    pub fn end(&self, task: &str) {
        let Ok(mut held) = self.held.lock() else { return };
        let Some(chat) = held.chats.remove(task) else { return };
        let back = held.chats.contains_key(&chat.parent);
        held.files.retain(|_, holder| {
            if holder != task {
                return true;
            }
            *holder = chat.parent.clone();
            back
        });
    }
    /// The copies made in this turn. The files stay with the chat until `end`, so its review can read them first.
    pub fn copies(&self, task: &str) -> Copies {
        self.held.lock().ok().and_then(|mut h| h.chats.get_mut(task).map(|c| std::mem::take(&mut c.copies))).unwrap_or_default()
    }
    fn turn(&self, task: &str) -> Option<u64> {
        self.held.lock().ok()?.chats.get(task).map(|c| c.turn)
    }
    /// Gives the file to a chat, or says which chat has it.
    pub fn take(&self, task: &str, path: &str) -> Result<(), String> {
        let Ok(mut held) = self.held.lock() else { return Ok(()) };
        let Some(parent) = held.chats.get(task).map(|c| c.parent.clone()) else { return Ok(()) };
        let key = key(path);
        if let Some(holder) = held.files.get(&key) {
            // An agent works for its parent, which may be waiting for it: that must not block it.
            if holder != task && *holder != parent {
                if let Some(chat) = held.chats.get(holder) {
                    return Err(chat.title.clone());
                }
            }
        }
        held.files.insert(key.clone(), task.into());
        if let Some(chat) = held.chats.get_mut(task) {
            if let std::collections::hash_map::Entry::Vacant(first) = chat.copies.entry(key) {
                let copy = match std::fs::metadata(path) {
                    Ok(m) if m.is_file() && m.len() <= MAX_COPY => std::fs::read(path).ok().map(Some),
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => Some(None),
                    _ => None,
                };
                if let Some(copy) = copy {
                    first.insert((now(), copy));
                }
            }
        }
        Ok(())
    }
    /// Files a provider without the hook says it changed. They are its own from now on, when nobody has them.
    pub fn note(&self, task: &str, path: &str) {
        if !Path::new(path).is_absolute() {
            return;
        }
        if let Ok(mut held) = self.held.lock() {
            if held.chats.contains_key(task) {
                held.files.entry(key(path)).or_insert_with(|| task.into());
            }
        }
    }
}
/// Address and password for the hook. The listener starts with the first agent.
pub fn server(state: &Arc<State>) -> Option<(String, String)> {
    state.claims.server.get_or_init(|| {
        let listener = TcpListener::bind("127.0.0.1:0").ok()?;
        let address = listener.local_addr().ok()?.to_string();
        let token = format!("{}{}", id(), id());
        let (secret, state) = (token.clone(), Arc::downgrade(state));
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let Some(state) = state.upgrade() else { return };
                let secret = secret.clone();
                std::thread::spawn(move || answer(&state, stream, &secret));
            }
        });
        Some((address, token))
    }).clone()
}
fn answer(state: &State, stream: TcpStream, secret: &str) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    match broker::read_request(&stream, 64 * 1024) {
        Ok((line, auth, v)) if auth == format!("Bearer {secret}") && line.starts_with("POST ") => {
            let holder = wait(state, s(&v["task"]), s(&v["path"]), WAIT);
            broker::respond(stream, "200 OK", &json!({ "holder": holder }).to_string());
        }
        _ => broker::respond(stream, "403 Forbidden", "{}"),
    }
}
/// Waits for a file another chat is changing. Returns that chat's title when it takes too long.
pub fn wait(state: &State, task: &str, path: &str, time: Duration) -> Option<String> {
    let start = Instant::now();
    let name = Path::new(path).file_name().unwrap_or_default().to_string_lossy().to_string();
    let mut told = false;
    let turn = state.claims.turn(task);
    loop {
        match state.claims.take(task, path) {
            Ok(()) => {
                if told {
                    state.task_emit(task, json!({"kind":"now","text":format!("Editing {name}"),"sub":""}));
                }
                return None;
            }
            Err(holder) => {
                if !told {
                    told = true;
                    state.task_emit(task, json!({"kind":"now","text":format!("Waiting for {name}"),"sub":format!("{holder} is changing it")}));
                }
                if start.elapsed() >= time || state.stopping.load(Ordering::SeqCst) {
                    return Some(holder);
                }
                std::thread::sleep(Duration::from_millis(200));
                // The chat was stopped while it waited: its next turn must not get the file from here.
                if state.claims.turn(task) != turn {
                    return Some(holder);
                }
            }
        }
    }
}
/// The hook setting for Claude Code.
pub fn hook() -> Value {
    json!({"PreToolUse":[{"matcher":"Edit|MultiEdit|Write|NotebookEdit","hooks":[
        {"type":"command","command":broker::binary().to_string_lossy(),"args":["claim-hook","edit"],"timeout":90}]}]})
}
/// What the hook prints: nothing lets the edit go on as usual.
pub fn refusal(path: &str, holder: &str) -> Value {
    json!({"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":format!(
        "Another agent in Vmux (\"{holder}\") is changing {path} right now. Go on with work that does not need this file, then try it again. \
Do not change it another way, such as with a shell command. If nothing else is left to do, say in your reply that this file was busy.")}})
}
/// `claim-hook`: runs before each edit. Any problem here lets the edit through.
pub fn hook_main() {
    let mut text = String::new();
    let _ = std::io::stdin().read_to_string(&mut text);
    let v: Value = serde_json::from_str(&text).unwrap_or_default();
    let input = &v["tool_input"];
    let path = [&input["file_path"], &input["notebook_path"]].into_iter().map(s).find(|p| !p.is_empty()).unwrap_or_default();
    let env = |name: &str| std::env::var(name).unwrap_or_default();
    // A ready process belongs to no chat until one takes it; the file says which.
    let task = std::fs::read_to_string(env("WMUX_TASK_FILE")).unwrap_or_else(|_| env("WMUX_TASK_ID"));
    let address = env("WMUX_CLAIMS");
    if path.is_empty() || task.is_empty() || address.is_empty() {
        return;
    }
    let body = json!({"task":task,"path":path});
    if let Ok(reply) = broker::post(&address, "claim", &env("WMUX_CLAIMS_TOKEN"), &body, WAIT + Duration::from_secs(20)) {
        if let Some(holder) = reply["holder"].as_str() {
            println!("{}", refusal(path, holder));
        }
    }
}
