use serde_json::{json, Map, Value};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Manager};

use crate::core::{self, AppState, Shared};
use crate::model::*;

pub fn start(app: &AppHandle, preferred: u16, attempts: i32) -> Option<(u16, Arc<AtomicBool>)> {
    for i in 0..=attempts {
        let port = preferred as u32 + i as u32;
        if port > 65535 {
            break;
        }
        match TcpListener::bind(("127.0.0.1", port as u16)) {
            Ok(listener) => {
                let _ = listener.set_nonblocking(true);
                let stop = Arc::new(AtomicBool::new(false));
                let stop2 = stop.clone();
                let app2 = app.clone();
                thread::spawn(move || accept_loop(listener, app2, stop2));
                return Some((port as u16, stop));
            }
            Err(_) => continue,
        }
    }
    None
}

fn accept_loop(listener: TcpListener, app: AppHandle, stop: Arc<AtomicBool>) {
    while !stop.load(Ordering::Relaxed) {
        match listener.accept() {
            Ok((stream, _)) => {
                let app2 = app.clone();
                thread::spawn(move || {
                    let _ = handle_client(stream, app2);
                });
            }
            Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(40));
            }
            Err(_) => {
                thread::sleep(Duration::from_millis(40));
            }
        }
    }
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

fn handle_client(mut stream: TcpStream, app: AppHandle) -> std::io::Result<()> {
    let _ = stream.set_read_timeout(Some(Duration::from_millis(5000)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(5000)));
    let mut buf: Vec<u8> = Vec::with_capacity(4096);
    let mut tmp = [0u8; 4096];
    let header_end;
    loop {
        if let Some(pos) = find_header_end(&buf) {
            header_end = pos;
            break;
        }
        if buf.len() > 65536 {
            return Ok(());
        }
        let n = stream.read(&mut tmp)?;
        if n == 0 {
            return Ok(());
        }
        buf.extend_from_slice(&tmp[..n]);
    }
    let head = String::from_utf8_lossy(&buf[..header_end]).to_string();
    let mut lines = head.split("\r\n");
    let req_line = match lines.next() {
        Some(l) => l,
        None => return Ok(()),
    };
    let mut parts = req_line.split(' ');
    let method = parts.next().unwrap_or("GET").to_uppercase();
    let target = parts.next().unwrap_or("/").to_string();
    let (path_raw, query) = match target.find('?') {
        Some(i) => (&target[..i], &target[i + 1..]),
        None => (target.as_str(), ""),
    };
    let mut headers: Vec<(String, String)> = Vec::new();
    for l in lines {
        if let Some(ci) = l.find(':') {
            headers.push((l[..ci].trim().to_lowercase(), l[ci + 1..].trim().to_string()));
        }
    }
    let content_length: usize = headers
        .iter()
        .find(|(k, _)| k == "content-length")
        .and_then(|(_, v)| v.parse::<usize>().ok())
        .unwrap_or(0);
    if content_length > 20 * 1024 * 1024 {
        write_response(&mut stream, 413, "{\"ok\":false,\"error\":\"payload too large\"}")?;
        return Ok(());
    }
    let body_start = header_end + 4;
    let mut body_bytes: Vec<u8> = Vec::with_capacity(content_length);
    let available = buf.len().saturating_sub(body_start);
    let take = available.min(content_length);
    body_bytes.extend_from_slice(&buf[body_start..body_start + take]);
    while body_bytes.len() < content_length {
        let need = (content_length - body_bytes.len()).min(tmp.len());
        let n = stream.read(&mut tmp[..need])?;
        if n == 0 {
            break;
        }
        body_bytes.extend_from_slice(&tmp[..n]);
    }
    let body_text = String::from_utf8_lossy(&body_bytes).to_string();

    let (status, body) = {
        let shared = app.state::<Shared>();
        let mut st = match shared.inner.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        route(&mut st, &method, path_raw, query, &headers, &body_text)
    };
    write_response(&mut stream, status, &body)?;
    Ok(())
}

fn reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        201 => "Created",
        400 => "Bad Request",
        401 => "Unauthorized",
        404 => "Not Found",
        413 => "Payload Too Large",
        _ => "Internal Server Error",
    }
}

fn write_response(stream: &mut TcpStream, status: u16, body: &str) -> std::io::Result<()> {
    let bytes = body.as_bytes();
    let head = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n",
        status,
        reason(status),
        bytes.len()
    );
    stream.write_all(head.as_bytes())?;
    stream.write_all(bytes)?;
    stream.flush()
}

