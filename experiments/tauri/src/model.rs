use serde_json::{json, Map, Value};
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use tauri::WebviewWindow;

use crate::win::RectI;

pub const TAB: i32 = 14;
pub const HANDLE_LEN: i32 = 150;
pub const SNAP: i32 = 20;
pub const MIN_W: f64 = 280.0;
pub const MIN_H: f64 = 180.0;
pub const COLLAPSE_DELAY: i64 = 450;
pub const COLLAPSE_DELAY_MIN: i64 = 100;
pub const COLLAPSE_DELAY_MAX: i64 = 5000;
pub const ANIM_MS: i64 = 170;
pub const ANIM_MS_MAX: i64 = 1000;
pub const DEFAULT_HANDLE_COLOR: &str = "#2563eb";

pub const EDGES: [&str; 4] = ["left", "right", "top", "bottom"];

pub fn is_edge(e: &str) -> bool {
    EDGES.contains(&e)
}

pub fn is_side_edge(e: &str) -> bool {
    e == "left" || e == "right"
}

#[derive(Clone, Debug)]
pub enum AnimDone {
    None,
    Collapse,
}

#[derive(Clone, Debug)]
pub struct AnimState {
    pub from: RectI,
    pub target: RectI,
    pub start_ms: i64,
    pub ms: i64,
    pub on_done: AnimDone,
}

#[derive(Clone)]
pub struct Note {
    pub id: String,
    pub title: String,
    pub content: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub edge: Option<String>,
    pub dock_offset: f64,
    pub auto_hide: bool,
    pub pinned: bool,
    pub opacity: f64,
    pub bg_color: String,
    pub text_mode: String,
    pub font_size: f64,
    pub line_height: f64,
    pub content_protection: bool,
    pub allow_links: bool,
    pub collapse_delay: i64,
    pub collapse_anim_ms: i64,
    pub expand_anim_ms: i64,
    pub hide_handle_title: bool,
    pub handle_color: String,
    pub hide_toolbar: bool,
    pub mode: String,
    pub updated_at: i64,

    // runtime only
    pub win: Option<WebviewWindow>,
    pub expanded: bool,
    pub collapsing: bool,
    pub editing: bool,
    pub ui_lock: bool,
    pub dragging: bool,
    pub resizing: bool,
    pub resize_dir: String,
    pub focus_hold_until: i64,
    pub saved_hash: Option<String>,
    pub leave_deadline: Option<i64>,
    pub anim: Option<AnimState>,
    pub drag_start_cursor: (i32, i32),
    pub drag_start_bounds: RectI,
    pub drag_current: RectI,
    pub last_cursor: (i32, i32),
    pub resize_start_cursor: (i32, i32),
    pub resize_start_bounds: RectI,
    pub resize_current: RectI,
}

impl Note {
    pub fn new(id: &str) -> Self {
        Note {
            id: id.to_string(),
            title: "未命名便签".into(),
            content: String::new(),
            x: 120.0,
            y: 90.0,
            width: 460.0,
            height: 440.0,
            edge: None,
            dock_offset: 80.0,
            auto_hide: true,
            pinned: false,
            opacity: 0.9,
            bg_color: "#fffdf3".into(),
            text_mode: "auto".into(),
            font_size: 18.0,
            line_height: 1.75,
            content_protection: true,
            allow_links: false,
            collapse_delay: COLLAPSE_DELAY,
            collapse_anim_ms: ANIM_MS,
            expand_anim_ms: ANIM_MS,
            hide_handle_title: false,
            handle_color: DEFAULT_HANDLE_COLOR.into(),
            hide_toolbar: false,
            mode: "preview".into(),
            updated_at: 0,

            win: None,
            expanded: true,
            collapsing: false,
            editing: false,
            ui_lock: false,
            dragging: false,
            resizing: false,
            resize_dir: String::new(),
            focus_hold_until: 0,
            saved_hash: None,
            leave_deadline: None,
            anim: None,
            drag_start_cursor: (0, 0),
            drag_start_bounds: RectI::default(),
            drag_current: RectI::default(),
            last_cursor: (0, 0),
            resize_start_cursor: (0, 0),
            resize_start_bounds: RectI::default(),
            resize_current: RectI::default(),
        }
    }

    pub fn window_label(&self) -> String {
        format!("note-{}", self.id)
    }

    pub fn should_collapse(&self) -> bool {
        self.edge.is_some() && self.auto_hide && !self.pinned
    }

