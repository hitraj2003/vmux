use crate::{
    broker, claims, discovery,
    events::{self, Parser},
    models, review,
    util::*,
    State, Turn,
};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    io::{BufReader, Read, Write},
    process::Stdio,
    sync::{atomic::Ordering, Arc},
};
fn send(w: &mut impl Write, v: &Value) {
    let _ = writeln!(w, "{v}");
    let _ = w.flush();
}
pub fn claude_response(state: &State, turn: &Turn, task: &str, v: &Value) -> Value {
    let r = &v["request"];
    let response = if r["subtype"] == "can_use_tool" {
        let input = r.get("input").cloned().unwrap_or(json!({}));
        let description = format!(
            "{}\n\n{}",
            s(&r["tool_name"]),
            serde_json::to_string_pretty(&input).unwrap_or_default()
        );
        let allow = state.approve(task, &description, turn);
        let decision = if allow {
            json!({"behavior":"allow","updatedInput":input})
        } else {
            json!({"behavior":"deny","message":"The user declined this request."})
        };
        json!({"request_id":v["request_id"],"subtype":"success","response":decision})
    } else {
        json!({"request_id":v["request_id"],"subtype":"error","error":"Unsupported Claude control request."})
    };
    json!({"type":"control_response","response":response})
}
pub struct CodexTurn {
    pub prompt: String,
    pub images: Vec<String>,
    pub thread: Value,
    pub items: HashMap<String, Value>,
    pub streamed: HashSet<String>,
    /// Thread token totals (input with cached inside, cached, output) before this turn and now.
    pub totals: Option<([i64; 3], [i64; 3])>,
    thought: String,
}
impl CodexTurn {
    /// Remember the thread totals from a `thread/tokenUsage/updated` notification.
    pub fn track(&mut self, p: &Value) {
        let read = |u: &Value| ["inputTokens", "cachedInputTokens", "outputTokens"].map(|k| u[k].as_i64().unwrap_or(0));
        let (total, last) = (read(&p["tokenUsage"]["total"]), read(&p["tokenUsage"]["last"]));
        let before = self.totals.map(|(b, _)| b).unwrap_or([0, 1, 2].map(|i| total[i] - last[i]));
        self.totals = Some((before, total));
    }
    /// The tokens this turn used, as a `spent` event.
    pub fn spent(&self) -> Option<Value> {
        let (b, n) = self.totals?;
        let (input, cached) = (n[0] - b[0], n[1] - b[1]);
        Some(json!({"kind":"spent","input":input - cached,"cached":cached,"output":n[2] - b[2]}))
    }
    pub fn new(folder: &str, prompt: &str, model: &str, images: Vec<String>) -> Self {
        let mut thread = json!({"cwd":folder,"sandbox":"read-only","approvalPolicy":"on-request","approvalsReviewer":"user"});
        if model != models::DEFAULT {
            thread["model"] = json!(model);
        }
        Self {
            prompt: prompt.into(),
            images,
            thread,
            items: HashMap::new(),
            streamed: HashSet::new(),
            totals: None,
            thought: String::new(),
        }
    }
    pub fn start() -> Value {
        json!({"method":"initialize","id":1,"params":{"clientInfo":{"name":"wmux","version":"0.1.0"}}})
    }
    pub fn event(
        &mut self,
        state: &State,
        turn: &Turn,
        task: &str,
        w: &mut impl Write,
        v: &Value,
    ) -> Option<String> {
        let method = s(&v["method"]);
        let request = v.get("id");
        let p = &v["params"];
        if !method.is_empty() && request.is_some() {
            let result = self.approval(state, turn, task, method, p);
            let reply = match result {
                Ok(result) => json!({"id":v["id"],"result":result}),
                Err(()) => {
                    json!({"id":v["id"],"error":{"code":-32601,"message":"Unsupported Codex request."}})
                }
            };
            send(w, &reply);
        } else if request.is_some() && v.get("error").is_some() {
            return Some(
                v["error"]["message"]
                    .as_str()
                    .unwrap_or("Codex request failed.")
                    .into(),
            );
        } else if request == Some(&json!(1)) {
            send(w, &json!({"method":"initialized"}));
            send(
                w,
                &json!({"method":"thread/start","id":2,"params":self.thread}),
            );
        } else if request == Some(&json!(2)) {
            let mut input = vec![json!({"type":"text","text":self.prompt})];
            input.extend(
                self.images
                    .iter()
                    .map(|p| json!({"type":"localImage","path":p})),
            );
            send(
                w,
                &json!({"method":"turn/start","id":3,"params":{"threadId":v["result"]["thread"]["id"],"input":input}}),
            );
        } else {
            match method {
                "item/started" => {
                    let item = &p["item"];
                    let name = |p: &Value| s(p).rsplit(['/', '\\']).next().unwrap_or("").to_string();
                    let now = match s(&item["type"]) {
                        "commandExecution" => Some(("Running a command".to_string(), cut(s(&item["command"]), 200))),
                        "fileChange" => Some((format!("Editing {}", arr(&item["changes"]).iter().map(|c| name(&c["path"])).collect::<Vec<_>>().join(", ")), String::new())),
                        "mcpToolCall" => Some((format!("Using {}", s(&item["tool"]).replace('_', " ")), String::new())),
                        "webSearch" => Some((format!("Searching the web: {}", cut(s(&item["query"]), 60)), String::new())),
                        _ => None,
                    };
                    if let Some((text, sub)) = now {
                        state.task_emit(task, json!({"kind":"now","text":cut(&text, 120),"sub":sub}));
                    }
                    for e in events::codex_item(item, false) {
                        state.task_emit(task, e);
                    }
                    if ["commandExecution", "fileChange"].contains(&s(&item["type"])) {
                        self.items.insert(s(&item["id"]).into(), item.clone());
                    }
                }
                "item/reasoning/summaryTextDelta" | "item/reasoning/textDelta" => {
                    self.thought.push_str(s(&p["delta"]));
                    let line = self.thought.trim_end().lines().last().unwrap_or("").trim().trim_matches('*').trim();
                    if !line.is_empty() {
                        state.task_emit(task, json!({"kind":"now","text":cut(line, 120),"sub":"","thinking":true}));
                    }
                }
                "item/agentMessage/delta" => {
                    self.streamed.insert(s(&p["itemId"]).into());
                    state.task_emit(task, json!({"kind":"output","text":p["delta"]}));
                }
                "item/completed" => {
                    let item = &p["item"];
                    self.items.remove(s(&item["id"]));
                    for e in events::codex_item(item, true) {
                        state.task_emit(task, e);
                    }
                    if item["type"] == "agentMessage" {
                        let text = if self.streamed.contains(s(&item["id"])) {
                            ""
                        } else {
                            s(&item["text"])
                        };
                        state.task_emit(task, json!({"kind":"output","text":format!("{text}\n")}));
                    } else if item["type"] == "fileChange" && item["status"] == "completed" {
                        state.task_emit(task,json!({"kind":"files","files":arr(&item["changes"]).iter().map(|c|c["path"].clone()).collect::<Vec<_>>()}));
                    }
                }
                "thread/tokenUsage/updated" => {
                    self.track(p);
                    if let Some((b, n)) = self.totals {
                        state.task_emit(task, json!({"kind":"now","tokens":n[2] - b[2]}));
                    }
                    let t = &p["tokenUsage"];
                    let last = &t["last"];
                    let cached = last["cachedInputTokens"].as_i64().unwrap_or(0);
                    if t["modelContextWindow"].as_u64().unwrap_or(0) > 0 {
                        state.task_emit(task,json!({"kind":"usage","cached":cached,"fresh":last["inputTokens"].as_i64().unwrap_or(0)-cached,"output":last["outputTokens"].as_i64().unwrap_or(0),"limit":t["modelContextWindow"]}));
                    }
                }
                "turn/completed" => {
                    if let Some(spent) = self.spent() {
                        state.task_emit(task, spent);
                    }
                    return Some(if p["turn"]["status"] == "completed" {
                        String::new()
                    } else {
                        p["turn"]["error"]["message"]
                            .as_str()
                            .filter(|s| !s.is_empty())
                            .map(String::from)
                            .unwrap_or_else(|| format!("Codex turn {}.", s(&p["turn"]["status"])))
                    })
                }
                _ => {}
            }
        }
        None
    }
    fn describe(title: &str, mut details: Value, p: &Value) -> String {
        details["reason"] = p["reason"].clone();
        if let Some(o) = details.as_object_mut() {
            o.retain(|_, v| !v.is_null());
        }
        format!(
            "{title}\n\n{}",
            serde_json::to_string_pretty(&details).unwrap_or_default()
        )
    }
    fn approval(
        &self,
        state: &State,
        turn: &Turn,
        task: &str,
        method: &str,
        p: &Value,
    ) -> Result<Value, ()> {
        let item = self.items.get(s(&p["itemId"])).cloned().unwrap_or_default();
        let title;
        let mut details;
        match method {
            "item/commandExecution/requestApproval" => {
                title = "Shell or network access";
                details = if !p["networkApprovalContext"].is_null() {
                    json!({"network":p["networkApprovalContext"]})
                } else {
                    let command = if !s(&p["command"]).is_empty() {
                        p["command"].clone()
                    } else {
                        item["command"].clone()
                    };
                    if s(&command).is_empty() {
                        return Ok(json!({"decision":"decline"}));
                    }
                    json!({"command":command,"cwd":p.get("cwd").filter(|v|!v.is_null()).unwrap_or(&item["cwd"])})
                };
            }
            "item/fileChange/requestApproval" => {
                title = "File changes";
                details = json!({"changes":item["changes"],"grantRoot":p["grantRoot"]});
                if arr(&item["changes"]).is_empty() && p["grantRoot"].is_null() {
                    return Ok(json!({"decision":"decline"}));
                }
            }
            "item/permissions/requestApproval" => {
                let permissions = p.get("permissions").cloned().unwrap_or(json!({}));
                let d = Self::describe(
                    "Additional permissions",
                    json!({"cwd":p["cwd"],"permissions":permissions,"scope":"current turn"}),
                    p,
                );
                let allow = state.approve(task, &d, turn);
                return Ok(
                    json!({"permissions":if allow{permissions}else{json!({})},"scope":"turn"}),
                );
            }
            _ => return Err(()),
        }
        details["additionalPermissions"] = p["additionalPermissions"].clone();
        let mut available = arr(&p["availableDecisions"]);
        if available.is_empty() {
            available = json!(["accept", "decline", "cancel"])
                .as_array()
                .cloned()
                .unwrap_or_default();
        }
        let approved = available.contains(&json!("accept"))
            && state.approve(task, &Self::describe(title, details, p), turn);
        Ok(
            json!({"decision":if approved{"accept"}else if available.contains(&json!("decline")){"decline"}else{"cancel"}}),
        )
    }
}
pub(crate) fn provider_error(provider: &str, error: &str) -> String {
    let cli = if provider == "Claude Code" { "claude" } else { "codex" };
    let message = error.to_ascii_lowercase();
    if message.contains("was not found on path") {
        return format!("{error} Install {provider}, add `{cli}` to PATH, then restart Vmux and retry.");
    }
    if message.contains("not logged in")
        || message.contains("run /login")
        || message.contains("missing bearer")
        || message.contains("401 unauthorized")
        || message.contains("401 (unauthorized)")
        // An expired sign-in: "OAuth session expired and could not be refreshed" and Codex's revoked refresh token.
        || message.contains("could not be refreshed")
    {
        let login = if provider == "Claude Code" { "claude auth login" } else { "codex login" };
        if wmux_profiles().is_some() {
            // The UI shows its sign-in button under messages that end with this sentence.
            return format!("{error}\n\nSign in to {provider} below, then try again.");
        }
        return format!("{error}\n\nRun `{login}` in a terminal, then retry in Vmux.");
    }
    error.into()
}

