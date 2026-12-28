// Language servers: programs already installed on this PC, spoken to over stdin and stdout.
// The page speaks plain JSON; the length headers of the protocol are added and removed here.
use serde::Serialize;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::{mpsc, Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, State};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

struct Known { language: &'static str, program: &'static str, args: &'static [&'static str], install: &'static str }
/// The page can start only these. For a language with several, the first one installed is used.
const KNOWN: &[Known] = &[
    Known { language: "rust", program: "rust-analyzer", args: &[], install: "rustup component add rust-analyzer" },
    Known { language: "python", program: "basedpyright-langserver", args: &["--stdio"], install: "" },
    Known { language: "python", program: "pyright-langserver", args: &["--stdio"], install: "npm install -g pyright" },
    Known { language: "python", program: "pylsp", args: &[], install: "" },
    Known { language: "go", program: "gopls", args: &[], install: "go install golang.org/x/tools/gopls@latest" },
    Known { language: "cpp", program: "clangd", args: &[], install: "winget install LLVM.LLVM" },
    Known { language: "typescript", program: "vtsls", args: &["--stdio"], install: "" },
    Known { language: "typescript", program: "typescript-language-server", args: &["--stdio"], install: "npm install -g typescript typescript-language-server" },
    Known { language: "vue", program: "vue-language-server", args: &["--stdio"], install: "npm install -g @vue/language-server" },
    Known { language: "svelte", program: "svelteserver", args: &["--stdio"], install: "npm install -g svelte-language-server" },
    Known { language: "html", program: "vscode-html-language-server", args: &["--stdio"], install: "npm install -g vscode-langservers-extracted" },
    Known { language: "css", program: "vscode-css-language-server", args: &["--stdio"], install: "npm install -g vscode-langservers-extracted" },
    Known { language: "json", program: "vscode-json-language-server", args: &["--stdio"], install: "npm install -g vscode-langservers-extracted" },
    Known { language: "yaml", program: "yaml-language-server", args: &["--stdio"], install: "npm install -g yaml-language-server" },
    Known { language: "shell", program: "bash-language-server", args: &["start"], install: "npm install -g bash-language-server" },
    Known { language: "php", program: "intelephense", args: &["--stdio"], install: "npm install -g intelephense" },
    Known { language: "ruby", program: "ruby-lsp", args: &[], install: "gem install ruby-lsp" },
    Known { language: "java", program: "jdtls", args: &[], install: "" },
    Known { language: "csharp", program: "csharp-ls", args: &[], install: "dotnet tool install --global csharp-ls" },
    Known { language: "lua", program: "lua-language-server", args: &[], install: "winget install LuaLS.lua-language-server" },
    Known { language: "dart", program: "dart", args: &["language-server"], install: "" },
    Known { language: "zig", program: "zls", args: &[], install: "" },
    Known { language: "toml", program: "taplo", args: &["lsp", "stdio"], install: "" },
];

/// A program on PATH. The open folder is never searched: its files could carry any name.
pub fn on_path(name: &str) -> Option<PathBuf> {
    std::env::split_paths(&std::env::var_os("PATH")?)
        .filter(|dir| dir.is_absolute())
        .flat_map(|dir| ["exe", "cmd", "bat"].map(|ext| dir.join(format!("{name}.{ext}"))))
        .find(|p| p.is_file())
}

#[derive(Serialize)]
pub struct Server { language: String, program: String, found: bool, install: String }

/// One entry per language: the server that would run, or the one to install.
#[tauri::command]
pub async fn lsp_servers() -> Vec<Server> {
    let mut list: Vec<Server> = Vec::new();
    for known in KNOWN {
        let found = on_path(known.program).is_some();
        let entry = Server { language: known.language.into(), program: known.program.into(), found, install: known.install.into() };
        match list.iter_mut().find(|s| s.language == known.language) {
            Some(old) if !old.found && (found || old.install.is_empty()) => *old = entry,
            Some(_) => {}
            None => list.push(entry),
        }
    }
    list
}

struct Running { window: String, input: mpsc::Sender<String>, pid: u32 }
#[derive(Default)]
pub struct Servers(Mutex<HashMap<u32, Running>>);

/// Ends the server and what it started (a .cmd file starts node, rust-analyzer starts cargo).
fn kill(pid: u32) {
    #[cfg(windows)]
    let _ = Command::new("taskkill").args(["/PID", &pid.to_string(), "/T", "/F"])
        .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).creation_flags(0x0800_0000).status();
    #[cfg(not(windows))]
    let _ = pid;
}

