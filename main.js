'use strict';

const { app, BrowserWindow, ipcMain, screen, Tray, Menu, dialog, shell, globalShortcut, nativeImage, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { serializeNote, parseFrontmatter } = require('./lib/note-format');
const { deriveTitle } = require('./lib/derive-title');
const { createApiServer } = require('./lib/api-server');

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
const TAB = 14;          // collapsed sliver thickness (DIP)
const HANDLE_LEN = 150;  // collapsed handle length along the edge (DIP)
const SNAP = 20;         // dock snap distance (DIP)
const MIN_W = 280;
const MIN_H = 180;
const POLL_MS = 70;
const COLLAPSE_DELAY = 450;
const COLLAPSE_DELAY_MIN = 100;
const COLLAPSE_DELAY_MAX = 5000;
const ANIM_MS = 170;
const ANIM_MS_MAX = 1000;
const DEFAULT_HANDLE_COLOR = '#2563eb';
const EDGES = ['left', 'right', 'top', 'bottom'];
const isSideEdge = (edge) => edge === 'left' || edge === 'right';
const isHexColor = (v) => /^#[0-9a-fA-F]{6}$/.test(String(v || ''));
// Per-note fields covered by each panel's "应用到全部便签" action.
const APPEARANCE_KEYS = ['opacity', 'bgColor', 'textMode', 'fontSize', 'lineHeight', 'hideHandleTitle', 'handleColor'];
const SETTINGS_KEYS = ['autoHide', 'pinned', 'collapseDelay', 'collapseAnimMs', 'expandAnimMs', 'hideToolbar', 'contentProtection', 'allowLinks'];

app.setName('EdgePrompter');
app.commandLine.appendSwitch('enable-smooth-scrolling');
const BASE_DIR = process.env.EP_BASE_DIR
  || (process.env.EP_DATA_DIR ? path.dirname(process.env.EP_DATA_DIR) : app.getPath('userData'));
const NOTES_DIR = process.env.EP_DATA_DIR || path.join(BASE_DIR, 'notes');
const CONFIG_PATH = path.join(BASE_DIR, 'config.json');
const TOKEN_PATH = path.join(BASE_DIR, 'api-token.txt');
const API_INFO_PATH = path.join(BASE_DIR, 'api-info.json');

/** @type {Map<string, Note>} */
const notes = new Map();
let tray = null;
let pollTimer = null;
let animating = new Set();
let notesWatcher = null;
let watcherTimer = null;
let apiInstance = null;
let apiPort = 0;

// ---------------------------------------------------------------------------
// Persistence helpers (Markdown + YAML frontmatter)
// ---------------------------------------------------------------------------
function ensureBaseDir() {
  fs.mkdirSync(BASE_DIR, { recursive: true });
}

function ensureDir() {
  fs.mkdirSync(NOTES_DIR, { recursive: true });
}

function notePath(id) {
  return path.join(NOTES_DIR, `${id}.md`);
}

function legacyNotePath(id) {
  return path.join(NOTES_DIR, `${id}.json`);
}

function hashText(text) {
  return crypto.createHash('sha1').update(String(text), 'utf8').digest('hex');
}

function isValidNoteId(id) {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{3,80}$/.test(id);
}

function saveNote(note) {
  if (!note || !note.id) return;
  try {
    ensureDir();
    const data = {
      id: note.id,
      title: note.title || '未命名便签',
      content: note.content || '',
      x: Math.round(note.x),
      y: Math.round(note.y),
      width: Math.round(note.width),
      height: Math.round(note.height),
      edge: note.edge || null,
      dockOffset: typeof note.dockOffset === 'number' ? Math.round(note.dockOffset) : 0,
      autoHide: note.autoHide !== false,
      pinned: !!note.pinned,
      opacity: typeof note.opacity === 'number' ? note.opacity : 0.9,
      bgColor: note.bgColor || '#fffdf3',
      textMode: note.textMode || 'auto',
      fontSize: note.fontSize || 18,
      lineHeight: note.lineHeight || 1.75,
      contentProtection: note.contentProtection !== false,
      allowLinks: note.allowLinks === true,
      collapseDelay: normalizeCollapseDelay(note.collapseDelay),
      hideHandleTitle: note.hideHandleTitle === true,
      handleColor: isHexColor(note.handleColor) ? note.handleColor : DEFAULT_HANDLE_COLOR,
      hideToolbar: note.hideToolbar === true,
      collapseAnimMs: normalizeAnimMs(note.collapseAnimMs),
      expandAnimMs: normalizeAnimMs(note.expandAnimMs),
      mode: note.mode === 'edit' ? 'edit' : 'preview',
      updatedAt: Date.now(),
    };
    const text = serializeNote(data);
    const target = notePath(note.id);
    const tmp = target + '.tmp';
    note._savedHash = hashText(text);
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, target);
    note._file = target;
  } catch (err) {
    note._savedHash = null;
    console.error('[saveNote]', err);
  }
}

function loadNotes() {
  ensureDir();
  let files = [];
  try {
    files = fs.readdirSync(NOTES_DIR);
  } catch (err) {
    console.error('[loadNotes]', err);
  }
  // 1) Markdown notes
  for (const f of files.filter((x) => x.endsWith('.md') && !x.endsWith('.tmp.md'))) {
    try {
      const raw = fs.readFileSync(path.join(NOTES_DIR, f), 'utf8');
      const { meta, content } = parseFrontmatter(raw);
      const base = f.slice(0, -3);
      const metaId = meta && isValidNoteId(meta.id) ? String(meta.id) : null;
      const id = metaId || (isValidNoteId(base) ? base : crypto.randomUUID());
      if (notes.has(id)) continue;
      const title = (meta && typeof meta.title === 'string' && meta.title.trim())
        || deriveTitle(content) || base || '未命名便签';
      const note = normalizeNote({ ...(meta || {}), id, title, content });
      if (!meta || base !== id) {
        // plain Markdown dropped into the folder, or filename doesn't match id: adopt & canonicalise
        notes.set(id, note);
        saveNote(note);
        if (base !== id) { try { fs.unlinkSync(path.join(NOTES_DIR, f)); } catch (e) { /* ignore */ } }
      } else {
        note._savedHash = hashText(raw);
        note._file = path.join(NOTES_DIR, f);
        notes.set(id, note);
      }
    } catch (err) {
      console.error('[load markdown note]', f, err);
    }
  }
  // 2) legacy JSON notes -> migrate to Markdown
  for (const f of files.filter((x) => x.endsWith('.json'))) {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(NOTES_DIR, f), 'utf8'));
      if (!raw || !raw.id) continue;
      if (!notes.has(String(raw.id))) {
        const note = normalizeNote(raw);
        notes.set(note.id, note);
        saveNote(note);
      }
      try { fs.unlinkSync(path.join(NOTES_DIR, f)); } catch (e) { /* ignore */ }
    } catch (err) {
      console.error('[migrate json note]', f, err);
    }
  }
}

// ---------------------------------------------------------------------------
// External file watching: AI / editors can edit the .md files directly
// ---------------------------------------------------------------------------
function notifyExternal(note, source) {
  if (!note.win || note.win.isDestroyed()) return;
  note.win.webContents.send('external', { content: note.content, title: note.title, source: source || 'file' });
}

function applyExternalFileUpdate(note, meta, content, fullPath, filename) {
  const num = (v) => Number(v);
  const prev = { edge: note.edge, dockOffset: note.dockOffset, width: note.width, height: note.height, x: note.x, y: note.y };
  if (typeof meta.title === 'string' && meta.title.trim()) note.title = meta.title.trim().slice(0, 60);
  note.content = typeof content === 'string' ? content : note.content;
  if ('edge' in meta) note.edge = EDGES.includes(meta.edge) ? meta.edge : null;
  if (Number.isFinite(num(meta.dockOffset))) note.dockOffset = num(meta.dockOffset);
  if (Number.isFinite(num(meta.width))) note.width = clampNum(meta.width, MIN_W, 2400, note.width);
  if (Number.isFinite(num(meta.height))) note.height = clampNum(meta.height, MIN_H, 2400, note.height);
  if (Number.isFinite(num(meta.x))) note.x = num(meta.x);
  if (Number.isFinite(num(meta.y))) note.y = num(meta.y);
  if (typeof meta.autoHide === 'boolean') note.autoHide = meta.autoHide;
  if (typeof meta.pinned === 'boolean') note.pinned = meta.pinned;
  if (Number.isFinite(num(meta.opacity))) note.opacity = clamp(num(meta.opacity), 0, 1);
  if (typeof meta.bgColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(meta.bgColor)) note.bgColor = meta.bgColor;
  if (['auto', 'dark', 'light'].includes(meta.textMode)) note.textMode = meta.textMode;
  if (Number.isFinite(num(meta.fontSize))) note.fontSize = clamp(num(meta.fontSize), 12, 40);
  if (Number.isFinite(num(meta.lineHeight))) note.lineHeight = clamp(num(meta.lineHeight), 1.2, 2.6);
  if (typeof meta.contentProtection === 'boolean') {
    note.contentProtection = meta.contentProtection;
    try { note.win && note.win.setContentProtection(note.contentProtection); } catch (e) { /* ignore */ }
  }
  if (typeof meta.allowLinks === 'boolean') note.allowLinks = meta.allowLinks;
  if ('collapseDelay' in meta) note.collapseDelay = normalizeCollapseDelay(meta.collapseDelay);
  if (typeof meta.hideHandleTitle === 'boolean') note.hideHandleTitle = meta.hideHandleTitle;
  if (isHexColor(meta.handleColor)) note.handleColor = meta.handleColor;
  if (typeof meta.hideToolbar === 'boolean') note.hideToolbar = meta.hideToolbar;
  if ('collapseAnimMs' in meta) note.collapseAnimMs = normalizeAnimMs(meta.collapseAnimMs);
  if ('expandAnimMs' in meta) note.expandAnimMs = normalizeAnimMs(meta.expandAnimMs);
  // canonicalise location if someone dropped a file with a different name
  note._savedHash = null;
  if (path.basename(notePath(note.id)) !== filename) {
    try { fs.unlinkSync(fullPath); } catch (e) { /* ignore */ }
  }
  saveNote(note);

  if (note.win && !note.win.isDestroyed()) {
    const geomChanged = ['edge', 'dockOffset', 'width', 'height', 'x', 'y'].some((k) => prev[k] !== note[k]);
    if (geomChanged) {
      if (note.edge) {
        note.expanded = true;
        setIgnore(note, false);
      }
      applyGeometry(note);
    }
    if (note.pinned) expandNote(note);
    notifyExternal(note, 'file');
    broadcast(note);
  }
}

