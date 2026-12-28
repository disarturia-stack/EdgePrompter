#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod api;
mod commands;
mod core;
mod model;
mod win;

use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

fn resolve_base_dir() -> PathBuf {
    if let Ok(v) = std::env::var("EP_BASE_DIR") {
        if !v.is_empty() {
            return PathBuf::from(v);
        }
    }
    if let Ok(d) = std::env::var("EP_DATA_DIR") {
        if !d.is_empty() {
            if let Some(p) = PathBuf::from(&d).parent() {
                return p.to_path_buf();
            }
        }
    }
    let appdata = std::env::var("APPDATA").unwrap_or_else(|_| ".".into());
    PathBuf::from(appdata).join("EdgePrompter")
}

fn resolve_notes_dir(base: &Path) -> PathBuf {
    if let Ok(d) = std::env::var("EP_DATA_DIR") {
        if !d.is_empty() {
            return PathBuf::from(d);
        }
    }
    base.join("notes")
}

pub fn with_state<T>(app: &AppHandle, f: impl FnOnce(&mut core::AppState) -> T) -> Option<T> {
    let shared = app.try_state::<core::Shared>()?;
    let mut st = match shared.inner.lock() {
        Ok(g) => g,
        Err(p) => p.into_inner(),
    };
    Some(f(&mut st))
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            with_state(app, |st| st.show_all());
        }))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            commands::note_get_state,
            commands::note_apply_all,
            commands::note_update,
            commands::note_content,
            commands::note_mode,
            commands::note_dock,
            commands::note_undock,
            commands::note_expand,
            commands::note_collapse,
            commands::note_delete,
            commands::note_new,
            commands::note_import,
            commands::note_export,
            commands::app_open_data_dir,
            commands::app_open_external,
            commands::app_quit,
            commands::window_move_start,
            commands::window_move_end,
            commands::window_resize_start,
            commands::window_resize_end,
            commands::note_editing,
            commands::note_uilock,
            commands::app_context_menu,
            commands::app_copy_ai_prompt,
            commands::api_set_enabled
        ])
        .setup(|app| {
            let base_dir = resolve_base_dir();
            let notes_dir = resolve_notes_dir(&base_dir);
            let handle = app.handle().clone();
            let st = core::AppState::new(handle, base_dir, notes_dir);

            // Register shared state FIRST so IPC commands arriving from the
            // renderer while windows are being created can access it.
            app.manage(core::Shared { inner: Mutex::new(st) });

            let shared = app.state::<core::Shared>();
            let mut st = match shared.inner.lock() {
                Ok(g) => g,
                Err(p) => p.into_inner(),
            };

            st.load_notes();
            if st.notes.is_empty() {
                st.seed_welcome();
            }
            for idx in 0..st.notes.len() {
                st.create_window(idx, true);
            }

            // tray icon + menu
            if let Ok(img) = tauri::image::Image::from_bytes(include_bytes!("../icons/tray.png")) {
                if let Some(menu) = st.build_tray_menu() {
                    let built = tauri::tray::TrayIconBuilder::with_id("main-tray")
                        .icon(img)
                        .tooltip("EdgePrompter 提词便签")
                        .menu(&menu)
                        .show_menu_on_left_click(false)
                        .on_menu_event(|app, event| commands::on_menu_event(app, event))
                        .on_tray_icon_event(|tray, event| {
                            let app = tray.app_handle();
                            match event {
                                tauri::tray::TrayIconEvent::Click {
                                    button: tauri::tray::MouseButton::Left,
                                    button_state: tauri::tray::MouseButtonState::Up,
                                    ..
                                } => {
                                    with_state(app, |st| st.show_all());
                                }
                                tauri::tray::TrayIconEvent::DoubleClick {
                                    button: tauri::tray::MouseButton::Left,
                                    ..
                                } => {
                                    with_state(app, |st| {
                                        st.create_note();
                                    });
                                }
                                _ => {}
                            }
                        })
                        .build(app);
                    match built {
                        Ok(tray) => st.tray = Some(tray),
                        Err(e) => eprintln!("[tray] {}", e),
                    }
                }
            }

            // global shortcuts: Ctrl+Alt+N (new note), Ctrl+Alt+H (toggle all)
            let sc_n = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyN);
            let sc_h = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyH);
            let _ = app.global_shortcut().on_shortcut(sc_n, |app, _s, event| {
                if event.state() == ShortcutState::Pressed {
                    with_state(app, |st| {
                        st.create_note();
                    });
                }
            });
            let _ = app.global_shortcut().on_shortcut(sc_h, |app, _s, event| {
                if event.state() == ShortcutState::Pressed {
                    with_state(app, |st| {
                        let any_open = st.notes.iter().any(|n| {
                            n.win
                                .as_ref()
                                .map(|w| w.is_visible().unwrap_or(false))
                                .unwrap_or(false)
                                && (n.edge.is_none() || n.expanded)
                        });
                        if any_open {
                            st.collapse_all();
                        } else {
                            st.show_all();
                        }
                    });
                }
            });

            if st.read_config().api_enabled {
                st.start_api();
            }
            drop(st);

            core::spawn_tracking_thread(app.handle().clone());
            core::spawn_watcher_thread(app.handle().clone());

            // 1.5s after launch, quietly collapse docked auto-hide notes if the cursor is not on the handle
            let h = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(1500));
                let shared = h.state::<core::Shared>();
                let mut st = match shared.inner.lock() {
                    Ok(g) => g,
                    Err(p) => p.into_inner(),
                };
                if st.quitting || st.watch_stop.load(Ordering::Relaxed) {
                    return;
                }
                let cur = win::cursor();
                for i in 0..st.notes.len() {
                    let (has_edge, auto_hide, pinned, expanded) = {
                        let n = &st.notes[i];
                        (n.edge.is_some(), n.auto_hide, n.pinned, n.expanded)
                    };
                    if has_edge && auto_hide && !pinned && expanded {
                        if !core::handle_rect(&st.notes[i]).inflate(2).contains(cur) {
                            st.collapse(i);
                        }
                    }
                }
            });

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running EdgePrompter");
}
