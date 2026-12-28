//! The browser agents use: one Chrome headless shell with a tab per page, driven over private pipes.
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{self, BufRead, BufReader, PipeWriter, Write},
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::Path,
    sync::{mpsc, Mutex},
    time::{Duration, Instant},
};
use windows::{
    core::{PCWSTR, PWSTR},
    Win32::{
        Foundation::{SetHandleInformation, HANDLE, HANDLE_FLAG_INHERIT, WAIT_TIMEOUT},
        System::Threading::{
            CreateProcessW, DeleteProcThreadAttributeList, InitializeProcThreadAttributeList,
            UpdateProcThreadAttribute, WaitForSingleObject, EXTENDED_STARTUPINFO_PRESENT,
            LPPROC_THREAD_ATTRIBUTE_LIST, PROCESS_INFORMATION, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
            STARTUPINFOEXW,
        },
    },
};

static BROWSER: Mutex<Option<Browser>> = Mutex::new(None);

struct Browser {
    input: PipeWriter,
    output: mpsc::Receiver<Value>,
    tabs: HashMap<String, (String, String)>,
    next_id: u64,
    process: OwnedHandle,
}

/// Only these two child pipe ends are inherited. Chromium reads NUL-delimited
/// DevTools messages from one and writes responses to the other.
fn launch(exe: &Path, profile: &Path, handles: [HANDLE; 2]) -> windows::core::Result<OwnedHandle> {
    let application: Vec<_> = exe.as_os_str().encode_wide().chain([0]).collect();
    let mut arguments: Vec<_> = format!(
        "\"{}\" --user-data-dir=\"{}\" --headless=new --force-device-scale-factor=1 --window-size=1280,800 --no-first-run --no-default-browser-check --remote-debugging-pipe --remote-debugging-io-pipes={},{} about:blank",
        exe.display(), profile.display(), handles[0].0 as usize, handles[1].0 as usize
    ).encode_utf16().chain([0]).collect();
    let mut bytes = 0;
    unsafe {
        let _ = InitializeProcThreadAttributeList(None, 1, None, &mut bytes);
        let mut buffer = vec![0usize; bytes.div_ceil(size_of::<usize>())];
        let attributes = LPPROC_THREAD_ATTRIBUTE_LIST(buffer.as_mut_ptr().cast());
        InitializeProcThreadAttributeList(Some(attributes), 1, None, &mut bytes)?;
        let result = (|| {
            for handle in handles {
                SetHandleInformation(handle, HANDLE_FLAG_INHERIT.0, HANDLE_FLAG_INHERIT)?;
            }
            UpdateProcThreadAttribute(
                attributes,
                0,
                PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
                Some(handles.as_ptr().cast()),
                size_of_val(&handles),
                None,
                None,
            )?;
            let mut startup = STARTUPINFOEXW::default();
            startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
            startup.lpAttributeList = attributes;
            let mut process = PROCESS_INFORMATION::default();
            CreateProcessW(
                PCWSTR(application.as_ptr()),
                Some(PWSTR(arguments.as_mut_ptr())),
                None,
                None,
                true,
                EXTENDED_STARTUPINFO_PRESENT,
                None,
                PCWSTR::null(),
                &startup.StartupInfo,
                &mut process,
            )?;
            drop(OwnedHandle::from_raw_handle(process.hThread.0));
            Ok(OwnedHandle::from_raw_handle(process.hProcess.0))
        })();
        DeleteProcThreadAttributeList(attributes);
        result
    }
}

