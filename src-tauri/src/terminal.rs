// Integrated terminals: one pseudo-console per terminal, bytes streamed to xterm.js.
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};

pub struct Term {
    window: String,
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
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

#[tauri::command]
pub fn term_open(app: AppHandle, window: tauri::Webview, state: State<Terminals>, id: u32, cwd: String, cols: u16, rows: u16, shell_path: Option<String>) -> Result<(), String> {
    let pair = native_pty_system()
        .openpty(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 })
        .map_err(|e| e.to_string())?;
    // The Terminal setting picks the shell; empty means PowerShell 7 if installed, else Windows PowerShell.
    let program = shell_path.filter(|s| !s.trim().is_empty()).unwrap_or_else(shell);
    let mut command = CommandBuilder::new(&program);
    for key in crate::host_session_vars() {
        command.env_remove(key);
    }
    if program.to_ascii_lowercase().contains("powershell") || program.to_ascii_lowercase().contains("pwsh") {
        command.arg("-NoLogo");
    }
    if program.to_ascii_lowercase().ends_with(r"git\bin\bash.exe") {
        command.args(["--login", "-i"]);
    }
    // Full color, as in Windows Terminal, whatever Vmux itself was started with.
    command.env_remove("NO_COLOR");
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    command.env("FORCE_COLOR", "1");
    command.env("TERM_PROGRAM", "wmux");
    command.cwd(cwd);
    let mut child = pair.slave.spawn_command(command).map_err(|e| e.to_string())?;
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    let killer = child.clone_killer();
    let pid = child.process_id();
    let replaced = state.0.lock().map_err(|e| e.to_string())?.insert(id, Term { window: window.label().to_string(), master: pair.master, writer, killer, pid });
    // Opening an id that is still open (a reloaded page counts from 1 again) must not orphan the old shell.
    if let Some(mut old) = replaced {
        old.kill();
    }
    let output = app.clone();
    let reading = std::thread::spawn(move || {
        let mut buffer = [0u8; 16 * 1024];
        let mut pending: Vec<u8> = Vec::new();
        loop {
            match reader.read(&mut buffer) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    pending.extend_from_slice(&buffer[..n]);
                    // A character can be split between two reads: keep its first bytes for the next one.
                    let end = match std::str::from_utf8(&pending) {
                        Err(e) if e.error_len().is_none() => e.valid_up_to(),
                        _ => pending.len(),
                    };
                    if end > 0 {
                        let text = String::from_utf8_lossy(&pending[..end]).into_owned();
                        pending.drain(..end);
                        let _ = output.emit(&format!("term-{id}"), text);
                    }
                }
            }
        }
    });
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

#[tauri::command]
pub fn term_write(state: State<Terminals>, id: u32, data: String) -> Result<(), String> {
    let mut terms = state.0.lock().map_err(|e| e.to_string())?;
    let term = terms.get_mut(&id).ok_or("Terminal closed.")?;
    term.writer.write_all(data.as_bytes()).and_then(|_| term.writer.flush()).map_err(|e| e.to_string())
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
    if let Some(mut term) = term {
        term.kill();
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
}
