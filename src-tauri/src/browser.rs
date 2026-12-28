// Browser tabs: child web views laid over the main window, with their own profile folder.
// Pages in them must never reach Vmux: main.rs refuses commands from views named "browser-*", the
// capabilities name only Vmux's own views, and these views cannot open Vmux's own addresses.
use serde::{Deserialize, Serialize};
use tauri::webview::{NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Rect, Url, Webview, WebviewUrl};

pub const PREFIX: &str = "browser-";

#[derive(Deserialize)]
pub struct Bounds {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    visible: bool,
}

#[derive(Serialize, Clone, Default)]
struct Event {
    #[serde(skip_serializing_if = "Option::is_none")]
    url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    loading: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    open: Option<String>,
}

const CONSOLE: &str = r#"(() => {
  const log = window.__wmuxLog = [];
  const add = (kind, parts) => { log.push(kind + ": " + parts.map((p) => { try { return typeof p === "string" ? p : p instanceof Error ? p.stack : JSON.stringify(p); } catch { return String(p); } }).join(" ").slice(0, 1000)); if (log.length > 100) log.shift(); };
  for (const kind of ["log", "info", "warn", "error"]) { const real = console[kind]; console[kind] = (...parts) => { add(kind, parts); real.apply(console, parts); }; }
  addEventListener("error", (e) => add("uncaught", [e.message || "could not load " + (e.target && (e.target.src || e.target.href))]), true);
  addEventListener("unhandledrejection", (e) => add("unhandled rejection", [e.reason]));
})()"#;

fn allowed(url: &Url) -> bool {
    let host = url.host_str().unwrap_or_default().to_ascii_lowercase();
    let own = ["tauri.localhost", "ipc.localhost", "asset.localhost"].contains(&host.as_str())
        // The dev server serves the Vmux page itself.
        || (cfg!(debug_assertions) && url.port() == Some(5173) && ["127.0.0.1", "localhost"].contains(&host.as_str()));
    !own && (matches!(url.scheme(), "http" | "https" | "blob" | "data") || url.as_str() == "about:blank")
}

fn parse(url: &str) -> Result<Url, String> {
    let url = Url::parse(url).map_err(|e| e.to_string())?;
    if matches!(url.scheme(), "http" | "https") && allowed(&url) { Ok(url) } else { Err("This address cannot be opened here.".into()) }
}

fn view(app: &AppHandle, id: &str) -> Result<Webview, String> {
    app.get_webview(&format!("{PREFIX}{id}")).ok_or_else(|| "Browser tab closed.".into())
}

// Async commands: creating a web view on the main thread deadlocks on Windows.
#[tauri::command]
pub async fn browser_open(app: AppHandle, id: String, url: String, bounds: Bounds, agent: bool) -> Result<(), String> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err("Bad browser tab id.".into());
    }
    let url = parse(&url)?;
    if agent {
        #[cfg(windows)]
        {
            let root = wmux_engine::util::wmux_profiles().ok_or("The Vmux data directory is unavailable.")?;
            return tauri::async_runtime::spawn_blocking(move || crate::headless::open(&root.join("agent-browser"), &root.join("agent-browser-profile"), &id, url.as_str(), CONSOLE))
                .await.map_err(|e| e.to_string())?;
        }
        #[cfg(not(windows))]
        return Err("Agent browser tabs are available on Windows.".into());
    }
    if let Ok(known) = view(&app, &id) {
        return known.navigate(url).map_err(|e| e.to_string());
    }
    let window = app.get_window("main").ok_or("The main window is closed.")?;
    let profile = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("browser");
    let event = format!("browser-{id}");
    let (on_load, on_title, on_new) = (event.clone(), event.clone(), event);
    let opener = app.clone();
    let tab = id.clone();
    let builder = WebviewBuilder::new(format!("{PREFIX}{id}"), WebviewUrl::External(url))
        .data_directory(profile)
        .on_navigation(allowed)
        .on_new_window(move |url, _| {
            // Links for a new window open in the same tab.
            if matches!(url.scheme(), "http" | "https") && allowed(&url) {
                let _ = opener.emit(&on_new, Event { open: Some(url.to_string()), ..Default::default() });
            }
            NewWindowResponse::Deny
        })
        .on_document_title_changed(move |view, title| {
            let _ = view.app_handle().emit(&on_title, Event { title: Some(title), ..Default::default() });
        })
        .on_page_load(move |view, payload| {
            let loading = matches!(payload.event(), PageLoadEvent::Started);
            let _ = view.app_handle().emit(&on_load, Event { url: Some(payload.url().to_string()), loading: Some(loading), ..Default::default() });
        });
    window
        .add_child(builder, PhysicalPosition::new(bounds.x, bounds.y), PhysicalSize::new(bounds.width, bounds.height))
        .map(|view| {
            #[cfg(windows)]
            crate::shortcuts::watch(&view, tab);
            #[cfg(not(windows))]
            let _ = (view, tab);
        })
        .map_err(|e| e.to_string())
}

/// The shortcuts Vmux keeps for itself while a page in a browser tab has the keyboard.
#[tauri::command]
pub fn browser_keys(keys: Vec<String>) {
    #[cfg(windows)]
    crate::shortcuts::set(keys);
    #[cfg(not(windows))]
    drop(keys);
}