function scanNotesDir() {
  let files = [];
  try { files = fs.readdirSync(NOTES_DIR); } catch (e) { return; }
  const seen = new Set();
  for (const f of files.filter((x) => x.endsWith('.md') && !x.endsWith('.tmp.md'))) {
    const fullPath = path.join(NOTES_DIR, f);
    let raw;
    try { raw = fs.readFileSync(fullPath, 'utf8'); } catch (e) { continue; }
    const hash = hashText(raw);
    const { meta, content } = parseFrontmatter(raw);
    const base = f.slice(0, -3);
    let note = null;
    if (meta && isValidNoteId(meta.id) && notes.has(String(meta.id))) note = notes.get(String(meta.id));
    else if (isValidNoteId(base) && notes.has(base)) note = notes.get(base);

    if (note) {
      seen.add(note.id);
      if (note._savedHash === hash) continue;
      applyExternalFileUpdate(note, meta || {}, content, fullPath, f);
    } else {
      // brand-new Markdown file dropped by a user or AI tool
      const metaId = meta && isValidNoteId(meta.id) && !notes.has(String(meta.id)) ? String(meta.id) : null;
      const id = metaId || crypto.randomUUID();
      const title = (meta && typeof meta.title === 'string' && meta.title.trim())
        || deriveTitle(content) || base || '未命名便签';
      const noteNew = normalizeNote({ ...(meta || {}), id, title, content });
      noteNew._savedHash = null;
      notes.set(id, noteNew);
      saveNote(noteNew);
      if (path.basename(notePath(id)) !== f) { try { fs.unlinkSync(fullPath); } catch (e) { /* ignore */ } }
      createNoteWindow(noteNew);
      seen.add(id);
      updateTrayMenu();
      if (process.env.EP_DEBUG) console.log('[watch] imported', f, '->', id.slice(0, 8));
    }
  }
  // external deletions
  for (const note of [...notes.values()]) {
    if (seen.has(note.id)) continue;
    if (!fs.existsSync(notePath(note.id))) {
      notes.delete(note.id);
      clearLeave(note);
      if (note.win && !note.win.isDestroyed()) note.win.destroy();
      updateTrayMenu();
      if (process.env.EP_DEBUG) console.log('[watch] removed', note.id.slice(0, 8));
    }
  }
}

function startWatcher() {
  ensureDir();
  if (notesWatcher) return;
  try {
    notesWatcher = fs.watch(NOTES_DIR, { persistent: false }, () => {
      clearTimeout(watcherTimer);
      watcherTimer = setTimeout(() => {
        watcherTimer = null;
        try { scanNotesDir(); } catch (err) { console.error('[watch scan]', err); }
      }, 200);
    });
    notesWatcher.on('error', (err) => console.error('[watch]', err));
  } catch (err) {
    console.error('[watch start]', err);
  }
}

function stopWatcher() {
  clearTimeout(watcherTimer);
  if (notesWatcher) { try { notesWatcher.close(); } catch (e) { /* ignore */ } notesWatcher = null; }
}

function normalizeNote(raw) {
  const displays = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay();
  const wa = (primary || displays[0]).workArea;
  const width = clampNum(raw.width, MIN_W, 2400, 460);
  const height = clampNum(raw.height, MIN_H, 2400, 420);
  const edge = EDGES.includes(raw.edge) ? raw.edge : null;
  return {
    id: String(raw.id),
    title: raw.title || '未命名便签',
    content: typeof raw.content === 'string' ? raw.content : '',
    x: clampNum(raw.x, wa.x - 200, wa.x + wa.width - 100, wa.x + 120),
    y: clampNum(raw.y, wa.y - 100, wa.y + wa.height - 80, wa.y + 90),
    width,
    height,
    edge,
    dockOffset: Number.isFinite(raw.dockOffset) ? raw.dockOffset : wa.y + 80,
    autoHide: raw.autoHide !== false,
    pinned: !!raw.pinned,
    opacity: clampNum(raw.opacity, 0, 1, 0.9),
    bgColor: /^#[0-9a-fA-F]{6}$/.test(raw.bgColor || '') ? raw.bgColor : '#fffdf3',
    textMode: ['auto', 'dark', 'light'].includes(raw.textMode) ? raw.textMode : 'auto',
    fontSize: clampNum(raw.fontSize, 12, 40, 18),
    lineHeight: clampNum(raw.lineHeight, 1.2, 2.6, 1.75),
    contentProtection: raw.contentProtection !== false,
    allowLinks: raw.allowLinks === true,
    collapseDelay: normalizeCollapseDelay(raw.collapseDelay),
    hideHandleTitle: raw.hideHandleTitle === true,
    handleColor: isHexColor(raw.handleColor) ? raw.handleColor : DEFAULT_HANDLE_COLOR,
    hideToolbar: raw.hideToolbar === true,
    collapseAnimMs: normalizeAnimMs(raw.collapseAnimMs),
    expandAnimMs: normalizeAnimMs(raw.expandAnimMs),
    mode: raw.mode === 'edit' ? 'edit' : 'preview',
    updatedAt: raw.updatedAt || Date.now(),
    // runtime only
    win: null,
    expanded: true,
    collapsing: false,
    editing: false,
    uiLock: false,
    leaveTimer: null,
    drag: null,
    resizing: null,
    focusHoldUntil: 0,
    _savedHash: null,
    _file: null,
  };
}

