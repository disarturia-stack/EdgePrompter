use serde_json::{json, Map, Value};
use std::fs;
use std::path::Path;
use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::{AppHandle, Manager, WebviewWindow};

use crate::core::{AppState, Shared, AI_PROMPT};
use crate::model::*;
use crate::win;

const APPEARANCE_KEYS: [&str; 7] = [
    "opacity",
    "bgColor",
    "textMode",
    "fontSize",
    "lineHeight",
    "hideHandleTitle",
    "handleColor",
];
const SETTINGS_KEYS: [&str; 8] = [
    "autoHide",
    "pinned",
    "collapseDelay",
    "collapseAnimMs",
    "expandAnimMs",
    "hideToolbar",
    "contentProtection",
    "allowLinks",
];

static LAST_CTX_LABEL: Mutex<Option<String>> = Mutex::new(None);

fn lock_err() -> String {
    "state lock failed".to_string()
}

#[tauri::command]
pub async fn note_get_state(webview: WebviewWindow, app: AppHandle) -> Result<Value, String> {
    let shared = app.state::<Shared>();
    let st = shared.inner.lock().map_err(|_| lock_err())?;
    let idx = st.index_from_label(webview.label()).ok_or_else(|| "note not found".to_string())?;
    Ok(st.state_payload(&st.notes[idx]))
}

#[tauri::command]
pub async fn note_apply_all(webview: WebviewWindow, app: AppHandle, scope: String) -> Result<usize, String> {
    let shared = app.state::<Shared>();
    let mut st = shared.inner.lock().map_err(|_| lock_err())?;
    let idx = st.index_from_label(webview.label()).ok_or_else(|| "note not found".to_string())?;
    let keys: &[&str] = if scope == "appearance" { &APPEARANCE_KEYS } else { &SETTINGS_KEYS };
    let src = st.notes[idx].clone();
    let mut patch = Map::new();
    for k in keys {
        let v = match *k {
            "opacity" => json!(src.opacity),
            "bgColor" => json!(src.bg_color),
            "textMode" => json!(src.text_mode),
            "fontSize" => json!(src.font_size),
            "lineHeight" => json!(src.line_height),
            "hideHandleTitle" => json!(src.hide_handle_title),
            "handleColor" => json!(src.handle_color),
            "autoHide" => json!(src.auto_hide),
            "pinned" => json!(src.pinned),
            "collapseDelay" => json!(src.collapse_delay),
            "collapseAnimMs" => json!(src.collapse_anim_ms),
            "expandAnimMs" => json!(src.expand_anim_ms),
            "hideToolbar" => json!(src.hide_toolbar),
            "contentProtection" => json!(src.content_protection),
            "allowLinks" => json!(src.allow_links),
            _ => continue,
        };
        patch.insert(k.to_string(), v);
    }
    let count = st.notes.len();
    for i in 0..count {
        st.update_note_fields(i, &patch);
        st.save_note(i);
        st.broadcast(i);
    }
    st.update_tray_menu();
    Ok(count)
}

#[tauri::command]
pub async fn note_update(webview: WebviewWindow, app: AppHandle, patch: Value) -> Result<(), String> {
    let map = patch.as_object().cloned().unwrap_or_default();
    let shared = app.state::<Shared>();
    let mut st = shared.inner.lock().map_err(|_| lock_err())?;
    let idx = st.index_from_label(webview.label()).ok_or_else(|| "note not found".to_string())?;
    st.update_note_fields(idx, &map);
    st.save_note(idx);
    st.broadcast(idx);
    Ok(())
}

#[tauri::command]
pub async fn note_content(webview: WebviewWindow, app: AppHandle, payload: Value) -> Result<(), String> {
    let shared = app.state::<Shared>();
    let mut st = shared.inner.lock().map_err(|_| lock_err())?;
    let idx = st.index_from_label(webview.label()).ok_or_else(|| "note not found".to_string())?;
    if let Some(map) = payload.as_object() {
        if let Some(content) = v_str(map.get("content")) {
            st.notes[idx].content = content;
        }
        if let Some(title) = v_str(map.get("title")) {
            if !title.trim().is_empty() {
                let t: String = title.trim().chars().take(60).collect();
                st.notes[idx].title = t;
            }
        }
    }
    st.save_note(idx);
    Ok(())
}

