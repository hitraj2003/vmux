use crate::{models, util::*, State, Turn};
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
pub fn binary() -> std::path::PathBuf {
    if let Some(p) = std::env::var_os("WMUX_ENGINE_BIN").filter(|path| !path.is_empty()) {
        return p.into();
    }
    let exe = std::env::current_exe().unwrap_or_default();
    if exe.file_stem().is_some_and(|s| s == "wmux-engine") {
        return exe;
    }
    let name = if cfg!(windows) {
        "wmux-engine.exe"
    } else {
        "wmux-engine"
    };
    if let Some(parent) = exe.parent() {
        let p = parent.join(name);
        if p.is_file() {
            return p;
        }
    }
    // Debug builds only: env! would put the builder's folder in a released executable.
    #[cfg(debug_assertions)]
    return std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("target/release")
        .join(name);
    #[cfg(not(debug_assertions))]
    exe.with_file_name(name)
}
pub fn failure(t: &str) -> Value {
    json!({"content":[{"type":"text","text":t}],"isError":true})
}
pub struct Broker {
    pub config: Value,
    stopped: Arc<AtomicBool>,
}
impl Drop for Broker {
    fn drop(&mut self) {
        self.stopped.store(true, Ordering::SeqCst);
    }
}
pub fn read_request(stream: &TcpStream, max: usize) -> Result<(String, String, Value), String> {
    let mut reader = BufReader::new(stream);
    let mut first = String::new();
    reader.read_line(&mut first).map_err(|e| e.to_string())?;
    let mut length = 0;
    let mut auth = String::new();
    loop {
        let mut l = String::new();
        reader.read_line(&mut l).map_err(|e| e.to_string())?;
        if l == "\r\n" || l.is_empty() {
            break;
        }
        if let Some((k, v)) = l.split_once(':') {
            if k.eq_ignore_ascii_case("content-length") {
                length = v.trim().parse().map_err(|_| "Invalid length")?;
            }
            if k.eq_ignore_ascii_case("authorization") {
                auth = v.trim().into();
            }
        }
    }
    if length == 0 || length > max {
        return Err("Invalid body".into());
    }
    let mut b = vec![0; length];
    reader.read_exact(&mut b).map_err(|e| e.to_string())?;
    let value = serde_json::from_slice(&b).map_err(|e| e.to_string())?;
    Ok((first, auth, value))
}
pub fn respond(mut s: TcpStream, status: &str, body: &str) {
    let _=write!(s,"HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len());
}
/// The task and turn a broker serves. A live Claude session keeps its brokers across turns and
/// points this slot at each new turn, so approvals and delegation reach the current turn.
pub type Slot = Arc<Mutex<(String, Arc<Turn>)>>;
pub fn slot(task: &str, turn: Arc<Turn>) -> Slot {
    Arc::new(Mutex::new((task.into(), turn)))
}
pub fn start(state: Arc<State>, slot: Slot, browser: bool) -> Result<Broker, String> {
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let address = listener.local_addr().map_err(|e| e.to_string())?;
    let token = format!("{}{}", id(), id());
    let token_name = if browser {
        "WMUX_BROWSER_TOKEN"
    } else {
        "WMUX_DELEGATION_TOKEN"
    };
    let endpoint = format!("http://{address}/{}", if browser { "" } else { "delegate" });
    let config = json!({"command":binary().to_string_lossy(),"args":[if browser{"browser-mcp"}else{"delegation-mcp"},endpoint],"env":{token_name:token}});
    let stopped = Arc::new(AtomicBool::new(false));
    let stop = stopped.clone();
    let one = Arc::new(Mutex::new(()));
    std::thread::spawn(move || {
        while !stop.load(Ordering::SeqCst) {
            match listener.accept() {
                Ok((stream, _)) => {
                    let state = state.clone();
                    let Ok((task, turn)) = slot.lock().map(|s| s.clone()) else {
                        break;
                    };
                    let token = token.clone();
                    let stop = stop.clone();
                    let one = one.clone();
                    std::thread::spawn(move || {
                        let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
                        let request =
                            read_request(&stream, if browser { 256 * 1024 } else { 128 * 1024 });
                        let Ok((line, auth, v)) = request else {
                            respond(stream, "400 Bad Request", "{}");
                            return;
                        };
                        if auth != format!("Bearer {token}")
                            || !line.starts_with("POST ")
                            || !browser && !line.starts_with("POST /delegate ")
                        {
                            respond(stream, "403 Forbidden", "{}");
                            return;
                        }
                        let reply = if browser {
                            let name = s(&v["name"]);
                            let tools = arr(&models::catalog()["browser"]);
                            if !tools.iter().any(|t| t["name"] == name)
                                || !v
                                    .get("arguments")
                                    .is_none_or(|a| a.is_null() || a.is_object())
                            {
                                respond(stream, "400 Bad Request", "{}");
                                return;
                            }
                            let Ok(_guard) = one.lock() else { return };
                            let args = if v["arguments"].is_object() {
                                v["arguments"].clone()
                            } else {
                                json!({})
                            };
                            let mut result = state.request(
                                &task,
                                "b",
                                json!({"kind":"browser","tool":name,"args":args,"approved":false}),
                                &turn,
                                &stop,
                            );
                            if let Some(ask) = result["ask"].as_str() {
                                if !state.approve(&task, ask, &turn) {
                                    result=failure("The user declined browser control. Do not try again in this turn.");
                                } else {
                                    result=state.request(&task,"b",json!({"kind":"browser","tool":name,"args":args,"approved":true}),&turn,&stop);
                                }
                            }
                            result
                        } else {
                            if !v["assignment"]
                                .as_str()
                                .is_some_and(|s| !s.trim().is_empty())
                                || v.get("model").is_some_and(|v| !v.is_string())
                            {
                                respond(stream, "400 Bad Request", "{}");
                                return;
                            }
                            let result=state.request(&task,"d",json!({"kind":"delegate","assignment":v["assignment"],"model":v.get("model").cloned().unwrap_or(json!(""))}),&turn,&stop);
                            json!({"content":[{"type":"text","text":result.get("result").cloned().unwrap_or(json!("The parent turn has ended."))}],"isError":result.get("failed").cloned().unwrap_or(json!(true))})
                        };
                        respond(stream, "200 OK", &reply.to_string());
                    });
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(30))
                }
                Err(_) => break,
            }
        }
    });
    Ok(Broker { config, stopped })
}
pub fn provider_args(provider: &str, config: &Value, browser: bool, allow: bool) -> Vec<String> {
    let server = if browser {
        "wmux_browser"
    } else {
        "wmux_delegation"
    };
    if provider == "Claude Code" {
        let mut a = strings(&[
            "--mcp-config",
            &json!({"mcpServers":{server:config}}).to_string(),
        ]);
        if browser && allow {
            a.push(format!("--allowedTools=mcp__{server}"));
        }
        return a;
    }
    let mut settings = config.clone();
    if let Some(o) = settings.as_object_mut() {
        o.remove("env");
    }
    settings["tool_timeout_sec"] = json!(3600);
    if !browser {
        settings["supports_parallel_tool_calls"] = json!(true);
    }
    let mut a = vec![];
    if let Some(o) = settings.as_object() {
        for (k, v) in o {
            a.extend(strings(&["-c", &format!("mcp_servers.{server}.{k}={v}")]));
        }
    }
    if let Some(env) = config["env"].as_object() {
        for (k, v) in env {
            a.extend(strings(&[
                "-c",
                &format!("mcp_servers.{server}.env.{k}={v}"),
            ]));
        }
    }
    let names = if browser && allow {
        let mut n = arr(&models::catalog()["browser"])
            .iter()
            .map(|v| s(&v["name"]).to_owned())
            .collect::<Vec<_>>();
        n.sort();
        n
    } else if !browser {
        vec!["delegate_task".into()]
    } else {
        vec![]
    };
    for n in names {
        a.extend(strings(&[
            "-c",
            &format!("mcp_servers.{server}.tools.{n}.approval_mode=\"approve\""),
        ]));
    }
    a
}
pub fn mcp_answer(
    method: &str,
    params: &Value,
    endpoint: &str,
    token: &str,
    browser: bool,
) -> Result<Value, String> {
    match method {
        "initialize" => {
            return Ok(
                json!({"protocolVersion":params.get("protocolVersion").cloned().unwrap_or(json!("2024-11-05")),"capabilities":{"tools":{}},"serverInfo":{"name":if browser{"wmux-browser"}else{"wmux-delegation"},"version":"1.0.0"}}),
            )
        }
        "tools/list" => {
            return Ok(
                json!({"tools":if browser{models::catalog()["browser"].clone()}else{json!([models::catalog()["delegate"].clone()])}}),
            )
        }
        "ping" => return Ok(json!({})),
        _ => {}
    }
    let valid = if browser {
        arr(&models::catalog()["browser"])
            .iter()
            .any(|t| t["name"] == params["name"])
    } else {
        params["name"] == "delegate_task"
    };
    if method != "tools/call" || !valid {
        return Err(if browser {
            "Unknown browser tool or method."
        } else {
            "Unknown delegation tool or method."
        }
        .into());
    }
    let args = params.get("arguments").cloned().unwrap_or(json!({}));
    let body = if browser {
        json!({"name":params["name"],"arguments":args})
    } else {
        args
    };
    let result = (|| {
        let target = endpoint.strip_prefix("http://").ok_or("Invalid endpoint")?;
        let (host, path) = target.split_once('/').unwrap_or((target, ""));
        post(host, path, token, &body, Duration::from_secs(3600))
    })();
    Ok(result.unwrap_or_else(|e: String| failure(&e)))
}
/// Asks a local listener of the engine.
pub fn post(host: &str, path: &str, token: &str, body: &Value, time: Duration) -> Result<Value, String> {
    let body = body.to_string();
    let mut stream = TcpStream::connect(host).map_err(|e| e.to_string())?;
    stream.set_read_timeout(Some(time)).map_err(|e| e.to_string())?;
    write!(stream,"POST /{path} HTTP/1.1\r\nHost: {host}\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).map_err(|e|e.to_string())?;
    let mut response = String::new();
    stream.read_to_string(&mut response).map_err(|e| e.to_string())?;
    let (header, body) = response.split_once("\r\n\r\n").ok_or("Invalid response")?;
    if !header.starts_with("HTTP/1.1 200") {
        return Err(header.lines().next().unwrap_or("HTTP error").into());
    }
    serde_json::from_str(body).map_err(|e| e.to_string())
}
pub fn mcp_main(browser: bool, endpoint: String) {
    let token = std::env::var(if browser {
        "WMUX_BROWSER_TOKEN"
    } else {
        "WMUX_DELEGATION_TOKEN"
    })
    .unwrap_or_default();
    let output = Arc::new(Mutex::new(()));
    let mut threads = vec![];
    for line in std::io::stdin().lock().lines().map_while(Result::ok) {
        let Ok(v) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if v.get("id").is_none() {
            continue;
        }
        let endpoint = endpoint.clone();
        let token = token.clone();
        let output = output.clone();
        threads.push(std::thread::spawn(move || {
            let reply = match mcp_answer(s(&v["method"]), &v["params"], &endpoint, &token, browser)
            {
                Ok(result) => json!({"jsonrpc":"2.0","id":v["id"],"result":result}),
                Err(e) => json!({"jsonrpc":"2.0","id":v["id"],"error":{"code":-32601,"message":e}}),
            };
            if let Ok(_g) = output.lock() {
                println!("{reply}");
                let _ = std::io::stdout().flush();
            }
        }));
    }
    for t in threads {
        let _ = t.join();
    }
}
