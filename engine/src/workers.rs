use crate::{util::*, State, Turn};
use serde_json::json;
use std::{
    collections::{HashMap, HashSet},
    fs::{self, OpenOptions},
    io::{BufReader, Read, Seek, SeekFrom, Write},
    path::PathBuf,
    process::Stdio,
    sync::{atomic::Ordering, Arc},
    time::Duration,
};
/// Codex reads CLAUDE.md in folders that have no AGENTS.md.
const CODEX_RULES: &str = "project_doc_fallback_filenames=[\"CLAUDE.md\"]";
pub fn root() -> PathBuf {
    std::env::var_os("WMUX_WORKERS_DIR")
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| home().join(".vmux/workers"))
}
fn alive(folder: &std::path::Path) -> bool {
    let pid = fs::read_to_string(folder.join("pid"))
        .ok()
        .and_then(|s| s.parse::<u32>().ok());
    let Some(pid) = pid else { return false };
    process_alive(pid)
}
fn process_alive(pid: u32) -> bool {
    #[cfg(windows)]
    {
        let out = command("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/FO", "CSV", "/NH"])
            .output();
        out.map(|o| !o.status.success() || String::from_utf8_lossy(&o.stdout).contains(&format!("\"{pid}\""))).unwrap_or(true)
    }
    #[cfg(not(windows))]
    {
        command("kill")
            .args(["-0", &pid.to_string()])
            .output()
            .map(|o| o.status.success() || !String::from_utf8_lossy(&o.stderr).contains("No such process"))
            .unwrap_or(true)
    }
}
fn folder(name: &str) -> Result<PathBuf, String> {
    use std::path::Component;
    let path = std::path::Path::new(name);
    if name.is_empty() || !matches!(path.components().next(), Some(Component::Normal(_))) || path.components().count() != 1 {
        return Err("Invalid worker id.".into());
    }
    let root = resolved(root());
    let folder = resolved(root.join(path));
    if folder.parent() != Some(root.as_path()) || !folder.join("meta.json").is_file() {
        return Err("This worker is unavailable.".into());
    }
    Ok(folder)
}
pub fn reply(state: Arc<State>, name: &str, prompt: &str) -> Result<(), String> {
    let folder = folder(name)?;
    if prompt.trim().is_empty() { return Err("The worker reply is empty.".into()); }
    let turn = Arc::new(Turn::default());
    {
        let mut running = state.worker_runs.lock().map_err(|e| e.to_string())?;
        if running.contains_key(name) || (!folder.join("status.json").exists() && alive(&folder)) {
            return Err("This worker is already running.".into());
        }
        running.insert(name.into(), turn.clone());
    }
    let name = name.to_owned();
    let prompt = prompt.to_owned();
    std::thread::spawn(move || {
        let result = (|| -> Result<(), String> {
            let mut child = command(crate::broker::binary());
            child.args(["worker", "--provider", "codex", "--model", "-", "--reply"])
                .arg(&folder).env("WMUX_WORKERS_DIR", root())
                .stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null());
            let mut child = {
                // Serialize process creation with Stop, including the interval before a PID exists.
                let _guard = turn.approval.lock().map_err(|e| e.to_string())?;
                if turn.cancelled.load(Ordering::SeqCst) { return Ok(()); }
                let child = child.spawn().map_err(|e| e.to_string())?;
                turn.pid.store(child.id(), Ordering::SeqCst);
                child
            };
            state.emit(json!({"id":"", "kind":"worker_resume", "worker":name}));
            if let Some(mut input) = child.stdin.take() {
                if let Err(error) = input.write_all(prompt.as_bytes()) {
                    kill(child.id()); let _ = child.wait(); return Err(error.to_string());
                }
            }
            let status = child.wait().map_err(|e| e.to_string())?;
            if !turn.cancelled.load(Ordering::SeqCst) {
                let completed = read_json(folder.join("status.json"));
                if !status.success() {
                    let error = s(&completed["error"]);
                    return Err(if error.is_empty() { format!("Worker process exited with code {}.", status.code().unwrap_or(-1)) } else { error.into() });
                }
                if !completed.is_object() { return Err("The worker exited without a final status.".into()); }
                state.emit(json!({"id":"", "kind":"worker_done", "worker":name, "status":completed}));
            }
            Ok(())
        })();
        if let Err(error) = result {
            let status = json!({"status":"failed", "code":-1, "error":error, "ended":now()});
            let _ = write_json(folder.join("status.json"), &status);
            state.emit(json!({"id":"", "kind":"worker_done", "worker":name, "status":status}));
            state.emit(json!({"id":"", "kind":"worker_reply_error", "worker":name, "error":error}));
        }
        let _guard = turn.approval.lock();
        if !turn.cancelled.load(Ordering::SeqCst) {
            if let Ok(mut running) = state.worker_runs.lock() { running.remove(&name); }
        }
    });
    Ok(())
}
pub fn stop(state: &State, name: &str) -> Result<(), String> {
    let folder = folder(name)?;
    let (turn, tracked) = {
        let mut running = state.worker_runs.lock().map_err(|e| e.to_string())?;
        match running.get(name) {
            Some(turn) => (turn.clone(), true),
            None => { let turn = Arc::new(Turn::default()); running.insert(name.into(), turn.clone()); (turn, false) }
        }
    };
    let _guard = turn.approval.lock().map_err(|e| e.to_string())?;
    if !state.worker_runs.lock().map_err(|e| e.to_string())?.get(name).is_some_and(|active| Arc::ptr_eq(active, &turn)) {
        return Ok(());
    }
    let result = (|| {
        turn.cancelled.store(true, Ordering::SeqCst);
        if tracked {
            let pid = turn.pid.load(Ordering::SeqCst);
            if pid != 0 { kill_worker(pid)?; }
        } else {
            if folder.join("status.json").exists() { return Ok(()); }
            let pid = fs::read_to_string(folder.join("pid")).map_err(|e| e.to_string())?
                .trim().parse::<u32>().map_err(|e| e.to_string())?;
            kill_worker(pid)?;
        }
        let status = json!({"status":"stopped", "code":-1, "ended":now()});
        write_json(folder.join("status.json"), &status)?;
        state.emit(json!({"id":"", "kind":"worker_done", "worker":name, "status":status}));
        Ok(())
    })();
    if result.is_err() { turn.cancelled.store(false, Ordering::SeqCst); }
    if result.is_ok() || !tracked {
        if let Ok(mut running) = state.worker_runs.lock() { running.remove(name); }
    }
    result
}
fn kill_worker(pid: u32) -> Result<(), String> {
    if pid == 0 || pid == std::process::id() { return Err("Refusing to stop the engine as a worker.".into()); }
    #[cfg(windows)]
    let output = command("taskkill").args(["/PID", &pid.to_string(), "/T", "/F"]).stdin(Stdio::null()).output();
    #[cfg(not(windows))]
    let output = command("kill").args(["-KILL", &pid.to_string()]).output();
    let output = output.map_err(|e| e.to_string())?;
    if !output.status.success() && process_alive(pid) {
        return Err(format!("The worker could not be stopped: {}", String::from_utf8_lossy(&output.stderr).trim()));
    }
    if process_alive(pid) { return Err("The worker could not be stopped.".into()); }
    Ok(())
}
pub fn watch(state: Arc<State>) {
    let root = root();
    let _ = fs::create_dir_all(&root);
    let mut seen = HashMap::<String, (u64, bool)>::new();
    let mut skipped = HashSet::new();
    let mut activated = false;
    while !state.stopping.load(Ordering::SeqCst) {
        let restoring = state.replay.swap(false, Ordering::SeqCst);
        if restoring {
            activated = true;
        }
        if !activated {
            std::thread::sleep(Duration::from_millis(100));
            continue;
        }
        let mut dirs = entries(&root);
        dirs.sort();
        if restoring {
            seen.clear();
            skipped = dirs
                .iter()
                .take(dirs.len().saturating_sub(50))
                .map(|p| {
                    p.file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .to_string()
                })
                .collect();
        }
        for folder in dirs {
            let name = folder
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .to_string();
            if skipped.contains(&name) {
                continue;
            }
            if !seen.contains_key(&name) {
                let meta = read_json(folder.join("meta.json"));
                let prompt = fs::read_to_string(folder.join("prompt.md"));
                if !meta.is_object() || prompt.is_err() {
                    continue;
                }
                let size = folder
                    .join("log.txt")
                    .metadata()
                    .map(|m| m.len())
                    .unwrap_or(0);
                seen.insert(
                    name.clone(),
                    (
                        if restoring {
                            size.saturating_sub(400_000)
                        } else {
                            0
                        },
                        false,
                    ),
                );
                state.emit(json!({"id":"","kind":"worker","worker":name,"meta":meta,"prompt":prompt.unwrap_or_default(),"restored":restoring}));
            }
            let Some(progress) = seen.get_mut(&name) else {
                continue;
            };
            let status_path = folder.join("status.json");
            if progress.1 {
                if status_path.exists() {
                    continue;
                }
                progress.1 = false;
                state.emit(json!({"id":"","kind":"worker_resume","worker":name}));
            }
            if let Ok(mut f) = fs::File::open(folder.join("log.txt")) {
                let _ = f.seek(SeekFrom::Start(progress.0));
                let mut b = vec![];
                let _ = f.read_to_end(&mut b);
                if !b.is_empty() {
                    progress.0 += b.len() as u64;
                    state.emit(json!({"id":"","kind":"worker_log","worker":name,"text":String::from_utf8_lossy(&b)}));
                }
            }
            let resuming = state.worker_runs.lock().map(|r| r.contains_key(&name)).unwrap_or(true);
            if !resuming && !status_path.exists() && !alive(&folder) && !status_path.exists() {
                let _ = write_json(
                    &status_path,
                    &json!({"status":"failed","code":-1,"error":"The worker stopped before it finished. Send a message to resume it."}),
                );
            }
            let status = read_json(status_path);
            if status.is_object() {
                progress.1 = true;
                state.emit(json!({"id":"","kind":"worker_done","worker":name,"status":status}));
            }
        }
        std::thread::sleep(Duration::from_millis(500));
    }
}
pub fn worker(args: &[String], prompt: &str) -> Result<i32, String> {
    worker_output(args, prompt, true)
}
pub fn worker_output(args: &[String], prompt: &str, echo: bool) -> Result<i32, String> {
    let mut options = HashMap::<String, String>::new();
    let mut cursor = args.iter();
    while let Some(arg) = cursor.next() {
        if arg == "--help" || arg == "-h" {
            if echo {
                println!("usage: wmux-engine worker --provider {{codex,claude}} --model MODEL [--effort EFFORT] [--sandbox SANDBOX] [--cwd CWD] [--title TITLE] [--reply REPLY]");
            }
            return Ok(0);
        }
        let (key, value) = if let Some((k, v)) = arg.split_once('=') {
            (k, v.to_string())
        } else {
            (
                arg.as_str(),
                cursor
                    .next()
                    .ok_or_else(|| format!("{arg} requires a value"))?
                    .clone(),
            )
        };
        if ![
            "--provider",
            "--model",
            "--effort",
            "--sandbox",
            "--cwd",
            "--title",
            "--reply",
        ]
        .contains(&key)
        {
            return Err(format!("Unknown worker argument: {key}"));
        }
        options.insert(key.into(), value);
    }
    let mut provider = options
        .get("--provider")
        .cloned()
        .ok_or("--provider is required")?;
    let mut model = options
        .get("--model")
        .cloned()
        .ok_or("--model is required")?;
    let mut effort = options.get("--effort").cloned().unwrap_or("medium".into());
    let mut sandbox = options
        .get("--sandbox")
        .cloned()
        .unwrap_or("read-only".into());
    let mut cwd = options.get("--cwd").cloned().unwrap_or_else(|| {
        std::env::current_dir()
            .unwrap_or_default()
            .to_string_lossy()
            .to_string()
    });
    let reply = options.get("--reply").filter(|s| !s.is_empty());
    let task = if let Some(path) = reply {
        PathBuf::from(path)
    } else {
        root().join(format!(
            "{}-{}",
            chrono::Local::now().format("%Y%m%d-%H%M%S"),
            cut(&id(), 6)
        ))
    };
    fs::create_dir_all(&task).map_err(|e| e.to_string())?;
    let mut session = uuid::Uuid::new_v4().to_string();
    let mut args;
    if reply.is_some() {
        let meta = read_json(task.join("meta.json"));
        if !meta.is_object() {
            return Err("Could not read worker metadata.".into());
        }
        provider = s(&meta["provider"]).into();
        model = s(&meta["model"]).into();
        effort = s(&meta["effort"]).into();
        sandbox = s(&meta["sandbox"]).into();
        cwd = s(&meta["cwd"]).into();
        session = s(&meta["session"]).into();
        if provider == "codex" {
            let log = fs::read(task.join("log.txt")).unwrap_or_default();
            session = String::from_utf8_lossy(&log)
                .lines()
                .filter_map(|l| l.strip_prefix("session id:"))
                .next_back()
                .unwrap_or("")
                .trim()
                .into();
            args = strings(&[
                "codex",
                "exec",
                "--skip-git-repo-check",
                "-c",
                CODEX_RULES,
                "-c",
                &format!("model_reasoning_effort=\"{effort}\""),
                "-s",
                &sandbox,
                "-C",
                &cwd,
                "resume",
                if session.is_empty() {
                    "--last"
                } else {
                    &session
                },
                "-",
            ]);
        } else {
            args = strings(&[
                "claude",
                "-p",
                "--model",
                &model,
                "--effort",
                &effort,
                "--permission-mode",
                if ["plan", "acceptEdits", "default"].contains(&sandbox.as_str()) {
                    &sandbox
                } else {
                    "plan"
                },
                "--add-dir",
                &cwd,
                "--resume",
                &session,
            ]);
        }
        let provider_name = if provider == "codex" { "Codex" } else { "Claude Code" };
        crate::discovery::import_session(provider_name, &session, &cwd)?;
        fs::write(task.join("pid"), std::process::id().to_string()).map_err(|e| e.to_string())?;
        let _ = fs::remove_file(task.join("status.json"));
        let mut log = OpenOptions::new()
            .create(true)
            .append(true)
            .open(task.join("log.txt"))
            .map_err(|e| e.to_string())?;
        write!(log, "\n\nuser\n{}\n\n", prompt.trim()).map_err(|e| e.to_string())?;
    } else {
        fs::write(task.join("prompt.md"), prompt).map_err(|e| e.to_string())?;
        fs::write(task.join("pid"), std::process::id().to_string()).map_err(|e| e.to_string())?;
        args = if provider == "codex" {
            strings(&[
                "codex",
                "exec",
                "--skip-git-repo-check",
                "-c",
                CODEX_RULES,
                "-m",
                &model,
                "-c",
                &format!("model_reasoning_effort=\"{effort}\""),
                "-s",
                &sandbox,
                "-C",
                &cwd,
                "-",
            ])
        } else if provider == "claude" {
            strings(&[
                "claude",
                "-p",
                "--model",
                &model,
                "--effort",
                &effort,
                "--permission-mode",
                if ["plan", "acceptEdits", "default"].contains(&sandbox.as_str()) {
                    &sandbox
                } else {
                    "plan"
                },
                "--add-dir",
                &cwd,
                "--session-id",
                &session,
            ])
        } else {
            return Err("Invalid worker provider.".into());
        };
        let title = options
            .get("--title")
            .filter(|s| !s.is_empty())
            .cloned()
            .unwrap_or_else(|| cut(prompt.trim().lines().next().unwrap_or("Worker"), 80));
        write_json(
            task.join("meta.json"),
            &json!({"provider":provider,"model":model,"effort":effort,"sandbox":sandbox,"cwd":cwd,"title":title,"started":now(),"session":session,"parentTask":std::env::var("WMUX_TASK_FILE").ok().and_then(|f| std::fs::read_to_string(f).ok()).map(|t| t.trim().to_string()).filter(|t| !t.is_empty()).or_else(|| std::env::var("WMUX_TASK_ID").ok()).unwrap_or_default()}),
        )?;
    }
    let Some(exe) = which(&args[0]) else {
        let error = format!("{} not found on PATH", args[0]);
        write_json(
            task.join("status.json"),
            &json!({"status":"failed","code":-1,"error":error}),
        )?;
        if echo {
            println!("STATUS: failed\nRESULT: {error}");
        }
        return Ok(1);
    };
    let (reader, writer) = std::io::pipe().map_err(|e| e.to_string())?;
    let mut c = command(exe);
    provider_env(&mut c);
    c.args(args.drain(1..))
        .current_dir(&cwd)
        .env_remove("WMUX_WORKERS_DIR")
        .env_remove("WMUX_WORKER_EXE")
        .env_remove("WMUX_WORKER")
        .stdin(Stdio::piped())
        .stdout(writer.try_clone().map_err(|e| e.to_string())?)
        .stderr(writer);
    let mut process = match c.spawn() {
        Ok(p) => p,
        Err(e) => {
            write_json(
                task.join("status.json"),
                &json!({"status":"failed","code":-1,"error":e.to_string()}),
            )?;
            return Err(e.to_string());
        }
    };
    drop(c);
    let mut input = process.stdin.take();
    let prompt = prompt.to_owned();
    std::thread::spawn(move || {
        if let Some(mut w) = input.take() {
            let _ = w.write_all(prompt.as_bytes());
        }
    });
    let mut log = OpenOptions::new()
        .create(true)
        .write(true)
        .append(reply.is_some())
        .truncate(reply.is_none())
        .open(task.join("log.txt"))
        .map_err(|e| e.to_string())?;
    for line in LossyLines(BufReader::new(reader)) {
        log.write_all(line.as_bytes()).map_err(|e| e.to_string())?;
        let _ = log.flush();
        if echo {
            let _ = std::io::stdout().write_all(line.as_bytes());
            let _ = std::io::stdout().flush();
        }
    }
    let code = process
        .wait()
        .map_err(|e| e.to_string())?
        .code()
        .unwrap_or(-1);
    write_json(
        task.join("status.json"),
        &json!({"status":if code==0{"done"}else{"failed"},"code":code,"ended":now()}),
    )?;
    Ok(code)
}