#[tauri::command]
pub async fn note_mode(webview: WebviewWindow, app: AppHandle, mode: String) -> Result<(), String> {
    let shared = app.state::<Shared>();
    let mut st = shared.inner.lock().map_err(|_| lock_err())?;
    let idx = st.index_from_label(webview.label()).ok_or_else(|| "note not found".to_string())?;
    st.notes[idx].mode = if mode == "edit" { "edit".into() } else { "preview".into() };
    st.save_note(idx);
    Ok(())
}

#[tauri::command]
pub async fn note_dock(webview: WebviewWindow, app: AppHandle, edge: String) -> Result<bool, String> {
    let shared = app.state::<Shared>();
    let mut st = shared.inner.lock().map_err(|_| lock_err())?;
    let idx = st.index_from_label(webview.label()).ok_or_else(|| "note not found".to_string())?;
    Ok(st.dock_note(idx, &edge))
}

#[tauri::command]
pub async fn note_undock(webview: WebviewWindow, app: AppHandle) -> Result<(), String> {
    let shared = app.state::<Shared>();
    let mut st = shared.inner.lock().map_err(|_| lock_err())?;
    if let Some(idx) = st.index_from_label(webview.label()) {
        st.undock_note(idx);
    }
    Ok(())
}

#[tauri::command]
pub async fn note_expand(webview: WebviewWindow, app: AppHandle) -> Result<(), String> {
    let shared = app.state::<Shared>();
    let mut st = shared.inner.lock().map_err(|_| lock_err())?;
    if let Some(idx) = st.index_from_label(webview.label()) {
        if st.notes[idx].edge.is_some() {
            st.expand(idx);
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn note_collapse(webview: WebviewWindow, app: AppHandle) -> Result<(), String> {
    let shared = app.state::<Shared>();
    let mut st = shared.inner.lock().map_err(|_| lock_err())?;
    if let Some(idx) = st.index_from_label(webview.label()) {
        st.collapse_from_ui(idx);
    }
    Ok(())
}

#[tauri::command]
pub async fn note_delete(webview: WebviewWindow, app: AppHandle) -> Result<(), String> {
    let title = {
        let shared = app.state::<Shared>();
        let st = shared.inner.lock().map_err(|_| lock_err())?;
        match st.index_from_label(webview.label()) {
            Some(idx) => st.notes[idx].title.clone(),
            None => return Ok(()),
        }
    };
    let res = rfd::MessageDialog::new()
        .set_level(rfd::MessageLevel::Warning)
        .set_title("删除便签")
        .set_description(format!("确定删除「{}」吗？\n内容将永久删除，无法恢复。", title))
        .set_buttons(rfd::MessageButtons::OkCancel)
        .show();
    if res == rfd::MessageDialogResult::Ok {
        let shared = app.state::<Shared>();
        let mut st = shared.inner.lock().map_err(|_| lock_err())?;
        if let Some(idx) = st.index_from_label(webview.label()) {
            st.remove_note(idx);
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn note_new(app: AppHandle) -> Result<(), String> {
    let shared = app.state::<Shared>();
    let mut st = shared.inner.lock().map_err(|_| lock_err())?;
    st.create_note();
    Ok(())
}

pub fn import_markdown(app: &AppHandle) {
    let files = rfd::FileDialog::new()
        .set_title("导入 Markdown / 文本文件")
        .add_filter("Markdown / 文本", &["md", "markdown", "txt"])
        .add_filter("所有文件", &["*"])
        .pick_files();
    let files = match files {
        Some(f) => f,
        None => return,
    };
    for file in files {
        let content = match fs::read_to_string(&file) {
            Ok(c) => c,
            Err(e) => {
                eprintln!("[import] {}: {}", file.display(), e);
                continue;
            }
        };
        let base = file
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("导入的便签")
            .to_string();
        let mut title = String::new();
        for line in content.lines() {
            if let Some(rest) = line.strip_prefix("# ") {
                title = rest.trim().to_string();
                break;
            }
        }
        if title.is_empty() {
            title = base;
        }
        let title: String = if title.trim().is_empty() { "导入的便签".into() } else { title.trim().chars().take(60).collect() };
        if let Ok(mut st) = app.state::<Shared>().inner.lock() {
            st.create_note_internal(&title, &content, "preview", 460.0, 440.0);
        }
    }
}

#[tauri::command]
pub async fn note_import(app: AppHandle) -> Result<(), String> {
    import_markdown(&app);
    Ok(())
}

#[tauri::command]
pub async fn note_export(app: AppHandle, payload: Value) -> Result<(), String> {
    let map = payload.as_object().cloned().unwrap_or_default();
    let text = v_str(map.get("text")).unwrap_or_default();
    let title = v_str(map.get("title")).unwrap_or_else(|| "便签".into());
    let _ = app;
    let file = rfd::FileDialog::new()
        .set_title("导出为 Markdown")
        .set_file_name(format!("{}.md", title))
        .add_filter("Markdown", &["md"])
        .save_file();
    if let Some(path) = file {
        if let Err(e) = fs::write(&path, text.as_bytes()) {
            eprintln!("[export] {}: {}", path.display(), e);
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn app_open_data_dir(app: AppHandle) -> Result<(), String> {
    let dir = {
        let shared = app.state::<Shared>();
        let st = shared.inner.lock().map_err(|_| lock_err())?;
        st.notes_dir.clone()
    };
    let _ = fs::create_dir_all(&dir);
    let _ = win::shell_open(&dir.to_string_lossy(), None);
    Ok(())
}

#[tauri::command]
pub async fn app_open_external(url: String) -> Result<(), String> {
    let u = url.trim().to_lowercase();
    if u.starts_with("http://") || u.starts_with("https://") || u.starts_with("mailto:") {
        let _ = win::shell_open(url.trim(), None);
    }
    Ok(())
}

#[tauri::command]
pub async fn app_quit(app: AppHandle) -> Result<(), String> {
    let shared = app.state::<Shared>();
    let mut st = shared.inner.lock().map_err(|_| lock_err())?;
    st.quit();
    Ok(())
}

#[tauri::command]
pub async fn window_move_start(webview: WebviewWindow, app: AppHandle) -> Result<(), String> {
    let shared = app.state::<Shared>();
    let mut st = shared.inner.lock().map_err(|_| lock_err())?;
    if let Some(idx) = st.index_from_label(webview.label()) {
        st.start_drag(idx);
    }
    Ok(())
}

#[tauri::command]
pub async fn window_move_end(webview: WebviewWindow, app: AppHandle) -> Result<(), String> {
    let shared = app.state::<Shared>();
    let mut st = shared.inner.lock().map_err(|_| lock_err())?;
    if let Some(idx) = st.index_from_label(webview.label()) {
        st.finish_drag(idx);
    }
    Ok(())
}

#[tauri::command]
pub async fn window_resize_start(webview: WebviewWindow, app: AppHandle, dir: String) -> Result<(), String> {
    let shared = app.state::<Shared>();
    let mut st = shared.inner.lock().map_err(|_| lock_err())?;
    if let Some(idx) = st.index_from_label(webview.label()) {
        st.start_resize(idx, &dir);
    }
    Ok(())
}

#[tauri::command]
pub async fn window_resize_end(webview: WebviewWindow, app: AppHandle) -> Result<(), String> {
    let shared = app.state::<Shared>();
    let mut st = shared.inner.lock().map_err(|_| lock_err())?;
    if let Some(idx) = st.index_from_label(webview.label()) {
        st.finish_resize(idx);
    }
    Ok(())
}

#[tauri::command]
pub async fn note_editing(webview: WebviewWindow, app: AppHandle, val: bool) -> Result<(), String> {
    let shared = app.state::<Shared>();
    let mut st = shared.inner.lock().map_err(|_| lock_err())?;
    if let Some(idx) = st.index_from_label(webview.label()) {
        st.notes[idx].editing = val;
        if val {
            st.notes[idx].leave_deadline = None;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn note_uilock(webview: WebviewWindow, app: AppHandle, val: bool) -> Result<(), String> {
    let shared = app.state::<Shared>();
    let mut st = shared.inner.lock().map_err(|_| lock_err())?;
    if let Some(idx) = st.index_from_label(webview.label()) {
        st.notes[idx].ui_lock = val;
        if val {
            st.notes[idx].leave_deadline = None;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn app_context_menu(webview: WebviewWindow, app: AppHandle) -> Result<(), String> {
    let app2 = &app;
    let undo = MenuItem::with_id(app2, "ctx-undo", "撤销", true, None::<&str>).map_err(|e| e.to_string())?;
    let redo = MenuItem::with_id(app2, "ctx-redo", "重做", true, None::<&str>).map_err(|e| e.to_string())?;
    let sep1 = PredefinedMenuItem::separator(app2).map_err(|e| e.to_string())?;
    let cut = MenuItem::with_id(app2, "ctx-cut", "剪切", true, None::<&str>).map_err(|e| e.to_string())?;
    let copy = MenuItem::with_id(app2, "ctx-copy", "复制", true, None::<&str>).map_err(|e| e.to_string())?;
    let paste = MenuItem::with_id(app2, "ctx-paste", "粘贴", true, None::<&str>).map_err(|e| e.to_string())?;
    let sep2 = PredefinedMenuItem::separator(app2).map_err(|e| e.to_string())?;
    let select_all = MenuItem::with_id(app2, "ctx-selectall", "全选", true, None::<&str>).map_err(|e| e.to_string())?;
    let menu: Menu<tauri::Wry> = Menu::with_items(
        app2,
        &[&undo, &redo, &sep1, &cut, &copy, &paste, &sep2, &select_all],
    )
    .map_err(|e| e.to_string())?;
    if let Ok(mut g) = LAST_CTX_LABEL.lock() {
        *g = Some(webview.label().to_string());
    }
    let _ = webview.popup_menu(&menu);
    Ok(())
}

#[tauri::command]
pub async fn app_copy_ai_prompt() -> Result<(), String> {
    win::set_clipboard_text(AI_PROMPT);
    Ok(())
}

#[tauri::command]
pub async fn api_set_enabled(app: AppHandle, enabled: bool) -> Result<(), String> {
    let shared = app.state::<Shared>();
    let mut st = shared.inner.lock().map_err(|_| lock_err())?;
    st.set_api_enabled(enabled);
    Ok(())
}

// ---------------------------------------------------------------------------
// Menu event handling (tray + context menu)
// ---------------------------------------------------------------------------
pub fn on_menu_event(app: &AppHandle, event: tauri::menu::MenuEvent) {
    let id = event.id().0.clone();
    if id.starts_with("ctx-") {
        let label = LAST_CTX_LABEL.lock().ok().and_then(|g| g.clone());
        if let Some(label) = label {
            if let Some(win) = app.get_webview_window(&label) {
                let js = match id.as_str() {
                    "ctx-undo" => "document.execCommand('undo')",
                    "ctx-redo" => "document.execCommand('redo')",
                    "ctx-cut" => "document.execCommand('cut')",
                    "ctx-copy" => "document.execCommand('copy')",
                    "ctx-paste" => "document.execCommand('paste')",
                    "ctx-selectall" => "document.execCommand('selectAll')",
                    _ => "",
                };
                if !js.is_empty() {
                    let _ = win.eval(js);
                }
            }
        }
        return;
    }
    let shared = app.state::<Shared>();
    let mut st = match shared.inner.lock() {
        Ok(g) => g,
        Err(p) => p.into_inner(),
    };
    match id.as_str() {
        "new" => {
            st.create_note();
        }
        "import" => {
            drop(st);
            import_markdown(app);
        }
        "prompt" => {
            win::set_clipboard_text(AI_PROMPT);
        }
        "show-all" => st.show_all(),
        "collapse-all" => st.collapse_all(),
        "api" => {
            let running = st.api_running;
            st.set_api_enabled(!running);
        }
        "appearance" => st.open_panel("appearance"),
        "settings" => st.open_panel("settings"),
        "data" => {
            let dir = st.notes_dir.clone();
            let _ = fs::create_dir_all(&dir);
            let _ = win::shell_open(&dir.to_string_lossy(), None);
        }
        "quit" => st.quit(),
        _ => {}
    }
}

// Silence unused-import warnings for helpers used in other modules.
#[allow(dead_code)]
fn _unused(_: &AppState, _: &Path) {}