pub fn run(
    state: Arc<State>,
    c: Value,
    turn: Arc<Turn>,
    provider: String,
    model: String,
    mut permission: String,
) {
    let task = s(&c["id"]);
    let folder = s(&c["folder"]);
    let mut prompt = s(&c["prompt"]).to_string();
    let mut resume = String::new();
    if c["handoff"].is_object() {
        let h = &c["handoff"];
        prompt = handoff(
            s(&h["task"]),
            s(&h["source"]),
            s(&h["history"]),
            &git_status(folder),
        );
    } else if c["resume"].is_object() {
        let r = &c["resume"];
        if let Err(error) = discovery::import_session(s(&r["provider"]), s(&r["id"]), folder) {
            state.done(task, &error, &turn, None);
            return;
        }
        if r["provider"] == provider {
            resume = s(&r["id"]).into();
        } else {
            prompt = handoff(
                &prompt,
                s(&r["provider"]),
                &discovery::transcript(s(&r["provider"]), s(&r["id"]), folder),
                &git_status(folder),
            );
        }
    }
    let spare = c["spare"] == true;
    let baseline = if c["permission"] != "Read only" && !spare {
        Some(review::begin(folder))
    } else {
        None
    };
    let sandbox = c["sandbox"] == true;
    // Claude chats keep their process alive between turns (see Live). A follow-up reuses it when
    // nothing that shaped the command changed and the UI asks to continue the same session.
    let live_key = json!([
        model, permission, c["effort"], sandbox, folder, c["dirs"], c["browser"], c["delegation"],
        events::attached_in(&prompt, folder).iter().filter_map(|p| std::path::Path::new(p).parent()).map(|p| p.to_string_lossy().to_string()).collect::<Vec<_>>()
    ])
    .to_string();
    let live_ok = provider == "Claude Code" && !c["handoff"].is_object();
    let rules = added_rules(&provider, &c["dirs"]);
    if provider == "Claude Code" && !spare {
        drop(state.take_codex_chat(task));
    }
    if live_ok && !spare && resume.is_empty() {
        if let Some(old) = state.take_live(task) {
            old.kill();
        }
        if let Some(mut live) = state.take_spare(&live_key) {
            live.adopt(task);
            let failure = live.turn(&state, &turn, task, &format!("{prompt}{rules}"));
            if failure.is_empty() && !turn.cancelled.load(Ordering::SeqCst) {
                state.put_live(task, live);
            } else {
                live.kill();
            }
            state.done(task, &provider_error(&provider, &failure), &turn, baseline);
            prepare_spare(&state, &c, &provider, &model, &permission);
            return;
        }
    }
    if let Some(mut live) = state.take_live(task).filter(|_| !spare) {
        if live_ok && live.key == live_key && !resume.is_empty() && live.session == resume {
            let failure = live.turn(&state, &turn, task, &prompt);
            if failure.is_empty() && !turn.cancelled.load(Ordering::SeqCst) {
                state.put_live(task, live);
            } else {
                live.kill();
            }
            state.done(task, &provider_error(&provider, &failure), &turn, baseline);
            return;
        }
        live.kill();
    }
    let slot = broker::slot(task, turn.clone());
    let mut extra = vec![];
    let mut brokers = vec![];
    if provider == "Codex" {
        extra.extend(strings(&["-c", "model_reasoning_summary=\"auto\""]));
    }
    let effort = s(&c["effort"]);
    if models::efforts(s(&c["model"])).iter().any(|s| s == effort) {
        extra.extend(if provider == "Claude Code" {
            strings(&["--effort", effort])
        } else {
            strings(&["-c", &format!("model_reasoning_effort=\"{effort}\"")])
        });
    }
    for browser in [true, false] {
        let enabled = if browser {
            c["browser"] == true && c["permission"] != "Read only"
        } else {
            c["delegation"] == true
        };
        if enabled {
            match broker::start(state.clone(), slot.clone(), browser) {
                Ok(b) => {
                    let allow =
                        sandbox || !["Auto", "Approve for me"].contains(&permission.as_str());
                    let args = broker::provider_args(&provider, &b.config, browser, allow);
                    extra.splice(0..0, args);
                    brokers.push(b);
                    if !browser {
                        let instruction="Vmux: When delegation is requested or authorized, use the wmux_delegation delegate_task tool so the user can see and chat with the agent. Wait for its result and incorporate its findings.";
                        if provider == "Claude Code" {
                            extra.extend(strings(&["--append-system-prompt", instruction]));
                        } else {
                            prompt = format!("{prompt}\n\n{instruction}");
                        }
                    }
                }
                Err(e) => {
                    if spare {
                        return;
                    }
                    state.done(
                        task,
                        &format!(
                            "Could not start Vmux {}: {e}",
                            if browser {
                                "browser tools"
                            } else {
                                "delegation"
                            }
                        ),
                        &turn,
                        baseline,
                    );
                    return;
                }
            }
        }
    }
    if sandbox
        && provider == "Codex"
        && ["Full access", "Approve for me"].contains(&permission.as_str())
    {
        permission = "Workspace write".into();
    }
    if provider == "Claude Code" {
        // One --settings only: a second one would replace the first.
        let mut settings = json!({"hooks":claims::hook()});
        if sandbox {
            settings["sandbox"] = json!({"enabled":true,"failIfUnavailable":true,"allowUnsandboxedCommands":false});
        }
        if !arr(&c["dirs"]).is_empty() {
            settings["env"] = json!({"CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD":"1"});
        }
        extra.extend(strings(&["--settings", &settings.to_string()]));
    }
    let files = events::attached_in(&prompt, folder);
    let images: Vec<_> = files
        .iter()
        .filter(|p| {
            let ext = std::path::Path::new(p)
                .extension()
                .unwrap_or_default()
                .to_string_lossy()
                .to_lowercase();
            ["png", "jpg", "jpeg", "gif", "webp"].contains(&ext.as_str())
        })
        .cloned()
        .collect();
    if provider == "Codex" && permission != "On request" && !images.is_empty() {
        let mut args = vec![];
        for p in &images {
            args.extend(strings(&["--image", p]));
        }
        args.extend(strings(&["--color", "never"]));
        extra.splice(0..0, args);
    }
    let mut dirs = arr(&c["dirs"])
        .iter()
        .map(|v| s(v).to_string())
        .collect::<Vec<_>>();
    if provider == "Claude Code" {
        dirs.extend(
            files
                .iter()
                .filter_map(|p| std::path::Path::new(p).parent())
                .map(|p| p.to_string_lossy().to_string()),
        );
    }
    for d in dirs {
        extra.extend(strings(&["--add-dir", &d]));
    }
    if !resume.is_empty() && provider == "Claude Code" {
        extra.extend(strings(&["--resume", &resume]));
    }
    let mut args = models::provider_command(&provider, &permission, &model);
    if args.last().is_some_and(|a| a == "-") {
        args.pop();
        args.extend(extra.clone());
        if !resume.is_empty() {
            args.extend(strings(&["resume", &resume]));
        }
        args.push("-".into());
    } else {
        args.extend(extra.clone());
    }
    if live_ok {
        if !args.iter().any(|a| a == "--input-format") {
            args.extend(strings(&["--input-format", "stream-json"]));
        }
        let fresh = resume.is_empty();
        if !spare {
            state.task_emit(task, json!({"kind":"now","text":"Starting Claude Code","sub":""}));
        }
        let failure = match Live::spawn(&args, folder, if spare { "" } else { task }, live_key, slot, brokers, claims::server(&state)) {
            Ok(live) if spare => {
                state.put_spare(live);
                return;
            }
            Ok(mut live) => {
                let failure = live.turn(&state, &turn, task, &format!("{prompt}{rules}"));
                if failure.is_empty() && !turn.cancelled.load(Ordering::SeqCst) {
                    state.put_live(task, live);
                } else {
                    live.kill();
                }
                failure
            }
            Err(e) if spare => {
                let _ = e;
                return;
            }
            Err(e) => e,
        };
        state.done(task, &provider_error(&provider, &failure), &turn, baseline);
        if fresh {
            prepare_spare(&state, &c, &provider, &model, &permission);
        }
        return;
    }
    if spare {
        return;
    }
    if provider == "Codex" {
        // MCP servers for the thread, from the same -c overrides `codex exec` takes.
        let mut config = json!({"project_doc_fallback_filenames":["CLAUDE.md"]});
        for pair in extra.windows(2).filter(|w| w[0] == "-c") {
            if let Some((k, v)) = pair[1].split_once('=') {
                if !k.starts_with("mcp_servers.") {
                    continue;
                }
                let value = serde_json::from_str::<Value>(v).unwrap_or_else(|_| json!(v.trim_matches('"')));
                let mut at = &mut config;
                let parts: Vec<&str> = k.split('.').collect();
                for part in &parts[..parts.len() - 1] {
                    at = at.as_object_mut().map(|o| o.entry(part.to_string()).or_insert(json!({}))).expect("object");
                }
                at[parts[parts.len() - 1]] = value;
            }
        }
        let effort = if models::efforts(s(&c["model"])).iter().any(|e| e == s(&c["effort"])) { s(&c["effort"]) } else { "" };
        let key = json!([folder, c["browser"], c["delegation"], sandbox, rules]).to_string();
        if let Some(old) = state.take_live(task) {
            old.kill();
        }
        let failure = crate::codex::turn(
            &state,
            &turn,
            crate::codex::TurnInput {
                task,
                folder,
                prompt: &prompt,
                rules: &rules,
                model: &model,
                effort,
                permission: &permission,
                images,
                resume: &resume,
                key,
                config,
                brokers,
                slot,
            },
        );
        state.done(task, &provider_error(&provider, &failure), &turn, baseline);
        state.limits();
        return;
    }
    let failure = stream(
        &state,
        &turn,
        task,
        folder,
        &prompt,
        &provider,
        &permission,
        &model,
        &args,
        images,
    );
    drop(brokers);
    drop(slot);
    state.done(task, &provider_error(&provider, &failure), &turn, baseline);
    if provider == "Codex" {
        state.limits();
    }
}
#[allow(clippy::too_many_arguments)]
pub fn stream(
    state: &Arc<State>,
    turn: &Turn,
    task: &str,
    folder: &str,
    prompt: &str,
    provider: &str,
    permission: &str,
    model: &str,
    args: &[String],
    images: Vec<String>,
) -> String {
    let Some(exe) = which(&args[0]) else {
        return format!("{} was not found on PATH.", args[0]);
    };
    let mut command = command(exe);
    provider_env(&mut command);
    command
        .args(&args[1..])
        .current_dir(folder)
        .env("WMUX_TASK_ID", task)
        .env("WMUX_WORKERS_DIR", crate::workers::root())
        .env("WMUX_WORKER_EXE", broker::binary())
        .env("WMUX_ENGINE_BIN", broker::binary())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some((address, token)) = claims::server(state).filter(|_| provider == "Claude Code") {
        command.env("WMUX_CLAIMS", address).env("WMUX_CLAIMS_TOKEN", token);
    }
    let mut process = match command.spawn() {
        Ok(p) => p,
        Err(e) => return e.to_string(),
    };
    turn.pid.store(process.id(), Ordering::SeqCst);
    if turn.cancelled.load(Ordering::SeqCst) {
        kill(process.id());
    }
    let err = process.stderr.take();
    let errors = std::thread::spawn(move || {
        let mut text = String::new();
        if let Some(mut e) = err {
            let _ = e.read_to_string(&mut text);
        }
        text
    });
    let Some(input_stream) = process.stdin.take() else {
        return "Provider stdin unavailable.".into();
    };
    let mut input: Box<dyn Write + Send> = Box::new(input_stream);
    let codex = provider == "Codex" && permission == "On request";
    let claude = provider == "Claude Code" && permission == "Manual";
    let mut codex_turn = CodexTurn::new(folder, prompt, model, images);
    let writer = if codex {
        send(&mut input, &CodexTurn::start());
        None
    } else if claude {
        send(
            &mut input,
            &json!({"type":"user","message":{"role":"user","content":[{"type":"text","text":prompt}]},"session_id":"","parent_tool_use_id":null}),
        );
        None
    } else {
        let mut w = std::mem::replace(&mut input, Box::new(std::io::sink()));
        let prompt = prompt.to_owned();
        let t = std::thread::spawn(move || {
            let _ = w.write_all(prompt.as_bytes());
        });
        Some(t)
    };
    let mut parser = Parser::default();
    if let Some(output) = process.stdout.take() {
        for line in LossyLines(BufReader::new(output)) {
            let v = match serde_json::from_str::<Value>(&line) {
                Ok(v) => v,
                Err(_) => {
                    state.task_emit(task, json!({"kind":"output","text":line}));
                    continue;
                }
            };
            if codex {
                if let Some(f) = codex_turn.event(state, turn, task, &mut input, &v) {
                    parser.failure = f;
                    parser.result = true;
                    break;
                }
                continue;
            }
            if claude && v["type"] == "control_request" {
                send(&mut input, &claude_response(state, turn, task, &v));
            } else {
                for event in parser.event(&v) {
                    state.task_emit(task, event);
                }
            }
            if claude && parser.result {
                break;
            }
        }
    }
    drop(input);
    if let Some(t) = writer {
        let _ = t.join();
    }
    if codex || claude {
        let start = std::time::Instant::now();
        while process.try_wait().ok().flatten().is_none() {
            if start.elapsed() > std::time::Duration::from_secs(5) {
                kill(process.id());
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    }
    let code = process.wait().ok().and_then(|s| s.code()).unwrap_or(-1);
    turn.pid.store(0, Ordering::SeqCst);
    let errors = errors.join().unwrap_or_default();
    if parser.failure.is_empty()
        && if codex || claude {
            !parser.result
        } else {
            code != 0
        }
    {
        parser.failure = if errors.trim().is_empty() {
            format!("Provider exited before completing the turn (code {code}).")
        } else {
            errors.trim().into()
        };
    }
    parser.failure
}

/// A Claude Code process kept alive for one chat. Every prompt of the chat goes to the same
/// process and session until the chat is closed or cleared, or something that shaped the command
/// (model, permission, folder, tools) changes; then the next turn starts a new process with --resume.
pub struct Live {
    pub key: String,
    pub session: String,
    child: std::process::Child,
    input: std::process::ChildStdin,
    lines: LossyLines<BufReader<std::process::ChildStdout>>,
    errors: Arc<std::sync::Mutex<String>>,
    slot: broker::Slot,
    _brokers: Vec<broker::Broker>,
    task_file: std::path::PathBuf,
}
impl Drop for Live {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.task_file);
    }
}
impl Live {
    /// Give a spare process to a chat: agents it starts from now on link back to this chat.
    fn adopt(&mut self, task: &str) {
        let _ = std::fs::write(&self.task_file, task);
    }
    fn spawn(
        args: &[String],
        folder: &str,
        task: &str,
        key: String,
        slot: broker::Slot,
        brokers: Vec<broker::Broker>,
        claims: Option<(String, String)>,
    ) -> Result<Live, String> {
        let exe = which(&args[0]).ok_or_else(|| format!("{} was not found on PATH.", args[0]))?;
        let mut command = command(exe);
        provider_env(&mut command);
        command
            .args(&args[1..])
            .current_dir(folder)
            .env("WMUX_TASK_ID", task)
            .env("WMUX_WORKERS_DIR", crate::workers::root())
            .env("WMUX_WORKER_EXE", broker::binary())
            .env("WMUX_ENGINE_BIN", broker::binary())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let task_file = std::env::temp_dir().join(format!("wmux-task-{}.txt", uuid::Uuid::new_v4()));
        let _ = std::fs::write(&task_file, task);
        command.env("WMUX_TASK_FILE", &task_file);
        if let Some((address, token)) = claims {
            command.env("WMUX_CLAIMS", address).env("WMUX_CLAIMS_TOKEN", token);
        }
        let mut child = command.spawn().map_err(|e| e.to_string())?;
        job_assign(&child);
        let errors = Arc::new(std::sync::Mutex::new(String::new()));
        if let Some(mut err) = child.stderr.take() {
            let errors = errors.clone();
            std::thread::spawn(move || {
                let mut buf = [0u8; 4096];
                while let Ok(n) = err.read(&mut buf) {
                    if n == 0 {
                        break;
                    }
                    if let Ok(mut e) = errors.lock() {
                        e.push_str(&String::from_utf8_lossy(&buf[..n]));
                        let cut = e.len().saturating_sub(8000);
                        if cut > 0 {
                            let at = e.ceil_char_boundary(cut);
                            e.drain(..at);
                        }
                    }
                }
            });
        }
        let input = child.stdin.take().ok_or("Provider stdin unavailable.")?;
        let output = child.stdout.take().ok_or("Provider stdout unavailable.")?;
        Ok(Live {
            key,
            session: String::new(),
            child,
            input,
            lines: LossyLines(BufReader::new(output)),
            errors,
            slot,
            _brokers: brokers,
            task_file,
        })
    }
    /// Send one prompt and stream events until Claude reports the turn's result.
    fn turn(&mut self, state: &State, turn: &Arc<Turn>, task: &str, prompt: &str) -> String {
        if let Ok(mut s) = self.slot.lock() {
            *s = (task.into(), turn.clone());
        }
        turn.pid.store(self.child.id(), Ordering::SeqCst);
        if turn.cancelled.load(Ordering::SeqCst) {
            return String::new();
        }
        send(
            &mut self.input,
            &json!({"type":"user","message":{"role":"user","content":[{"type":"text","text":prompt}]},"session_id":"","parent_tool_use_id":null}),
        );
        let mut parser = Parser::default();
        for line in self.lines.by_ref() {
            let v = match serde_json::from_str::<Value>(&line) {
                Ok(v) => v,
                Err(_) => {
                    state.task_emit(task, json!({"kind":"output","text":line}));
                    continue;
                }
            };
            if v["type"] == "system" && !s(&v["session_id"]).is_empty() {
                self.session = s(&v["session_id"]).into();
            }
            if v["type"] == "control_request" {
                send(&mut self.input, &claude_response(state, turn, task, &v));
                continue;
            }
            for event in parser.event(&v) {
                state.task_emit(task, event);
            }
            if parser.result {
                break;
            }
        }
        turn.pid.store(0, Ordering::SeqCst);
        if parser.failure.is_empty() && !parser.result {
            let errors = self.errors.lock().map(|e| e.trim().to_string()).unwrap_or_default();
            parser.failure = if errors.is_empty() {
                "Provider exited before completing the turn.".into()
            } else {
                tail(&errors, 2000)
            };
        }
        parser.failure
    }
    pub fn kill(mut self) {
        kill(self.child.id());
        let _ = self.child.wait();
    }
}