#[tauri::command]
pub async fn browser_bounds(app: AppHandle, id: String, bounds: Bounds) -> Result<(), String> {
    let view = view(&app, &id)?;
    if !bounds.visible {
        return view.hide().map_err(|e| e.to_string());
    }
    view.set_bounds(Rect {
        position: PhysicalPosition::new(bounds.x, bounds.y).into(),
        size: PhysicalSize::new(bounds.width, bounds.height).into(),
    })
    .and_then(|_| view.show())
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn browser_go(app: AppHandle, id: String, action: String, url: String) -> Result<serde_json::Value, String> {
    let view = match view(&app, &id) {
        Ok(view) => view,
        #[cfg(windows)]
        Err(error) => {
            let url = if action == "url" { parse(&url)?.to_string() } else { url };
            return tauri::async_runtime::spawn_blocking(move || {
                crate::headless::go(&id, &action, &url).ok_or(error)?
            }).await.map_err(|e| e.to_string())?;
        }
        #[cfg(not(windows))]
        Err(error) => return Err(error),
    };
    match action.as_str() {
        "back" => view.eval("history.back()"),
        "forward" => view.eval("history.forward()"),
        "reload" => view.reload(),
        "focus" => view.set_focus(),
        "devtools" => {
            // Use WebView2 directly: Tauri's helper is compiled out of release builds without a feature flag.
            #[cfg(windows)]
            {
                let (sender, receiver) = std::sync::mpsc::channel();
                view.with_webview(move |platform| {
                    let result = unsafe { platform.controller().CoreWebView2().and_then(|core| {
                        core.Settings()?.SetAreDevToolsEnabled(true)?;
                        core.OpenDevToolsWindow()
                    }) };
                    let _ = sender.send(result.map(|_| serde_json::Value::Null).map_err(|e| e.to_string()));
                }).map_err(|e| e.to_string())?;
                return tauri::async_runtime::spawn_blocking(move || receiver.recv_timeout(std::time::Duration::from_secs(5)))
                    .await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
            }
            #[cfg(not(windows))]
            return Err("DevTools are supported only on Windows.".into());
        }
        "external" => {
            let url = parse(view.url().map_err(|e| e.to_string())?.as_str())?;
            #[cfg(windows)]
            let program = "explorer.exe";
            #[cfg(not(windows))]
            let program = "xdg-open";
            return std::process::Command::new(program).arg(url.as_str()).spawn().map(|_| serde_json::Value::Null).map_err(|e| e.to_string());
        }
        "find" | "find-previous" | "find-start" => {
            let query = serde_json::to_string(&url).map_err(|e| e.to_string())?;
            let backwards = action == "find-previous";
            let reset = if action == "find-start" { "getSelection()?.removeAllRanges();" } else { "" };
            let expression = format!("(() => {{ {reset} return {query}.length ? window.find({query}, false, {backwards}, true) : false; }})()");
            let result = browser_cdp(app.clone(), id.clone(), "Runtime.evaluate".into(), serde_json::json!({ "expression": expression, "returnByValue": true }).to_string()).await?;
            let result: serde_json::Value = serde_json::from_str(&result).map_err(|e| e.to_string())?;
            if result.get("exceptionDetails").is_some() { return Err("Could not search this page.".into()); }
            return result["result"]["value"].as_bool().map(serde_json::Value::Bool).ok_or_else(|| "Could not search this page.".into());
        }
        "url" => view.navigate(parse(&url)?),
        _ => return Err("Unknown browser action.".into()),
    }
    .map(|_| serde_json::Value::Null)
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn browser_close(app: AppHandle, id: String) -> Result<(), String> {
    match view(&app, &id) {
        Ok(view) => view.close().map_err(|e| e.to_string()),
        #[cfg(windows)]
        Err(_) => tauri::async_runtime::spawn_blocking(move || crate::headless::close(&id).unwrap_or(Ok(())))
            .await.map_err(|e| e.to_string())?,
        #[cfg(not(windows))]
        Err(error) => Err(error),
    }
}

/// One DevTools command in a browser tab, for agents. Needs no DevTools port, so other programs cannot use it.
#[tauri::command]
pub async fn browser_cdp(app: AppHandle, id: String, method: String, params: String) -> Result<String, String> {
    if !["Runtime.evaluate", "Page.getFrameTree", "Page.createIsolatedWorld", "Page.captureScreenshot",
        "Input.dispatchKeyEvent", "Input.dispatchMouseEvent", "Input.insertText"].contains(&method.as_str())
    {
        return Err("Not allowed.".into());
    }
    let view = match view(&app, &id) {
        Ok(view) => view,
        #[cfg(windows)]
        Err(error) => return tauri::async_runtime::spawn_blocking(move || {
            crate::headless::cdp(&id, &method, &params).ok_or(error)?
        }).await.map_err(|e| e.to_string())?,
        #[cfg(not(windows))]
        Err(error) => return Err(error),
    };
    let (sender, receiver) = std::sync::mpsc::channel::<Result<String, String>>();
    #[cfg(windows)]
    view.with_webview(move |platform| {
        use webview2_com::CallDevToolsProtocolMethodCompletedHandler as Done;
        use windows_core::HSTRING;
        let failed = sender.clone();
        let done = Done::create(Box::new(move |status, json| {
            let _ = sender.send(status.map(|_| json).map_err(|e| e.to_string()));
            Ok(())
        }));
        let called = unsafe {
            platform.controller().CoreWebView2()
                .and_then(|core| core.CallDevToolsProtocolMethod(&HSTRING::from(method), &HSTRING::from(params), &done))
        };
        if let Err(error) = called {
            let _ = failed.send(Err(error.to_string()));
        }
    })
    .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || receiver.recv_timeout(std::time::Duration::from_secs(20)))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|_| "The page does not answer. It may be showing a message box that the user must close.".to_string())?
}

/// Closes every browser tab, after the Vmux page reloaded and lost them.
pub fn close_all(app: &AppHandle) {
    #[cfg(windows)]
    crate::headless::close_all();
    for (label, view) in app.webviews() {
        if label.starts_with(PREFIX) {
            let _ = view.close();
        }
    }
}
