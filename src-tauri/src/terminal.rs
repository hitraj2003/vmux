// Integrated terminals: one pseudo-console per terminal, bytes streamed to xterm.js.
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};

/// Output that keeps coming is sent to the page at most this often. The first bytes after a pause go at once, so typing
/// shows without a wait.
const OUTPUT_GAP: Duration = Duration::from_millis(8);
/// Shells being ended in the background. Exit waits for them.
static CLOSING: AtomicUsize = AtomicUsize::new(0);

pub struct Term {
    window: String,
    master: Box<dyn MasterPty + Send>,
    /// Keys go through a thread of their own: a program that does not read its input must not freeze the window.
    input: mpsc::Sender<String>,
    killer: Box<dyn portable_pty::ChildKiller + Send + Sync>,
    pid: Option<u32>,
}

impl Term {
    /// Ends the shell and everything it started. Killing only the shell leaves its programs running
    /// (a dev server, a cmd.exe from a .cmd script), and they piled up while Vmux stayed open.
    fn kill(&mut self) {
        #[cfg(windows)]
        if let Some(pid) = self.pid {
            use std::os::windows::process::CommandExt;
            let _ = std::process::Command::new("taskkill")
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .creation_flags(0x0800_0000)
                .status();
        }
        let _ = self.killer.kill();
    }
}

#[derive(Default)]
pub struct Terminals(pub Mutex<HashMap<u32, Term>>);

fn shell() -> String {
    std::env::var("WMUX_SHELL").unwrap_or_else(|_| {
        if which("pwsh.exe") { "pwsh.exe".into() } else { "powershell.exe".into() }
    })
}

fn which(name: &str) -> bool {
    std::env::var_os("PATH").is_some_and(|paths| std::env::split_paths(&paths).any(|p| p.join(name).is_file()))
}

#[derive(serde::Serialize)]
pub struct Profile {
    name: String,
    path: String,
}

/// Shells found on this PC, for the terminal menu.
#[tauri::command]
pub fn shell_profiles() -> Vec<Profile> {
    let mut found = Vec::new();
    let mut add = |name: &str, path: String| found.push(Profile { name: name.into(), path });
    if which("pwsh.exe") {
        add("PowerShell 7", "pwsh.exe".into());
    }
    add(if which("pwsh.exe") { "Windows PowerShell" } else { "PowerShell" }, "powershell.exe".into());
    let roots = [("ProgramFiles", r"Git\bin\bash.exe"), ("ProgramFiles(x86)", r"Git\bin\bash.exe"), ("LOCALAPPDATA", r"Programs\Git\bin\bash.exe")];
    let bash = roots.iter().filter_map(|(var, rest)| std::env::var_os(var).map(|base| std::path::PathBuf::from(base).join(rest))).find(|p| p.is_file());
    if let Some(bash) = bash {
        add("Git Bash", bash.display().to_string());
    }
    add("Command Prompt", "cmd.exe".into());
    found
}