impl Browser {
    fn start(exe: &Path, profile: &Path) -> Result<Self, String> {
        std::fs::create_dir_all(profile).map_err(|e| e.to_string())?;
        let (child_input, input) = io::pipe().map_err(|e| e.to_string())?;
        let (output, child_output) = io::pipe().map_err(|e| e.to_string())?;
        let process = launch(
            exe,
            profile,
            [
                HANDLE(child_input.as_raw_handle()),
                HANDLE(child_output.as_raw_handle()),
            ],
        )
        .map_err(|e| format!("Could not start the agent browser: {e}"))?;
        drop((child_input, child_output));
        let (send, receive) = mpsc::channel();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(output);
            let mut message = Vec::new();
            while reader
                .read_until(0, &mut message)
                .is_ok_and(|bytes| bytes != 0)
            {
                if let Ok(value) = serde_json::from_slice::<Value>(&message[..message.len() - 1]) {
                    if value.get("id").is_some() && send.send(value).is_err() {
                        break;
                    }
                }
                message.clear();
            }
        });
        let mut browser = Self {
            input,
            output: receive,
            tabs: HashMap::new(),
            next_id: 0,
            process,
        };
        browser.call(
            None,
            "Browser.setDownloadBehavior",
            json!({"behavior":"deny"}),
        )?;
        Ok(browser)
    }
    fn running(&self) -> bool {
        unsafe { WaitForSingleObject(HANDLE(self.process.as_raw_handle()), 0) == WAIT_TIMEOUT }
    }
    fn call(
        &mut self,
        session: Option<&str>,
        method: &str,
        params: Value,
    ) -> Result<Value, String> {
        self.next_id += 1;
        let mut request = json!({"id":self.next_id, "method":method, "params":params});
        if let Some(session) = session {
            request["sessionId"] = json!(session);
        }
        let mut bytes = request.to_string().into_bytes();
        bytes.push(0);
        self.input
            .write_all(&bytes)
            .map_err(|_| "The agent browser closed.".to_string())?;
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let response = self
                .output
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .map_err(|_| "The agent browser did not respond. Close the tab and retry.".to_string())?;
            if response["id"] == self.next_id {
                if let Some(message) = response["error"]["message"].as_str() {
                    return Err(message.into());
                }
                return Ok(response["result"].clone());
            }
        }
    }
    fn tab_call(&mut self, id: &str, method: &str, params: Value) -> Result<Value, String> {
        let (_, session) = self.tabs.get(id).ok_or("The agent tab closed.")?.clone();
        self.call(Some(&session), method, params)
    }
}

fn with_tab<T>(
    id: &str,
    run: impl FnOnce(&mut Browser) -> Result<T, String>,
) -> Option<Result<T, String>> {
    let mut state = BROWSER.lock().ok()?;
    let browser = state
        .as_mut()
        .filter(|browser| browser.tabs.contains_key(id))?;
    if !browser.running() {
        return Some(Err("The agent tab closed. Open the page again.".into()));
    }
    Some(run(browser))
}

fn stopped(state: &Option<Browser>) -> bool {
    state.as_ref().is_none_or(|browser| !browser.running())
}

pub fn open(shell: &Path, profile: &Path, id: &str, url: &str, console: &str) -> Result<(), String> {
    let mut state = BROWSER.lock().map_err(|e| e.to_string())?;
    if stopped(&state) {
        // The first start downloads the browser. Nothing else, such as closing Vmux, waits for that.
        drop(state);
        let exe = crate::headless_install::ready(shell)?;
        state = BROWSER.lock().map_err(|e| e.to_string())?;
        if stopped(&state) {
            *state = Some(Browser::start(&exe, profile)?);
        }
    }
    let browser = state.as_mut().unwrap();
    if let Some((target, _)) = browser.tabs.get(id).cloned() {
        if browser
            .call(None, "Target.getTargetInfo", json!({"targetId":target}))
            .is_err()
        {
            browser.tabs.remove(id);
        }
    }
    if !browser.tabs.contains_key(id) {
        let attached = (|| {
            let targets = browser.call(None, "Target.getTargets", json!({}))?;
            let target = if let Some(target) = targets["targetInfos"]
                .as_array()
                .into_iter()
                .flatten()
                .find(|tab| {
                    tab["type"] == "page" && tab["url"] == "about:blank" && tab["attached"] == false
                }) {
                target["targetId"].clone()
            } else {
                browser.call(None, "Target.createTarget", json!({"url":"about:blank"}))?["targetId"]
                    .clone()
            };
            let result = browser.call(
                None,
                "Target.attachToTarget",
                json!({"targetId":target, "flatten":true}),
            )?;
            let session = result["sessionId"]
                .as_str()
                .ok_or("Could not attach to the agent tab.")?
                .to_owned();
            browser.call(Some(&session), "Page.enable", json!({}))?;
            browser.call(
                Some(&session),
                "Page.addScriptToEvaluateOnNewDocument",
                json!({"source":console}),
            )?;
            Ok::<_, String>((
                target
                    .as_str()
                    .ok_or("The agent browser did not return a tab.")?
                    .to_owned(),
                session,
            ))
        })();
        match attached {
            Ok(tab) => {
                browser.tabs.insert(id.into(), tab);
            }
            Err(error) => {
                *state = None;
                return Err(error);
            }
        }
    }
    browser
        .tab_call(id, "Page.navigate", json!({"url":url}))
        .and_then(navigated)
}

fn navigated(result: Value) -> Result<(), String> {
    match result["errorText"].as_str() {
        Some(error) => Err(error.into()),
        None => Ok(()),
    }
}