    /// Payload sent to the renderer (`state` event + `note:get-state`).
    pub fn state_note_json(&self) -> Value {
        json!({
            "id": self.id,
            "title": self.title,
            "content": self.content,
            "x": self.x.round(),
            "y": self.y.round(),
            "width": self.width.round(),
            "height": self.height.round(),
            "edge": self.edge,
            "autoHide": self.auto_hide,
            "pinned": self.pinned,
            "opacity": self.opacity,
            "bgColor": self.bg_color,
            "textMode": self.text_mode,
            "fontSize": self.font_size,
            "lineHeight": self.line_height,
            "contentProtection": self.content_protection,
            "allowLinks": self.allow_links,
            "collapseDelay": self.collapse_delay,
            "hideHandleTitle": self.hide_handle_title,
            "handleColor": self.handle_color,
            "hideToolbar": self.hide_toolbar,
            "collapseAnimMs": self.collapse_anim_ms,
            "expandAnimMs": self.expand_anim_ms,
            "mode": self.mode,
        })
    }

    pub fn summary_json(&self) -> Value {
        json!({
            "id": self.id,
            "title": self.title,
            "edge": self.edge,
            "autoHide": self.auto_hide,
            "pinned": self.pinned,
            "expanded": self.expanded,
            "width": self.width.round(),
            "height": self.height.round(),
            "opacity": self.opacity,
            "bgColor": self.bg_color,
            "fontSize": self.font_size,
            "lineHeight": self.line_height,
            "charCount": self.content.chars().count(),
            "updatedAt": self.updated_at,
        })
    }

    pub fn full_json(&self) -> Value {
        json!({
            "id": self.id,
            "title": self.title,
            "content": self.content,
            "x": self.x.round(),
            "y": self.y.round(),
            "width": self.width.round(),
            "height": self.height.round(),
            "edge": self.edge,
            "dockOffset": self.dock_offset.round(),
            "autoHide": self.auto_hide,
            "pinned": self.pinned,
            "opacity": self.opacity,
            "bgColor": self.bg_color,
            "textMode": self.text_mode,
            "fontSize": self.font_size,
            "lineHeight": self.line_height,
            "contentProtection": self.content_protection,
            "allowLinks": self.allow_links,
            "collapseDelay": self.collapse_delay,
            "hideHandleTitle": self.hide_handle_title,
            "handleColor": self.handle_color,
            "hideToolbar": self.hide_toolbar,
            "collapseAnimMs": self.collapse_anim_ms,
            "expandAnimMs": self.expand_anim_ms,
            "mode": self.mode,
            "charCount": self.content.chars().count(),
            "updatedAt": self.updated_at,
        })
    }
}

// ---------------------------------------------------------------------------
// Frontmatter format (identical to lib/note-format.js)
// ---------------------------------------------------------------------------
fn json_str(s: &str) -> String {
    serde_json::to_string(s).unwrap_or_else(|_| "\"\"".into())
}

fn num_json(v: f64) -> String {
    if v.is_finite() && v.fract() == 0.0 && v.abs() < 1e15 {
        format!("{}", v as i64)
    } else {
        serde_json::to_string(&v).unwrap_or_else(|_| "0".into())
    }
}

pub fn serialize_note(n: &Note) -> String {
    let mut s = String::from("---\n");
    s.push_str(&format!("id: {}\n", json_str(&n.id)));
    s.push_str(&format!("title: {}\n", json_str(&n.title)));
    s.push_str(&format!("x: {}\n", n.x.round() as i64));
    s.push_str(&format!("y: {}\n", n.y.round() as i64));
    s.push_str(&format!("width: {}\n", n.width.round() as i64));
    s.push_str(&format!("height: {}\n", n.height.round() as i64));
    s.push_str(&format!(
        "edge: {}\n",
        match &n.edge {
            Some(e) => json_str(e),
            None => "null".into(),
        }
    ));
    s.push_str(&format!("dockOffset: {}\n", n.dock_offset.round() as i64));
    s.push_str(&format!("autoHide: {}\n", n.auto_hide));
    s.push_str(&format!("pinned: {}\n", n.pinned));
    s.push_str(&format!("opacity: {}\n", num_json(n.opacity)));
    s.push_str(&format!("bgColor: {}\n", json_str(&n.bg_color)));
    s.push_str(&format!("textMode: {}\n", json_str(&n.text_mode)));
    s.push_str(&format!("fontSize: {}\n", num_json(n.font_size)));
    s.push_str(&format!("lineHeight: {}\n", num_json(n.line_height)));
    s.push_str(&format!("contentProtection: {}\n", n.content_protection));
    s.push_str(&format!("allowLinks: {}\n", n.allow_links));
    s.push_str(&format!("collapseDelay: {}\n", n.collapse_delay));
    s.push_str(&format!("collapseAnimMs: {}\n", n.collapse_anim_ms));
    s.push_str(&format!("expandAnimMs: {}\n", n.expand_anim_ms));
    s.push_str(&format!("hideHandleTitle: {}\n", n.hide_handle_title));
    s.push_str(&format!("handleColor: {}\n", json_str(&n.handle_color)));
    s.push_str(&format!("hideToolbar: {}\n", n.hide_toolbar));
    s.push_str(&format!("mode: {}\n", json_str(&n.mode)));
    s.push_str(&format!("updatedAt: {}\n", n.updated_at));
    s.push_str("---\n\n");
    s.push_str(&n.content);
    s
}

