// Vmux desktop shell: hosts the React UI and runs the engine in-process.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::PathBuf;
use std::sync::{Mutex, mpsc::Sender};
use tauri::{Emitter, Manager, RunEvent};

mod browser;
#[cfg(windows)]
mod headless;
#[cfg(windows)]
mod headless_install;
mod files;
mod format;
mod lsp;
mod memory;
mod recent;
mod search;
#[cfg(windows)]
mod shortcuts;
mod terminal;
mod workspace;

struct Engine {
    commands: Mutex<Option<Sender<serde_json::Value>>>,
}

fn start_engine(app: &tauri::AppHandle) -> Sender<serde_json::Value> {
    let (commands, events) = wmux_engine::start();
    let handle = app.clone();
    std::thread::spawn(move || {
        for event in events {
            let _ = handle.emit("engine", event.to_string());
        }
    });
    commands
}

#[tauri::command]
fn engine_send(state: tauri::State<Engine>, line: String) -> Result<(), String> {
    let command = serde_json::from_str(&line).map_err(|e| e.to_string())?;
    let guard = state.commands.lock().map_err(|e| e.to_string())?;
    guard.as_ref().ok_or("Engine is not running.")?.send(command).map_err(|e| e.to_string())
}

/// Folder given on the command line, like `code <folder>`. Empty opens the home page.
/// Window backdrop material behind the transparent page: "acrylic", "mica" or "none".
#[tauri::command]
fn set_window_material(window: tauri::WebviewWindow, material: String) -> Result<(), String> {
    use tauri::window::{Effect, EffectsBuilder};
    let effect = match material.as_str() {
        "acrylic" => Some(Effect::Acrylic),
        "mica" => Some(Effect::Mica),
        _ => None,
    };
    window
        .set_effects(effect.map(|e| EffectsBuilder::new().effect(e).build()))
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn launch_folder() -> String {
    std::env::args()
        .nth(1)
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
        .and_then(|p| std::fs::canonicalize(p).ok())
        .map(|p| workspace::plain(&p))
        .unwrap_or_default()
}

/// A program started in a new process group ignores Ctrl+C, and so does everything it starts. Vmux can be started
/// that way (the dev app is), and then Ctrl+C would stop nothing in its terminals. This turns Ctrl+C on again.
#[cfg(windows)]
fn allow_ctrl_c() {
    #[link(name = "kernel32")]
    extern "system" {
        fn SetConsoleCtrlHandler(handler: *const std::ffi::c_void, add: i32) -> i32;
    }
    unsafe { SetConsoleCtrlHandler(std::ptr::null(), 0) };
}

#[cfg(not(windows))]
fn allow_ctrl_c() {}

fn commands() -> impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static {
    tauri::generate_handler![
            engine_send, launch_folder, update_check, update_install, recent::editor_projects, set_window_material,
            workspace::list_dir, workspace::list_files, workspace::read_text, workspace::read_files, workspace::read_image, workspace::write_text, workspace::settings_read, workspace::settings_write, workspace::settings_path, workspace::create_folder,
            workspace::reveal, workspace::open_external, workspace::create_file, terminal::shell_profiles, workspace::git_status, workspace::git_diff, workspace::git_show, workspace::git_branches, workspace::git_switch, workspace::git_sync, workspace::git_discard, workspace::git_stash, workspace::git_log, workspace::git_commit_files, workspace::git_undo_commit, workspace::git_stage,
            workspace::git_commit, workspace::git_staged_diff,
            files::create_entry, files::move_entry, files::copy_entry, files::trash_entries, files::watch_folders, files::backup_write, files::backup_read,
            search::search_files, search::replace_files, format::format_text, workspace::git_blame,
            lsp::lsp_servers, lsp::lsp_start, lsp::lsp_send, lsp::lsp_stop,
            terminal::term_open, terminal::term_write, terminal::term_resize, terminal::term_close,
            browser::browser_open, browser::browser_bounds, browser::browser_go, browser::browser_close, browser::browser_cdp, browser::browser_keys,
    ]
}

fn main() {
    let args: Vec<_> = std::env::args().skip(1).collect();
    if args.len() >= 2 && wmux_engine::cli::dispatch(&args) {
        return;
    }
    allow_ctrl_c();
    if std::env::var_os("WMUX_ENGINE_BIN").is_none_or(|path| path.is_empty()) {
        if let Ok(exe) = std::env::current_exe() {
            std::env::set_var("WMUX_ENGINE_BIN", exe);
        }
    }
    if std::env::var_os("WMUX_PROVIDER_ROOT").is_none_or(|root| root.is_empty()) {
        let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))
            .expect("Vmux requires a user home directory");
        let home = PathBuf::from(home);
        migrate_dir(&home.join(".wmux"), &home.join(".vmux"));
        std::env::set_var("WMUX_PROVIDER_ROOT", home.join(".vmux"));
    }
    // Memory: run the GPU in the browser process (saves about 40 MB) and skip Edge extras.
    // Set through the environment so every webview (main, file windows, browser tabs) shares one environment.
    if std::env::var_os("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").is_none() {
        std::env::set_var(
            "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
            "--in-process-gpu --disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,SpareRendererForSitePerProcess --disable-background-networking --disable-component-update --no-crash-upload",
        );
    }
    let commands = commands();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .manage(terminal::Terminals::default())
        .manage(files::Watchers::default())
        .manage(lsp::Servers::default())
        .manage(Engine { commands: Mutex::new(None) })
        .setup(|app| {
            let handle = app.handle().clone();
            *app.state::<Engine>().commands.lock().unwrap() = Some(start_engine(&handle));
            // Built here and not from the config, because the config check of older Tauri command lines
            // refuses this option: the browser's own shortcuts (find, print, reload) stay off.
            tauri::WebviewWindowBuilder::from_config(&handle, &app.config().app.windows[0])?
                .browser_accelerator_keys(false)
                .build()?;
            Ok(())
        })
        .on_page_load(|webview, payload| {
            // A reloaded page has lost its terminals: end their shells instead of leaving them running.
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                terminal::close_window(&webview.state::<terminal::Terminals>(), webview.label());
                lsp::close(&webview.state::<lsp::Servers>(), Some(webview.label()));
                if webview.label() == "main" {
                    browser::close_all(webview.app_handle());
                    // A reloaded page starts a fresh engine. Dropping the old sender makes the old engine
                    // cancel its turns and kill its agent processes, so they do not pile up per reload.
                    static LOADED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
                    if LOADED.swap(true, std::sync::atomic::Ordering::SeqCst) {
                        let fresh = start_engine(webview.app_handle());
                        let old = webview.state::<Engine>().commands.lock().ok().and_then(|mut c| c.replace(fresh));
                        drop(old);
                    }
                }
            }
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Resized(_)) {
                memory::on_resized(window);
            }
            if matches!(event, tauri::WindowEvent::Destroyed) {
                lsp::close(&window.state::<lsp::Servers>(), Some(window.label()));
                files::close_window(&window.state::<files::Watchers>(), window.label());
            }
            // Closing the main window closes the file windows too; one with unsaved edits asks first.
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                for (label, other) in window.app_handle().webview_windows() {
                    if label != "main" {
                        let _ = other.close();
                    }
                }
            }
        })
        .invoke_handler(move |invoke| {
            // Web pages in browser tabs may call nothing in Vmux.
            if invoke.message.webview_ref().label().starts_with(browser::PREFIX) {
                invoke.resolver.reject("Not allowed.");
                return true;
            }
            commands(invoke)
        })
        .build(tauri::generate_context!())
        .expect("error while building Vmux");
    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            terminal::close_all(&handle.state::<terminal::Terminals>());
            browser::close_all(handle);
            lsp::close(&handle.state::<lsp::Servers>(), None);
            let state = handle.state::<Engine>();
            drop(state.commands.lock().map(|mut commands| commands.take()));
        }
    });
}