function clampNum(v, min, max, fallback) {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function clamp(v, min, max) {
  return Math.min(max, Math.max(min, v));
}

// 0 = collapse immediately; otherwise clamp to [COLLAPSE_DELAY_MIN, COLLAPSE_DELAY_MAX].
function normalizeCollapseDelay(v) {
  if (v === undefined || v === null || v === '') return COLLAPSE_DELAY;
  const n = Number(v);
  if (!Number.isFinite(n)) return COLLAPSE_DELAY;
  if (n <= 0) return 0;
  return Math.round(clamp(n, COLLAPSE_DELAY_MIN, COLLAPSE_DELAY_MAX));
}

// Collapse / expand animation duration in ms; 0 = no animation.
function normalizeAnimMs(v) {
  if (v === undefined || v === null || v === '') return ANIM_MS;
  const n = Number(v);
  if (!Number.isFinite(n)) return ANIM_MS;
  return Math.round(clamp(n, 0, ANIM_MS_MAX));
}

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------
function displayForBounds(b) {
  const cx = b.x + b.width / 2;
  const cy = b.y + b.height / 2;
  return screen.getDisplayNearestPoint({ x: Math.round(cx), y: Math.round(cy) });
}

function expandedBounds(note) {
  const b = { x: note.x, y: note.y, width: note.width, height: note.height };
  if (!note.edge) return b;
  const disp = displayForBounds(b);
  const wa = disp.workArea;
  const w = Math.min(note.width, wa.width);
  const h = Math.min(note.height, wa.height);
  if (note.edge === 'left') {
    return { x: wa.x, y: clamp(note.dockOffset, wa.y, wa.y + wa.height - h), width: w, height: h };
  }
  if (note.edge === 'right') {
    return { x: wa.x + wa.width - w, y: clamp(note.dockOffset, wa.y, wa.y + wa.height - h), width: w, height: h };
  }
  if (note.edge === 'top') {
    return { x: clamp(note.dockOffset, wa.x, wa.x + wa.width - w), y: wa.y, width: w, height: h };
  }
  // bottom
  return { x: clamp(note.dockOffset, wa.x, wa.x + wa.width - w), y: wa.y + wa.height - h, width: w, height: h };
}

function collapsedBounds(note) {
  const eb = expandedBounds(note);
  const disp = displayForBounds(eb);
  const wa = disp.workArea;
  if (note.edge === 'left') return { x: wa.x - eb.width + TAB, y: eb.y, width: eb.width, height: eb.height };
  if (note.edge === 'right') return { x: wa.x + wa.width - TAB, y: eb.y, width: eb.width, height: eb.height };
  if (note.edge === 'top') return { x: eb.x, y: wa.y - eb.height + TAB, width: eb.width, height: eb.height };
  // bottom
  return { x: eb.x, y: wa.y + wa.height - TAB, width: eb.width, height: eb.height };
}

function handleRect(note) {
  const eb = expandedBounds(note);
  const disp = displayForBounds(eb);
  const wa = disp.workArea;
  const len = Math.min(HANDLE_LEN, isSideEdge(note.edge) ? eb.height : eb.width);
  if (note.edge === 'left') {
    return { x: wa.x, y: eb.y, width: TAB + 2, height: len };
  }
  if (note.edge === 'right') {
    return { x: wa.x + wa.width - TAB - 2, y: eb.y, width: TAB + 2, height: len };
  }
  if (note.edge === 'top') {
    return { x: eb.x, y: wa.y, width: len, height: TAB + 2 };
  }
  return { x: eb.x, y: wa.y + wa.height - TAB - 2, width: len, height: TAB + 2 };
}

function pointInRect(p, r) {
  return p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height;
}

function shouldCollapse(note) {
  return !!(note.edge && note.autoHide && !note.pinned);
}

function cancelAnim(win) {
  if (win && win.__epAnim) win.__epAnim.cancel();
}

function animateBounds(win, target, ms = ANIM_MS) {
  return new Promise((resolve) => {
    if (!win || win.isDestroyed()) return resolve();
    cancelAnim(win);
    if (!(ms > 0)) {
      win.setBounds({ x: Math.round(target.x), y: Math.round(target.y), width: Math.max(1, Math.round(target.width)), height: Math.max(1, Math.round(target.height)) });
      return resolve();
    }
    const from = win.getBounds();
    const start = Date.now();
    const id = Symbol('anim');
    animating.add(id);
    let timer = null;
    const finish = () => {
      if (timer) clearInterval(timer);
      animating.delete(id);
      if (win.__epAnim && win.__epAnim.id === id) win.__epAnim = null;
      resolve();
    };
    win.__epAnim = { id, cancel: finish };
    timer = setInterval(() => {
      if (!win || win.isDestroyed()) return finish();
      const t = Math.min(1, (Date.now() - start) / ms);
      const e = 1 - Math.pow(1 - t, 3);
      const lerp = (a, b) => Math.round(a + (b - a) * e);
      win.setBounds({
        x: lerp(from.x, target.x),
        y: lerp(from.y, target.y),
        width: Math.max(1, lerp(from.width, target.width)),
        height: Math.max(1, lerp(from.height, target.height)),
      });
      if (t >= 1) finish();
    }, 12);
  });
}

function applyGeometry(note) {
  const win = note.win;
  if (!win || win.isDestroyed()) return;
  let b;
  if (!note.edge) {
    b = { x: note.x, y: note.y, width: note.width, height: note.height };
  } else if (note.expanded || note.pinned || !note.autoHide) {
    b = expandedBounds(note);
  } else {
    b = collapsedBounds(note);
  }
  note.x = b.x;
  note.y = b.y;
  if (!note.edge) {
    note.width = Math.max(MIN_W, Math.round(b.width));
    note.height = Math.max(MIN_H, Math.round(b.height));
  }
  win.setBounds({ x: Math.round(b.x), y: Math.round(b.y), width: Math.max(1, Math.round(b.width)), height: Math.max(1, Math.round(b.height)) });
}

// Single source of truth for the state payload sent to the renderer (push + pull).
function statePayload(note) {
  return {
    note: {
      id: note.id,
      title: note.title,
      content: note.content,
      x: note.x,
      y: note.y,
      width: note.width,
      height: note.height,
      edge: note.edge,
      autoHide: note.autoHide,
      pinned: note.pinned,
      opacity: note.opacity,
      bgColor: note.bgColor,
      textMode: note.textMode,
      fontSize: note.fontSize,
      lineHeight: note.lineHeight,
      contentProtection: note.contentProtection,
      allowLinks: note.allowLinks === true,
      collapseDelay: note.collapseDelay,
      hideHandleTitle: note.hideHandleTitle === true,
      handleColor: note.handleColor || DEFAULT_HANDLE_COLOR,
      hideToolbar: note.hideToolbar === true,
      collapseAnimMs: note.collapseAnimMs,
      expandAnimMs: note.expandAnimMs,
      mode: note.mode,
    },
    expanded: !!note.expanded,
    collapsed: !!(note.edge && note.autoHide && !note.pinned && !note.expanded && !note.collapsing),
    editing: note.editing,
    apiEnabled: !!(apiInstance && apiInstance.isRunning()),
    apiPort: apiPort,
  };
}

function broadcast(note) {
  const win = note.win;
  if (!win || win.isDestroyed()) return;
  win.webContents.send('state', statePayload(note));
}

function setIgnore(note, ignore) {
  const win = note.win;
  if (!win || win.isDestroyed()) return;
  try {
    win.setIgnoreMouseEvents(!!ignore, ignore ? { forward: false } : undefined);
  } catch (err) {
    /* ignore */
  }
}

function expandNote(note) {
  if (!note || !note.edge || !note.win || note.win.isDestroyed()) return;
  if (note.expanded) return;
  if (process.env.EP_DEBUG) console.log('[expand]', note.id.slice(0,6));
  note.expanded = true;
  note.collapsing = false;
  clearLeave(note);
  setIgnore(note, false);
  animateBounds(note.win, expandedBounds(note), note.expandAnimMs);
  broadcast(note);
}

function collapseNote(note) {
  if (!note || !note.edge || !note.win || note.win.isDestroyed()) return;
  if (!note.expanded) return;
  if (note.drag || note.resizing || note.editing || note.uiLock || note.pinned) return;
  if (process.env.EP_DEBUG) console.log('[collapse]', note.id.slice(0,6));
  note.expanded = false;
  note.collapsing = true;
  note.editing = false;
  clearLeave(note);
  try { note.win.blur(); } catch (e) { /* ignore */ }
  // Drawer-style close: keep the panel visible while the window slides into the edge,
  // and only swap to the collapsed handle strip after the slide has finished.
  animateBounds(note.win, collapsedBounds(note), note.collapseAnimMs).then(() => {
    if (!note.collapsing || note.expanded) return;
    note.collapsing = false;
    setIgnore(note, true);
    broadcast(note);
  });
}

function clearLeave(note) {
  if (note.leaveTimer) {
    clearTimeout(note.leaveTimer);
    note.leaveTimer = null;
  }
}

// ---------------------------------------------------------------------------
// Window creation
// ---------------------------------------------------------------------------
function createNoteWindow(note, opts = {}) {
  const bounds = expandedBounds(note);
  const startCollapsed = shouldCollapse(note);
  if (startCollapsed) note.expanded = false;
  else note.expanded = true;

  const win = new BrowserWindow({
    x: opts.initial ? Math.round(note.x) : Math.round(bounds.x),
    y: opts.initial ? Math.round(note.y) : Math.round(bounds.y),
    width: Math.round(note.width),
    height: Math.round(note.height),
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    roundedCorners: false,
    title: note.title || '提词便签',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
      spellcheck: false,
    },
  });
  note.win = win;

  try {
    win.setAlwaysOnTop(true, 'screen-saver');
  } catch (e) { /* ignore */ }
  try {
    win.setContentProtection(note.contentProtection !== false);
  } catch (e) { /* ignore */ }

  win.loadFile(path.join(__dirname, 'app', 'index.html'), { query: { id: note.id } });

  win.once('ready-to-show', () => {
    if (win.isDestroyed()) return;
    if (note.edge && note.expanded) {
      const eb = expandedBounds(note);
      win.setBounds({ x: Math.round(eb.x), y: Math.round(eb.y), width: Math.round(eb.width), height: Math.round(eb.height) });
    } else if (note.edge) {
      const cb = collapsedBounds(note);
      if (process.env.EP_DEBUG) console.log('[collapsed target]', JSON.stringify(cb), 'displays=', JSON.stringify(screen.getAllDisplays().map(d => d.workArea)));
      win.setBounds({ x: Math.round(cb.x), y: Math.round(cb.y), width: Math.round(cb.width), height: Math.round(cb.height) });
      if (process.env.EP_DEBUG) console.log('[after setBounds]', JSON.stringify(win.getBounds()));
      setIgnore(note, true);
    }
    if (process.env.EP_DEBUG) console.log('[ready-to-show]', note.id.slice(0,6), JSON.stringify(win.getBounds()), 'expanded=', note.expanded);
    win.showInactive();
    broadcast(note);
  });

  win.webContents.on('did-finish-load', () => {
    broadcast(note);
    if (process.env.EP_SELFTEST && !global.__epSelftestScheduled) {
      global.__epSelftestScheduled = true;
      setTimeout(() => runSelfTest(note), 700);
    }
    if (process.env.EP_UI_SHOT && !global.__epUiShotScheduled) {
      global.__epUiShotScheduled = true;
      setTimeout(() => runUiShot(note), 600);
    }
  });

  win.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    if (process.env.EP_DEBUG) console.log('[renderer:' + level + ']', message, sourceId ? sourceId + ':' + line : '');
  });
  win.webContents.on('render-process-gone', (_e, details) => {
    console.error('[renderer gone]', JSON.stringify(details));
  });

  win.on('closed', () => {
    note.win = null;
    clearLeave(note);
  });

  return win;
}

function createNote(opts = {}) {
  const id = crypto.randomUUID();
  const primary = screen.getPrimaryDisplay();
  const wa = primary.workArea;
  const count = notes.size;
  const width = opts.width || 460;
  const height = opts.height || 440;
  const x = wa.x + Math.round((wa.width - width) / 2) + ((count % 5) - 2) * 28;
  const y = wa.y + Math.round((wa.height - height) / 2) + ((count % 5) - 2) * 24;
  const note = normalizeNote({
    id,
    title: opts.title || '新便签',
    content: opts.content || '',
    x,
    y,
    width,
    height,
    edge: null,
    autoHide: true,
    pinned: false,
    opacity: 0.9,
    bgColor: '#fffdf3',
    fontSize: 18,
    lineHeight: 1.75,
    contentProtection: true,
    mode: opts.mode || 'edit',
  });
  notes.set(id, note);
  saveNote(note);
  createNoteWindow(note);
  return note;
}

function seedWelcomeIfEmpty() {
  if (notes.size > 0) return;
  const content = `# 视频会议提词便签

这张欢迎便签当前是**固定展开**的；在 🎨 设置里取消「固定展开」并打开「鼠标移入才展开」，或点工具栏 ▤ 收起后，它就会贴边收起成一条细条，鼠标移到细条上才滑出。

## 使用提示

- **贴边收纳**：按住顶部栏拖动便签，靠近屏幕任意边缘松手即可吸附。
- **只看鼠标经过才显示**：贴边后默认开启“自动隐藏”，只留一条 14px 的触发条。
- **调整大小**：拖动便签四周 / 四角的边缘即可；尺寸和位置会自动记住。
- **透明度**：点击工具栏的 🎨 按钮，可任意调节背景透明度、背景色和字号。
- **Markdown**：双击预览区域进入编辑；点击工具栏的“编辑 / 预览”切换。
- **搜索**：预览时按 Ctrl+F 高亮并跳到匹配处；编辑时 Ctrl+F 打开编辑器搜索面板。
- **防共享捕获**：默认开启，本窗口不会出现在屏幕共享 / 录屏画面中（Windows 10 2004+）。
- **多张便签**：工具栏 ➕ 新建，可分别吸附在不同侧边。
- **AI 友好**：便签存为 Markdown 文件；「⋯」菜单可复制 AI 提词稿提示词；内置本地 AI 接口与 ep 命令行（详见 AI_GUIDE.md）。
- **超链接**：默认禁止点击打开；需要时在 🎨 设置里勾选「允许点击打开超链接」，之后点击链接会用系统浏览器打开。

## 示例文本

> 卡词时看一眼：先给结论，再讲三点理由，最后给出下一步行动。

1. 今天的目标是……
2. 关键数据：转化率 **提升 18%**，留存率 \`41.2%\`
3. 下一步计划

| 阶段 | 时间 | 负责人 |
| --- | --- | --- |
| 调研 | 第 1 周 | 产品 |
| 开发 | 第 2-3 周 | 研发 |

- [ ] 会前检查麦克风
- [x] 打开提词便签
- [ ] 确认共享的是单个窗口

示例链接：[example.com](https://example.com)（默认禁止点击，可在 🎨 设置里开启）

\`\`\`js
console.log('祝你演讲顺利！');
\`\`\`
`;
  const primary = screen.getPrimaryDisplay();
  const wa = primary.workArea;
  const note = normalizeNote({
    id: crypto.randomUUID(),
    title: '视频会议提词便签',
    content,
    x: Math.round(wa.x + (wa.width - 460) / 2),
    y: Math.round(wa.y + (wa.height - 480) / 2),
    width: 460,
    height: 480,
    edge: 'right',
    dockOffset: Math.round(wa.y + 110),
    autoHide: false,
    pinned: true,
    opacity: 0.92,
    bgColor: '#fffdf3',
    fontSize: 18,
    lineHeight: 1.75,
    contentProtection: true,
    mode: 'preview',
  });
  notes.set(note.id, note);
  saveNote(note);
  createNoteWindow(note);
}