fn ok(body: Value) -> (u16, String) {
    (200, body.to_string())
}

fn not_found() -> (u16, String) {
    (404, json!({"ok": false, "error": "note not found"}).to_string())
}

fn route(
    st: &mut AppState,
    method: &str,
    path_raw: &str,
    query: &str,
    headers: &[(String, String)],
    body: &str,
) -> (u16, String) {
    let mut path = path_raw.trim_end_matches('/').to_string();
    if path.is_empty() {
        path = "/".into();
    }
    if path == "/ping" && method == "GET" {
        return ok(json!({"ok": true, "app": "EdgePrompter"}));
    }

    // auth
    let mut token: Option<String> = None;
    for (k, v) in headers {
        if k == "x-ep-token" {
            token = Some(v.clone());
        }
        if k == "authorization" && token.is_none() {
            if v.to_lowercase().starts_with("bearer ") {
                token = Some(v[7..].trim().to_string());
            }
        }
    }
    if token.as_deref() != Some(st.api_token.as_str()) {
        return (
            401,
            json!({"ok": false, "error": "unauthorized: provide X-EP-Token or Authorization: Bearer <token>"}).to_string(),
        );
    }

    let mut payload: Map<String, Value> = Map::new();
    if !body.trim().is_empty() {
        match serde_json::from_str::<Value>(body) {
            Ok(Value::Object(m)) => payload = m,
            Ok(_) => {}
            Err(_) => {
                return (400, json!({"ok": false, "error": "invalid JSON body"}).to_string());
            }
        }
    }

    if path == "/api/status" && method == "GET" {
        return ok(json!({
            "ok": true,
            "app": "EdgePrompter",
            "version": "1.2.0-tauri",
            "port": st.api_port,
            "dataDir": st.notes_dir.to_string_lossy(),
            "noteCount": st.notes.len(),
        }));
    }
    if path == "/api/notes" && method == "GET" {
        let full = query.split('&').any(|p| p == "full=1");
        let notes: Vec<Value> = st
            .notes
            .iter()
            .map(|n| if full { n.full_json() } else { n.summary_json() })
            .collect();
        return ok(json!({"ok": true, "notes": notes}));
    }
    if path == "/api/notes" && method == "POST" {
        let content = v_str(payload.get("content"))
            .or_else(|| v_str(payload.get("markdown")))
            .unwrap_or_default();
        let mut title = v_str(payload.get("title")).unwrap_or_default();
        if title.trim().is_empty() {
            title = derive_title(&content);
        }
        if title.trim().is_empty() {
            title = "AI 便签".into();
        }
        let mode = if v_str(payload.get("mode")).as_deref() == Some("edit") { "edit" } else { "preview" };
        let w = if payload.contains_key("width") {
            clamp(v_f64(payload.get("width"), 460.0), MIN_W, 2400.0)
        } else {
            460.0
        };
        let h = if payload.contains_key("height") {
            clamp(v_f64(payload.get("height"), 440.0), MIN_H, 2400.0)
        } else {
            440.0
        };
        let id = st.create_note_internal(&title, &content, mode, w, h);
        let idx = match st.find_index(&id) {
            Some(i) => i,
            None => return not_found(),
        };
        if let Some(edge) = v_str(payload.get("edge")) {
            if is_edge(&edge) {
                st.dock_note(idx, &edge);
            }
        }
        st.update_note_fields(idx, &payload);
        st.save_note(idx);
        st.broadcast(idx);
        let note = st.notes[idx].full_json();
        return (201, json!({"ok": true, "note": note}).to_string());
    }
    if path == "/api/show-all" && method == "POST" {
        st.show_all();
        return ok(json!({"ok": true}));
    }
    if path == "/api/collapse-all" && method == "POST" {
        st.collapse_all();
        return ok(json!({"ok": true}));
    }

    // /api/notes/:id
    let rest = path.strip_prefix("/api/notes/").map(|s| s.to_string());
    if let Some(rest) = rest {
        let (id_raw, action) = match rest.find('/') {
            Some(i) => (rest[..i].to_string(), Some(rest[i + 1..].to_string())),
            None => (rest.clone(), None),
        };
        let id = percent_decode(&id_raw);
        let idx = st.find_index(&id);
        if action.is_none() {
            match method {
                "GET" => match idx {
                    Some(i) => return ok(json!({"ok": true, "note": st.notes[i].full_json()})),
                    None => return not_found(),
                },
                "PUT" | "PATCH" => {
                    let i = match idx {
                        Some(i) => i,
                        None => return not_found(),
                    };
                    let content = v_str(payload.get("content")).or_else(|| v_str(payload.get("markdown")));
                    let content_changed = content.is_some();
                    if let Some(c) = content {
                        st.notes[i].content = c;
                    }
                    if let Some(edge) = v_str(payload.get("edge")) {
                        if is_edge(&edge) {
                            st.dock_note(i, &edge);
                        }
                    }
                    st.update_note_fields(i, &payload);
                    st.save_note(i);
                    st.broadcast(i);
                    if content_changed {
                        st.emit_external(i, "api");
                    }
                    return ok(json!({"ok": true, "note": st.notes[i].full_json()}));
                }
                "DELETE" => {
                    let i = match idx {
                        Some(i) => i,
                        None => return not_found(),
                    };
                    st.remove_note(i);
                    return ok(json!({"ok": true}));
                }
                _ => {}
            }
        } else if method == "POST" {
            let action = action.unwrap();
            let i = match idx {
                Some(i) => i,
                None => return not_found(),
            };
            match action.as_str() {
                "focus" => {
                    let text = v_str(payload.get("text"))
                        .or_else(|| v_str(payload.get("query")))
                        .unwrap_or_default();
                    if text.is_empty() {
                        return (400, json!({"ok": false, "error": "text is required"}).to_string());
                    }
                    let occ = v_f64(payload.get("occurrence"), 1.0).trunc() as i64;
                    let occ = if occ < 1 { 1 } else { occ };
                    let ms = clamp(v_f64(payload.get("highlightMs"), 8000.0), 1000.0, 60000.0) as i64;
                    let (found, count, occurrence) = st.focus_note(i, &text, occ, ms);
                    if !found {
                        return ok(json!({"ok": true, "found": false, "count": 0}));
                    }
                    return ok(json!({"ok": true, "found": true, "count": count, "occurrence": occurrence}));
                }
                "dock" => {
                    let edge = v_str(payload.get("edge")).unwrap_or_default();
                    if !is_edge(&edge) {
                        return (400, json!({"ok": false, "error": "edge must be one of left|right|top|bottom"}).to_string());
                    }
                    if !st.dock_note(i, &edge) {
                        return (400, json!({"ok": false, "error": "window not available"}).to_string());
                    }
                    return ok(json!({"ok": true, "edge": edge}));
                }
                "show" | "expand" => {
                    if st.notes[i].win.is_none() {
                        return (400, json!({"ok": false, "error": "window not available"}).to_string());
                    }
                    if let Some(edge) = st.notes[i].edge.clone() {
                        let hold = clamp(v_f64(payload.get("holdMs"), 8000.0), 500.0, 300000.0) as i64;
                        st.notes[i].focus_hold_until = core::now_ms() + hold;
                        st.set_ignore(i, false);
                        if !st.notes[i].expanded {
                            st.expand(i);
                        } else {
                            st.broadcast(i);
                        }
                        return ok(json!({"ok": true, "edge": edge, "expanded": true, "holdMs": hold}));
                    }
                    if let Some(w) = &st.notes[i].win {
                        let _ = w.show();
                    }
                    return ok(json!({"ok": true, "expanded": true}));
                }
                "hide" | "collapse" => {
                    if st.notes[i].win.is_none() {
                        return (400, json!({"ok": false, "error": "window not available"}).to_string());
                    }
                    if st.notes[i].edge.is_some() {
                        st.notes[i].focus_hold_until = 0;
                        st.notes[i].pinned = false;
                        st.notes[i].auto_hide = true;
                        st.notes[i].editing = false;
                        st.notes[i].expanded = true;
                        st.collapse(i);
                        st.save_note(i);
                        let collapsed = !st.notes[i].expanded;
                        return ok(json!({"ok": true, "collapsed": collapsed}));
                    }
                    if let Some(w) = &st.notes[i].win {
                        let _ = w.hide();
                    }
                    return ok(json!({"ok": true, "hidden": true}));
                }
                _ => {}
            }
        }
    }

    (404, json!({"ok": false, "error": "not found"}).to_string())
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}
