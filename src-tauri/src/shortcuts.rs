//! Vmux shortcuts while a page in a browser tab has the keyboard. WebView2 asks this process about each
//! shortcut before the page or the browser sees it, so Vmux takes its own keys first.
use serde::Serialize;
use std::sync::Mutex;
use tauri::{Emitter, Manager, Webview};
use webview2_com::{
    AcceleratorKeyPressedEventHandler,
    Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN, COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN,
    },
};
use windows::Win32::UI::Input::KeyboardAndMouse::{GetKeyState, VK_CONTROL, VK_MENU, VK_SHIFT};

static KEYS: Mutex<Vec<String>> = Mutex::new(Vec::new());

#[derive(Serialize, Clone)]
struct Pressed {
    id: String,
    key: String,
}

pub fn set(keys: Vec<String>) {
    if let Ok(mut known) = KEYS.lock() {
        *known = keys;
    }
}

/// The key as keybindings.ts writes it, such as "Ctrl+Shift+E".
fn stroke(key: u32, ctrl: bool, shift: bool, alt: bool) -> Option<String> {
    let name = match key {
        0x30..=0x39 | 0x41..=0x5A => char::from_u32(key)?.to_string(),
        0x70..=0x7B => format!("F{}", key - 0x6F),
        0x60 => "0".into(),
        0x08 => "Backspace".into(),
        0x09 => "Tab".into(),
        0x0D => "Enter".into(),
        0x1B => "Escape".into(),
        0x20 => "Space".into(),
        0x21 => "PageUp".into(),
        0x22 => "PageDown".into(),
        0x23 => "End".into(),
        0x24 => "Home".into(),
        0x25 => "ArrowLeft".into(),
        0x26 => "ArrowUp".into(),
        0x27 => "ArrowRight".into(),
        0x28 => "ArrowDown".into(),
        0x2E => "Delete".into(),
        0x6B | 0xBB => "=".into(),
        0x6D | 0xBD => "-".into(),
        0xBA => ";".into(),
        0xBC => ",".into(),
        0xBE => ".".into(),
        0xBF => "/".into(),
        0xC0 => "`".into(),
        0xDB => "[".into(),
        0xDC => "\\".into(),
        0xDD => "]".into(),
        _ => return None,
    };
    let held = [(ctrl, "Ctrl+"), (shift, "Shift+"), (alt, "Alt+")];
    Some(held.iter().filter(|(on, _)| *on).map(|(_, name)| *name).collect::<String>() + &name)
}

pub fn watch(view: &Webview, id: String) {
    let app = view.app_handle().clone();
    let _ = view.with_webview(move |platform| {
        let handler = AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let (mut kind, mut key) = (Default::default(), 0);
            unsafe {
                args.KeyEventKind(&mut kind)?;
                args.VirtualKey(&mut key)?;
            }
            if kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN && kind != COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN {
                return Ok(());
            }
            let held = |key: u16| unsafe { GetKeyState(key.into()) } < 0;
            let Some(key) = stroke(key, held(VK_CONTROL.0), held(VK_SHIFT.0), held(VK_MENU.0)) else { return Ok(()) };
            if !KEYS.lock().is_ok_and(|keys| keys.contains(&key)) {
                return Ok(());
            }
            unsafe { args.SetHandled(true)? };
            // The shortcut acts on Vmux, so Vmux gets the keyboard too (a palette or a search box needs it).
            if let Some(main) = app.get_webview("main") {
                let _ = main.set_focus();
            }
            let _ = app.emit_to("main", "vmux-shortcut", Pressed { id: id.clone(), key });
            Ok(())
        }));
        let mut token = Default::default();
        let _ = unsafe { platform.controller().add_AcceleratorKeyPressed(&handler, &mut token) };
    });
}

#[cfg(test)]
mod tests {
    use super::stroke;

    #[test]
    fn names_match_the_keybindings_page() {
        assert_eq!(stroke(0x45, true, true, false).as_deref(), Some("Ctrl+Shift+E"));
        assert_eq!(stroke(0x09, true, false, false).as_deref(), Some("Ctrl+Tab"));
        assert_eq!(stroke(0xC0, true, true, true).as_deref(), Some("Ctrl+Shift+Alt+`"));
        assert_eq!(stroke(0x27, true, false, true).as_deref(), Some("Ctrl+Alt+ArrowRight"));
        assert_eq!(stroke(0x7A, false, false, false).as_deref(), Some("F11"));
        assert_eq!(stroke(0x11, true, false, false), None);
    }
}