pub fn parse_frontmatter(text: &str) -> (Option<Map<String, Value>>, String) {
    let src = text.strip_prefix('\u{feff}').unwrap_or(text);
    let (first, rest) = match src.find('\n') {
        Some(i) => (&src[..i], &src[i + 1..]),
        None => return (None, src.to_string()),
    };
    if first.trim_end_matches('\r') != "---" {
        return (None, src.to_string());
    }
    let mut meta = Map::new();
    let mut idx = 0usize;
    loop {
        if idx >= rest.len() {
            return (None, src.to_string());
        }
        let line_end = match rest[idx..].find('\n') {
            Some(i) => idx + i,
            None => rest.len(),
        };
        let line = &rest[idx..line_end];
        let line_trim = line.trim_end_matches('\r');
        if line_trim == "---" {
            let content_start = if line_end < rest.len() { line_end + 1 } else { line_end };
            return (Some(meta), rest[content_start.min(rest.len())..].to_string());
        }
        if let Some(ci) = line.find(':') {
            if ci > 0 {
                let key = line[..ci].trim().to_string();
                let raw = line[ci + 1..].trim();
                if !key.is_empty() {
                    let val = match serde_json::from_str::<Value>(raw) {
                        Ok(v) => v,
                        Err(_) => Value::String(raw.trim_matches(|c| c == '"' || c == '\'').to_string()),
                    };
                    meta.insert(key, val);
                }
            }
        }
        idx = if line_end < rest.len() { line_end + 1 } else { rest.len() };
    }
}

pub fn hash_text(text: &str) -> String {
    let mut h = DefaultHasher::new();
    text.hash(&mut h);
    format!("{:016x}", h.finish())
}

