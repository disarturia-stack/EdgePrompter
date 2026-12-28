// Tauri <-> renderer bridge: exposes the same window.edgeNotes API that
// preload.js provides in the Electron build, backed by Tauri IPC commands/events.
(function () {
  'use strict';
  const T = window.__TAURI__;
  const invoke = (cmd, args) => T.core.invoke(cmd, args || {});
  // Scope event listeners to this window so per-note state/command events do not leak
  // into other note windows (Tauri's default listener target is "Any" = broadcast).
  let selfLabel = null;
  function currentLabel() {
    if (selfLabel) return selfLabel;
    try { selfLabel = window.__TAURI__.window.getCurrentWindow().label; } catch (e) { /* ignore */ }
    if (!selfLabel) {
      try { selfLabel = window.__TAURI_INTERNALS__.metadata.currentWebview.label; } catch (e) { /* ignore */ }
    }
    return selfLabel;
  }
  const listen = (name, cb) => {
    const l = currentLabel();
    return T.event.listen(name, (e) => cb(e.payload), l ? { target: { kind: 'WebviewWindow', label: l } } : undefined);
  };

  window.edgeNotes = {
    getState: () => invoke('note_get_state'),
    applyAll: (scope) => invoke('note_apply_all', { scope }),
    update: (patch) => invoke('note_update', { patch }),
    saveContent: (content, title) => invoke('note_content', { payload: { content, title } }),
    setMode: (mode) => invoke('note_mode', { mode }),
    dock: (edge) => invoke('note_dock', { edge }),
    undock: () => invoke('note_undock'),
    expand: () => invoke('note_expand'),
    collapse: () => invoke('note_collapse'),
    remove: () => invoke('note_delete'),
    newNote: () => invoke('note_new'),
    importMd: () => invoke('note_import'),
    exportMd: (text, title) => invoke('note_export', { payload: { text, title } }),
    openDataDir: () => invoke('app_open_data_dir'),
    openExternal: (url) => invoke('app_open_external', { url }),
    quit: () => invoke('app_quit'),
    moveStart: () => invoke('window_move_start'),
    moveEnd: () => invoke('window_move_end'),
    resizeStart: (dir) => invoke('window_resize_start', { dir }),
    resizeEnd: () => invoke('window_resize_end'),
    setEditing: (v) => invoke('note_editing', { val: !!v }),
    setUiLock: (v) => invoke('note_uilock', { val: !!v }),
    contextMenu: () => invoke('app_context_menu'),
    onState: (cb) => listen('state', cb),
    onExternal: (cb) => listen('external', cb),
    onCommand: (cb) => listen('command', cb),
    copyAiPrompt: () => invoke('app_copy_ai_prompt'),
    setApiEnabled: (v) => invoke('api_set_enabled', { enabled: !!v }),
  };
})();
