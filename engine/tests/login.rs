#![cfg(windows)]
//! Sign-in with fake provider CLIs. The fakes fail when the profile folder is missing, like Codex does.
use serde_json::{json, Value};
use std::{
    fs,
    io::{BufRead, BufReader, Write},
    process::{Command, Stdio},
};
#[test]
fn login_creates_profiles_reports_status_and_can_be_cancelled() {
    let folder = std::env::temp_dir().join(format!("wmux-login-test-{}", wmux_engine::util::id()));
    let bin = folder.join("bin");
    fs::create_dir_all(&bin).unwrap();
    fs::write(bin.join("codex.cmd"), "@echo off\r\nif not exist \"%CODEX_HOME%\" exit /b 9\r\nif \"%2\"==\"status\" goto status\r\necho {}>\"%CODEX_HOME%\\auth.json\"\r\nexit /b 0\r\n:status\r\nif exist \"%CODEX_HOME%\\auth.json\" exit /b 0\r\necho Not logged in 1>&2\r\nexit /b 1\r\n").unwrap();
    // `set /p` waits for input, so this sign-in stays open until it is cancelled.
    fs::write(bin.join("claude.cmd"), "@echo off\r\nif \"%2\"==\"status\" goto status\r\necho If the browser did not open, visit: https://claude.ai/oauth/test?a=1^&b=2\r\nset /p code=\r\necho https://example.invalid/secret 1>&2\r\necho Bad code %code% 1>&2\r\nexit /b 1\r\n:status\r\necho {\"loggedIn\": false}\r\nexit /b 1\r\n").unwrap();
    let mut paths = vec![bin];
    paths.extend(std::env::split_paths(&std::env::var_os("PATH").unwrap()));
    let root = folder.join(".vmux");
    let mut process = Command::new(env!("CARGO_BIN_EXE_wmux-engine"))
        .env("PATH", std::env::join_paths(paths).unwrap())
        .env("WMUX_PROVIDER_ROOT", &root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = process.stdin.take().unwrap();
    let mut lines = BufReader::new(process.stdout.take().unwrap()).lines();
    let mut next = |kind: &str| loop {
        let event: Value = serde_json::from_str(&lines.next().unwrap().unwrap()).unwrap();
        if event["kind"] == kind {
            break event;
        }
    };
    let signed_in = |event: &Value| event["providers"].as_array().unwrap().iter().map(|p| p["signed_in"].clone()).collect::<Vec<_>>();

    writeln!(input, "{}", json!({"op":"auth_status"})).unwrap();
    assert_eq!(signed_in(&next("auth")), [json!(false), json!(false)]);
    assert!(root.join(".codex").is_dir() && root.join(".claude").is_dir());

    writeln!(input, "{}", json!({"op":"login", "provider":"Codex"})).unwrap();
    let event = next("login");
    assert_eq!((&event["error"], &event["stopped"]), (&json!(""), &json!(false)));
    assert_eq!(signed_in(&next("auth")), [json!(false), json!(true)]);

    writeln!(input, "{}", json!({"op":"login", "provider":"Claude Code"})).unwrap();
    assert_eq!(next("login_link")["url"], "https://claude.ai/oauth/test?a=1&b=2");
    writeln!(input, "{}", json!({"op":"login_code", "provider":"Claude Code", "code":"  "})).unwrap();
    assert_eq!(next("login_problem")["error"], "Paste the code from the sign-in page.");
    writeln!(input, "{}", json!({"op":"login_code", "provider":"Claude Code", "code":" abc#1 "})).unwrap();
    assert_eq!(next("login")["error"], "Bad code abc#1");
    writeln!(input, "{}", json!({"op":"login_open", "provider":"Claude Code"})).unwrap();
    assert_eq!(next("login_problem")["error"], "The sign-in link is not ready.");

    writeln!(input, "{}", json!({"op":"login", "provider":"Claude Code"})).unwrap();
    next("login_link");
    writeln!(input, "{}", json!({"op":"cancel", "id":"login:Claude Code"})).unwrap();
    let event = next("login");
    assert_eq!((&event["provider"], &event["stopped"], &event["error"]), (&json!("Claude Code"), &json!(true), &json!("")));

    writeln!(input, "{}", json!({"op":"login", "provider":"Other"})).unwrap();
    assert_eq!(next("login")["error"], "Unknown provider.");
    drop(input);
    assert!(process.wait().unwrap().success());
    let _ = fs::remove_dir_all(folder);
}
