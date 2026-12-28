use std::io::{BufRead, Write};

fn main() {
    let args: Vec<_> = std::env::args().skip(1).collect();
    if wmux_engine::cli::dispatch(&args) {
        return;
    }
    let (tx, rx) = wmux_engine::start();
    let writer = std::thread::spawn(move || {
        for v in rx {
            println!("{v}");
            let _ = std::io::stdout().flush();
        }
    });
    for line in std::io::stdin().lock().lines().map_while(Result::ok) {
        if line.trim().is_empty() {
            continue;
        }
        match serde_json::from_str(&line) {
            Ok(v) => {
                if tx.send(v).is_err() {
                    break;
                }
            }
            Err(e) => {
                let _ = tx.send(serde_json::json!({"op":"__bad_json","_error":e.to_string()}));
            }
        }
    }
    drop(tx);
    let _ = writer.join();
}