/// Variables a parent Claude Code or Codex session sets for its own children. When Vmux is started from
/// such a session (for example the dev app), they leak into Vmux terminals and agent runs, and claude then
/// thinks it is a child session (transcript saving off). NO_COLOR and FORCE_COLOR leak the same way. Shells and provider runs drop every CLAUDE*/CODEX_*
/// variable that is not saved in the user's or the system's environment, so settings the user set on purpose stay.
pub fn host_session_vars() -> Vec<String> {
    let saved = saved_env_names();
    std::env::vars()
        .map(|(key, _)| key)
        .filter(|key| {
            let k = key.to_ascii_uppercase();
            (k.starts_with("CLAUDE") || k.starts_with("CODEX_") || k == "NO_COLOR" || k == "FORCE_COLOR") && !saved.contains(&k)
        })
        .collect()
}

#[cfg(windows)]
fn saved_env_names() -> Vec<String> {
    use winreg::{enums::*, RegKey};
    let mut names = Vec::new();
    let places = [
        (HKEY_CURRENT_USER, "Environment"),
        (HKEY_LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment"),
    ];
    for (hive, path) in places {
        if let Ok(key) = RegKey::predef(hive).open_subkey(path) {
            names.extend(key.enum_values().flatten().map(|(name, _)| name.to_ascii_uppercase()));
        }
    }
    names
}

#[cfg(not(windows))]
fn saved_env_names() -> Vec<String> {
    Vec::new()
}

/// Moves a legacy `.wmux` folder to its `.vmux` name. When both exist, as when something created the new one
/// first, each entry the new folder lacks moves across, and the old folder is removed once empty.
pub fn migrate_dir(old: &std::path::Path, new: &std::path::Path) {
    if !old.is_dir() { return; }
    let warn = |from: &std::path::Path, e: std::io::Error| eprintln!("Vmux could not move {} to {}: {e}. Close other apps that use it, then restart Vmux.", from.display(), new.display());
    if !new.exists() {
        if let Err(e) = std::fs::rename(old, new) { warn(old, e); }
        return;
    }
    if !new.is_dir() { return; }
    for entry in std::fs::read_dir(old).into_iter().flatten().flatten() {
        let target = new.join(entry.file_name());
        if target.exists() {
            if entry.path().is_dir() && target.is_dir() { migrate_dir(&entry.path(), &target); }
        } else if let Err(e) = std::fs::rename(entry.path(), &target) { warn(&entry.path(), e); }
    }
    let _ = std::fs::remove_dir(old);
}

/// The newer version on GitHub Releases, or null when this one is current.
#[tauri::command]
async fn update_check(app: tauri::AppHandle) -> Result<Option<serde_json::Value>, String> {
    use tauri_plugin_updater::UpdaterExt;
    let update = app.updater().map_err(|e| e.to_string())?.check().await.map_err(|e| e.to_string())?;
    Ok(update.map(|u| serde_json::json!({"version": u.version, "notes": u.body.unwrap_or_default()})))
}
/// Downloads the newer version, checks its signature, installs it and restarts Vmux.
#[tauri::command]
async fn update_install(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_updater::UpdaterExt;
    let update = app.updater().map_err(|e| e.to_string())?.check().await.map_err(|e| e.to_string())?
        .ok_or("Vmux is up to date.")?;
    update.download_and_install(|_, _| {}, || {}).await.map_err(|e| e.to_string())?;
    app.restart();
}