// ---------------------------------------------------------------------------
// Drag / resize (main-process cursor tracking)
// ---------------------------------------------------------------------------
function startTracking() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(() => {
    let cursor;
    try {
      cursor = screen.getCursorScreenPoint();
    } catch (e) {
      return;
    }

    // Resizing notes
    for (const note of notes.values()) {
      const r = note.resizing;
      const win = note.win;
      if (!r || !win || win.isDestroyed()) continue;
      const dx = cursor.x - r.startCursor.x;
      const dy = cursor.y - r.startCursor.y;
      let { x, y, width, height } = r.startBounds;
      const dir = r.dir;
      if (dir.includes('e')) width = r.startBounds.width + dx;
      if (dir.includes('s')) height = r.startBounds.height + dy;
      if (dir.includes('w')) {
        width = r.startBounds.width - dx;
        x = r.startBounds.x + dx;
      }
      if (dir.includes('n')) {
        height = r.startBounds.height - dy;
        y = r.startBounds.y + dy;
      }
      if (width < MIN_W) {
        if (dir.includes('w')) x = r.startBounds.x + r.startBounds.width - MIN_W;
        width = MIN_W;
      }
      if (height < MIN_H) {
        if (dir.includes('n')) y = r.startBounds.y + r.startBounds.height - MIN_H;
        height = MIN_H;
      }
      // keep window on a display
      const disp = screen.getDisplayNearestPoint({ x: Math.round(x + width / 2), y: Math.round(y + height / 2) });
      const wa = disp.workArea;
      width = Math.min(width, wa.width);
      height = Math.min(height, wa.height);
      r.current = { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
      win.setBounds(r.current);
    }

    // Dragging notes
    for (const note of notes.values()) {
      const d = note.drag;
      const win = note.win;
      if (!d || !win || win.isDestroyed()) continue;
      const dx = cursor.x - d.startCursor.x;
      const dy = cursor.y - d.startCursor.y;
      const nx = Math.round(d.startBounds.x + dx);
      const ny = Math.round(d.startBounds.y + dy);
      d.current = { x: nx, y: ny };
      d.lastCursor = { x: cursor.x, y: cursor.y };
      win.setBounds({ x: nx, y: ny, width: d.startBounds.width, height: d.startBounds.height });
    }

    // Hover logic
    for (const note of notes.values()) {
      const win = note.win;
      if (!win || win.isDestroyed()) continue;
      if (note.drag || note.resizing) continue;
      if (!note.edge) continue;

      if (!note.expanded) {
        if (!note.autoHide || note.pinned) {
          expandNote(note);
          continue;
        }
        if (pointInRect(cursor, handleRect(note))) expandNote(note);
        continue;
      }

      if (!shouldCollapse(note)) {
        clearLeave(note);
        continue;
      }
      if (note.editing || note.uiLock || (note.focusHoldUntil && Date.now() < note.focusHoldUntil)) {
        clearLeave(note);
        continue;
      }
      const eb = expandedBounds(note);
      const inside = cursor.x >= eb.x - 2 && cursor.x <= eb.x + eb.width + 2 && cursor.y >= eb.y - 2 && cursor.y <= eb.y + eb.height + 2;
      if (inside) {
        clearLeave(note);
      } else if (!note.leaveTimer) {
        note.leaveTimer = setTimeout(() => {
          note.leaveTimer = null;
          if (!note.expanded || note.editing || note.uiLock || note.drag || note.resizing || note.pinned) return;
          let p;
          try { p = screen.getCursorScreenPoint(); } catch (e) { return; }
          const b = expandedBounds(note);
          const stillInside = p.x >= b.x - 2 && p.x <= b.x + b.width + 2 && p.y >= b.y - 2 && p.y <= b.y + b.height + 2;
          if (!stillInside) collapseNote(note);
        }, note.collapseDelay ?? COLLAPSE_DELAY);
      }
    }
  }, 16);
}

function finishDrag(note) {
  const d = note.drag;
  note.drag = null;
  if (!d || !note.win || note.win.isDestroyed()) return;
  const cur = d.current || d.startBounds;
  const bounds = { x: cur.x, y: cur.y, width: d.startBounds.width, height: d.startBounds.height };
  const cursor = d.lastCursor || screen.getCursorScreenPoint();
  const disp = displayForBounds(bounds);
  const wa = disp.workArea;

  const dW = {
    left: bounds.x - wa.x,
    right: wa.x + wa.width - (bounds.x + bounds.width),
    top: bounds.y - wa.y,
    bottom: wa.y + wa.height - (bounds.y + bounds.height),
  };
  const dC = {
    left: cursor.x - wa.x,
    right: wa.x + wa.width - cursor.x,
    top: cursor.y - wa.y,
    bottom: wa.y + wa.height - cursor.y,
  };
  const score = {};
  for (const edge of EDGES) {
    const wNear = dW[edge] >= -SNAP * 2 && dW[edge] <= SNAP;
    const cNear = dC[edge] >= -SNAP * 2 && dC[edge] <= SNAP;
    if (wNear || cNear) {
      const sw = wNear ? Math.max(0, dW[edge]) : Infinity;
      const sc = cNear ? Math.max(0, dC[edge]) : Infinity;
      score[edge] = Math.min(sw, sc);
    } else {
      score[edge] = Infinity;
    }
  }
  const bestEdge = Object.keys(score).sort((a, b) => score[a] - score[b])[0];
  const bestDist = score[bestEdge];

  if (bestDist !== Infinity) {
    note.edge = bestEdge;
    note.dockOffset = isSideEdge(bestEdge) ? bounds.y : bounds.x;
    note.autoHide = true;
    note.pinned = false;
    note.expanded = true;
    note.width = Math.min(bounds.width, wa.width);
    note.height = Math.min(bounds.height, wa.height);
    const eb = expandedBounds(note);
    note.dockOffset = isSideEdge(bestEdge) ? eb.y : eb.x;
    note.width = eb.width;
    note.height = eb.height;
    animateBounds(note.win, eb);
    setIgnore(note, false);
  } else {
    // Undock; clamp into the display
    note.edge = null;
    note.expanded = true;
    bounds.x = clamp(bounds.x, wa.x - bounds.width + 80, wa.x + wa.width - 80);
    bounds.y = clamp(bounds.y, wa.y, wa.y + wa.height - 40);
    note.x = bounds.x;
    note.y = bounds.y;
    note.win.setBounds({
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height),
    });
    setIgnore(note, false);
  }
  saveNote(note);
  broadcast(note);
}

