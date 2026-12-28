// Formatters for languages the page can't format itself: programs on PATH that read a file on stdin.
use crate::lsp::on_path;
use crate::workspace::inside;
use std::io::{Read, Write};
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

/// rustfmt reads the edition from its arguments when the text comes on stdin.
fn edition(file: &Path) -> String {
    let own = file.ancestors().skip(1).filter_map(|dir| std::fs::read_to_string(dir.join("Cargo.toml")).ok()).find_map(|text| {
        text.lines().find_map(|line| line.trim().strip_prefix("edition").and_then(|rest| rest.split('"').nth(1)).map(String::from))
    });
    own.filter(|e| e.len() == 4 && e.chars().all(|c| c.is_ascii_digit())).unwrap_or_else(|| "2021".into())
}

/// Formatted text, or null when no formatter for this file type is installed.
#[tauri::command]
pub async fn format_text(root: String, path: String, text: String) -> Result<Option<String>, String> {
    let file = inside(&root, &path)?;
    let name = crate::workspace::plain(&file);
    let ext = file.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    let choices: Vec<(&str, Vec<String>)> = match ext.as_str() {
        "rs" => vec![("rustfmt", vec!["--emit".into(), "stdout".into(), "--edition".into(), edition(&file)])],
        "go" => vec![("goimports", vec![]), ("gofmt", vec![])],
        "py" | "pyi" => vec![("ruff", vec!["format".into(), "--stdin-filename".into(), name.clone(), "-".into()]), ("black", vec!["-q".into(), "--stdin-filename".into(), name.clone(), "-".into()])],
        "c" | "h" | "cc" | "cpp" | "cxx" | "hpp" | "hh" | "m" | "mm" | "proto" | "java" | "cs" => vec![("clang-format", vec![format!("--assume-filename={name}")])],
        "sh" | "bash" => vec![("shfmt", vec!["-filename".into(), name.clone()])],
        "lua" => vec![("stylua", vec!["--stdin-filepath".into(), name.clone(), "-".into()])],
        "zig" => vec![("zig", vec!["fmt".into(), "--stdin".into()])],
        "dart" => vec![("dart", vec!["format".into()])],
        "toml" => vec![("taplo", vec!["fmt".into(), "-".into()])],
        "tf" => vec![("terraform", vec!["fmt".into(), "-".into()])],
        _ => vec![],
    };
    let Some((program, args)) = choices.into_iter().find_map(|(program, args)| on_path(program).map(|p| (p, args))) else { return Ok(None) };
    let mut command = Command::new(&program);
    command.args(args).current_dir(crate::workspace::plain(file.parent().unwrap_or(Path::new(&root))));
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    run(command, &program.file_stem().unwrap_or_default().to_string_lossy(), text).map(Some)
}

pub fn run(mut command: Command, name: &str, text: String) -> Result<String, String> {
    let mut child = command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e| format!("{name}: {e}"))?;
    let (mut stdin, mut stdout, mut stderr) = (child.stdin.take().unwrap(), child.stdout.take().unwrap(), child.stderr.take().unwrap());
    std::thread::spawn(move || { let _ = stdin.write_all(text.as_bytes()); });
    let out = std::thread::spawn(move || { let mut out = Vec::new(); let _ = stdout.read_to_end(&mut out); out });
    let err = std::thread::spawn(move || { let mut out = Vec::new(); let _ = stderr.read_to_end(&mut out); out });
    let limit = Instant::now() + Duration::from_secs(15);
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? { break status; }
        if Instant::now() > limit { let _ = child.kill(); return Err(format!("{name} took too long.")); }
        std::thread::sleep(Duration::from_millis(5));
    };
    let (out, err) = (out.join().unwrap_or_default(), err.join().unwrap_or_default());
    if !status.success() {
        let err = String::from_utf8_lossy(&err);
        return Err(format!("{name}: {}", err.lines().filter(|l| !l.trim().is_empty()).take(3).collect::<Vec<_>>().join(" ")));
    }
    String::from_utf8(out).map_err(|_| format!("{name} answered with something that is not text."))
}

#[test]
fn formats_rust_and_reports_mistakes() {
    if on_path("rustfmt").is_none() { return; }
    let dir = std::env::temp_dir().join(format!("vmux-format-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("Cargo.toml"), "[package]\nedition = \"2024\"\n").unwrap();
    std::fs::write(dir.join("a.rs"), "").unwrap();
    std::fs::write(dir.join("a.xyz"), "").unwrap();
    assert_eq!(edition(&dir.join("a.rs")), "2024");
    let go = |file: &str, text: &str| tauri::async_runtime::block_on(format_text(dir.display().to_string(), dir.join(file).display().to_string(), text.into()));
    assert_eq!(go("a.rs", "fn  main( ){}").unwrap().unwrap().replace("\r\n", "\n"), "fn main() {}\n");
    assert!(go("a.rs", "fn (").is_err());
    assert_eq!(go("a.xyz", "x").unwrap(), None);
    std::fs::remove_dir_all(dir).unwrap();
}
