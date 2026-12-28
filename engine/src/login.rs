//! Sign in to the Vmux provider profiles with each provider's own CLI. Vmux never reads or stores the tokens.
use crate::{codex, util::*, State, Turn};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{Read, Write},
    process::{ChildStdin, Stdio},
    sync::{atomic::Ordering, Arc, LazyLock, Mutex},
    time::{Duration, Instant},
};

const PROVIDERS: [&str; 2] = ["Claude Code", "Codex"];
const LIMIT: Duration = Duration::from_secs(600);
/// Only these pages open from a sign-in, whatever else a CLI prints.
const PAGES: [&str; 5] = ["https://claude.ai/", "https://claude.com/", "https://platform.claude.com/", "https://console.anthropic.com/", "https://auth.openai.com/"];

/// A sign-in in progress. The input stays open because Claude Code stops when it closes.
struct Active {
    input: Option<ChildStdin>,
    link: String,
}
static ACTIVE: LazyLock<Mutex<HashMap<String, Active>>> = LazyLock::new(Default::default);

/// The sign-in link in CLI output. The text must continue past the link, so a half-read link is never used.
fn link(output: &str) -> Option<String> {
    let start = PAGES.iter().filter_map(|page| output.find(page)).min()?;
    let rest = &output[start..];
    let end = rest.find(|c: char| c.is_whitespace() || c.is_control())?;
    Some(rest[..end].to_string())
}
/// Opens the sign-in page in the default browser.
pub fn open(provider: &str) -> Result<(), String> {
    let link = ACTIVE.lock().ok().and_then(|a| a.get(provider).map(|a| a.link.clone())).filter(|l| !l.is_empty()).ok_or("The sign-in link is not ready.")?;
    #[cfg(windows)]
    let mut c = command("rundll32.exe");
    #[cfg(windows)]
    c.arg("url.dll,FileProtocolHandler");
    #[cfg(not(windows))]
    let mut c = command("xdg-open");
    c.arg(link).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map(|_| ()).map_err(|e| e.to_string())
}
/// Passes a code from the sign-in page to the CLI that asked for it.
pub fn code(provider: &str, code: &str) -> Result<(), String> {
    let code = code.trim();
    if code.is_empty() || code.chars().any(char::is_control) {
        return Err("Paste the code from the sign-in page.".into());
    }
    let mut active = ACTIVE.lock().map_err(|e| e.to_string())?;
    let input = active.get_mut(provider).and_then(|a| a.input.as_mut()).ok_or("The sign-in has ended. Try again.")?;
    writeln!(input, "{code}").and_then(|_| input.flush()).map_err(|e| e.to_string())
}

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
/// Who is signed in, as the CLI reports it: an email, or the kind of login. Empty when unknown.
fn account(provider: &str) -> String {
    if provider == "Codex" {
        return run(&strings(&["codex", "login", "status"]), "", "", 20).ok().filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&[&o.stdout[..], &o.stderr[..]].concat()).lines().map(str::trim).find(|l| l.to_ascii_lowercase().starts_with("logged in")).unwrap_or("").to_string())
            .map(|l| tail(&l, 120)).unwrap_or_default();
    }
    let Some(v) = run(&strings(&["claude", "auth", "status", "--json"]), "", "", 20).ok().and_then(|o| serde_json::from_slice::<Value>(&o.stdout).ok()) else { return String::new() };
    let email = ["email", "emailAddress"].iter().find_map(|k| v[k].as_str().or_else(|| v["account"][k].as_str())).unwrap_or("");
    let kind = ["subscriptionType", "authMethod"].iter().find_map(|k| v[k].as_str()).unwrap_or("");
    tail(&[email, kind].iter().filter(|s| !s.is_empty()).copied().collect::<Vec<_>>().join(", "), 120)
}
/// Signs the Vmux profile out. The terminal login stays.
pub fn logout(state: Arc<State>, provider: String) {
    let args: &[&str] = if provider == "Codex" { &["codex", "logout"] } else { &["claude", "auth", "logout"] };
    let error = match run(&strings(args), "", "", 30) {
        Ok(o) if o.status.success() => String::new(),
        Ok(o) => Some(tail(String::from_utf8_lossy(&o.stderr).trim(), 300)).filter(|e| !e.is_empty()).unwrap_or_else(|| "The sign-out did not finish.".into()),
        Err(e) => e,
    };
    if error.is_empty() { restart(&state, &provider); }
    state.emit(json!({"id":id(&provider), "kind":"logout", "provider":provider, "error":error}));
    status(&state);
}
/// Processes started before a login change keep the old login. Idle ones restart on the next message.
fn restart(state: &State, provider: &str) {
    if provider == "Codex" {
        if state.running.lock().map(|r| r.is_empty()).unwrap_or(false) {
            state.codex_chats.lock().map(|mut c| c.clear()).ok();
            codex::shutdown(state);
        }
    } else if let Some(live) = state.spare.lock().ok().and_then(|mut s| s.take()) {
        live.kill();
    }
}