function finishResize(note) {
  const r = note.resizing;
  note.resizing = null;
  if (!r || !note.win || note.win.isDestroyed()) return;
  const b = r.current || r.startBounds;
  if (note.edge) {
    // keep docked; realign to edge and clamp offset
    note.width = b.width;
    note.height = b.height;
    note.dockOffset = isSideEdge(note.edge) ? b.y : b.x;
    const eb = expandedBounds(note);
    note.dockOffset = isSideEdge(note.edge) ? eb.y : eb.x;
    note.win.setBounds({ x: Math.round(eb.x), y: Math.round(eb.y), width: Math.round(eb.width), height: Math.round(eb.height) });
  } else {
    note.x = b.x;
    note.y = b.y;
    note.width = b.width;
    note.height = b.height;
    note.win.setBounds({ x: b.x, y: b.y, width: b.width, height: b.height });
  }
  saveNote(note);
  broadcast(note);
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------
function noteFromEvent(event) {
  for (const note of notes.values()) {
    if (note.win && !note.win.isDestroyed() && note.win.webContents.id === event.sender.id) return note;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Shared note operations (used by IPC, tray and the local AI API)
// ---------------------------------------------------------------------------
function updateNoteFields(note, patch) {
  if (!note || !patch || typeof patch !== 'object') return;
  if ('title' in patch && typeof patch.title === 'string' && patch.title.trim()) {
    note.title = patch.title.trim().slice(0, 60);
  }
  if ('opacity' in patch) note.opacity = clamp(Number(patch.opacity), 0, 1);
  if ('fontSize' in patch) note.fontSize = clamp(Number(patch.fontSize), 12, 40);
  if ('lineHeight' in patch) note.lineHeight = clamp(Number(patch.lineHeight), 1.2, 2.6);
  if ('bgColor' in patch && /^#[0-9a-fA-F]{6}$/.test(String(patch.bgColor))) note.bgColor = String(patch.bgColor);
  if ('textMode' in patch && ['auto', 'dark', 'light'].includes(patch.textMode)) note.textMode = patch.textMode;
  if ('mode' in patch) note.mode = patch.mode === 'edit' ? 'edit' : 'preview';
  if ('autoHide' in patch) note.autoHide = !!patch.autoHide;
  if ('pinned' in patch) note.pinned = !!patch.pinned;
  if ('contentProtection' in patch) {
    note.contentProtection = !!patch.contentProtection;
    try { note.win && note.win.setContentProtection(note.contentProtection); } catch (e) { /* ignore */ }
  }
  if ('allowLinks' in patch) note.allowLinks = patch.allowLinks === true;
  if ('collapseDelay' in patch) note.collapseDelay = normalizeCollapseDelay(patch.collapseDelay);
  if ('hideHandleTitle' in patch) note.hideHandleTitle = patch.hideHandleTitle === true;
  if ('handleColor' in patch && isHexColor(patch.handleColor)) note.handleColor = String(patch.handleColor);
  if ('hideToolbar' in patch) note.hideToolbar = patch.hideToolbar === true;
  if ('collapseAnimMs' in patch) note.collapseAnimMs = normalizeAnimMs(patch.collapseAnimMs);
  if ('expandAnimMs' in patch) note.expandAnimMs = normalizeAnimMs(patch.expandAnimMs);
  if ('pinned' in patch && note.pinned) {
    note.autoHide = false;
    note.focusHoldUntil = 0;
    expandNote(note);
  }
  if ('autoHide' in patch && note.autoHide && !note.pinned) {
    note.expanded = true;
  }
}

// Copy the current note's panel settings to every note (same pipeline + side effects as manual edits).
function applyScopeToAll(src, scope) {
  const keys = scope === 'appearance' ? APPEARANCE_KEYS : SETTINGS_KEYS;
  const patch = {};
  for (const k of keys) patch[k] = src[k];
  for (const note of notes.values()) {
    updateNoteFields(note, patch);
    saveNote(note);
    broadcast(note);
  }
  updateTrayMenu();
  return notes.size;
}

function dockNote(note, edge) {
  if (!note || !note.win || note.win.isDestroyed()) return false;
  if (!EDGES.includes(edge)) return false;
  const b = note.edge ? expandedBounds(note) : note.win.getBounds();
  const disp = displayForBounds(b);
  const wa = disp.workArea;
  note.width = Math.min(note.width, wa.width);
  note.height = Math.min(note.height, wa.height);
  note.edge = edge;
  note.dockOffset = isSideEdge(edge) ? b.y : b.x;
  const eb = expandedBounds(note);
  note.dockOffset = isSideEdge(edge) ? eb.y : eb.x;
  note.autoHide = true;
  note.pinned = false;
  note.focusHoldUntil = 0;
  note.expanded = true;
  setIgnore(note, false);
  animateBounds(note.win, expandedBounds(note));
  saveNote(note);
  broadcast(note);
  return true;
}

function undockNote(note) {
  if (!note || !note.win || note.win.isDestroyed()) return;
  const b = note.edge ? expandedBounds(note) : note.win.getBounds();
  note.edge = null;
  note.expanded = true;
  note.focusHoldUntil = 0;
  note.x = b.x;
  note.y = b.y;
  note.width = b.width;
  note.height = b.height;
  const disp = displayForBounds(b);
  const wa = disp.workArea;
  note.x = clamp(note.x, wa.x - note.width + 100, wa.x + wa.width - 100);
  note.y = clamp(note.y, wa.y, wa.y + wa.height - 60);
  animateBounds(note.win, { x: note.x, y: note.y, width: note.width, height: note.height });
  setIgnore(note, false);
  saveNote(note);
  broadcast(note);
}

function removeNote(note) {
  if (!note) return;
  notes.delete(note.id);
  clearLeave(note);
  try { if (fs.existsSync(notePath(note.id))) fs.unlinkSync(notePath(note.id)); } catch (e) { /* ignore */ }
  try { if (fs.existsSync(legacyNotePath(note.id))) fs.unlinkSync(legacyNotePath(note.id)); } catch (e) { /* ignore */ }
  if (note.win && !note.win.isDestroyed()) note.win.destroy();
  updateTrayMenu();
}

function noteSummary(note) {
  return {
    id: note.id,
    title: note.title,
    edge: note.edge || null,
    autoHide: !!note.autoHide,
    pinned: !!note.pinned,
    expanded: !!note.expanded,
    width: note.width,
    height: note.height,
    opacity: note.opacity,
    bgColor: note.bgColor,
    fontSize: note.fontSize,
    lineHeight: note.lineHeight,
    charCount: (note.content || '').length,
    updatedAt: note.updatedAt || 0,
  };
}

function noteFull(note) {
  return {
    id: note.id,
    title: note.title,
    content: note.content || '',
    x: note.x,
    y: note.y,
    width: note.width,
    height: note.height,
    edge: note.edge || null,
    dockOffset: note.dockOffset,
    autoHide: !!note.autoHide,
    pinned: !!note.pinned,
    opacity: note.opacity,
    bgColor: note.bgColor,
    textMode: note.textMode,
    fontSize: note.fontSize,
    lineHeight: note.lineHeight,
    contentProtection: note.contentProtection !== false,
    allowLinks: note.allowLinks === true,
    collapseDelay: note.collapseDelay,
    hideHandleTitle: !!note.hideHandleTitle,
    handleColor: note.handleColor,
    hideToolbar: !!note.hideToolbar,
    collapseAnimMs: note.collapseAnimMs,
    expandAnimMs: note.expandAnimMs,
    mode: note.mode,
    charCount: (note.content || '').length,
    updatedAt: note.updatedAt || 0,
  };
}

function handleApiCreate(payload) {
  const content = typeof payload.content === 'string' ? payload.content
    : (typeof payload.markdown === 'string' ? payload.markdown : '');
  const title = (typeof payload.title === 'string' && payload.title.trim())
    || deriveTitle(content) || 'AI 便签';
  const opts = { title, content, mode: payload.mode === 'edit' ? 'edit' : 'preview' };
  if (Number.isFinite(Number(payload.width))) opts.width = clampNum(payload.width, MIN_W, 2400, 460);
  if (Number.isFinite(Number(payload.height))) opts.height = clampNum(payload.height, MIN_H, 2400, 440);
  const note = createNote(opts);
  if (payload.edge) dockNote(note, payload.edge);
  updateNoteFields(note, payload);
  saveNote(note);
  broadcast(note);
  return note;
}

function handleApiUpdate(id, payload) {
  const note = notes.get(id);
  if (!note) return null;
  let contentChanged = false;
  if (typeof payload.content === 'string') { note.content = payload.content; contentChanged = true; }
  else if (typeof payload.markdown === 'string') { note.content = payload.markdown; contentChanged = true; }
  if (payload.edge) dockNote(note, payload.edge);
  updateNoteFields(note, payload);
  saveNote(note);
  if (contentChanged) notifyExternal(note, 'api');
  broadcast(note);
  return note;
}

function handleApiFocus(id, body) {
  const note = notes.get(id);
  if (!note) return null;
  const text = String((body && (body.text || body.query)) || '');
  if (!text) return { error: 'text is required' };
  const hay = (note.content || '').toLowerCase();
  const needle = text.toLowerCase();
  const positions = [];
  let from = 0;
  while (true) {
    const pos = hay.indexOf(needle, from);
    if (pos === -1) break;
    positions.push(pos);
    from = pos + Math.max(1, needle.length);
  }
  const count = positions.length;
  if (!count) return { found: false, count: 0 };
  const requested = Math.trunc(Number((body && body.occurrence) || 1)) || 1;
  const occurrence = clamp(requested, 1, count);
  const highlightMs = clamp(Number((body && body.highlightMs) || 8000), 1000, 60000);
  if (note.win && !note.win.isDestroyed()) {
    note.win.webContents.send('command', { type: 'focus', text, occurrence, highlightMs });
    if (note.edge) {
      note.focusHoldUntil = Date.now() + highlightMs;
      setIgnore(note, false);
      if (!note.expanded) expandNote(note);
      broadcast(note);
    }
  }
  return { found: true, count, occurrence };
}

function handleApiDock(id, edge) {
  const note = notes.get(id);
  if (!note) return null;
  if (!EDGES.includes(edge)) return { error: 'edge must be one of left|right|top|bottom' };
  const ok = dockNote(note, edge);
  return ok ? { edge } : { error: 'window not available' };
}

function handleApiShow(id, body) {
  const note = notes.get(id);
  if (!note) return null;
  if (!note.win || note.win.isDestroyed()) return { error: 'window not available' };
  const holdMs = clamp(Number((body && body.holdMs) || 8000), 500, 300000);
  if (note.edge) {
    note.focusHoldUntil = Date.now() + holdMs;
    setIgnore(note, false);
    if (!note.expanded) expandNote(note);
    broadcast(note);
    return { edge: note.edge, expanded: true, holdMs };
  }
  note.win.showInactive();
  return { expanded: true };
}

function handleApiHide(id) {
  const note = notes.get(id);
  if (!note) return null;
  if (!note.win || note.win.isDestroyed()) return { error: 'window not available' };
  if (note.edge) {
    note.focusHoldUntil = 0;
    note.pinned = false;
    note.autoHide = true;
    note.editing = false;
    note.expanded = true;
    collapseNote(note);
    saveNote(note);
    broadcast(note);
    return { collapsed: !note.expanded };
  }
  note.win.hide();
  return { hidden: true };
}

function apiHandlers() {
  return {
    status: () => ({
      ok: true,
      app: 'EdgePrompter',
      version: app.getVersion(),
      port: apiPort,
      dataDir: NOTES_DIR,
      noteCount: notes.size,
    }),
    listNotes: (full) => [...notes.values()].map((n) => (full ? noteFull(n) : noteSummary(n))),
    getNote: (id) => {
      const n = notes.get(id);
      return n ? noteFull(n) : null;
    },
    createNote: (payload) => {
      try {
        const note = handleApiCreate(payload || {});
        return note;
      } catch (err) {
        console.error('[api create]', err);
        return { error: String(err && err.message ? err.message : err) };
      }
    },
    updateNote: (id, payload) => {
      try {
        return handleApiUpdate(id, payload || {});
      } catch (err) {
        console.error('[api update]', err);
        return { error: String(err && err.message ? err.message : err) };
      }
    },
    deleteNote: (id) => {
      const n = notes.get(id);
      if (!n) return false;
      removeNote(n);
      return true;
    },
    focusNote: (id, body) => handleApiFocus(id, body || {}),
    dockNote: (id, edge) => handleApiDock(id, edge),
    showNote: (id, body) => handleApiShow(id, body || {}),
    hideNote: (id) => handleApiHide(id),
    showAll: () => showAllNotes(),
    collapseAll: () => collapseAllNotes(),
  };
}

// ---------------------------------------------------------------------------
// Local AI API server management
// ---------------------------------------------------------------------------
const AI_PROMPT = `你是一位专业的演讲提词稿撰稿人。请根据以下信息，为桌面提词便签写一份 Markdown 提词稿：

- 主题：
- 时长：
- 听众：
- 必须包含的要点：

写作要求：
1. 第一行用 "# 标题"；每 3–5 句一个小节，用 "## 小节标题" 分段，方便在便签中快速定位；
2. 短句为主、口语化，每句尽量不超过 40 字；关键数字和关键词用 **加粗** 标出；
3. 停顿、看镜头、切换幻灯片等提示用引用块单独成行，如 "> [停顿]"、"> [看镜头]"、"> [切到第 2 页]"；
4. 不要输出代码块、寒暄或与提词无关的解释，直接输出 Markdown 正文；
5. 可以在开头写 3 条以内的「提词卡」要点列表。`;

function readConfig() {
  ensureBaseDir();
  try {
    const j = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    return {
      apiEnabled: j.apiEnabled !== false,
      apiPort: Number.isFinite(Number(j.apiPort)) ? clamp(Math.trunc(Number(j.apiPort)), 1024, 65535) : 17890,
    };
  } catch (e) {
    return { apiEnabled: true, apiPort: 17890 };
  }
}

function writeConfig(cfg) {
  ensureBaseDir();
  try { fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), 'utf8'); } catch (e) { /* ignore */ }
}

function ensureToken() {
  ensureBaseDir();
  try {
    const t = fs.readFileSync(TOKEN_PATH, 'utf8').trim();
    if (t.length >= 16) return t;
  } catch (e) { /* generate below */ }
  const t = crypto.randomBytes(24).toString('hex');
  try { fs.writeFileSync(TOKEN_PATH, t, 'utf8'); } catch (e) { /* ignore */ }
  return t;
}

function writeApiInfo(port, token) {
  ensureBaseDir();
  try {
    fs.writeFileSync(API_INFO_PATH, JSON.stringify({
      app: 'EdgePrompter',
      port,
      token,
      pid: process.pid,
      dataDir: NOTES_DIR,
      startedAt: Date.now(),
    }, null, 2), 'utf8');
  } catch (e) { /* ignore */ }
}

function removeApiInfo() {
  try { fs.unlinkSync(API_INFO_PATH); } catch (e) { /* ignore */ }
}

function broadcastApiState() {
  for (const n of notes.values()) broadcast(n);
}

async function startApiServer() {
  if (apiInstance && apiInstance.isRunning()) return apiPort;
  ensureBaseDir();
  const token = ensureToken();
  const cfg = readConfig();
  const preferred = Number(process.env.EP_API_PORT) || cfg.apiPort || 17890;
  apiInstance = createApiServer({
    token,
    handlers: apiHandlers(),
    log: (...a) => { if (process.env.EP_DEBUG) console.log(...a); },
  });
  try {
    apiPort = await apiInstance.listen(preferred, 20);
    writeApiInfo(apiPort, token);
    if (process.env.EP_DEBUG) console.log('[api] listening on 127.0.0.1:' + apiPort);
    broadcastApiState();
    updateTrayMenu();
  } catch (err) {
    console.error('[api] start failed', err);
    try { await apiInstance.stop(); } catch (e) { /* ignore */ }
    apiInstance = null;
    apiPort = 0;
    broadcastApiState();
  }
  return apiPort;
}

async function stopApiServer() {
  if (!apiInstance) return;
  const inst = apiInstance;
  apiInstance = null;
  apiPort = 0;
  removeApiInfo();
  try { await inst.stop(); } catch (e) { /* ignore */ }
  broadcastApiState();
  updateTrayMenu();
}

async function setApiEnabled(enabled) {
  const cfg = readConfig();
  cfg.apiEnabled = !!enabled;
  writeConfig(cfg);
  if (cfg.apiEnabled) await startApiServer();
  else await stopApiServer();
  broadcastApiState();
  updateTrayMenu();
}

function registerIpc() {
  ipcMain.handle('note:get-state', (event) => {
    const note = noteFromEvent(event);
    return note ? statePayload(note) : null;
  });

  ipcMain.handle('note:apply-all', (event, scope) => {
    const note = noteFromEvent(event);
    if (!note) return 0;
    return applyScopeToAll(note, scope === 'appearance' ? 'appearance' : 'settings');
  });

  ipcMain.on('note:update', (event, patch) => {
    const note = noteFromEvent(event);
    if (!note) return;
    updateNoteFields(note, patch);
    saveNote(note);
    broadcast(note);
  });

  ipcMain.on('note:content', (event, payload) => {
    const note = noteFromEvent(event);
    if (!note || !payload) return;
    if (typeof payload.content === 'string') note.content = payload.content;
    if (typeof payload.title === 'string' && payload.title.trim()) note.title = payload.title.trim().slice(0, 60);
    saveNote(note);
  });

  ipcMain.on('note:mode', (event, mode) => {
    const note = noteFromEvent(event);
    if (!note) return;
    note.mode = mode === 'edit' ? 'edit' : 'preview';
    saveNote(note);
  });

  ipcMain.on('note:dock', (event, edge) => {
    const note = noteFromEvent(event);
    if (note) dockNote(note, edge);
  });

  ipcMain.on('note:undock', (event) => {
    const note = noteFromEvent(event);
    if (note) undockNote(note);
  });

  ipcMain.on('note:expand', (event) => {
    const note = noteFromEvent(event);
    if (!note) return;
    if (note.edge) expandNote(note);
  });

  ipcMain.on('note:collapse', (event) => {
    const note = noteFromEvent(event);
    if (!note || !note.win || note.win.isDestroyed()) return;
    if (!note.edge) {
      // dock to nearest edge first
      const b = note.win.getBounds();
      const disp = displayForBounds(b);
      const wa = disp.workArea;
      const dist = {
        left: Math.abs(b.x - wa.x),
        right: Math.abs(wa.x + wa.width - (b.x + b.width)),
        top: Math.abs(b.y - wa.y),
        bottom: Math.abs(wa.y + wa.height - (b.y + b.height)),
      };
      const edge = Object.entries(dist).sort((a, b2) => a[1] - b2[1])[0][0];
      note.edge = edge;
      note.dockOffset = isSideEdge(edge) ? b.y : b.x;
      note.autoHide = true;
      note.pinned = false;
      note.expanded = true;
      const eb = expandedBounds(note);
      note.dockOffset = isSideEdge(edge) ? eb.y : eb.x;
    }
    clearLeave(note);
    if (note.uiLock) {
      // overlays open: cannot collapse now, but keep geometry consistent (docked, expanded)
      note.expanded = true;
      note.pinned = false;
      setIgnore(note, false);
      animateBounds(note.win, expandedBounds(note));
    } else {
      note.editing = false;
      note.expanded = true;
      note.pinned = false;
      note.autoHide = true;
      collapseNote(note);
    }
    saveNote(note);
    broadcast(note);
  });

  ipcMain.on('note:delete', (event) => {
    const note = noteFromEvent(event);
    if (!note || !note.win) return;
    const win = note.win;
    dialog
      .showMessageBox(win, {
        type: 'warning',
        title: '删除便签',
        message: `确定删除「${note.title || '未命名便签'}」吗？`,
        detail: '内容将永久删除，无法恢复。',
        buttons: ['取消', '删除'],
        defaultId: 0,
        cancelId: 0,
      })
      .then((res) => {
        if (res.response !== 1) return;
        removeNote(note);
      });
  });

  ipcMain.on('note:editing', (event, val) => {
    const note = noteFromEvent(event);
    if (!note) return;
    note.editing = !!val;
    if (note.editing) clearLeave(note);
  });

  ipcMain.on('note:uilock', (event, val) => {
    const note = noteFromEvent(event);
    if (!note) return;
    note.uiLock = !!val;
    if (note.uiLock) clearLeave(note);
  });

  ipcMain.on('window:move-start', (event) => {
    const note = noteFromEvent(event);
    if (!note || !note.win || note.win.isDestroyed() || note.resizing) return;
    cancelAnim(note.win);
    const wasCollapsed = !!(note.edge && !note.expanded);
    if (wasCollapsed) {
      // place it at expanded position before dragging
      const eb = expandedBounds(note);
      note.win.setBounds({ x: Math.round(eb.x), y: Math.round(eb.y), width: Math.round(eb.width), height: Math.round(eb.height) });
      note.expanded = true;
      note.collapsing = false;
      setIgnore(note, false);
      broadcast(note);
    }
    note.edge = null;
    clearLeave(note);
    note.drag = {
      startCursor: screen.getCursorScreenPoint(),
      startBounds: note.win.getBounds(),
      current: { x: note.win.getBounds().x, y: note.win.getBounds().y },
    };
  });

  ipcMain.on('window:move-end', (event) => {
    const note = noteFromEvent(event);
    if (!note) return;
    finishDrag(note);
  });

  ipcMain.on('window:resize-start', (event, dir) => {
    const note = noteFromEvent(event);
    if (!note || !note.win || note.win.isDestroyed() || note.drag) return;
    if (!/^(n|s|e|w|ne|nw|se|sw)$/.test(dir)) return;
    cancelAnim(note.win);
    note.resizing = {
      dir,
      startCursor: screen.getCursorScreenPoint(),
      startBounds: note.win.getBounds(),
      current: null,
    };
    clearLeave(note);
  });

  ipcMain.on('window:resize-end', (event) => {
    const note = noteFromEvent(event);
    if (!note) return;
    finishResize(note);
  });

  ipcMain.on('note:new', () => createNote());
  ipcMain.on('note:import', (event) => {
    const note = noteFromEvent(event);
    importMarkdownFiles(note && note.win && !note.win.isDestroyed() ? note.win : undefined);
  });

  ipcMain.on('note:export', async (event, payload) => {
    const note = noteFromEvent(event);
    const win = note && note.win ? note.win : undefined;
    const res = await dialog.showSaveDialog(win, {
      title: '导出为 Markdown',
      defaultPath: `${(payload && payload.title) || '便签'}.md`,
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    });
    if (res.canceled || !res.filePath) return;
    try {
      fs.writeFileSync(res.filePath, (payload && payload.text) || '', 'utf8');
    } catch (err) {
      dialog.showErrorBox('导出失败', String(err));
    }
  });

  ipcMain.on('app:open-data-dir', () => {
    ensureDir();
    shell.openPath(NOTES_DIR);
  });

  ipcMain.on('app:open-external', (event, url) => {
    try {
      const u = new URL(String(url));
      if (['http:', 'https:', 'mailto:'].includes(u.protocol)) shell.openExternal(u.toString());
    } catch (e) { /* ignore */ }
  });

  ipcMain.on('app:context-menu', (event) => {
    const note = noteFromEvent(event);
    const win = note && note.win && !note.win.isDestroyed() ? note.win : BrowserWindow.fromWebContents(event.sender);
    if (!win) return;
    const menu = Menu.buildFromTemplate([
      { role: 'undo', label: '撤销' },
      { role: 'redo', label: '重做' },
      { type: 'separator' },
      { role: 'cut', label: '剪切' },
      { role: 'copy', label: '复制' },
      { role: 'paste', label: '粘贴' },
      { type: 'separator' },
      { role: 'selectAll', label: '全选' },
    ]);
    menu.popup({ window: win });
  });

  ipcMain.on('app:copy-ai-prompt', () => {
    try { clipboard.writeText(AI_PROMPT); } catch (e) { /* ignore */ }
  });

  ipcMain.on('api:set-enabled', (_event, enabled) => {
    setApiEnabled(!!enabled);
  });

  ipcMain.on('app:quit', () => {
    isQuitting = true;
    app.quit();
  });
}

let isQuitting = false;

// ---------------------------------------------------------------------------
// Tray / shortcuts
// ---------------------------------------------------------------------------
async function importMarkdownFiles(parentWin) {
  const res = await dialog.showOpenDialog(parentWin, {
    title: '导入 Markdown / 文本文件',
    filters: [
      { name: 'Markdown / 文本', extensions: ['md', 'markdown', 'txt'] },
      { name: '所有文件', extensions: ['*'] },
    ],
    properties: ['openFile', 'multiSelections'],
  });
  if (res.canceled) return;
  for (const file of res.filePaths) {
    try {
      const content = fs.readFileSync(file, 'utf8');
      const base = path.basename(file).replace(/\.[^.]+$/, '');
      const firstHeading = (content.match(/^#\s+(.+)$/m) || [])[1];
      createNote({ content, title: (firstHeading || base || '导入的便签').trim().slice(0, 60), mode: 'preview' });
    } catch (err) {
      dialog.showErrorBox('导入失败', String(err));
    }
  }
}



async function runUiShot(note) {
  const win = note.win;
  const dir = process.env.EP_UI_SHOT;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const snap = async (name) => {
    try {
      const img = await win.webContents.capturePage();
      fs.writeFileSync(path.join(dir, name), img.toPNG());
      console.log('UI_SHOT', name, JSON.stringify(img.getSize()));
    } catch (e) { console.error('UI_SHOT_ERR', name, e); }
  };
  try {
    fs.mkdirSync(dir, { recursive: true });
    try { win.setContentProtection(false); } catch (e) { /* ignore */ }
    await sleep(300);
    await snap('1-preview.png');
    await win.webContents.executeJavaScript("document.getElementById('btn-mode').click()");
    await sleep(350);
    await snap('2-edit.png');
    await win.webContents.executeJavaScript("document.getElementById('btn-mode').click()");
    await sleep(350);
    await win.webContents.executeJavaScript("document.getElementById('btn-style').click()");
    await sleep(250);
    await snap('3-settings.png');
    await win.webContents.executeJavaScript("document.getElementById('btn-style').click(); document.getElementById('btn-find').click();");
    await sleep(200);
    await win.webContents.executeJavaScript("const fi=document.getElementById('find-input'); fi.value='提词'; fi.dispatchEvent(new Event('input',{bubbles:true}));");
    await sleep(450);
    await snap('4-find.png');
    await win.webContents.executeJavaScript("document.getElementById('find-close').click(); window.edgeNotes.setUiLock(false); window.edgeNotes.collapse();");
    await sleep(450);
    await snap('5-collapsed.png');
  } catch (e) { console.error('UI_SHOT_FAIL', e); }
  setTimeout(() => { isQuitting = true; app.quit(); }, 200);
}

async function runSelfTest(note) {
  const win = note.win;
  if (!win || win.isDestroyed()) { console.log('SELFTEST no-window'); app.quit(); return; }
  try {
    const result = await win.webContents.executeJavaScript(`(async () => {
      const sleep = (ms) => new Promise(r => setTimeout(r, ms));
      const out = {};
      const app = document.getElementById('app');
      out.hasApi = typeof window.edgeNotes === 'object';
      out.title = document.title;
      out.mode = app.dataset.mode;
      out.edge = app.dataset.edge;
      out.collapsed = app.dataset.collapsed;
      out.winPos = [Math.round(window.screenX), Math.round(window.screenY), window.outerWidth, window.outerHeight];
      out.previewHtmlLen = document.getElementById('preview').innerHTML.length;
      out.previewHasH1 = !!document.querySelector('#preview h1');
      out.previewHasTable = !!document.querySelector('#preview table');
      out.previewHasTask = !!document.querySelector('#preview input[type=checkbox]');
      out.charCount = document.getElementById('char-count').textContent;
      // hyperlink setting: default off
      out.allowLinksDefault = (await window.edgeNotes.getState()).note.allowLinks;
      const firstLink = document.querySelector('#preview a[href]');
      out.hasLink = !!firstLink;
      if (firstLink) {
        firstLink.click();
        await sleep(120);
        out.linkClickToast = document.getElementById('toast').textContent;
      }
      const cbLinks = document.getElementById('set-links');
      out.linkCheckboxDefault = !cbLinks.checked;
      cbLinks.checked = true;
      cbLinks.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(220);
      out.allowLinksEnabled = (await window.edgeNotes.getState()).note.allowLinks;
      cbLinks.checked = false;
      cbLinks.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(220);
      out.allowLinksRestored = (await window.edgeNotes.getState()).note.allowLinks;
      // transparency setting
      out.bgAlphaBefore = getComputedStyle(document.getElementById('panel')).backgroundColor;
      const op = document.getElementById('set-opacity');
      op.value = '40'; op.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(150);
      out.bgAlphaAfter = getComputedStyle(document.getElementById('panel')).backgroundColor;
      op.value = '92'; op.dispatchEvent(new Event('input', { bubbles: true }));
      // appearance options: collapse delay, plain handle, handle colour, hidden toolbar
      window.confirm = () => true;
      const delayEl = document.getElementById('set-collapse-delay');
      delayEl.value = '0'; delayEl.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(160);
      out.delayZero = (await window.edgeNotes.getState()).note.collapseDelay;
      delayEl.value = '800'; delayEl.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(160);
      out.delay800 = (await window.edgeNotes.getState()).note.collapseDelay;
      const caEl = document.getElementById('set-collapse-anim');
      caEl.value = '0'; caEl.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(160);
      const zeroAnim = (await window.edgeNotes.getState()).note.collapseAnimMs;
      caEl.value = '260'; caEl.dispatchEvent(new Event('input', { bubbles: true }));
      const eaEl = document.getElementById('set-expand-anim');
      eaEl.value = '420'; eaEl.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(200);
      out.animSpeeds = [
        zeroAnim,
        (await window.edgeNotes.getState()).note.collapseAnimMs,
        (await window.edgeNotes.getState()).note.expandAnimMs,
        document.getElementById('set-collapse-anim-val').textContent,
        document.getElementById('set-expand-anim-val').textContent,
      ];
      caEl.value = '170'; caEl.dispatchEvent(new Event('input', { bubbles: true }));
      eaEl.value = '170'; eaEl.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(160);
      const plainEl = document.getElementById('set-handle-plain');
      plainEl.checked = true; plainEl.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(160);
      out.plainHandle = [(await window.edgeNotes.getState()).note.hideHandleTitle, document.getElementById('app').dataset.plainHandle, getComputedStyle(document.querySelector('#handle .handle-inner')).display];
      const hcEl = document.getElementById('set-handle-color');
      hcEl.value = '#ff0000'; hcEl.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(160);
      out.handleColor = [(await window.edgeNotes.getState()).note.handleColor, getComputedStyle(document.getElementById('handle')).getPropertyValue('--handle-color').trim()];
      const tbEl = document.getElementById('set-hide-toolbar');
      tbEl.checked = true; tbEl.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(160);
      out.hideToolbar = [(await window.edgeNotes.getState()).note.hideToolbar, document.getElementById('app').dataset.hideToolbar, getComputedStyle(document.getElementById('toolbar')).display];
      // restore defaults before the remaining tests
      plainEl.checked = false; plainEl.dispatchEvent(new Event('change', { bubbles: true }));
      tbEl.checked = false; tbEl.dispatchEvent(new Event('change', { bubbles: true }));
      delayEl.value = '450'; delayEl.dispatchEvent(new Event('input', { bubbles: true }));
      hcEl.value = '#2563eb'; hcEl.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(220);
      // explicit scope buttons in both panels
      out.applyButtons = ['appearance-apply-self', 'appearance-apply-all', 'settings-apply-self', 'settings-apply-all'].every((id) => !!document.getElementById(id));
      document.getElementById('appearance-apply-self').click();
      await sleep(80);
      out.applySelfToast = document.getElementById('toast').textContent;
      document.getElementById('settings-apply-all').click();
      await sleep(160);
      out.applyAllToast = document.getElementById('toast').textContent;
      out.applyAllCount = await window.edgeNotes.applyAll('appearance');
      // expand -> check bounds (lock UI so auto-collapse does not interfere)
      window.edgeNotes.setUiLock(true);
      window.edgeNotes.expand();
      await sleep(420);
      out.expandedCollapsed = app.dataset.collapsed;
      out.expandedPos = [Math.round(window.screenX), Math.round(window.screenY)];
      // toggle to edit and time it
      const t0 = performance.now();
      document.getElementById('btn-mode').click();
      out.editSyncMs = Math.round(performance.now() - t0);
      await sleep(250);
      out.editMode = app.dataset.mode;
      out.cmExists = !!document.querySelector('#editor .cm-editor');
      out.cmLines = document.querySelectorAll('#editor .cm-line').length;
      // type text through real DOM input path
      const cmContent = document.querySelector('#editor .cm-content');
      cmContent.focus();
      document.execCommand('insertText', false, '【输入测试】');
      await sleep(520);
      out.typedPrefix = cmContent.textContent.slice(0, 10);
      // search panel
      document.getElementById('btn-find').click();
      await sleep(300);
      out.cmSearchPanel = !!document.querySelector('#editor .cm-search');
      const t1 = performance.now();
      document.getElementById('btn-mode').click();
      out.previewSyncMs = Math.round(performance.now() - t1);
      await sleep(250);
      out.backMode = app.dataset.mode;
      out.togglePreviewMs = Math.round(performance.now() - t1);
      // preview find
      document.getElementById('btn-find').click();
      await sleep(100);
      const fi = document.getElementById('find-input');
      fi.value = '提词';
      fi.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(350);
      out.findCount = document.getElementById('find-count').textContent;
      out.findbarVisible = !document.getElementById('findbar').hidden;
      // dock left
      window.edgeNotes.dock('left');
      await sleep(420);
      out.dockLeft = [app.dataset.edge, app.dataset.collapsed, Math.round(window.screenX), Math.round(window.screenY)];
      // collapse (unlock UI first, mimics closing overlays before collapsing)
      window.edgeNotes.setUiLock(false);
      window.edgeNotes.collapse();
      await sleep(70);
      out.midCollapse = [app.dataset.collapsed, Math.round(window.screenX)];
      await sleep(450);
      out.collapsedAfter = [app.dataset.edge, app.dataset.collapsed, Math.round(window.screenX), Math.round(window.screenY)];
      // pin -> expands and stays
      window.edgeNotes.update({ pinned: true });
      await sleep(420);
      out.pinnedState = [app.dataset.edge, app.dataset.collapsed, Math.round(window.screenX)];
      // restore dock right, unpinned autohide expanded
      window.edgeNotes.update({ pinned: false, autoHide: true });
      window.edgeNotes.dock('right');
      await sleep(300);
      out.restored = [app.dataset.edge, app.dataset.collapsed];
      return out;
    })()`);
    // AI focus command test
    win.webContents.send('command', { type: 'focus', text: '提词', occurrence: 2, highlightMs: 5000 });
    await new Promise((r) => setTimeout(r, 450));
    result.focusCommand = await win.webContents.executeJavaScript(`({
      focusHighlight: !!(window.CSS && CSS.highlights && CSS.highlights.has('ep-focus')),
      findHighlight: !!(window.CSS && CSS.highlights && CSS.highlights.has('ep-find-match')),
      toastVisible: !document.getElementById('toast').hidden,
      toastText: document.getElementById('toast').textContent
    })`);
    // external content sync test
    win.webContents.send('external', { content: '# 外部同步\n\n这是来自外部的更新。', title: '外部同步', source: 'test' });
    await new Promise((r) => setTimeout(r, 350));
    result.external = await win.webContents.executeJavaScript(`({
      previewText: document.getElementById('preview').innerText.slice(0, 20),
      title: document.title,
      charCount: document.getElementById('char-count').textContent
    })`);
    // apply-to-all scope isolation test on an extra windowless note
    const extra = normalizeNote({ id: 'selftest-extra-note', title: 'extra', content: 'x', opacity: 0.5, fontSize: 12, bgColor: '#123456', handleColor: '#00ff00', hideHandleTitle: true, collapseDelay: 999, hideToolbar: true, allowLinks: true });
    notes.set(extra.id, extra);
    applyScopeToAll(note, 'appearance');
    result.applyAllAppearance = [extra.opacity === note.opacity, extra.fontSize === note.fontSize, extra.bgColor === note.bgColor, extra.handleColor === note.handleColor, extra.hideHandleTitle === note.hideHandleTitle, extra.collapseDelay === 999, extra.hideToolbar === true, extra.allowLinks === true];
    applyScopeToAll(note, 'settings');
    result.applyAllSettings = [extra.collapseDelay === note.collapseDelay, extra.collapseAnimMs === note.collapseAnimMs, extra.expandAnimMs === note.expandAnimMs, extra.contentProtection === note.contentProtection, extra.allowLinks === note.allowLinks, extra.hideToolbar === note.hideToolbar, extra.opacity === note.opacity];
    notes.delete(extra.id);
    try { fs.unlinkSync(notePath(extra.id)); } catch (e) { /* ignore */ }
    // tray "便签设置…" command -> settings panel opens and locks auto-collapse
    win.webContents.send('command', { type: 'open-settings' });
    await new Promise((r) => setTimeout(r, 350));
    result.openSettingsCommand = await win.webContents.executeJavaScript(`({
      settingsVisible: !document.getElementById('settings').hidden,
      toolbarDisplay: getComputedStyle(document.getElementById('toolbar')).display
    })`);
    result.settingsUiLock = !!note.uiLock;
    // tray "外观与颜色…" command -> appearance panel opens, settings panel closes
    win.webContents.send('command', { type: 'open-appearance' });
    await new Promise((r) => setTimeout(r, 250));
    result.openAppearanceCommand = await win.webContents.executeJavaScript(`({
      appearanceVisible: !document.getElementById('appearance').hidden,
      settingsHidden: document.getElementById('settings').hidden,
      edgeBtnsInSettings: document.querySelectorAll('#settings .edge-btns [data-edge]').length,
      appearanceSections: document.querySelectorAll('#appearance .set-section').length,
      settingsSections: document.querySelectorAll('#settings .set-section').length
    })`);
    win.webContents.executeJavaScript("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); true");
    await new Promise((r) => setTimeout(r, 200));
    result.panelsClosedAfterEscape = await win.webContents.executeJavaScript(`document.getElementById('settings').hidden && document.getElementById('appearance').hidden`);
    console.log('SELFTEST_RESULT ' + JSON.stringify(result));
    const b = win.getBounds();
    console.log('SELFTEST_BOUNDS ' + JSON.stringify(b));
  } catch (err) {
    console.error('SELFTEST_ERROR', err);
  }
  setTimeout(() => { isQuitting = true; app.quit(); }, 400);
}

function updateTrayMenu() {
  if (!tray) return;
  const menu = Menu.buildFromTemplate([
    { label: '新建便签', accelerator: 'Control+Alt+N', click: () => createNote() },
    { label: '导入 Markdown…', click: () => importMarkdownFiles(undefined) },
    { label: '复制 AI 提词稿提示词', click: () => { try { clipboard.writeText(AI_PROMPT); } catch (e) { /* ignore */ } } },
    { type: 'separator' },
    { label: '展开全部便签', click: () => showAllNotes() },
    { label: '收起全部便签', click: () => collapseAllNotes() },
    { type: 'separator' },
    {
      label: (apiInstance && apiInstance.isRunning())
        ? `关闭本地 AI 接口 (127.0.0.1:${apiPort})`
        : '开启本地 AI 接口 (127.0.0.1)',
      click: () => setApiEnabled(!(apiInstance && apiInstance.isRunning())),
    },
    { label: '外观与颜色…', click: () => openNotePanel('appearance') },
    { label: '便签设置…', click: () => openNotePanel('settings') },
    { label: '打开数据文件夹', click: () => { ensureDir(); shell.openPath(NOTES_DIR); } },
    { type: 'separator' },
    { label: '退出', click: () => { isQuitting = true; app.quit(); } },
  ]);
  tray.setContextMenu(menu);
}

// Tray entry points for opening the appearance / settings panels (needed when the toolbar is hidden).
function openNotePanel(panel) {
  const type = panel === 'appearance' ? 'open-appearance' : 'open-settings';
  for (const note of notes.values()) {
    if (!note.win || note.win.isDestroyed()) continue;
    if (note.edge && !note.expanded) {
      note.focusHoldUntil = Date.now() + 5000;
      setIgnore(note, false);
      expandNote(note);
    }
    if (!note.win.isVisible()) note.win.showInactive();
    note.win.webContents.send('command', { type });
  }
}

function showAllNotes() {
  for (const note of notes.values()) {
    if (!note.win || note.win.isDestroyed()) continue;
    if (note.edge) {
      note.pinned = false;
      expandNote(note);
    }
    note.win.showInactive();
  }
  updateTrayMenu();
}

function collapseAllNotes() {
  for (const note of notes.values()) {
    if (!note.win || note.win.isDestroyed()) continue;
    if (note.edge) collapseNote(note);
    else note.win.hide();
  }
  updateTrayMenu();
}

function createTray() {
  const iconPath = path.join(__dirname, 'app', 'tray.png');
  let img;
  try {
    img = nativeImage.createFromPath(iconPath);
    if (img.isEmpty()) img = nativeImage.createEmpty();
  } catch (e) {
    img = nativeImage.createEmpty();
  }
  tray = new Tray(img);
  tray.setToolTip('EdgePrompter 提词便签');
  tray.on('click', () => showAllNotes());
  tray.on('double-click', () => createNote());
  updateTrayMenu();
}

function registerShortcuts() {
  try {
    globalShortcut.register('Control+Alt+N', () => createNote());
  } catch (e) { /* ignore */ }
  try {
    globalShortcut.register('Control+Alt+H', () => {
      const anyOpen = [...notes.values()].some((n) => n.win && !n.win.isDestroyed() && n.win.isVisible() && (!n.edge || n.expanded));
      if (anyOpen) collapseAllNotes();
      else showAllNotes();
    });
  } catch (e) { /* ignore */ }
}

// ---------------------------------------------------------------------------
// App lifecycle
// ---------------------------------------------------------------------------
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showAllNotes();
  });

  app.whenReady().then(() => {
    loadNotes();
    registerIpc();
    if (notes.size === 0) {
      seedWelcomeIfEmpty();
    } else {
      for (const note of notes.values()) createNoteWindow(note, { initial: true });
    }
    startTracking();
    startWatcher();
    createTray();
    registerShortcuts();
    if (readConfig().apiEnabled) startApiServer();

    // give windows a moment, then let auto-hide logic take over
    setTimeout(() => {
      for (const note of notes.values()) {
        if (note.edge && note.autoHide && !note.pinned) {
          // keep expanded right after launch if cursor isn't there? collapse quietly
          const cursor = screen.getCursorScreenPoint();
          if (!pointInRect(cursor, handleRect(note))) collapseNote(note);
        }
      }
    }, 1500);
  });

  app.on('before-quit', () => {
    isQuitting = true;
    for (const note of notes.values()) {
      if (note.win && !note.win.isDestroyed()) {
        const b = note.win.getBounds();
        if (!note.edge) {
          note.x = b.x; note.y = b.y; note.width = b.width; note.height = b.height;
        }
        saveNote(note);
      }
    }
    globalShortcut.unregisterAll();
    stopWatcher();
    removeApiInfo();
    if (apiInstance) { try { apiInstance.stop(); } catch (e) { /* ignore */ } apiInstance = null; }
  });

  app.on('window-all-closed', () => {
    // keep running in tray
  });
}