// ---------------------------------------------------------------------------
// Validation / helpers
// ---------------------------------------------------------------------------
pub fn is_valid_id(id: &str) -> bool {
    let len = id.len();
    (3..=80).contains(&len)
        && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

pub fn is_hex_color(v: &str) -> bool {
    v.len() == 7 && v.starts_with('#') && v[1..].chars().all(|c| c.is_ascii_hexdigit())
}

pub fn clamp(v: f64, min: f64, max: f64) -> f64 {
    if v.is_nan() {
        return min;
    }
    v.max(min).min(max)
}

pub fn normalize_collapse_delay(v: Option<&Value>) -> i64 {
    match v {
        None | Some(Value::Null) => COLLAPSE_DELAY,
        Some(Value::Bool(true)) => COLLAPSE_DELAY_MIN,
        Some(Value::Bool(false)) => COLLAPSE_DELAY,
        Some(Value::Number(n)) => {
            let f = n.as_f64().unwrap_or(COLLAPSE_DELAY as f64);
            if f <= 0.0 {
                0
            } else {
                clamp(f, COLLAPSE_DELAY_MIN as f64, COLLAPSE_DELAY_MAX as f64).round() as i64
            }
        }
        Some(Value::String(s)) => {
            if s.trim().is_empty() {
                return COLLAPSE_DELAY;
            }
            match s.trim().parse::<f64>() {
                Ok(f) => {
                    if f <= 0.0 {
                        0
                    } else {
                        clamp(f, COLLAPSE_DELAY_MIN as f64, COLLAPSE_DELAY_MAX as f64).round() as i64
                    }
                }
                Err(_) => COLLAPSE_DELAY,
            }
        }
        _ => COLLAPSE_DELAY,
    }
}

pub fn normalize_anim_ms(v: Option<&Value>) -> i64 {
    match v {
        None | Some(Value::Null) => ANIM_MS,
        Some(Value::Number(n)) => {
            clamp(n.as_f64().unwrap_or(ANIM_MS as f64), 0.0, ANIM_MS_MAX as f64).round() as i64
        }
        Some(Value::String(s)) => match s.trim().parse::<f64>() {
            Ok(f) => clamp(f, 0.0, ANIM_MS_MAX as f64).round() as i64,
            Err(_) => ANIM_MS,
        },
        _ => ANIM_MS,
    }
}

pub fn normalize_note(note: &mut Note, work_area: RectI) {
    note.width = clamp(note.width, MIN_W, 2400.0);
    note.height = clamp(note.height, MIN_H, 2400.0);
    note.x = clamp(
        note.x,
        work_area.x as f64 - 200.0,
        (work_area.x + work_area.w) as f64 - 100.0,
    );
    note.y = clamp(
        note.y,
        work_area.y as f64 - 100.0,
        (work_area.y + work_area.h) as f64 - 80.0,
    );
    if let Some(e) = &note.edge {
        if !is_edge(e) {
            note.edge = None;
        }
    }
    note.opacity = clamp(note.opacity, 0.0, 1.0);
    note.font_size = clamp(note.font_size, 12.0, 40.0);
    note.line_height = clamp(note.line_height, 1.2, 2.6);
    if !is_hex_color(&note.bg_color) {
        note.bg_color = "#fffdf3".into();
    }
    if !(note.text_mode == "auto" || note.text_mode == "dark" || note.text_mode == "light") {
        note.text_mode = "auto".into();
    }
    if !is_hex_color(&note.handle_color) {
        note.handle_color = DEFAULT_HANDLE_COLOR.into();
    }
    if note.mode != "edit" && note.mode != "preview" {
        note.mode = "preview".into();
    }
}

// ---------------------------------------------------------------------------
// Field accessors for parsed frontmatter / API payloads
// ---------------------------------------------------------------------------
pub fn v_str(v: Option<&Value>) -> Option<String> {
    match v {
        Some(Value::String(s)) => Some(s.clone()),
        Some(Value::Null) | None => None,
        Some(other) => Some(other.to_string()),
    }
}

pub fn v_f64(v: Option<&Value>, fallback: f64) -> f64 {
    match v {
        Some(Value::Number(n)) => n.as_f64().unwrap_or(fallback),
        Some(Value::Bool(b)) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        Some(Value::String(s)) => s.trim().parse::<f64>().unwrap_or(fallback),
        _ => fallback,
    }
}

pub fn v_bool(v: Option<&Value>, fallback: bool) -> bool {
    match v {
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().unwrap_or(0.0).abs() > 0.0001,
        Some(Value::String(s)) => {
            let l = s.to_lowercase();
            l == "true" || l == "1"
        }
        _ => fallback,
    }
}

pub fn apply_meta_to_note(note: &mut Note, meta: &Map<String, Value>) {
    if let Some(s) = v_str(meta.get("title")) {
        if !s.trim().is_empty() {
            note.title = s.trim().to_string();
        }
    }
    if let Some(v) = meta.get("edge") {
        let e = v_str(Some(v));
        note.edge = match e {
            Some(ref s) if is_edge(s) => Some(s.clone()),
            _ => None,
        };
    }
    if meta.contains_key("dockOffset") {
        note.dock_offset = v_f64(meta.get("dockOffset"), note.dock_offset);
    }
    if meta.contains_key("width") {
        note.width = clamp(v_f64(meta.get("width"), note.width), MIN_W, 2400.0);
    }
    if meta.contains_key("height") {
        note.height = clamp(v_f64(meta.get("height"), note.height), MIN_H, 2400.0);
    }
    if meta.contains_key("x") {
        note.x = v_f64(meta.get("x"), note.x);
    }
    if meta.contains_key("y") {
        note.y = v_f64(meta.get("y"), note.y);
    }
    if meta.contains_key("autoHide") {
        note.auto_hide = v_bool(meta.get("autoHide"), note.auto_hide);
    }
    if meta.contains_key("pinned") {
        note.pinned = v_bool(meta.get("pinned"), note.pinned);
    }
    if meta.contains_key("opacity") {
        note.opacity = clamp(v_f64(meta.get("opacity"), note.opacity), 0.0, 1.0);
    }
    if let Some(s) = v_str(meta.get("bgColor")) {
        if is_hex_color(&s) {
            note.bg_color = s;
        }
    }
    if let Some(s) = v_str(meta.get("textMode")) {
        if s == "auto" || s == "dark" || s == "light" {
            note.text_mode = s;
        }
    }
    if meta.contains_key("fontSize") {
        note.font_size = clamp(v_f64(meta.get("fontSize"), note.font_size), 12.0, 40.0);
    }
    if meta.contains_key("lineHeight") {
        note.line_height = clamp(v_f64(meta.get("lineHeight"), note.line_height), 1.2, 2.6);
    }
    if meta.contains_key("contentProtection") {
        note.content_protection = v_bool(meta.get("contentProtection"), true);
    }
    if meta.contains_key("allowLinks") {
        note.allow_links = v_bool(meta.get("allowLinks"), false);
    }
    if meta.contains_key("collapseDelay") {
        note.collapse_delay = normalize_collapse_delay(meta.get("collapseDelay"));
    }
    if meta.contains_key("collapseAnimMs") {
        note.collapse_anim_ms = normalize_anim_ms(meta.get("collapseAnimMs"));
    }
    if meta.contains_key("expandAnimMs") {
        note.expand_anim_ms = normalize_anim_ms(meta.get("expandAnimMs"));
    }
    if meta.contains_key("hideHandleTitle") {
        note.hide_handle_title = v_bool(meta.get("hideHandleTitle"), false);
    }
    if let Some(s) = v_str(meta.get("handleColor")) {
        if is_hex_color(&s) {
            note.handle_color = s;
        }
    }
    if meta.contains_key("hideToolbar") {
        note.hide_toolbar = v_bool(meta.get("hideToolbar"), false);
    }
    if let Some(s) = v_str(meta.get("mode")) {
        note.mode = if s == "edit" { "edit".into() } else { "preview".into() };
    }
    if meta.contains_key("updatedAt") {
        note.updated_at = v_f64(meta.get("updatedAt"), 0.0) as i64;
    }
}

// ---------------------------------------------------------------------------
// deriveTitle (mirrors lib/derive-title.js)
// ---------------------------------------------------------------------------
fn strip_md(s: &str) -> String {
    // inline code `x` -> x
    let mut out = String::new();
    let mut in_code = false;
    for c in s.chars() {
        if c == '`' {
            in_code = !in_code;
            continue;
        }
        if !in_code {
            out.push(c);
        }
    }
    // images ![alt](url) -> alt ; links [text](url) -> text
    let replaced = replace_links(&out);
    let mut res = String::new();
    let mut last_space = false;
    for c in replaced.chars() {
        if "*_~>#".contains(c) {
            continue;
        }
        if c.is_whitespace() {
            if !last_space && !res.is_empty() {
                res.push(' ');
            }
            last_space = true;
        } else {
            res.push(c);
            last_space = false;
        }
    }
    res.trim().to_string()
}

fn replace_links(s: &str) -> String {
    let chars: Vec<char> = s.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < chars.len() {
        let is_img = chars[i] == '!' && i + 1 < chars.len() && chars[i + 1] == '[';
        if (chars[i] == '[' || is_img) {
            let start = if is_img { i + 2 } else { i + 1 };
            if let Some(close_rel) = chars[start..].iter().position(|&c| c == ']') {
                let close = start + close_rel;
                if close + 1 < chars.len() && chars[close + 1] == '(' {
                    if let Some(rp_rel) = chars[close + 2..].iter().position(|&c| c == ')') {
                        let rp = close + 2 + rp_rel;
                        for &c in &chars[start..close] {
                            out.push(c);
                        }
                        i = rp + 1;
                        continue;
                    }
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

pub fn derive_title(text: &str) -> String {
    if text.is_empty() {
        return String::new();
    }
    let lines: Vec<&str> = text.lines().collect();
    for line in &lines {
        let t = line.trim_start_matches(' ');
        let leading_spaces = line.len() - t.len();
        if leading_spaces <= 3 {
            let hashes = t.chars().take_while(|&c| c == '#').count();
            if (1..=6).contains(&hashes) {
                let rest = &t[hashes..];
                if rest.starts_with(' ') || rest.starts_with('\t') {
                    let content = rest.trim().trim_end_matches('#').trim();
                    if !content.is_empty() {
                        let s = strip_md(content);
                        return s.chars().take(28).collect();
                    }
                }
            }
        }
    }
    for line in &lines {
        let t = line.trim();
        if !t.is_empty() && !is_hr(t) {
            let s = strip_md(t);
            return s.chars().take(28).collect();
        }
    }
    String::new()
}

fn is_hr(t: &str) -> bool {
    let chars: Vec<char> = t.chars().filter(|c| !c.is_whitespace()).collect();
    if chars.len() < 3 {
        return false;
    }
    let first = chars[0];
    if first != '-' && first != '*' && first != '_' {
        return false;
    }
    chars.iter().all(|&c| c == first)
}