/// The shell with its environment. `marks` makes it tell where each prompt, command and result is and which folder it is in,
/// with the escape sequences other terminals use (OSC 133 and OSC 9;9). Nothing on disk changes for it.
fn shell_command(program: &str, cwd: String, marks: bool) -> CommandBuilder {
    let mut command = CommandBuilder::new(program);
    for key in crate::host_session_vars() {
        command.env_remove(key);
    }
    let file = program.rsplit(['\\', '/']).next().unwrap_or(program).to_ascii_lowercase();
    let name = file.trim_end_matches(".exe");
    if name == "powershell" || name == "pwsh" {
        command.arg("-NoLogo");
        if marks {
            command.args(["-NoExit", "-Command", include_str!("shell/integration.ps1")]);
        }
    }
    if program.to_ascii_lowercase().ends_with(r"git\bin\bash.exe") {
        command.args(["--login", "-i"]);
    }
    if marks && name == "bash" {
        // PS0 is printed when a command starts. The prompt is wrapped each time, because a startup file may set it.
        command.env("PS0", r"\e]133;C\a");
        command.env("PROMPT_COMMAND", concat!(
            r#"printf '\e]133;D;%s\a\e]9;9;%s\a' "$?" "$PWD"; "#,
            r#"case "$PS1" in *'133;A'*) ;; *) PS1='\[\e]133;A\a\]'"$PS1"'\[\e]133;B\a\]' ;; esac"#));
    }
    if marks && name == "cmd" {
        let prompt = std::env::var("PROMPT").unwrap_or_else(|_| "$P$G".into());
        command.env("PROMPT", format!(r"$e]9;9;$P$e\$e]133;A$e\{prompt}$e]133;B$e\"));
    }
    // Full color, as in Windows Terminal, whatever Vmux itself was started with.
    command.env_remove("NO_COLOR");
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    command.env("FORCE_COLOR", "1");
    command.env("TERM_PROGRAM", "wmux");
    command.cwd(cwd);
    command
}

#[tauri::command]
#[allow(clippy::too_many_arguments)] // The names are the page's call.
pub fn term_open(app: AppHandle, window: tauri::Webview, state: State<Terminals>, id: u32, cwd: String, cols: u16, rows: u16, shell_path: Option<String>, marks: Option<bool>) -> Result<(), String> {
    let pair = native_pty_system()
        .openpty(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 })
        .map_err(|e| e.to_string())?;
    // The Terminal setting picks the shell; empty means PowerShell 7 if installed, else Windows PowerShell.
    let program = shell_path.filter(|s| !s.trim().is_empty()).unwrap_or_else(shell);
    let command = shell_command(&program, cwd, marks.unwrap_or(true));
    let mut child = pair.slave.spawn_command(command).map_err(|e| e.to_string())?;
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let mut writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    let (input, keys) = mpsc::channel::<String>();
    std::thread::spawn(move || {
        for data in keys {
            if writer.write_all(data.as_bytes()).and_then(|_| writer.flush()).is_err() { break; }
        }
    });
    let killer = child.clone_killer();
    let pid = child.process_id();
    let replaced = state.0.lock().map_err(|e| e.to_string())?.insert(id, Term { window: window.label().to_string(), master: pair.master, input, killer, pid });
    // Opening an id that is still open (a reloaded page counts from 1 again) must not orphan the old shell.
    if let Some(mut old) = replaced {
        old.kill();
    }
    let (bytes, chunks) = mpsc::sync_channel::<Vec<u8>>(64);
    std::thread::spawn(move || {
        let mut buffer = [0u8; 16 * 1024];
        loop {
            match reader.read(&mut buffer) {
                Ok(0) | Err(_) => break,
                Ok(n) => if bytes.send(buffer[..n].to_vec()).is_err() { break },
            }
        }
    });
    let output = app.clone();
    let reading = std::thread::spawn(move || send_output(chunks, |text| { let _ = output.emit(&format!("term-{id}"), text); }));
    // A Windows pseudo-console stays open after its shell ends, so reading never stops by itself.
    // Wait for the shell, then close the console, which also flushes the last output.
    std::thread::spawn(move || {
        let code = child.wait().map(|s| s.exit_code()).unwrap_or(1);
        // Remove only this shell: a new terminal may already use the same id.
        let ended = app.state::<Terminals>().0.lock().ok().and_then(|mut terms| {
            if terms.get(&id).is_some_and(|t| t.pid == pid) { terms.remove(&id) } else { None }
        });
        drop(ended);
        let _ = reading.join();
        let _ = app.emit(&format!("term-exit-{id}"), code);
    });
    Ok(())
}

/// Joins chunks that arrive close together, so a busy program costs the page one event per gap instead of one per read.
fn send_output(chunks: mpsc::Receiver<Vec<u8>>, mut send: impl FnMut(String)) {
    let mut pending: Vec<u8> = Vec::new();
    let mut last: Option<Instant> = None;
    while let Ok(chunk) = chunks.recv() {
        pending.extend(chunk);
        if let Some(due) = last.map(|at| at + OUTPUT_GAP) {
            while let Some(left) = due.checked_duration_since(Instant::now()).filter(|d| !d.is_zero()) {
                match chunks.recv_timeout(left) {
                    Ok(chunk) => pending.extend(chunk),
                    Err(_) => break,
                }
            }
        }
        while let Ok(chunk) = chunks.try_recv() {
            pending.extend(chunk);
            if pending.len() > 256 * 1024 { break; }
        }
        // A character can be split between two reads: keep its first bytes for the next one.
        let end = match std::str::from_utf8(&pending) {
            Err(e) if e.error_len().is_none() => e.valid_up_to(),
            _ => pending.len(),
        };
        if end > 0 {
            let text = String::from_utf8_lossy(&pending[..end]).into_owned();
            pending.drain(..end);
            send(text);
            last = Some(Instant::now());
        }
    }
}

#[test]
fn output_is_joined_in_order_and_keeps_split_characters() {
    let (tx, rx) = mpsc::sync_channel(64);
    let text = "a\u{20ac}b".repeat(2000);
    let expected = text.clone();
    std::thread::spawn(move || for chunk in text.as_bytes().chunks(2) { tx.send(chunk.to_vec()).unwrap(); });
    let mut events = Vec::new();
    send_output(rx, |part| events.push(part));
    assert_eq!(events.concat(), expected);
    assert!(events.len() < 500, "{} events", events.len());
}

#[tauri::command]
pub fn term_write(state: State<Terminals>, id: u32, data: String) -> Result<(), String> {
    let terms = state.0.lock().map_err(|e| e.to_string())?;
    let term = terms.get(&id).ok_or("Terminal closed.")?;
    term.input.send(data).map_err(|_| "Terminal closed.".to_string())
}

#[tauri::command]
pub fn term_resize(state: State<Terminals>, id: u32, cols: u16, rows: u16) -> Result<(), String> {
    let terms = state.0.lock().map_err(|e| e.to_string())?;
    let term = terms.get(&id).ok_or("Terminal closed.")?;
    term.master.resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 }).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn term_close(state: State<Terminals>, id: u32) -> Result<(), String> {
    let term = state.0.lock().map_err(|e| e.to_string())?.remove(&id);
    // Ending a shell's programs takes a moment; the window does not wait for it.
    if let Some(mut term) = term {
        CLOSING.fetch_add(1, Ordering::SeqCst);
        std::thread::spawn(move || {
            term.kill();
            drop(term);
            CLOSING.fetch_sub(1, Ordering::SeqCst);
        });
    }
    Ok(())
}

/// Ends the shells one window opened.
pub fn close_window(state: &Terminals, label: &str) {
    let ended: Vec<Term> = match state.0.lock() {
        Ok(mut terms) => {
            let ids: Vec<u32> = terms.iter().filter(|(_, t)| t.window == label).map(|(id, _)| *id).collect();
            ids.into_iter().filter_map(|id| terms.remove(&id)).collect()
        }
        Err(_) => Vec::new(),
    };
    for mut term in ended {
        term.kill();
    }
}

pub fn close_all(state: &Terminals) {
    let ended: Vec<Term> = state.0.lock().map(|mut terms| terms.drain().map(|(_, t)| t).collect()).unwrap_or_default();
    for mut term in ended {
        term.kill();
    }
    let limit = Instant::now() + Duration::from_secs(5);
    while CLOSING.load(Ordering::SeqCst) > 0 && Instant::now() < limit { std::thread::sleep(Duration::from_millis(10)); }
}

/// Runs real shells: what they print is the only proof that the marks work.
#[test]
fn shells_mark_commands_and_results() {
    let run = |program: &str, input: &[&str], until: &str| {
        let pair = native_pty_system().openpty(PtySize { rows: 30, cols: 120, pixel_width: 0, pixel_height: 0 }).unwrap();
        let mut child = pair.slave.spawn_command(shell_command(program, std::env::temp_dir().display().to_string(), true)).unwrap();
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().unwrap();
        let mut writer = pair.master.take_writer().unwrap();
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let mut buffer = [0u8; 4096];
            while let Ok(n @ 1..) = reader.read(&mut buffer) { if tx.send(buffer[..n].to_vec()).is_err() { break; } }
        });
        let (mut text, mut sent, mut asked) = (String::new(), 0, false);
        let limit = Instant::now() + Duration::from_secs(25);
        while Instant::now() < limit && !(sent == input.len() && text.contains(until)) {
            if let Ok(bytes) = rx.recv_timeout(Duration::from_millis(100)) { text.push_str(&String::from_utf8_lossy(&bytes)); }
            // The console asks where the cursor is and waits for the answer.
            if !asked && text.contains("\x1b[6n") { asked = true; writer.write_all(b"\x1b[1;1R").unwrap(); }
            if sent < input.len() && text.matches("]133;B").count() > sent {
                writer.write_all(format!("{}\r", input[sent]).as_bytes()).unwrap();
                sent += 1;
            }
        }
        let _ = child.kill();
        assert!(text.contains(until), "{program}: {text:?}");
        text
    };
    let has = |text: &str, parts: &[&str]| for part in parts { assert!(text.contains(part), "no {part}: {text:?}"); };
    let text = run("powershell.exe", &["cmd /c exit 3", "cd C:\\Windows"], "]9;9;C:\\Windows\x07");
    has(&text, &["]133;A", "]133;C;cmdline_url=cmd%20%2Fc%20exit%203", "]133;D;3", "]133;D;0"]);
    let text = run("cmd.exe", &["cd C:\\Windows"], "]9;9;C:\\Windows\x1b\\");
    has(&text, &["]133;A"]);
    if let Some(bash) = shell_profiles().into_iter().find(|p| p.name == "Git Bash") {
        let text = run(&bash.path, &["(exit 4)", "cd /c/Windows"], "]9;9;/c/Windows");
        has(&text, &["]133;A", "]133;C", "]133;D;4"]);
    }
}
