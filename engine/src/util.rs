use serde_json::Value;
use std::{
    fs,
    io::{BufRead, Read, Write},
    path::{Path, PathBuf},
    process::{Command, Output, Stdio},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

pub fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::String(s) => !s.is_empty(),
        Value::Number(n) => n.as_f64().is_some_and(|n| n != 0.),
        Value::Array(a) => !a.is_empty(),
        Value::Object(o) => !o.is_empty(),
    }
}
pub fn s(v: &Value) -> &str {
    v.as_str().unwrap_or("")
}
pub fn arr(v: &Value) -> Vec<Value> {
    v.as_array().cloned().unwrap_or_default()
}
pub fn text(v: &Value) -> String {
    if let Some(s) = v.as_str() {
        s.into()
    } else {
        arr(v)
            .iter()
            .filter(|p| p.is_object())
            .map(|p| s(&p["text"]))
            .collect::<Vec<_>>()
            .join(" ")
    }
}
pub fn cut(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}
pub fn tail(s: &str, n: usize) -> String {
    s.chars()
        .skip(s.chars().count().saturating_sub(n))
        .collect()
}
pub fn home() -> PathBuf {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_default()
}
pub fn wmux_profiles() -> Option<PathBuf> {
    std::env::var_os("WMUX_PROVIDER_ROOT").filter(|path| !path.is_empty()).map(PathBuf::from)
}
pub fn codex_home() -> PathBuf {
    wmux_profiles().map(|root| root.join(".codex")).unwrap_or_else(personal_codex_home)
}
pub fn personal_codex_home() -> PathBuf {
    std::env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| home().join(".codex"))
}
pub fn personal_claude_home() -> PathBuf {
    std::env::var_os("CLAUDE_CONFIG_DIR").filter(|dir| !dir.is_empty())
        .map(PathBuf::from).unwrap_or_else(|| home().join(".claude"))
}
pub fn claude_home() -> PathBuf {
    wmux_profiles().map(|root| root.join(".claude")).unwrap_or_else(personal_claude_home)
}
pub fn now() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs_f64()
}
pub fn id() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}
pub fn read_json(p: impl AsRef<Path>) -> Value {
    fs::read(p)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or(Value::Null)
}
pub fn write_json(p: impl AsRef<Path>, v: &Value) -> Result<(), String> {
    fs::write(p, v.to_string()).map_err(|e| e.to_string())
}
pub fn entries(p: impl AsRef<Path>) -> Vec<PathBuf> {
    fs::read_dir(p)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .collect()
}
pub fn walk(p: &Path, ext: &str) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for f in entries(p) {
        if f.is_dir() {
            out.extend(walk(&f, ext));
        } else if f.extension().and_then(|x| x.to_str()) == Some(ext) {
            out.push(f);
        }
    }
    out
}
pub fn modified(p: &Path) -> f64 {
    p.metadata()
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.)
}
pub fn absolute(p: impl AsRef<Path>) -> PathBuf {
    let p = p.as_ref();
    let p = if p.is_absolute() {
        p.to_path_buf()
    } else {
        std::env::current_dir().unwrap_or_default().join(p)
    };
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            std::path::Component::ParentDir => {
                out.pop();
            }
            std::path::Component::CurDir => {}
            _ => out.push(c.as_os_str()),
        }
    }
    out
}
pub fn resolved(p: impl AsRef<Path>) -> PathBuf {
    let p = absolute(p);
    if let Ok(c) = p.canonicalize() {
        let c = c.to_string_lossy();
        return match c.strip_prefix(r"\\?\UNC\") {
            Some(share) => PathBuf::from(format!(r"\\{share}")),
            None => PathBuf::from(c.strip_prefix(r"\\?\").unwrap_or(&c)),
        };
    }
    if let (Some(parent), Some(name)) = (p.parent(), p.file_name()) {
        return resolved(parent).join(name);
    }
    p
}
pub fn which(name: &str) -> Option<PathBuf> {
    // npm puts a Unix script without an ending beside the .cmd, and Windows cannot start that one.
    let extensions = if cfg!(windows) && Path::new(name).extension().is_none() {
        vec![".COM", ".EXE", ".BAT", ".CMD"]
    } else {
        vec![""]
    };
    // A name with a folder is only looked for there.
    let dirs = if Path::new(name).components().count() > 1 {
        vec![PathBuf::new()]
    } else {
        std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()).collect()
    };
    for dir in dirs {
        for ext in &extensions {
            let p = dir.join(format!("{name}{ext}"));
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}
pub fn command(exe: impl AsRef<std::ffi::OsStr>) -> Command {
    let mut c = Command::new(exe);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x08000000);
    }
    c
}
pub fn provider_env(c: &mut Command) {
    if wmux_profiles().is_some() {
        c.env("CODEX_HOME", codex_home()).env("CLAUDE_CONFIG_DIR", claude_home());
    }
    for (k, _) in std::env::vars() {
        if k == "CLAUDECODE"
            || k.starts_with("CLAUDE_CODE_")
            || k.starts_with("CODEX_") && k != "CODEX_HOME"
        {
            c.env_remove(k);
        }
    }
}
pub fn kill(pid: u32) {
    #[cfg(windows)]
    {
        let _ = command("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdin(Stdio::null())
            .output();
    }
    #[cfg(not(windows))]
    {
        let _ = command("kill").args(["-KILL", &pid.to_string()]).output();
    }
}
pub fn run(args: &[String], folder: &str, input: &str, seconds: u64) -> Result<Output, String> {
    run_turn(args, folder, input, seconds, None)
}
pub fn run_turn(
    args: &[String],
    folder: &str,
    input: &str,
    seconds: u64,
    turn: Option<&crate::Turn>,
) -> Result<Output, String> {
    let exe = which(&args[0]).ok_or_else(|| format!("{} was not found on PATH.", args[0]))?;
    let mut c = command(exe);
    c.args(&args[1..])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if !folder.is_empty() {
        c.current_dir(folder);
    }
    provider_env(&mut c);
    let mut p = c.spawn().map_err(|e| e.to_string())?;
    if let Some(t) = turn {
        t.pid.store(p.id(), std::sync::atomic::Ordering::SeqCst);
        if t.cancelled.load(std::sync::atomic::Ordering::SeqCst) {
            kill(p.id());
        }
    }
    if let Some(mut w) = p.stdin.take() {
        let input = input.to_owned();
        std::thread::spawn(move || {
            let _ = w.write_all(input.as_bytes());
        });
    }
    let out = p.stdout.take();
    let err = p.stderr.take();
    let out = std::thread::spawn(move || {
        let mut b = Vec::new();
        if let Some(mut r) = out {
            let _ = r.read_to_end(&mut b);
        }
        b
    });
    let err = std::thread::spawn(move || {
        let mut b = Vec::new();
        if let Some(mut r) = err {
            let _ = r.read_to_end(&mut b);
        }
        b
    });
    let start = Instant::now();
    let status = loop {
        if let Some(s) = p.try_wait().map_err(|e| e.to_string())? {
            break s;
        }
        if start.elapsed() > Duration::from_secs(seconds) {
            kill(p.id());
            let _ = p.wait();
            return Err("Command timed out.".into());
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    if let Some(t) = turn {
        t.pid.store(0, std::sync::atomic::Ordering::SeqCst);
    }
    Ok(Output {
        status,
        stdout: out.join().unwrap_or_default(),
        stderr: err.join().unwrap_or_default(),
    })
}
pub fn strings(parts: &[&str]) -> Vec<String> {
    parts.iter().map(|s| s.to_string()).collect()
}
pub fn git(folder: &str, args: &[&str]) -> Result<Output, String> {
    let mut a = vec!["git".to_string()];
    a.extend(strings(args));
    run(&a, folder, "", 20)
}
pub fn git_status(folder: &str) -> String {
    run(&strings(&["git", "status", "--short"]), folder, "", 5)
        .ok()
        .filter(|o| o.status.success())
        .map(|o| {
            let s = String::from_utf8_lossy(&o.stdout).trim().to_string();
            if s.is_empty() {
                "Clean".into()
            } else {
                s
            }
        })
        .unwrap_or("Unavailable".into())
}
pub fn handoff(task: &str, source: &str, history: &str, status: &str) -> String {
    format!("Continue the original task below in this same workspace. Use the previous provider's output as context and inspect files if needed. Give the user the response their original request calls for. Pick up any unfinished work. Keep the provider switch and this handoff out of your reply unless the user asks about them.\n\nOriginal task:\n{task}\n\nPrevious provider: {source}\nGit status at handoff:\n{status}\n\nPrevious output:\n{history}")
}

/// Decode provider output like Python's UTF-8 text streams, retaining line endings.
pub struct LossyLines<R: BufRead>(pub R);
impl<R: BufRead> Iterator for LossyLines<R> {
    type Item = String;
    fn next(&mut self) -> Option<String> {
        let mut bytes = Vec::new();
        match self.0.read_until(b'\n', &mut bytes) {
            Ok(0) | Err(_) => None,
            Ok(_) => Some(String::from_utf8_lossy(&bytes).replace("\r\n", "\n")),
        }
    }
}

/// Put a long-lived provider process into one Windows job that closes with Vmux, so live chats
/// end even when Vmux is killed. Other platforms rely on the normal shutdown path.
#[cfg(windows)]
pub fn job_assign(child: &std::process::Child) {
    use std::os::windows::io::AsRawHandle;
    use std::sync::OnceLock;
    type H = *mut std::ffi::c_void;
    #[repr(C)]
    #[derive(Default)]
    struct Basic { a: i64, b: i64, flags: u32, min: usize, max: usize, active: u32, affinity: usize, priority: u32, scheduling: u32 }
    #[repr(C)]
    #[derive(Default)]
    struct Extended { basic: Basic, io: [u64; 6], process_memory: usize, job_memory: usize, peak_process: usize, peak_job: usize }
    #[link(name = "kernel32")]
    extern "system" {
        fn CreateJobObjectW(attributes: H, name: *const u16) -> H;
        fn SetInformationJobObject(job: H, class: i32, info: *const std::ffi::c_void, len: u32) -> i32;
        fn AssignProcessToJobObject(job: H, process: H) -> i32;
    }
    struct Job(usize);
    static JOB: OnceLock<Job> = OnceLock::new();
    let job = JOB.get_or_init(|| unsafe {
        let h = CreateJobObjectW(std::ptr::null_mut(), std::ptr::null());
        if !h.is_null() {
            let info = Extended { basic: Basic { flags: 0x2000, ..Default::default() }, ..Default::default() };
            SetInformationJobObject(h, 9, &info as *const _ as *const _, std::mem::size_of::<Extended>() as u32);
        }
        Job(h as usize)
    });
    if job.0 != 0 {
        unsafe {
            AssignProcessToJobObject(job.0 as H, child.as_raw_handle() as H);
        }
    }
}
#[cfg(not(windows))]
pub fn job_assign(_child: &std::process::Child) {}
