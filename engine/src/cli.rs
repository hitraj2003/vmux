//! Subprocess entry points shared by the standalone engine and the desktop executable.
use std::io::Read;

/// Dispatch a worker or MCP invocation before starting a desktop window.
pub fn dispatch(args: &[String]) -> bool {
    match args.first().map(String::as_str) {
        Some("worker") => {
            let mut prompt = String::new();
            if let Err(e) = std::io::stdin().read_to_string(&mut prompt) {
                eprintln!("{e}");
                std::process::exit(1);
            }
            let result = crate::workers::worker(&args[1..], &prompt);
            let code = match result {
                Ok(c) => c,
                Err(e) => {
                    eprintln!("{e}");
                    1
                }
            };
            std::process::exit(code);
        }
        Some("browser-mcp" | "delegation-mcp") => {
            crate::broker::mcp_main(
                args[0] == "browser-mcp",
                args.get(1).cloned().unwrap_or_default(),
            );
            true
        }
        Some("claim-hook") => {
            crate::claims::hook_main();
            true
        }
        _ => false,
    }
}
