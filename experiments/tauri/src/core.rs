use serde_json::{json, Map, Value};
use std::collections::hash_map::DefaultHasher;
use std::collections::HashSet;
use std::fs;
use std::hash::{BuildHasher, Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri::tray::TrayIcon;

use crate::model::*;
use crate::win::{self, RectI};

pub struct Shared {
    pub inner: Mutex<AppState>,
}

pub const AI_PROMPT: &str = "你是一位专业的演讲提词稿撰稿人。请根据以下信息，为桌面提词便签写一份 Markdown 提词稿：\n\n- 主题：\n- 时长：\n- 听众：\n- 必须包含的要点：\n\n写作要求：\n1. 第一行用 \"# 标题\"；每 3–5 句一个小节，用 \"## 小节标题\" 分段，方便在便签中快速定位；\n2. 短句为主、口语化，每句尽量不超过 40 字；关键数字和关键词用 **加粗** 标出；\n3. 停顿、看镜头、切换幻灯片等提示用引用块单独成行，如 \"> [停顿]\"、\"> [看镜头]\"、\"> [切到第 2 页]\"；\n4. 不要输出代码块、寒暄或与提词无关的解释，直接输出 Markdown 正文；\n5. 可以在开头写 3 条以内的「提词卡」要点列表。";

#[derive(Clone)]
pub struct ApiHandle {
    pub stop: Arc<AtomicBool>,
}

#[derive(Clone)]
pub struct Config {
    pub api_enabled: bool,
    pub api_port: u16,
}

pub struct AppState {
    pub app: AppHandle,
    pub base_dir: PathBuf,
    pub notes_dir: PathBuf,
    pub config_path: PathBuf,
    pub token_path: PathBuf,
    pub api_info_path: PathBuf,
    pub notes: Vec<Note>,
    pub api_port: u16,
    pub api_token: String,
    pub api_running: bool,
    pub api_handle: Option<ApiHandle>,
    pub quitting: bool,
    pub new_note_counter: i64,
    pub tray: Option<TrayIcon>,
    pub watch_stop: Arc<AtomicBool>,
}

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn clamp_int(v: i32, min: i32, max: i32) -> i32 {
    if min > max {
        return min;
    }
    v.max(min).min(max)
}

pub fn gen_uuid() -> String {
    use std::sync::atomic::AtomicU64;
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    let c = COUNTER.fetch_add(1, Ordering::Relaxed);
    let mut h1 = DefaultHasher::new();
    nanos.hash(&mut h1);
    c.hash(&mut h1);
    std::process::id().hash(&mut h1);
    let a = h1.finish();
    let mut h2 = DefaultHasher::new();
    a.hash(&mut h2);
    (nanos ^ 0x9e37_79b9_7f4a_7c15).hash(&mut h2);
    let b = h2.finish();
    format!(
        "{:08x}-{:04x}-4{:03x}-{:04x}-{:012x}",
        (a >> 32) as u32,
        (a >> 16) as u16,
        (a & 0xfff) as u16,
        (((b >> 48) as u16) & 0x3fff) | 0x8000,
        b & 0xffff_ffff_ffff
    )
}

pub fn hwnd_of(note: &Note) -> isize {
    note.win
        .as_ref()
        .and_then(|w| w.hwnd().ok())
        .map(|h| h.0 as isize)
        .unwrap_or(0)
}

// ---------------------------------------------------------------------------
// Geometry (mirrors main.js)
// ---------------------------------------------------------------------------
pub fn expanded_bounds(note: &Note) -> RectI {
    let b = RectI::new(
        note.x.round() as i32,
        note.y.round() as i32,
        note.width.round() as i32,
        note.height.round() as i32,
    );
    let edge = match &note.edge {
        Some(e) => e.clone(),
        None => return b,
    };
    let wa = win::work_area_for_rect(b);
    let w = (note.width.round() as i32).min(wa.w);
    let h = (note.height.round() as i32).min(wa.h);
    let off = note.dock_offset.round() as i32;
    match edge.as_str() {
        "left" => RectI::new(wa.x, clamp_int(off, wa.y, wa.y + wa.h - h), w, h),
        "right" => RectI::new(wa.x + wa.w - w, clamp_int(off, wa.y, wa.y + wa.h - h), w, h),
        "top" => RectI::new(clamp_int(off, wa.x, wa.x + wa.w - w), wa.y, w, h),
        _ => RectI::new(clamp_int(off, wa.x, wa.x + wa.w - w), wa.y + wa.h - h, w, h),
    }
}

pub fn collapsed_bounds(note: &Note) -> RectI {
    let eb = expanded_bounds(note);
    let wa = win::work_area_for_rect(eb);
    match note.edge.as_deref() {
        Some("left") => RectI::new(wa.x - eb.w + TAB, eb.y, eb.w, eb.h),
        Some("right") => RectI::new(wa.x + wa.w - TAB, eb.y, eb.w, eb.h),
        Some("top") => RectI::new(eb.x, wa.y - eb.h + TAB, eb.w, eb.h),
        _ => RectI::new(eb.x, wa.y + wa.h - TAB, eb.w, eb.h),
    }
}

pub fn handle_rect(note: &Note) -> RectI {
    let eb = expanded_bounds(note);
    let wa = win::work_area_for_rect(eb);
    let edge = note.edge.as_deref().unwrap_or("left");
    let len = HANDLE_LEN.min(if is_side_edge(edge) { eb.h } else { eb.w });
    match edge {
        "left" => RectI::new(wa.x, eb.y, TAB + 2, len),
        "right" => RectI::new(wa.x + wa.w - TAB - 2, eb.y, TAB + 2, len),
        "top" => RectI::new(eb.x, wa.y, len, TAB + 2),
        _ => RectI::new(eb.x, wa.y + wa.h - TAB - 2, len, TAB + 2),
    }
}

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------
pub fn save_note_to(notes_dir: &Path, note: &mut Note) {
    if note.id.is_empty() {
        return;
    }
    note.updated_at = now_ms();
    let text = serialize_note(note);
    let target = notes_dir.join(format!("{}.md", note.id));
    let tmp = notes_dir.join(format!("{}.md.tmp", note.id));
    let res = (|| -> std::io::Result<()> {
        fs::create_dir_all(notes_dir)?;
        fs::write(&tmp, text.as_bytes())?;
        if target.exists() {
            let _ = fs::remove_file(&target);
        }
        fs::rename(&tmp, &target)?;
        Ok(())
    })();
    match res {
        Ok(()) => note.saved_hash = Some(hash_text(&text)),
        Err(e) => {
            note.saved_hash = None;
            eprintln!("[saveNote] {}", e);
        }
    }
}

impl AppState {
    pub fn new(app: AppHandle, base_dir: PathBuf, notes_dir: PathBuf) -> Self {
        let config_path = base_dir.join("config.json");
        let token_path = base_dir.join("api-token.txt");
        let api_info_path = base_dir.join("api-info.json");
        AppState {
            app,
            base_dir,
            notes_dir,
            config_path,
            token_path,
            api_info_path,
            notes: Vec::new(),
            api_port: 0,
            api_token: String::new(),
            api_running: false,
            api_handle: None,
            quitting: false,
            new_note_counter: 0,
            tray: None,
            watch_stop: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn find_index(&self, id: &str) -> Option<usize> {
        self.notes.iter().position(|n| n.id == id)
    }

    pub fn index_from_label(&self, label: &str) -> Option<usize> {
        let id = label.strip_prefix("note-").unwrap_or(label);
        self.find_index(id)
    }

    pub fn note_path(&self, id: &str) -> PathBuf {
        self.notes_dir.join(format!("{}.md", id))
    }

    pub fn save_note(&mut self, idx: usize) {
        let dir = self.notes_dir.clone();
        if let Some(note) = self.notes.get_mut(idx) {
            save_note_to(&dir, note);
        }
    }

    // -----------------------------------------------------------------------
    // Events
    // -----------------------------------------------------------------------
    pub fn state_payload(&self, note: &Note) -> Value {
        json!({
            "note": note.state_note_json(),
            "expanded": note.expanded,
            "collapsed": note.edge.is_some() && note.auto_hide && !note.pinned && !note.expanded && !note.collapsing,
            "editing": note.editing,
            "apiEnabled": self.api_running,
            "apiPort": self.api_port,
        })
    }

    pub fn broadcast(&self, idx: usize) {
        if let Some(note) = self.notes.get(idx) {
            if note.win.is_none() {
                return;
            }
            let payload = self.state_payload(note);
            let _ = self.app.emit_to(note.window_label(), "state", payload);
        }
    }

    pub fn emit_external(&self, idx: usize, source: &str) {
        if let Some(note) = self.notes.get(idx) {
            if note.win.is_none() {
                return;
            }
            let payload = json!({ "content": note.content, "title": note.title, "source": source });
            let _ = self.app.emit_to(note.window_label(), "external", payload);
        }
    }

    pub fn emit_command(&self, idx: usize, cmd: Value) {
        if let Some(note) = self.notes.get(idx) {
            if note.win.is_none() {
                return;
            }
            let _ = self.app.emit_to(note.window_label(), "command", cmd);
        }
    }

    // -----------------------------------------------------------------------
    // Loading / scanning
    // -----------------------------------------------------------------------
    pub fn load_notes(&mut self) {
        let _ = fs::create_dir_all(&self.notes_dir);
        let mut files: Vec<PathBuf> = match fs::read_dir(&self.notes_dir) {
            Ok(rd) => rd.filter_map(|e| e.ok().map(|e| e.path())).collect(),
            Err(_) => return,
        };
        files.sort();
        let wa = win::work_area_for_point(0, 0);

        for full in &files {
            let f = match full.file_name().and_then(|s| s.to_str()) {
                Some(s) => s.to_string(),
                None => continue,
            };
            let lower = f.to_lowercase();
            if !lower.ends_with(".md") || lower.ends_with(".tmp.md") {
                continue;
            }
            let raw = match fs::read_to_string(full) {
                Ok(s) => s,
                Err(_) => continue,
            };
            let (meta, content) = parse_frontmatter(&raw);
            let base = f[..f.len() - 3].to_string();
            let meta_id = meta.as_ref().and_then(|m| v_str(m.get("id")));
            let id = if let Some(mid) = meta_id.as_ref().filter(|s| is_valid_id(s)) {
                mid.clone()
            } else if is_valid_id(&base) {
                base.clone()
            } else {
                gen_uuid()
            };
            if self.find_index(&id).is_some() {
                continue;
            }
            let mut title = meta.as_ref().and_then(|m| v_str(m.get("title"))).unwrap_or_default();
            if title.trim().is_empty() {
                title = derive_title(&content);
            }
            if title.trim().is_empty() {
                title = base.clone();
            }
            if title.trim().is_empty() {
                title = "未命名便签".into();
            }
            let mut note = Note::new(&id);
            note.title = title;
            note.content = content.clone();
            if let Some(m) = &meta {
                apply_meta_to_note(&mut note, m);
            }
            normalize_note(&mut note, wa);
            if meta.is_none() || base != id {
                self.notes.push(note);
                let idx = self.notes.len() - 1;
                self.save_note(idx);
                if base != id {
                    let _ = fs::remove_file(full);
                }
            } else {
                note.saved_hash = Some(hash_text(&raw));
                self.notes.push(note);
            }
        }

        // legacy JSON notes -> migrate to Markdown
        for full in &files {
            let f = match full.file_name().and_then(|s| s.to_str()) {
                Some(s) => s.to_string(),
                None => continue,
            };
            if !f.to_lowercase().ends_with(".json") {
                continue;
            }
            let raw = match fs::read_to_string(full) {
                Ok(s) => s,
                Err(_) => continue,
            };
            let parsed: Value = match serde_json::from_str(&raw) {
                Ok(v) => v,
                Err(_) => continue,
            };
            let map = match parsed.as_object() {
                Some(m) => m,
                None => continue,
            };
            let id = match v_str(map.get("id")) {
                Some(s) if !s.is_empty() => s,
                _ => continue,
            };
            if self.find_index(&id).is_none() {
                let mut note = Note::new(&id);
                note.title = v_str(map.get("title")).unwrap_or_else(|| "未命名便签".into());
                note.content = v_str(map.get("content")).unwrap_or_default();
                apply_meta_to_note(&mut note, map);
                normalize_note(&mut note, wa);
                self.notes.push(note);
                let idx = self.notes.len() - 1;
                self.save_note(idx);
            }
            let _ = fs::remove_file(full);
        }
    }

    pub fn scan_notes_dir(&mut self) {
        let entries = match fs::read_dir(&self.notes_dir) {
            Ok(rd) => rd,
            Err(_) => return,
        };
        let wa = win::work_area_for_point(0, 0);
        let mut seen: HashSet<String> = HashSet::new();
        for entry in entries.flatten() {
            let full = entry.path();
            let f = match full.file_name().and_then(|s| s.to_str()) {
                Some(s) => s.to_string(),
                None => continue,
            };
            let lower = f.to_lowercase();
            if !lower.ends_with(".md") || lower.ends_with(".tmp.md") {
                continue;
            }
            let raw = match fs::read_to_string(&full) {
                Ok(s) => s,
                Err(_) => continue,
            };
            let hash = hash_text(&raw);
            let (meta, content) = parse_frontmatter(&raw);
            let base = f[..f.len() - 3].to_string();
            let meta_id = meta.as_ref().and_then(|m| v_str(m.get("id")));
            let mut found: Option<usize> = None;
            if let Some(mid) = meta_id.as_ref() {
                if is_valid_id(mid) {
                    found = self.find_index(mid);
                }
            }
            if found.is_none() && is_valid_id(&base) {
                found = self.find_index(&base);
            }
            if let Some(idx) = found {
                seen.insert(self.notes[idx].id.clone());
                if self.notes[idx].saved_hash.as_deref() == Some(hash.as_str()) {
                    continue;
                }
                self.apply_external_file_update(
                    idx,
                    meta.unwrap_or_default(),
                    content,
                    &full,
                    &f,
                );
            } else {
                let id = match meta_id.as_ref() {
                    Some(mid) if is_valid_id(mid) && self.find_index(mid).is_none() => mid.clone(),
                    _ => gen_uuid(),
                };
                let mut title = meta.as_ref().and_then(|m| v_str(m.get("title"))).unwrap_or_default();
                if title.trim().is_empty() {
                    title = derive_title(&content);
                }
                if title.trim().is_empty() {
                    title = base.clone();
                }
                if title.trim().is_empty() {
                    title = "未命名便签".into();
                }
                let mut note = Note::new(&id);
                note.title = title;
                note.content = content;
                if let Some(m) = &meta {
                    apply_meta_to_note(&mut note, m);
                }
                normalize_note(&mut note, wa);
                note.saved_hash = None;
                self.notes.push(note);
                let idx = self.notes.len() - 1;
                self.save_note(idx);
                let canonical = self.note_path(&id);
                if canonical.file_name().and_then(|s| s.to_str()) != Some(f.as_str()) {
                    let _ = fs::remove_file(&full);
                }
                self.create_window(idx, false);
                self.update_tray_menu();
                if std::env::var("EP_DEBUG").is_ok() {
                    println!("[watch] imported {} -> {}", f, id);
                }
                seen.insert(id);
            }
        }

        // external deletions
        let mut to_remove: Vec<usize> = Vec::new();
        for (i, note) in self.notes.iter().enumerate() {
            if seen.contains(&note.id) {
                continue;
            }
            if !self.note_path(&note.id).exists() {
                to_remove.push(i);
            }
        }
        for i in to_remove.into_iter().rev() {
            let id = self.notes[i].id.clone();
            let win = self.notes[i].win.clone();
            self.notes.remove(i);
            if let Some(w) = win {
                let _ = w.destroy();
            }
            self.update_tray_menu();
            if std::env::var("EP_DEBUG").is_ok() {
                println!("[watch] removed {}", id);
            }
        }
    }

    pub fn apply_external_file_update(
        &mut self,
        idx: usize,
        meta: Map<String, Value>,
        content: String,
        full_path: &Path,
        filename: &str,
    ) {
        let prev = {
            let n = &self.notes[idx];
            (
                n.edge.clone(),
                n.dock_offset,
                n.width,
                n.height,
                n.x,
                n.y,
                n.content.clone(),
                n.title.clone(),
            )
        };
        {
            let n = &mut self.notes[idx];
            apply_meta_to_note(n, &meta);
            n.content = content;
        }
        let wa = win::work_area_for_point(0, 0);
        normalize_note(&mut self.notes[idx], wa);
        let id = self.notes[idx].id.clone();
        let canonical = self.note_path(&id);
        if canonical.file_name().and_then(|s| s.to_str()) != Some(filename) {
            let _ = fs::remove_file(full_path);
        }
        self.save_note(idx);

        let hwnd = hwnd_of(&self.notes[idx]);
        if hwnd != 0 {
            let cp = self.notes[idx].content_protection;
            win::set_content_protection(hwnd, cp);
            let n = &self.notes[idx];
            let geom_changed = prev.0 != n.edge
                || prev.1 != n.dock_offset
                || prev.2 != n.width
                || prev.3 != n.height
                || prev.4 != n.x
                || prev.5 != n.y;
            if geom_changed {
                if self.notes[idx].edge.is_some() {
                    self.notes[idx].expanded = true;
                    self.set_ignore(idx, false);
                }
                self.apply_geometry(idx);
            }
            if self.notes[idx].pinned {
                self.expand(idx);
            }
            self.emit_external(idx, "file");
            self.broadcast(idx);
            if prev.7 != self.notes[idx].title {
                if let Some(w) = &self.notes[idx].win {
                    let _ = w.set_title(&self.notes[idx].title);
                }
            }
            let _ = prev.6;
        }
    }

    // -----------------------------------------------------------------------
    // Window geometry
    // -----------------------------------------------------------------------
    pub fn set_ignore(&mut self, idx: usize, ignore: bool) {
        if let Some(note) = self.notes.get(idx) {
            if let Some(w) = &note.win {
                let _ = w.set_ignore_cursor_events(ignore);
            }
        }
    }

    pub fn apply_geometry(&mut self, idx: usize) {
        let hwnd = hwnd_of(&self.notes[idx]);
        if hwnd == 0 {
            return;
        }
        let (edge, expanded, pinned, auto_hide) = {
            let n = &self.notes[idx];
            (n.edge.clone(), n.expanded, n.pinned, n.auto_hide)
        };
        let (b, collapsed) = if edge.is_none() {
            let n = &self.notes[idx];
            (
                RectI::new(
                    n.x.round() as i32,
                    n.y.round() as i32,
                    n.width.round() as i32,
                    n.height.round() as i32,
                ),
                false,
            )
        } else if expanded || pinned || !auto_hide {
            (expanded_bounds(&self.notes[idx]), false)
        } else {
            (collapsed_bounds(&self.notes[idx]), true)
        };
        {
            let n = &mut self.notes[idx];
            if n.edge.is_none() {
                n.width = (b.w as f64).max(MIN_W);
                n.height = (b.h as f64).max(MIN_H);
            }
            n.x = b.x as f64;
            n.y = b.y as f64;
        }
        win::set_bounds(hwnd, b);
        self.set_ignore(idx, collapsed);
        let cp = self.notes[idx].content_protection;
        win::set_content_protection(hwnd, cp);
    }

    pub fn finish_anim(&mut self, idx: usize, on_done: AnimDone) {
        match on_done {
            AnimDone::None => {}
            AnimDone::Collapse => {
                let done = {
                    let n = &self.notes[idx];
                    n.collapsing && !n.expanded
                };
                if done {
                    self.notes[idx].collapsing = false;
                    self.set_ignore(idx, true);
                    self.broadcast(idx);
                }
            }
        }
    }

    pub fn animate_bounds(&mut self, idx: usize, target: RectI, ms: i64, on_done: AnimDone) {
        let hwnd = hwnd_of(&self.notes[idx]);
        self.notes[idx].anim = None;
        if hwnd == 0 {
            return;
        }
        if ms <= 0 {
            win::set_bounds(hwnd, target);
            self.finish_anim(idx, on_done);
            return;
        }
        let from = win::window_rect(hwnd).unwrap_or(target);
        self.notes[idx].anim = Some(AnimState {
            from,
            target,
            start_ms: now_ms(),
            ms,
            on_done,
        });
    }

    pub fn expand(&mut self, idx: usize) {
        {
            let n = &self.notes.get(idx).cloned();
            let n = match n {
                Some(n) => n,
                None => return,
            };
            if n.edge.is_none() || n.expanded || hwnd_of(&n) == 0 {
                return;
            }
        }
        {
            let n = &mut self.notes[idx];
            n.expanded = true;
            n.collapsing = false;
            n.leave_deadline = None;
        }
        self.set_ignore(idx, false);
        let eb = expanded_bounds(&self.notes[idx]);
        let ms = self.notes[idx].expand_anim_ms;
        self.animate_bounds(idx, eb, ms, AnimDone::None);
        self.broadcast(idx);
    }

    pub fn collapse(&mut self, idx: usize) {
        {
            let n = match self.notes.get(idx) {
                Some(n) => n,
                None => return,
            };
            if hwnd_of(n) == 0 || n.edge.is_none() || !n.expanded {
                return;
            }
            if n.dragging || n.resizing || n.editing || n.ui_lock || n.pinned {
                return;
            }
        }
        {
            let n = &mut self.notes[idx];
            n.expanded = false;
            n.collapsing = true;
            n.editing = false;
            n.leave_deadline = None;
        }
        let cb = collapsed_bounds(&self.notes[idx]);
        let ms = self.notes[idx].collapse_anim_ms;
        self.animate_bounds(idx, cb, ms, AnimDone::Collapse);
    }

    pub fn collapse_from_ui(&mut self, idx: usize) {
        if idx >= self.notes.len() || self.notes[idx].win.is_none() {
            return;
        }
        if self.notes[idx].edge.is_none() {
            let hwnd = hwnd_of(&self.notes[idx]);
            let b = win::window_rect(hwnd).unwrap_or_else(|| {
                let n = &self.notes[idx];
                RectI::new(n.x.round() as i32, n.y.round() as i32, n.width.round() as i32, n.height.round() as i32)
            });
            let wa = win::work_area_for_rect(b);
            let mut dist = [
                (b.x - wa.x).abs(),
                (wa.x + wa.w - b.right()).abs(),
                (b.y - wa.y).abs(),
                (wa.y + wa.h - b.bottom()).abs(),
            ];
            let mut best = 0usize;
            for k in 1..4 {
                if dist[k] < dist[best] {
                    best = k;
                }
            }
            let edge = EDGES[best];
            let n = &mut self.notes[idx];
            n.edge = Some(edge.to_string());
            n.dock_offset = if is_side_edge(edge) { b.y as f64 } else { b.x as f64 };
            n.auto_hide = true;
            n.pinned = false;
            n.expanded = true;
            let eb = expanded_bounds(n);
            n.dock_offset = if is_side_edge(edge) { eb.y as f64 } else { eb.x as f64 };
            let _ = &mut dist;
        }
        {
            let n = &mut self.notes[idx];
            n.leave_deadline = None;
            n.editing = false;
            n.expanded = true;
            n.pinned = false;
            n.auto_hide = true;
        }
        self.collapse(idx);
        self.save_note(idx);
        self.broadcast(idx);
    }

    pub fn start_drag(&mut self, idx: usize) {
        if idx >= self.notes.len() {
            return;
        }
        let hwnd = hwnd_of(&self.notes[idx]);
        if hwnd == 0 || self.notes[idx].resizing {
            return;
        }
        self.notes[idx].anim = None;
        let was_collapsed = self.notes[idx].edge.is_some() && !self.notes[idx].expanded;
        if was_collapsed {
            let eb = expanded_bounds(&self.notes[idx]);
            win::set_bounds(hwnd, eb);
            self.notes[idx].expanded = true;
            self.notes[idx].collapsing = false;
            self.set_ignore(idx, false);
            self.broadcast(idx);
        }
        if std::env::var("EP_DEBUG").is_ok() { eprintln!("[drag-start] {} edge={:?} collapsed={} cursor={:?}", self.notes[idx].id, self.notes[idx].edge, was_collapsed, win::cursor()); }
        self.notes[idx].edge = None;
        self.notes[idx].leave_deadline = None;
        let cur = win::cursor();
        let b = win::window_rect(hwnd).unwrap_or_default();
        let n = &mut self.notes[idx];
        n.dragging = true;
        n.drag_start_cursor = (cur.x, cur.y);
        n.drag_start_bounds = b;
        n.drag_current = b;
        n.last_cursor = (cur.x, cur.y);
    }

    pub fn finish_drag(&mut self, idx: usize) {
        if idx >= self.notes.len() || !self.notes[idx].dragging {
            return;
        }
        self.notes[idx].dragging = false;
        let bounds = self.notes[idx].drag_current;
        if bounds.w <= 0 || bounds.h <= 0 {
            return;
        }
        let (cx, cy) = self.notes[idx].last_cursor;
        if std::env::var("EP_DEBUG").is_ok() { eprintln!("[drag-end] {} bounds={:?} cursor=({},{})", self.notes[idx].id, bounds, cx, cy); }
        let wa = win::work_area_for_rect(bounds);
        let dw = [
            bounds.x - wa.x,
            wa.x + wa.w - bounds.right(),
            bounds.y - wa.y,
            wa.y + wa.h - bounds.bottom(),
        ];
        let dc = [
            cx - wa.x,
            wa.x + wa.w - cx,
            cy - wa.y,
            wa.y + wa.h - cy,
        ];
        let mut best_dist = f64::INFINITY;
        let mut best_edge: Option<&str> = None;
        for k in 0..4 {
            let w_near = dw[k] as f64 >= -(SNAP as f64) * 2.0 && dw[k] as f64 <= SNAP as f64;
            let c_near = dc[k] as f64 >= -(SNAP as f64) * 2.0 && dc[k] as f64 <= SNAP as f64;
            if w_near || c_near {
                let sw = if w_near { dw[k].max(0) as f64 } else { f64::INFINITY };
                let sc = if c_near { dc[k].max(0) as f64 } else { f64::INFINITY };
                let score = sw.min(sc);
                if score < best_dist {
                    best_dist = score;
                    best_edge = Some(EDGES[k]);
                }
            }
        }
        if let Some(edge) = best_edge {
            {
                let n = &mut self.notes[idx];
                n.edge = Some(edge.to_string());
                n.dock_offset = if is_side_edge(edge) { bounds.y as f64 } else { bounds.x as f64 };
                n.auto_hide = true;
                n.pinned = false;
                n.expanded = true;
                n.width = (bounds.w as f64).min(wa.w as f64);
                n.height = (bounds.h as f64).min(wa.h as f64);
                let eb = expanded_bounds(n);
                n.dock_offset = if is_side_edge(edge) { eb.y as f64 } else { eb.x as f64 };
                n.width = eb.w as f64;
                n.height = eb.h as f64;
            }
            let eb = expanded_bounds(&self.notes[idx]);
            self.set_ignore(idx, false);
            self.animate_bounds(idx, eb, ANIM_MS, AnimDone::None);
        } else {
            let nx = clamp_int(bounds.x, wa.x - bounds.w + 80, wa.x + wa.w - 80);
            let ny = clamp_int(bounds.y, wa.y, wa.y + wa.h - 40);
            {
                let n = &mut self.notes[idx];
                n.edge = None;
                n.expanded = true;
                n.x = nx as f64;
                n.y = ny as f64;
                n.width = bounds.w as f64;
                n.height = bounds.h as f64;
            }
            let hwnd = hwnd_of(&self.notes[idx]);
            win::set_bounds(hwnd, RectI::new(nx, ny, bounds.w, bounds.h));
            self.set_ignore(idx, false);
        }
        self.save_note(idx);
        self.broadcast(idx);
    }

    pub fn start_resize(&mut self, idx: usize, dir: &str) {
        if idx >= self.notes.len() {
            return;
        }
        let valid = matches!(dir, "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw");
        if !valid || self.notes[idx].dragging {
            return;
        }
        let hwnd = hwnd_of(&self.notes[idx]);
        if hwnd == 0 {
            return;
        }
        self.notes[idx].anim = None;
        let cur = win::cursor();
        let b = win::window_rect(hwnd).unwrap_or_default();
        let n = &mut self.notes[idx];
        n.resizing = true;
        n.resize_dir = dir.to_string();
        n.resize_start_cursor = (cur.x, cur.y);
        n.resize_start_bounds = b;
        n.resize_current = b;
        n.leave_deadline = None;
    }

    pub fn finish_resize(&mut self, idx: usize) {
        if idx >= self.notes.len() || !self.notes[idx].resizing {
            return;
        }
        self.notes[idx].resizing = false;
        let b = self.notes[idx].resize_current;
        if b.w <= 0 || b.h <= 0 {
            return;
        }
        if self.notes[idx].edge.is_some() {
            {
                let n = &mut self.notes[idx];
                n.width = b.w as f64;
                n.height = b.h as f64;
                n.dock_offset = if is_side_edge(n.edge.as_deref().unwrap_or("left")) { b.y as f64 } else { b.x as f64 };
            }
            let eb = expanded_bounds(&self.notes[idx]);
            {
                let n = &mut self.notes[idx];
                n.dock_offset = if is_side_edge(n.edge.as_deref().unwrap_or("left")) { eb.y as f64 } else { eb.x as f64 };
            }
            let hwnd = hwnd_of(&self.notes[idx]);
            win::set_bounds(hwnd, eb);
        } else {
            {
                let n = &mut self.notes[idx];
                n.x = b.x as f64;
                n.y = b.y as f64;
                n.width = b.w as f64;
                n.height = b.h as f64;
            }
            let hwnd = hwnd_of(&self.notes[idx]);
            win::set_bounds(hwnd, b);
        }
        self.save_note(idx);
        self.broadcast(idx);
    }

    // -----------------------------------------------------------------------
    // Note CRUD
    // -----------------------------------------------------------------------
    pub fn create_window(&mut self, idx: usize, initial: bool) {
        if idx >= self.notes.len() {
            return;
        }
        if initial {
            let n = &mut self.notes[idx];
            let start_collapsed = n.edge.is_some() && n.auto_hide && !n.pinned;
            n.expanded = !start_collapsed;
        }
        let (label, title, x, y, w, h) = {
            let n = &self.notes[idx];
            (
                n.window_label(),
                n.title.clone(),
                n.x,
                n.y,
                n.width,
                n.height,
            )
        };
        if self.app.get_webview_window(&label).is_some() {
            return;
        }
        let url = WebviewUrl::App("index.html".into());
        let builder = WebviewWindowBuilder::new(&self.app, &label, url)
            .title(if title.is_empty() { "提词便签" } else { &title })
            .decorations(false)
            .transparent(true)
            .always_on_top(true)
            .skip_taskbar(true)
            .shadow(false)
            .resizable(false)
            .focused(false)
            .visible(true)
            .inner_size(w, h)
            .position(x, y);
        match builder.build() {
            Ok(win) => {
                self.notes[idx].win = Some(win);
                self.apply_geometry(idx);
            }
            Err(e) => eprintln!("[create_window] {}", e),
        }
    }

    pub fn create_note(&mut self) -> String {
        self.create_note_internal("新便签", "", "edit", 460.0, 440.0)
    }

    pub fn create_note_internal(
        &mut self,
        title: &str,
        content: &str,
        mode: &str,
        width: f64,
        height: f64,
    ) -> String {
        let wa = win::work_area_for_point(0, 0);
        let count = self.new_note_counter;
        self.new_note_counter += 1;
        let w = width.round() as i32;
        let h = height.round() as i32;
        let x = wa.x + (wa.w - w) / 2 + ((count % 5) as i32 - 2) * 28;
        let y = wa.y + (wa.h - h) / 2 + ((count % 5) as i32 - 2) * 24;
        let id = gen_uuid();
        let mut note = Note::new(&id);
        note.title = if title.trim().is_empty() { "新便签".into() } else { title.to_string() };
        note.content = content.to_string();
        note.x = x as f64;
        note.y = y as f64;
        note.width = width;
        note.height = height;
        note.edge = None;
        note.auto_hide = true;
        note.pinned = false;
        note.opacity = 0.9;
        note.bg_color = "#fffdf3".into();
        note.font_size = 18.0;
        note.line_height = 1.75;
        note.content_protection = true;
        note.mode = if mode == "edit" { "edit".into() } else { "preview".into() };
        normalize_note(&mut note, wa);
        self.notes.push(note);
        let idx = self.notes.len() - 1;
        self.save_note(idx);
        self.create_window(idx, false);
        self.notes[idx].id.clone()
    }

    pub fn seed_welcome(&mut self) {
        if !self.notes.is_empty() {
            return;
        }
        let content = "# 视频会议提词便签\n\n这张欢迎便签来自 **Tauri v2 + Rust + 系统 WebView2** 版本：界面与交互沿用原有渲染层（HTML/CSS/JS + CodeMirror 6 + markdown-it），外壳改由 Rust 实现，不再打包 Chromium。\n\n## 使用提示\n\n- **贴边收纳**：按住顶部栏拖动便签，靠近屏幕任意边缘松手即可吸附。\n- **自动隐藏**：贴边后默认开启“自动隐藏”，只留一条 14px 的触发条。\n- **调整大小**：拖动便签四周 / 四角的边缘即可；尺寸和位置会自动记住。\n- **透明度**：点击工具栏的 🎨 按钮，可任意调节背景透明度、背景色和字号。\n- **Markdown**：双击预览区域进入编辑；点击工具栏的“编辑 / 预览”切换。\n- **搜索**：预览时按 Ctrl+F 高亮并跳到匹配处；编辑时 Ctrl+F 打开编辑器搜索面板。\n- **防共享捕获**：默认开启，本窗口不会出现在屏幕共享 / 录屏画面中（Windows 10 2004+）。\n- **多张便签**：工具栏 ➕ 新建，可分别吸附在不同侧边。\n- **AI 友好**：便签存为 Markdown 文件；「⋯」菜单可复制 AI 提词稿提示词；内置本地 AI 接口与 ep 命令行（详见 AI_GUIDE.md）。\n- **超链接**：默认禁止点击打开；需要时在 🎨 设置里勾选「允许点击打开超链接」。\n\n> 卡词时看一眼：先给结论，再讲三点理由，最后给出下一步行动。\n\n1. 今天的目标是……\n2. 关键数据：转化率 **提升 18%**，留存率 `41.2%`\n3. 下一步计划\n\n| 阶段 | 时间 | 负责人 |\n| --- | --- | --- |\n| 调研 | 第 1 周 | 产品 |\n| 开发 | 第 2-3 周 | 研发 |\n\n- [ ] 会前检查麦克风\n- [x] 打开提词便签\n- [ ] 确认共享的是单个窗口\n\n示例链接：[example.com](https://example.com)（默认禁止点击，可在 🎨 设置里开启）\n\n```js\nconsole.log('祝你演讲顺利！');\n```\n";
        let wa = win::work_area_for_point(0, 0);
        let mut note = Note::new(&gen_uuid());
        note.title = "视频会议提词便签".into();
        note.content = content.into();
        note.x = (wa.x + (wa.w - 460) / 2) as f64;
        note.y = (wa.y + (wa.h - 480) / 2) as f64;
        note.width = 460.0;
        note.height = 480.0;
        note.edge = Some("right".into());
        note.dock_offset = (wa.y + 110) as f64;
        note.auto_hide = false;
        note.pinned = true;
        note.opacity = 0.92;
        note.bg_color = "#fffdf3".into();
        note.font_size = 18.0;
        note.line_height = 1.75;
        note.content_protection = true;
        note.mode = "preview".into();
        normalize_note(&mut note, wa);
        self.notes.push(note);
        let idx = self.notes.len() - 1;
        self.save_note(idx);
    }

    pub fn dock_note(&mut self, idx: usize, edge: &str) -> bool {
        if idx >= self.notes.len() || !is_edge(edge) {
            return false;
        }
        let hwnd = hwnd_of(&self.notes[idx]);
        if hwnd == 0 {
            return false;
        }
        let b = if self.notes[idx].edge.is_some() {
            expanded_bounds(&self.notes[idx])
        } else {
            win::window_rect(hwnd).unwrap_or_else(|| {
                let n = &self.notes[idx];
                RectI::new(n.x.round() as i32, n.y.round() as i32, n.width.round() as i32, n.height.round() as i32)
            })
        };
        let wa = win::work_area_for_rect(b);
        {
            let n = &mut self.notes[idx];
            n.width = n.width.min(wa.w as f64);
            n.height = n.height.min(wa.h as f64);
            n.edge = Some(edge.to_string());
            n.dock_offset = if is_side_edge(edge) { b.y as f64 } else { b.x as f64 };
        }
        let eb = expanded_bounds(&self.notes[idx]);
        {
            let n = &mut self.notes[idx];
            n.dock_offset = if is_side_edge(edge) { eb.y as f64 } else { eb.x as f64 };
            n.auto_hide = true;
            n.pinned = false;
            n.focus_hold_until = 0;
            n.expanded = true;
            n.collapsing = false;
        }
        self.set_ignore(idx, false);
        self.animate_bounds(idx, eb, ANIM_MS, AnimDone::None);
        self.save_note(idx);
        self.broadcast(idx);
        true
    }

    pub fn undock_note(&mut self, idx: usize) {
        if idx >= self.notes.len() {
            return;
        }
        let hwnd = hwnd_of(&self.notes[idx]);
        if hwnd == 0 {
            return;
        }
        let b = if self.notes[idx].edge.is_some() {
            expanded_bounds(&self.notes[idx])
        } else {
            win::window_rect(hwnd).unwrap_or_default()
        };
        let wa = win::work_area_for_rect(b);
        let nx = clamp_int(b.x, wa.x - b.w + 100, wa.x + wa.w - 100);
        let ny = clamp_int(b.y, wa.y, wa.y + wa.h - 60);
        {
            let n = &mut self.notes[idx];
            n.edge = None;
            n.expanded = true;
            n.focus_hold_until = 0;
            n.x = nx as f64;
            n.y = ny as f64;
            n.width = b.w as f64;
            n.height = b.h as f64;
        }
        self.animate_bounds(idx, RectI::new(nx, ny, b.w, b.h), ANIM_MS, AnimDone::None);
        self.set_ignore(idx, false);
        self.save_note(idx);
        self.broadcast(idx);
    }

    pub fn remove_note(&mut self, idx: usize) {
        if idx >= self.notes.len() {
            return;
        }
        let note = self.notes.remove(idx);
        let _ = fs::remove_file(self.note_path(&note.id));
        let _ = fs::remove_file(self.notes_dir.join(format!("{}.json", note.id)));
        if let Some(w) = note.win {
            let _ = w.destroy();
        }
        self.update_tray_menu();
    }

    pub fn show_all(&mut self) {
        for idx in 0..self.notes.len() {
            if self.notes[idx].win.is_none() {
                continue;
            }
            if self.notes[idx].edge.is_some() {
                self.notes[idx].pinned = false;
                self.expand(idx);
            } else if let Some(w) = &self.notes[idx].win {
                let _ = w.show();
            }
        }
        self.update_tray_menu();
    }

    pub fn collapse_all(&mut self) {
        for idx in 0..self.notes.len() {
            if self.notes[idx].win.is_none() {
                continue;
            }
            if self.notes[idx].edge.is_some() {
                self.collapse(idx);
            } else if let Some(w) = &self.notes[idx].win {
                let _ = w.hide();
            }
        }
        self.update_tray_menu();
    }

    pub fn open_panel(&mut self, panel: &str) {
        let cmd = if panel == "appearance" { "open-appearance" } else { "open-settings" };
        for idx in 0..self.notes.len() {
            if self.notes[idx].win.is_none() {
                continue;
            }
            if self.notes[idx].edge.is_some() && !self.notes[idx].expanded {
                self.notes[idx].focus_hold_until = now_ms() + 5000;
                self.set_ignore(idx, false);
                self.expand(idx);
            }
            self.emit_command(idx, json!({ "type": cmd }));
        }
    }

    pub fn update_note_fields(&mut self, idx: usize, patch: &Map<String, Value>) {
        if idx >= self.notes.len() {
            return;
        }
        let has = |k: &str| patch.contains_key(k);
        {
            let n = &mut self.notes[idx];
            if has("title") {
                if let Some(s) = v_str(patch.get("title")) {
                    if !s.trim().is_empty() {
                        let t = s.trim();
                        n.title = t.chars().take(60).collect();
                    }
                }
            }
            if has("opacity") {
                n.opacity = clamp(v_f64(patch.get("opacity"), n.opacity), 0.0, 1.0);
            }
            if has("fontSize") {
                n.font_size = clamp(v_f64(patch.get("fontSize"), n.font_size), 12.0, 40.0);
            }
            if has("lineHeight") {
                n.line_height = clamp(v_f64(patch.get("lineHeight"), n.line_height), 1.2, 2.6);
            }
            if has("bgColor") {
                if let Some(s) = v_str(patch.get("bgColor")) {
                    if is_hex_color(&s) {
                        n.bg_color = s;
                    }
                }
            }
            if has("textMode") {
                if let Some(s) = v_str(patch.get("textMode")) {
                    if s == "auto" || s == "dark" || s == "light" {
                        n.text_mode = s;
                    }
                }
            }
            if has("mode") {
                if let Some(s) = v_str(patch.get("mode")) {
                    n.mode = if s == "edit" { "edit".into() } else { "preview".into() };
                }
            }
            if has("autoHide") {
                n.auto_hide = v_bool(patch.get("autoHide"), n.auto_hide);
            }
            if has("pinned") {
                n.pinned = v_bool(patch.get("pinned"), n.pinned);
            }
            if has("contentProtection") {
                n.content_protection = v_bool(patch.get("contentProtection"), n.content_protection);
            }
            if has("allowLinks") {
                n.allow_links = v_bool(patch.get("allowLinks"), false);
            }
            if has("collapseDelay") {
                n.collapse_delay = normalize_collapse_delay(patch.get("collapseDelay"));
            }
            if has("hideHandleTitle") {
                n.hide_handle_title = v_bool(patch.get("hideHandleTitle"), false);
            }
            if has("handleColor") {
                if let Some(s) = v_str(patch.get("handleColor")) {
                    if is_hex_color(&s) {
                        n.handle_color = s;
                    }
                }
            }
            if has("hideToolbar") {
                n.hide_toolbar = v_bool(patch.get("hideToolbar"), false);
            }
            if has("collapseAnimMs") {
                n.collapse_anim_ms = normalize_anim_ms(patch.get("collapseAnimMs"));
            }
            if has("expandAnimMs") {
                n.expand_anim_ms = normalize_anim_ms(patch.get("expandAnimMs"));
            }
            if has("pinned") && n.pinned {
                n.auto_hide = false;
                n.focus_hold_until = 0;
            }
            if has("autoHide") && n.auto_hide && !n.pinned {
                n.expanded = true;
            }
        }
        let hwnd = hwnd_of(&self.notes[idx]);
        if hwnd != 0 {
            let cp = self.notes[idx].content_protection;
            win::set_content_protection(hwnd, cp);
        }
        if has("pinned") && self.notes[idx].pinned {
            self.expand(idx);
        }
        if let Some(w) = &self.notes[idx].win {
            let _ = w.set_title(&self.notes[idx].title);
        }
    }

    pub fn focus_note(&mut self, idx: usize, text: &str, occurrence: i64, highlight_ms: i64) -> (bool, usize, i64) {
        if idx >= self.notes.len() || text.is_empty() {
            return (false, 0, 1);
        }
        let hay = self.notes[idx].content.to_lowercase();
        let needle = text.to_lowercase();
        let mut count = 0usize;
        let mut from = 0usize;
        let hay_bytes = hay.as_bytes();
        let needle_len = needle.len().max(1);
        if !needle.is_empty() {
            while from <= hay.len() {
                match hay[from..].find(&needle) {
                    Some(pos) => {
                        count += 1;
                        let mut next = from + pos + needle_len;
                        if next > hay.len() {
                            next = hay.len();
                        }
                        if next == from {
                            next += 1;
                        }
                        from = next;
                    }
                    None => break,
                }
            }
        }
        let _ = hay_bytes;
        if count == 0 {
            return (false, 0, 1);
        }
        let occ = occurrence.max(1).min(count as i64);
        if self.notes[idx].win.is_some() {
            self.emit_command(
                idx,
                json!({ "type": "focus", "text": text, "occurrence": occ, "highlightMs": highlight_ms }),
            );
            if self.notes[idx].edge.is_some() {
                self.notes[idx].focus_hold_until = now_ms() + highlight_ms;
                self.set_ignore(idx, false);
                if !self.notes[idx].expanded {
                    self.expand(idx);
                } else {
                    self.broadcast(idx);
                }
            }
        }
        (true, count, occ)
    }

    // -----------------------------------------------------------------------
    // Config / token / api-info / tray
    // -----------------------------------------------------------------------
    pub fn read_config(&self) -> Config {
        let mut cfg = Config { api_enabled: true, api_port: 17890 };
        if let Ok(text) = fs::read_to_string(&self.config_path) {
            if let Ok(Value::Object(m)) = serde_json::from_str::<Value>(&text) {
                if let Some(v) = m.get("apiEnabled") {
                    cfg.api_enabled = v_bool(Some(v), true);
                }
                if let Some(v) = m.get("apiPort") {
                    let p = v_f64(Some(v), 17890.0);
                    if (1024.0..=65535.0).contains(&p) {
                        cfg.api_port = p as u16;
                    }
                }
            }
        }
        cfg
    }

    pub fn write_config(&self, cfg: &Config) {
        let _ = fs::create_dir_all(&self.base_dir);
        let text = format!(
            "{{\n  \"apiEnabled\": {},\n  \"apiPort\": {}\n}}",
            cfg.api_enabled, cfg.api_port
        );
        let _ = fs::write(&self.config_path, text.as_bytes());
    }

    pub fn ensure_token(&mut self) -> String {
        if let Ok(t) = fs::read_to_string(&self.token_path) {
            let t = t.trim().to_string();
            if t.len() >= 16 {
                self.api_token = t.clone();
                return t;
            }
        }
        let mut token = String::new();
        for i in 0..3u64 {
            let mut h = std::collections::hash_map::RandomState::new().build_hasher();
            (i, now_ms(), std::process::id()).hash(&mut h);
            let v = h.finish();
            let v2 = h.finish().rotate_left(17);
            token.push_str(&format!("{:016x}{:016x}", v, v2));
        }
        let token = token.chars().take(48).collect::<String>();
        let _ = fs::create_dir_all(&self.base_dir);
        let _ = fs::write(&self.token_path, token.as_bytes());
        self.api_token = token.clone();
        token
    }

    pub fn write_api_info(&self) {
        let text = format!(
            "{{\n  \"app\": \"EdgePrompter\",\n  \"port\": {},\n  \"token\": {},\n  \"pid\": {},\n  \"dataDir\": {},\n  \"startedAt\": {}\n}}\n",
            self.api_port,
            serde_json::to_string(&self.api_token).unwrap_or_else(|_| "\"\"".into()),
            std::process::id(),
            serde_json::to_string(&self.notes_dir.to_string_lossy()).unwrap_or_else(|_| "\"\"".into()),
            now_ms()
        );
        let _ = fs::write(&self.api_info_path, text.as_bytes());
    }

    pub fn remove_api_info(&self) {
        let _ = fs::remove_file(&self.api_info_path);
    }

    pub fn start_api(&mut self) {
        if self.api_running {
            return;
        }
        let _ = fs::create_dir_all(&self.base_dir);
        self.ensure_token();
        let cfg = self.read_config();
        let mut preferred = cfg.api_port;
        if let Ok(p) = std::env::var("EP_API_PORT") {
            if let Ok(v) = p.trim().parse::<u16>() {
                if v > 0 {
                    preferred = v;
                }
            }
        }
        match crate::api::start(&self.app, preferred, 20) {
            Some((port, stop)) => {
                self.api_port = port;
                self.api_running = true;
                self.api_handle = Some(ApiHandle { stop });
                self.write_api_info();
                self.update_tray_menu();
                for i in 0..self.notes.len() {
                    self.broadcast(i);
                }
            }
            None => {
                eprintln!("[api] start failed");
            }
        }
    }

    pub fn stop_api(&mut self) {
        if let Some(h) = self.api_handle.take() {
            h.stop.store(true, Ordering::Relaxed);
        }
        self.api_running = false;
        self.api_port = 0;
        self.remove_api_info();
        self.update_tray_menu();
        for i in 0..self.notes.len() {
            self.broadcast(i);
        }
    }

    pub fn set_api_enabled(&mut self, enabled: bool) {
        let mut cfg = self.read_config();
        cfg.api_enabled = enabled;
        self.write_config(&cfg);
        if enabled {
            self.start_api();
        } else {
            self.stop_api();
        }
    }

    pub fn build_tray_menu(&self) -> Option<Menu<tauri::Wry>> {
        let app = &self.app;
        let new_item = MenuItem::with_id(app, "new", "新建便签", true, Some("Control+Alt+N")).ok()?;
        let import_item = MenuItem::with_id(app, "import", "导入 Markdown…", true, None::<&str>).ok()?;
        let prompt_item = MenuItem::with_id(app, "prompt", "复制 AI 提词稿提示词", true, None::<&str>).ok()?;
        let sep1 = PredefinedMenuItem::separator(app).ok()?;
        let show_all_item = MenuItem::with_id(app, "show-all", "展开全部便签", true, None::<&str>).ok()?;
        let collapse_all_item = MenuItem::with_id(app, "collapse-all", "收起全部便签", true, None::<&str>).ok()?;
        let sep2 = PredefinedMenuItem::separator(app).ok()?;
        let api_label = if self.api_running {
            format!("关闭本地 AI 接口 (127.0.0.1:{})", self.api_port)
        } else {
            "开启本地 AI 接口 (127.0.0.1)".to_string()
        };
        let api_item = MenuItem::with_id(app, "api", api_label, true, None::<&str>).ok()?;
        let appearance_item = MenuItem::with_id(app, "appearance", "外观与颜色…", true, None::<&str>).ok()?;
        let settings_item = MenuItem::with_id(app, "settings", "便签设置…", true, None::<&str>).ok()?;
        let data_item = MenuItem::with_id(app, "data", "打开数据文件夹", true, None::<&str>).ok()?;
        let sep3 = PredefinedMenuItem::separator(app).ok()?;
        let quit_item = MenuItem::with_id(app, "quit", "退出", true, None::<&str>).ok()?;
        Menu::with_items(
            app,
            &[
                &new_item,
                &import_item,
                &prompt_item,
                &sep1,
                &show_all_item,
                &collapse_all_item,
                &sep2,
                &api_item,
                &appearance_item,
                &settings_item,
                &data_item,
                &sep3,
                &quit_item,
            ],
        )
        .ok()
    }

    pub fn update_tray_menu(&mut self) {
        if let Some(menu) = self.build_tray_menu() {
            if let Some(tray) = &self.tray {
                let _ = tray.set_menu(Some(menu));
            }
        }
    }

    pub fn quit(&mut self) {
        if self.quitting {
            return;
        }
        self.quitting = true;
        for idx in 0..self.notes.len() {
            let hwnd = hwnd_of(&self.notes[idx]);
            if hwnd != 0 && self.notes[idx].edge.is_none() {
                if let Some(b) = win::window_rect(hwnd) {
                    if b.w > 0 && b.h > 0 {
                        let n = &mut self.notes[idx];
                        n.x = b.x as f64;
                        n.y = b.y as f64;
                        n.width = b.w as f64;
                        n.height = b.h as f64;
                    }
                }
            }
            self.save_note(idx);
        }
        self.watch_stop.store(true, Ordering::Relaxed);
        if let Some(h) = self.api_handle.take() {
            h.stop.store(true, Ordering::Relaxed);
        }
        self.api_running = false;
        self.remove_api_info();
        for idx in 0..self.notes.len() {
            if let Some(w) = &self.notes[idx].win {
                let _ = w.destroy();
            }
        }
        self.app.exit(0);
    }
}

// ---------------------------------------------------------------------------
// Tracking tick (called every 16ms from the timer thread)
// ---------------------------------------------------------------------------
pub fn tick(st: &mut AppState) {
    let cur = win::cursor();
    let left_down = win::left_button_down();
    let now = now_ms();
    let count = st.notes.len();

    // resizing
    for i in 0..count {
        if !st.notes[i].resizing {
            continue;
        }
        let hwnd = hwnd_of(&st.notes[i]);
        if hwnd == 0 {
            continue;
        }
        let dx = cur.x - st.notes[i].resize_start_cursor.0;
        let dy = cur.y - st.notes[i].resize_start_cursor.1;
        let sb = st.notes[i].resize_start_bounds;
        let dir = st.notes[i].resize_dir.clone();
        let (mut x, mut y, mut w, mut h) = (sb.x, sb.y, sb.w, sb.h);
        if dir.contains('e') {
            w = sb.w + dx;
        }
        if dir.contains('s') {
            h = sb.h + dy;
        }
        if dir.contains('w') {
            w = sb.w - dx;
            x = sb.x + dx;
        }
        if dir.contains('n') {
            h = sb.h - dy;
            y = sb.y + dy;
        }
        if (w as f64) < MIN_W {
            if dir.contains('w') {
                x = sb.x + sb.w - MIN_W as i32;
            }
            w = MIN_W as i32;
        }
        if (h as f64) < MIN_H {
            if dir.contains('n') {
                y = sb.y + sb.h - MIN_H as i32;
            }
            h = MIN_H as i32;
        }
        let wa = win::work_area_for_rect(RectI::new(x + w / 2, y + h / 2, 1, 1));
        w = w.min(wa.w);
        h = h.min(wa.h);
        let nb = RectI::new(x, y, w, h);
        st.notes[i].resize_current = nb;
        win::set_bounds(hwnd, nb);
    }

    // dragging
    for i in 0..count {
        if !st.notes[i].dragging {
            continue;
        }
        let hwnd = hwnd_of(&st.notes[i]);
        if hwnd == 0 {
            continue;
        }
        let dx = cur.x - st.notes[i].drag_start_cursor.0;
        let dy = cur.y - st.notes[i].drag_start_cursor.1;
        let sb = st.notes[i].drag_start_bounds;
        let nb = RectI::new(sb.x + dx, sb.y + dy, sb.w, sb.h);
        st.notes[i].drag_current = nb;
        st.notes[i].last_cursor = (cur.x, cur.y);
        win::set_bounds(hwnd, nb);
    }

    if !left_down {
        for i in 0..count {
            if st.notes[i].dragging {
                st.finish_drag(i);
            }
            if st.notes[i].resizing {
                st.finish_resize(i);
            }
        }
    }

    // animations
    for i in 0..count {
        let anim = st.notes[i].anim.clone();
        if let Some(a) = anim {
            let hwnd = hwnd_of(&st.notes[i]);
            if hwnd == 0 {
                st.notes[i].anim = None;
                continue;
            }
            let t = ((now - a.start_ms) as f64 / (a.ms.max(1) as f64)).min(1.0);
            let e = 1.0 - (1.0 - t).powi(3);
            let lerp = |f: i32, tt: i32| -> i32 { (f as f64 + (tt - f) as f64 * e).round() as i32 };
            let cur_b = RectI::new(
                lerp(a.from.x, a.target.x),
                lerp(a.from.y, a.target.y),
                lerp(a.from.w, a.target.w).max(1),
                lerp(a.from.h, a.target.h).max(1),
            );
            win::set_bounds(hwnd, cur_b);
            if t >= 1.0 {
                st.notes[i].anim = None;
                st.finish_anim(i, a.on_done);
            }
        }
    }

    // hover logic
    for i in 0..count {
        let hwnd = hwnd_of(&st.notes[i]);
        if hwnd == 0 || st.notes[i].dragging || st.notes[i].resizing {
            continue;
        }
        if st.notes[i].edge.is_none() {
            continue;
        }
        if !st.notes[i].expanded {
            if !st.notes[i].auto_hide || st.notes[i].pinned {
                st.expand(i);
                continue;
            }
            if handle_rect(&st.notes[i]).contains(cur) {
                st.expand(i);
            }
            continue;
        }
        if !st.notes[i].should_collapse() {
            st.notes[i].leave_deadline = None;
            continue;
        }
        let hold = st.notes[i].focus_hold_until;
        if st.notes[i].editing || st.notes[i].ui_lock || (hold > 0 && now < hold) {
            st.notes[i].leave_deadline = None;
            continue;
        }
        let eb = expanded_bounds(&st.notes[i]).inflate(2);
        if eb.contains(cur) {
            st.notes[i].leave_deadline = None;
        } else if st.notes[i].leave_deadline.is_none() {
            let delay = st.notes[i].collapse_delay;
            st.notes[i].leave_deadline = Some(now + delay);
        } else if let Some(dl) = st.notes[i].leave_deadline {
            if now >= dl {
                st.notes[i].leave_deadline = None;
                let ok = {
                    let n = &st.notes[i];
                    n.expanded && !n.editing && !n.ui_lock && !n.dragging && !n.resizing && !n.pinned
                };
                if ok {
                    let p = win::cursor();
                    let b = expanded_bounds(&st.notes[i]).inflate(2);
                    if !b.contains(p) {
                        st.collapse(i);
                    }
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Background threads: tracking timer, file watcher
// ---------------------------------------------------------------------------
pub fn spawn_tracking_thread(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(16));
        {
            let shared = app.state::<Shared>();
            let mut guard = match shared.inner.lock() {
                Ok(g) => g,
                Err(p) => p.into_inner(),
            };
            if guard.quitting {
                break;
            }
            tick(&mut guard);
        }
    });
}

pub fn spawn_watcher_thread(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(300));
        {
            let shared = app.state::<Shared>();
            let mut guard = match shared.inner.lock() {
                Ok(g) => g,
                Err(p) => p.into_inner(),
            };
            if guard.quitting || guard.watch_stop.load(Ordering::Relaxed) {
                break;
            }
            guard.scan_notes_dir();
        }
    });
}