/// When on, the Vmux profiles use the user's own instruction files: ~/.claude/CLAUDE.md and ~/.codex/AGENTS.md.
static OWN_INSTRUCTIONS: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
pub fn set_instructions(on: bool) {
    OWN_INSTRUCTIONS.store(on, Ordering::SeqCst);
    sync_instructions();
}
/// Copies each instruction file into its profile, or removes a copy that is no longer wanted.
/// A profile file that differs from the user's own was written there by hand, so it is never removed.
pub fn sync_instructions() {
    if wmux_profiles().is_none() { return; }
    let on = OWN_INSTRUCTIONS.load(Ordering::SeqCst);
    for (own, profile, name) in [(personal_claude_home(), claude_home(), "CLAUDE.md"), (personal_codex_home(), codex_home(), "AGENTS.md")] {
        let (own, copy) = (own.join(name), profile.join(name));
        if own == copy { continue; }
        let text = std::fs::read(&own).ok();
        if on {
            if let Some(text) = text {
                if std::fs::read(&copy).ok().as_ref() != Some(&text) && std::fs::create_dir_all(&profile).is_ok() {
                    if let Err(e) = std::fs::write(&copy, text) { eprintln!("could not copy {}: {e}", own.display()); }
                }
            }
        } else if text.is_some() && std::fs::read(&copy).ok() == text {
            let _ = std::fs::remove_file(&copy);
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
            let signed = if installed { signed_in(provider) } else { Value::Null };
            let account = if signed == true { account(provider) } else { String::new() };
            json!({"provider":provider, "installed":installed, "signed_in":signed, "account":account})
        })
    });
    let providers = checks.into_iter().filter_map(|c| c.join().ok()).collect::<Vec<_>>();
    state.emit(json!({"id":"", "kind":"auth", "providers":providers}));
}
pub fn login(state: Arc<State>, provider: String, turn: Arc<Turn>) {
    let mut error = attempt(&state, &provider, &turn).err().unwrap_or_default();
    let stopped = turn.cancelled.load(Ordering::SeqCst);
    if stopped {
        error.clear();
    }
    state.running.lock().map(|mut r| r.remove(&id(&provider))).ok();
    if error.is_empty() && !stopped {
        restart(&state, &provider);
    }
    state.emit(json!({"id":id(&provider), "kind":"login", "provider":provider, "error":error, "stopped":stopped}));
    status(&state);
}
fn attempt(state: &State, provider: &str, turn: &Turn) -> Result<(), String> {
    create_profiles();
    let (cli, args): (&str, &[&str]) = if provider == "Codex" { ("codex", &["login"]) } else { ("claude", &["auth", "login"]) };
    let exe = which(cli).ok_or_else(|| format!("Install {provider}, add `{cli}` to PATH, then restart Vmux."))?;
    let mut c = command(exe);
    c.args(args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    provider_env(&mut c);
    let mut p = c.spawn().map_err(|e| e.to_string())?;
    if let Ok(mut active) = ACTIVE.lock() {
        active.insert(provider.into(), Active { input: p.stdin.take(), link: String::new() });
    }
    // Codex prints the link to stderr and Claude Code to stdout. Nothing waits for these readers to end:
    // a browser started by the CLI can keep the pipes open.
    let output = [Arc::new(Mutex::new(Vec::new())), Arc::new(Mutex::new(Vec::new()))];
    let pipes: [Option<Box<dyn Read + Send>>; 2] = [p.stdout.take().map(|r| Box::new(r) as _), p.stderr.take().map(|r| Box::new(r) as _)];
    for (pipe, buffer) in pipes.into_iter().zip(&output) {
        let buffer = buffer.clone();
        std::thread::spawn(move || {
            let (Some(mut pipe), mut chunk) = (pipe, [0; 4096]) else { return };
            while let Ok(n @ 1..) = pipe.read(&mut chunk) {
                if let Ok(mut b) = buffer.lock() {
                    b.extend_from_slice(&chunk[..n]);
                }
            }
        });
    }
    let text = |i: usize| output[i].lock().map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default();
    let mut linked = false;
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
        if !linked {
            if let Some(url) = link(&text(0)).or_else(|| link(&text(1))) {
                linked = true;
                if let Some(a) = ACTIVE.lock().ok().as_mut().and_then(|a| a.get_mut(provider)) {
                    a.link = url.clone();
                }
                state.emit(json!({"id":id(provider), "kind":"login_link", "provider":provider, "url":url}));
            }
        }
        std::thread::sleep(Duration::from_millis(100));
    };
    ACTIVE.lock().map(|mut a| a.remove(provider)).ok();
    turn.pid.store(0, Ordering::SeqCst);
    let status = result?;
    if status.success() && signed_in(provider) != false {
        return Ok(());
    }
    // Give the reader a moment to take the last lines. Links hold one-time values, so errors never include them.
    std::thread::sleep(Duration::from_millis(200));
    let problem = text(1);
    let detail = problem.lines().map(str::trim).rfind(|l| !l.is_empty() && !l.contains("://")).unwrap_or("");
    Err(if detail.is_empty() { "The sign-in did not finish. Try again.".into() } else { tail(detail, 300) })
}