/// Start one empty Claude process with this chat's settings, so the next new chat skips the
/// CLI's start-up time. It has no history and belongs to no chat until a new chat takes it.
/// Rules of added folders the agent does not read itself; they go with the first message of its process.
/// Codex reads rule files only for the folder it runs in. Claude Code reads CLAUDE.md of added folders
/// (see the "env" setting in `run`), but not AGENTS.md.
pub(crate) fn added_rules(provider: &str, dirs: &Value) -> String {
    arr(dirs)
        .iter()
        .filter(|d| provider == "Codex" || !std::path::Path::new(s(d)).join("CLAUDE.md").is_file())
        .filter_map(|d| {
            let text = ["AGENTS.md", "CLAUDE.md"].iter().find_map(|name| {
                std::fs::read_to_string(std::path::Path::new(s(d)).join(name)).ok().filter(|t| !t.trim().is_empty())
            })?;
            Some(format!("\n\nRules for files in {}:\n{}", s(d), cut(text.trim(), 32_000)))
        })
        .collect()
}
fn prepare_spare(state: &Arc<State>, c: &Value, provider: &str, model: &str, permission: &str) {
    let mut c = c.clone();
    if let Some(o) = c.as_object_mut() {
        o.remove("resume");
        o.remove("handoff");
        o.insert("prompt".into(), json!(""));
        o.insert("spare".into(), json!(true));
        o.insert("id".into(), json!(""));
    }
    let (state, provider, model, permission) = (state.clone(), provider.to_string(), model.to_string(), permission.to_string());
    std::thread::spawn(move || run(state, c, Arc::new(Turn::default()), provider, model, permission));
}
