use std::{
    fs,
    io::Write,
    path::PathBuf,
    process::{Command, Stdio},
};
use wmux_engine::util::{entries, id, read_json, which};
struct Temp(PathBuf);
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
#[test]
fn worker_persists_logs_status_and_resumes() {
    let temp = Temp(std::env::temp_dir().join(format!("wmux-worker-test-{}", id())));
    fs::create_dir_all(&temp.0).unwrap();
    let fixture = temp.0.join("provider.txt");
    fs::write(
        &fixture,
        r#"import os,sys
assert 'WMUX_WORKERS_DIR' not in os.environ
prompt=sys.stdin.read()
print('session id: fixture-session',flush=True)
print('REPORT: '+prompt,flush=True)
print('stderr line',file=sys.stderr,flush=True)
"#,
    )
    .unwrap();
    let python = which("python").unwrap();
    #[cfg(windows)]
    fs::write(
        temp.0.join("codex.cmd"),
        format!("@\"{}\" -u \"{}\"\r\n", python.display(), fixture.display()),
    )
    .unwrap();
    #[cfg(not(windows))]
    {
        use std::os::unix::fs::PermissionsExt;
        let path = temp.0.join("codex");
        fs::write(
            &path,
            format!(
                "#!/bin/sh\nexec '{}' -u '{}'\n",
                python.display(),
                fixture.display()
            ),
        )
        .unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
    }
    let workers = temp.0.join("workers");
    let paths = std::env::join_paths(std::iter::once(temp.0.clone()).chain(std::env::split_paths(
        &std::env::var_os("PATH").unwrap_or_default(),
    )))
    .unwrap();
    let run = |prompt: &str, reply: Option<&PathBuf>| {
        let mut c = Command::new(env!("CARGO_BIN_EXE_wmux-engine"));
        c.arg("worker");
        c.args([
            "--provider",
            "codex",
            "--model",
            "test-model",
            "--cwd",
            temp.0.to_str().unwrap(),
        ])
        .env("PATH", &paths)
        .env("WMUX_WORKERS_DIR", &workers)
        .env("WMUX_TASK_ID", "parent")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
        if let Some(task) = reply {
            c.arg("--reply").arg(task);
        }
        let mut p = c.spawn().unwrap();
        p.stdin
            .take()
            .unwrap()
            .write_all(prompt.as_bytes())
            .unwrap();
        let o = p.wait_with_output().unwrap();
        assert!(o.status.success(), "{}", String::from_utf8_lossy(&o.stderr));
        String::from_utf8(o.stdout).unwrap()
    };
    assert!(run("first", None).contains("REPORT: first"));
    let task = entries(&workers).pop().unwrap();
    let meta = read_json(task.join("meta.json"));
    assert_eq!(meta["parentTask"], "parent");
    assert_eq!(meta["model"], "test-model");
    assert_eq!(fs::read_to_string(task.join("prompt.md")).unwrap(), "first");
    let status = read_json(task.join("status.json"));
    assert_eq!(status["status"], "done");
    assert_eq!(status["code"], 0);
    assert!(run("follow-up", Some(&task)).contains("REPORT: follow-up"));
    assert_eq!(entries(&workers).len(), 1);
    let log = fs::read_to_string(task.join("log.txt")).unwrap();
    assert!(
        log.contains("REPORT: first")
            && log.contains("user\nfollow-up")
            && log.contains("REPORT: follow-up")
            && log.contains("stderr line")
    );
    assert_eq!(read_json(task.join("status.json"))["status"], "done");
}

#[cfg(windows)]
#[test]
#[ignore = "requires Windows tasklist/taskkill permission; run explicitly outside the sandbox"]
fn rapid_replies_start_once_and_stop_only_the_workers_process_tree() {
    use serde_json::{json, Value};
    use std::{io::{BufRead, BufReader}, sync::mpsc, time::Duration};
    use wmux_engine::util::{command, kill, write_json};
    struct Process(std::process::Child);
    impl Drop for Process {
        fn drop(&mut self) { kill(self.0.id()); let _ = self.0.wait(); }
    }
    let temp = Temp(std::env::temp_dir().join(format!("wmux-worker-stop-{}", id())));
    let worker = temp.0.join("workers/test-worker");
    fs::create_dir_all(&worker).unwrap();
    let python = which("python").unwrap();
    let fixture = temp.0.join("provider.py");
    fs::write(&fixture, r#"import os,subprocess,sys,time
prompt=sys.stdin.read()
child=subprocess.Popen([sys.executable,'-c','import time; time.sleep(60)'])
print('REPORT: '+prompt,flush=True)
print('CHILD: '+str(child.pid),flush=True)
time.sleep(60)
"#).unwrap();
    fs::write(temp.0.join("codex.cmd"), format!("@\"{}\" -u \"{}\"\r\n", python.display(), fixture.display())).unwrap();
    write_json(worker.join("meta.json"), &json!({"provider":"codex","model":"test","effort":"low","sandbox":"read-only","cwd":temp.0,"session":"test"})).unwrap();
    write_json(worker.join("status.json"), &json!({"status":"done","code":0})).unwrap();
    fs::write(worker.join("prompt.md"), "original").unwrap();
    fs::write(worker.join("log.txt"), "session id: test\n").unwrap();
    let paths = std::env::join_paths(std::iter::once(temp.0.clone()).chain(std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()))).unwrap();
    let mut unrelated = Process(command(&python).args(["-c", "import time; time.sleep(60)"]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap());
    let mut engine = Process(command(env!("CARGO_BIN_EXE_wmux-engine"))
        .env("PATH", paths).env("WMUX_WORKERS_DIR", temp.0.join("workers"))
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().unwrap());
    let mut input = engine.0.stdin.take().unwrap();
    let output = engine.0.stdout.take().unwrap();
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            if let Ok(value) = serde_json::from_str::<Value>(&line) { let _ = tx.send(value); }
        }
    });
    writeln!(input, "{}", json!({"op":"workers"})).unwrap();
    for text in ["first", "second"] {
        writeln!(input, "{}", json!({"op":"worker_reply","worker":"test-worker","text":text})).unwrap();
    }
    let mut duplicate_rejected = false;
    let child_pid = loop {
        let event = rx.recv_timeout(Duration::from_secs(15)).expect("worker events");
        if event["kind"] == "worker_reply_error" {
            assert_eq!(event["error"], "This worker is already running.");
            duplicate_rejected = true;
        }
        let log = fs::read_to_string(worker.join("log.txt")).unwrap();
        if let Some(pid) = log.lines().find_map(|line| line.strip_prefix("CHILD: ").and_then(|s| s.parse::<u32>().ok())) {
            if duplicate_rejected { break pid; }
        }
    };
    let log = fs::read_to_string(worker.join("log.txt")).unwrap();
    assert_eq!(log.matches("REPORT:").count(), 1);
    writeln!(input, "{}", json!({"op":"worker_stop","worker":"test-worker"})).unwrap();
    loop {
        let event = rx.recv_timeout(Duration::from_secs(15)).expect("stop event");
        if event["kind"] == "worker_done" && event["status"]["status"] == "stopped" { break; }
    }
    assert!(unrelated.0.try_wait().unwrap().is_none());
    let listing = command("tasklist").args(["/FI", &format!("PID eq {child_pid}"), "/FO", "CSV", "/NH"]).output().unwrap();
    assert!(!String::from_utf8_lossy(&listing.stdout).contains(&format!("\"{child_pid}\"")));
    assert_eq!(read_json(worker.join("status.json"))["status"], "stopped");
    assert!(fs::read_to_string(worker.join("log.txt")).unwrap().contains("REPORT: first"));
}