pub fn cdp(id: &str, method: &str, params: &str) -> Option<Result<String, String>> {
    with_tab(id, |browser| {
        let params = serde_json::from_str(params).map_err(|e| e.to_string())?;
        browser
            .tab_call(id, method, params)
            .map(|value| value.to_string())
    })
}

pub fn go(id: &str, action: &str, url: &str) -> Option<Result<Value, String>> {
    with_tab(id, |browser| {
        match action {
            "url" => navigated(browser.tab_call(id, "Page.navigate", json!({"url":url}))?)?,
            "reload" => {
                browser.tab_call(id, "Page.reload", json!({}))?;
            }
            "find" | "find-previous" | "find-start" => {
                let query = serde_json::to_string(url).map_err(|error| error.to_string())?;
                let backwards = action == "find-previous";
                let reset = if action == "find-start" {
                    "getSelection()?.removeAllRanges();"
                } else {
                    ""
                };
                let expression = format!("(() => {{ {reset} return {query}.length > 0 && window.find({query}, false, {backwards}, true); }})()");
                let result = browser.tab_call(
                    id,
                    "Runtime.evaluate",
                    json!({"expression":expression, "returnByValue":true}),
                )?;
                return Ok(result["result"]["value"].clone());
            }
            "focus" => {
                browser.tab_call(id, "Page.bringToFront", json!({}))?;
            }
            "back" | "forward" => {
                let history = browser.tab_call(id, "Page.getNavigationHistory", json!({}))?;
                let current = history["currentIndex"].as_i64().unwrap_or(0);
                let next = current + if action == "back" { -1 } else { 1 };
                if next >= 0 {
                    if let Some(entry) = history["entries"][next as usize]["id"].as_i64() {
                        browser.tab_call(
                            id,
                            "Page.navigateToHistoryEntry",
                            json!({"entryId":entry}),
                        )?;
                    }
                }
            }
            _ => return Err("Agent tabs do not have this browser action.".into()),
        }
        Ok(Value::Null)
    })
}

pub fn close(id: &str) -> Option<Result<(), String>> {
    with_tab(id, |browser| {
        let (target, _) = browser.tabs.remove(id).unwrap();
        browser
            .call(None, "Target.closeTarget", json!({"targetId":target}))
            .map(|_| ())
    })
}

pub fn close_all() {
    let browser = BROWSER.lock().ok().and_then(|mut state| state.take());
    if let Some(mut browser) = browser {
        if browser.running() {
            let _ = browser
                .input
                .write_all(b"{\"id\":0,\"method\":\"Browser.close\"}\0");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "downloads the agent browser unless VMUX_SHELL_DIR has it"]
    fn agent_transport() {
        let profile = std::env::temp_dir().join(format!("vmux-agent-test-{}", std::process::id()));
        let shell = std::env::var_os("VMUX_SHELL_DIR").map_or_else(|| profile.join("shell"), Into::into);
        open(
            &shell,
            &profile,
            "fixture",
            "data:text/html,<title>Vmux agent</title><input id=field>",
            "window.__wmuxLog = [];",
        )
        .unwrap();
        let evaluate = |expression: &str| -> Value {
            let params = json!({"expression":expression,"returnByValue":true}).to_string();
            serde_json::from_str(
                &cdp("fixture", "Runtime.evaluate", &params)
                    .unwrap()
                    .unwrap(),
            )
            .unwrap()
        };
        let limit = Instant::now() + Duration::from_secs(5);
        while evaluate("document.title")["result"]["value"] != "Vmux agent" {
            assert!(Instant::now() < limit, "test page did not load");
            std::thread::sleep(Duration::from_millis(50));
        }
        assert_eq!(
            evaluate("typeof window.__wmuxLog")["result"]["value"],
            "object"
        );
        evaluate("document.querySelector('#field').focus()");
        cdp("fixture", "Input.insertText", r#"{"text":"works"}"#)
            .unwrap()
            .unwrap();
        assert_eq!(
            evaluate("document.querySelector('#field').value")["result"]["value"],
            "works"
        );
        let screenshot = cdp("fixture", "Page.captureScreenshot", r#"{"format":"jpeg"}"#)
            .unwrap()
            .unwrap();
        let screenshot: Value = serde_json::from_str(&screenshot).unwrap();
        assert!(screenshot["data"].as_str().unwrap().starts_with("/9j/"));
        close("fixture").unwrap().unwrap();
        close_all();
        assert!(cdp("fixture", "Page.getFrameTree", "{}").is_none());
    }
}