#[tauri::command]
pub async fn lsp_start(app: AppHandle, window: tauri::Webview, state: State<'_, Servers>, id: u32, language: String, root: String) -> Result<(), String> {
    let (known, program) = KNOWN.iter().filter(|k| k.language == language).find_map(|k| on_path(k.program).map(|p| (k, p)))
        .ok_or("No language server is installed for this language.")?;
    let mut command = Command::new(program);
    command.args(known.args).current_dir(&root).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    for key in crate::host_session_vars() { command.env_remove(key); }
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let mut child = command.spawn().map_err(|e| format!("{} did not start: {e}", known.program))?;
    let (mut stdin, stdout, mut stderr) = (child.stdin.take().unwrap(), child.stdout.take().unwrap(), child.stderr.take().unwrap());
    let (input, messages) = mpsc::channel::<String>();
    let pid = child.id();
    let label = window.label().to_string();
    if let Some(old) = state.0.lock().map_err(|e| e.to_string())?.insert(id, Running { window: label.clone(), input, pid }) { kill(old.pid); }
    std::thread::spawn(move || {
        for message in messages {
            if write!(stdin, "Content-Length: {}\r\n\r\n{message}", message.len()).and_then(|_| stdin.flush()).is_err() { break; }
        }
    });
    // The last words of the server explain why it stopped.
    let said = Arc::new(Mutex::new(Vec::<u8>::new()));
    let log = said.clone();
    let listening = std::thread::spawn(move || {
        let mut buffer = [0u8; 4096];
        while let Ok(n) = stderr.read(&mut buffer) {
            if n == 0 { break; }
            if let Ok(mut log) = log.lock() {
                log.extend_from_slice(&buffer[..n]);
                let extra = log.len().saturating_sub(2000);
                log.drain(..extra);
            }
        }
    });
    std::thread::spawn(move || {
        let mut out = BufReader::new(stdout);
        while let Some(message) = next_message(&mut out) { let _ = app.emit_to(label.as_str(), &format!("lsp-{id}"), message); }
        kill(pid);
        let _ = child.wait();
        let _ = listening.join();
        let known = app.state::<Servers>().0.lock().ok().and_then(|mut all| if all.get(&id).is_some_and(|s| s.pid == pid) { all.remove(&id) } else { None });
        // Nothing to report when the page stopped it.
        if known.is_some() {
            let said = said.lock().map(|s| String::from_utf8_lossy(&s).trim().to_string()).unwrap_or_default();
            let _ = app.emit_to(label.as_str(), &format!("lsp-exit-{id}"), said);
        }
    });
    Ok(())
}

fn next_message(out: &mut impl BufRead) -> Option<String> {
    let mut length = None;
    loop {
        let mut line = String::new();
        if out.read_line(&mut line).ok()? == 0 { return None; }
        let line = line.trim_end();
        if line.is_empty() {
            // A blank line without a length before it is not a header: some servers print one at the start.
            let Some(length) = length else { continue };
            let mut body = vec![0u8; length];
            out.read_exact(&mut body).ok()?;
            return Some(String::from_utf8_lossy(&body).into_owned());
        }
        if let Some((name, value)) = line.split_once(':') {
            if name.eq_ignore_ascii_case("content-length") { length = value.trim().parse().ok().filter(|n| *n <= 256 * 1024 * 1024); }
        }
    }
}

#[tauri::command]
pub fn lsp_send(state: State<Servers>, id: u32, message: String) -> Result<(), String> {
    state.0.lock().map_err(|e| e.to_string())?.get(&id).ok_or("Language server stopped.")?
        .input.send(message).map_err(|_| "Language server stopped.".to_string())
}

#[tauri::command]
pub async fn lsp_stop(state: State<'_, Servers>, id: u32) -> Result<(), String> {
    let ended = state.0.lock().map_err(|e| e.to_string())?.remove(&id);
    if let Some(server) = ended { kill(server.pid); }
    Ok(())
}

/// Ends the servers of one window, or all of them.
pub fn close(state: &Servers, label: Option<&str>) {
    let ended: Vec<u32> = state.0.lock().map(|mut all| {
        let ids: Vec<u32> = all.iter().filter(|(_, s)| label.is_none_or(|l| s.window == l)).map(|(id, _)| *id).collect();
        ids.iter().filter_map(|id| all.remove(id)).map(|s| s.pid).collect()
    }).unwrap_or_default();
    ended.into_iter().for_each(kill);
}

#[test]
fn reads_framed_messages() {
    let text = "\r\nContent-Length: 4\r\nContent-Type: x\r\n\r\n{\"\u{e9}Content-length: 2\r\n\r\n{}";
    let text = text.replace("{\"\u{e9}", "\u{e9}{}");
    let mut input = std::io::Cursor::new(text.into_bytes());
    assert_eq!(next_message(&mut input).as_deref(), Some("\u{e9}{}"));
    assert_eq!(next_message(&mut input).as_deref(), Some("{}"));
    assert_eq!(next_message(&mut input), None);
}
