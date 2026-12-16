//! Sign in to the Vmux provider profiles with each provider's own CLI. Vmux never reads or stores the tokens.
use crate::{codex, util::*, State, Turn};
use serde_json::{json, Value};
use std::{
    io::Read,
    process::Stdio,
    sync::{atomic::Ordering, Arc},
    time::{Duration, Instant},
};

const PROVIDERS: [&str; 2] = ["Claude Code", "Codex"];
const LIMIT: Duration = Duration::from_secs(600);

pub fn id(provider: &str) -> String {
    format!("login:{provider}")
}
/// The CLIs reject a profile folder that does not exist.
pub fn create_profiles() {
    if wmux_profiles().is_some() {
        for dir in [codex_home(), claude_home()] {
            if let Err(e) = std::fs::create_dir_all(&dir) {
                eprintln!("could not create {}: {e}", dir.display());
            }
        }
    }
}
/// Null when the CLI gives no clear answer, so the UI does not ask for a sign-in that may not be needed.
fn signed_in(provider: &str) -> Value {
    if provider == "Codex" {
        return match run(&strings(&["codex", "login", "status"]), "", "", 20) {
            Ok(o) if o.status.success() => json!(true),
            Ok(o) if String::from_utf8_lossy(&[&o.stdout[..], &o.stderr[..]].concat()).to_ascii_lowercase().contains("not logged in") => json!(false),
            _ => Value::Null,
        };
    }
    run(&strings(&["claude", "auth", "status", "--json"]), "", "", 20)
        .ok()
        .and_then(|o| serde_json::from_slice::<Value>(&o.stdout).ok())
        .map(|v| v["loggedIn"].clone())
        .filter(Value::is_boolean)
        .unwrap_or(Value::Null)
}
pub fn status(state: &State) {
    let checks = PROVIDERS.map(|provider| {
        std::thread::spawn(move || {
            let installed = which(if provider == "Codex" { "codex" } else { "claude" }).is_some();
            json!({"provider":provider, "installed":installed, "signed_in":if installed { signed_in(provider) } else { Value::Null }})
        })
    });
    let providers = checks.into_iter().filter_map(|c| c.join().ok()).collect::<Vec<_>>();
    state.emit(json!({"id":"", "kind":"auth", "providers":providers}));
}
pub fn login(state: Arc<State>, provider: String, turn: Arc<Turn>) {
    let mut error = attempt(&provider, &turn).err().unwrap_or_default();
    let stopped = turn.cancelled.load(Ordering::SeqCst);
    if stopped {
        error.clear();
    }
    let idle = state.running.lock().map(|mut r| {
        r.remove(&id(&provider));
        r.is_empty()
    }).unwrap_or(false);
    if error.is_empty() && !stopped {
        // Processes started before the sign-in keep the old login. Idle ones restart on the next message.
        if provider == "Codex" {
            if idle {
                state.codex_chats.lock().map(|mut c| c.clear()).ok();
                codex::shutdown(&state);
            }
        } else if let Some(live) = state.spare.lock().ok().and_then(|mut s| s.take()) {
            live.kill();
        }
    }
    state.emit(json!({"id":id(&provider), "kind":"login", "provider":provider, "error":error, "stopped":stopped}));
    status(&state);
}
fn attempt(provider: &str, turn: &Turn) -> Result<(), String> {
    create_profiles();
    let (cli, args): (&str, &[&str]) = if provider == "Codex" { ("codex", &["login"]) } else { ("claude", &["auth", "login"]) };
    let exe = which(cli).ok_or_else(|| format!("Install {provider}, add `{cli}` to PATH, then restart Vmux."))?;
    let mut c = command(exe);
    c.args(args).stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::piped());
    provider_env(&mut c);
    let mut p = c.spawn().map_err(|e| e.to_string())?;
    // Claude Code stops when its input closes, so this stays open until the sign-in ends.
    let _input = p.stdin.take();
    let stderr = p.stderr.take();
    let problem = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        if let Some(mut r) = stderr {
            let _ = r.read_to_end(&mut bytes);
        }
        String::from_utf8_lossy(&bytes).into_owned()
    });
    turn.pid.store(p.id(), Ordering::SeqCst);
    let start = Instant::now();
    let result = loop {
        if let Some(status) = p.try_wait().map_err(|e| e.to_string())? {
            break Ok(status);
        }
        if turn.cancelled.load(Ordering::SeqCst) || start.elapsed() > LIMIT {
            kill(p.id());
            let _ = p.wait();
            break Err("The sign-in was not finished in 10 minutes. Try again.".to_string());
        }
        std::thread::sleep(Duration::from_millis(100));
    };
    turn.pid.store(0, Ordering::SeqCst);
    let status = result?;
    if status.success() && signed_in(provider) != false {
        return Ok(());
    }
    // Sign-in links hold one-time values, so they never reach the UI.
    let problem = problem.join().unwrap_or_default();
    let detail = problem.lines().map(str::trim).rfind(|l| !l.is_empty() && !l.contains("://")).unwrap_or("");
    Err(if detail.is_empty() { "The sign-in did not finish. Try again.".into() } else { tail(detail, 300) })
}
