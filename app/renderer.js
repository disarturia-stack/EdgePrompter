import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection, dropCursor, highlightSpecialChars } from '@codemirror/view';
import { EditorState } from '@codemirror/state';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { search, searchKeymap, openSearchPanel, closeSearchPanel, highlightSelectionMatches } from '@codemirror/search';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { syntaxHighlighting, HighlightStyle } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';
import MarkdownIt from 'markdown-it';
import taskLists from 'markdown-it-task-lists';
import { deriveTitle } from '../lib/derive-title.js';

const api = window.edgeNotes;

// ---------------------------------------------------------------------------
// Markdown renderer
// ---------------------------------------------------------------------------
const md = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: false,
  typographer: false,
});
md.use(taskLists, { enabled: true, label: true, labelAfter: false });

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------------------------------------------------------------------------
// CodeMirror syntax highlight
// ---------------------------------------------------------------------------
const mdHighlight = HighlightStyle.define([
  { tag: t.heading1, class: 'cm-heading cm-h1' },
  { tag: t.heading2, class: 'cm-heading cm-h2' },
  { tag: t.heading3, class: 'cm-heading cm-h3' },
  { tag: t.heading4, class: 'cm-heading cm-h4' },
  { tag: t.heading5, class: 'cm-heading cm-h5' },
  { tag: t.heading6, class: 'cm-heading cm-h6' },
  { tag: t.strong, class: 'cm-strong' },
  { tag: t.emphasis, class: 'cm-emphasis' },
  { tag: t.strikethrough, class: 'cm-strikethrough' },
  { tag: t.link, class: 'cm-link' },
  { tag: t.url, class: 'cm-url' },
  { tag: t.quote, class: 'cm-quote' },
  { tag: t.monospace, class: 'cm-monospace' },
  { tag: t.meta, class: 'cm-meta' },
  { tag: t.comment, class: 'cm-comment' },
]);

const cmPhrases = EditorState.phrases.of({
  Find: '查找',
  Replace: '替换',
  next: '下一个',
  previous: '上一个',
  all: '全部',
  'match case': '区分大小写',
  'by word': '全词',
  regexp: '正则',
  replace: '替换',
  'replace all': '全部替换',
  close: '关闭',
  'current match': '当前匹配',
  'replaced $ matches': '已替换 $ 处',
  'replaced match on line $': '已替换第 $ 行',
  'Go to line': '跳转到行',
  go: '跳转',
  'Control character': '控制字符',
});

// ---------------------------------------------------------------------------
// Element refs & state
// ---------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);

const appEl = $('app');
const handleEl = $('handle');
const dragZone = $('drag-zone');
const toolbarTitle = $('toolbar-title');
const handleTitle = $('handle-title');
const btnMode = $('btn-mode');
const btnFind = $('btn-find');
const btnStyle = $('btn-style');
const btnSettings = $('btn-settings');
const btnNew = $('btn-new');
const btnMore = $('btn-more');
const btnCollapse = $('btn-collapse');
const findbar = $('findbar');
const findInput = $('find-input');
const findCount = $('find-count');
const findPrev = $('find-prev');
const findNext = $('find-next');
const findClose = $('find-close');
const contentEl = $('content');
const previewEl = $('preview');
const editorEl = $('editor');
const emptyHint = $('empty-hint');
const emptyEditBtn = $('empty-edit');
const settingsEl = $('settings');
const appearanceEl = $('appearance');
const moreMenu = $('more-menu');
const setOpacity = $('set-opacity');
const setOpacityVal = $('set-opacity-val');
const swatchesEl = $('swatches');
const setBg = $('set-bg');
const textModeEl = $('text-mode');
const setFont = $('set-font');
const setFontVal = $('set-font-val');
const setLine = $('set-line');
const setLineVal = $('set-line-val');
const setAutohide = $('set-autohide');
const setPinned = $('set-pinned');
const setCollapseDelay = $('set-collapse-delay');
const setCollapseDelayVal = $('set-collapse-delay-val');
const setCollapseAnim = $('set-collapse-anim');
const setCollapseAnimVal = $('set-collapse-anim-val');
const setExpandAnim = $('set-expand-anim');
const setExpandAnimVal = $('set-expand-anim-val');
const setHandlePlain = $('set-handle-plain');
const setHandleColor = $('set-handle-color');
const setHideToolbar = $('set-hide-toolbar');
const appearanceApplySelf = $('appearance-apply-self');
const appearanceApplyAll = $('appearance-apply-all');
const settingsApplySelf = $('settings-apply-self');
const settingsApplyAll = $('settings-apply-all');
const setProtect = $('set-protect');
const setLinks = $('set-links');
const btnUndock = $('btn-undock');
const charCountEl = $('char-count');
const btnExport = $('btn-export');
const btnDelete = $('btn-delete');
const setApi = $('set-api');
const setApiPort = $('set-api-port');
const toastEl = $('toast');

let note = null;
let currentText = '';
let mode = 'preview';
let cmView = null;
let initialized = false;
let apiInfo = { enabled: false, port: 0 };
let toastTimer = null;
let focusHighlightTimer = null;

let saveTimer = null;
let patchTimer = null;
let pendingPatch = {};

const SWATCHES = [
  '#fffdf3', '#ffffff', '#f3f6fa', '#e8f2ff', '#e9f8ef', '#fff0f4',
  '#fff4e0', '#1f2430', '#111318', '#0f2a1e', '#1c1a2e', '#2a1a1a',
];

// preview search
let findRanges = [];
let findIndex = -1;
let findDebounce = null;

// gestures
let dragging = false;
let resizePointer = null;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return { r: 255, g: 253, b: 243 };
  const n = parseInt(m[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function luminance(rgb) {
  return (0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b) / 255;
}

function applyVisual() {
  if (!note) return;
  const rgb = hexToRgb(note.bgColor);
  const lum = luminance(rgb);
  let darkText;
  if (note.textMode === 'dark') darkText = true;
  else if (note.textMode === 'light') darkText = false;
  else darkText = lum > 0.55;

  const s = document.body.style;
  s.setProperty('--bg-rgb', `${rgb.r}, ${rgb.g}, ${rgb.b}`);
  s.setProperty('--bg-alpha', String(note.opacity));
  if (darkText) {
    s.setProperty('--text', '#1f2328');
    s.setProperty('--muted', 'rgba(31, 35, 40, 0.62)');
    s.setProperty('--border', 'rgba(31, 35, 40, 0.14)');
    s.setProperty('--soft', 'rgba(31, 35, 40, 0.055)');
    s.setProperty('--soft-2', 'rgba(31, 35, 40, 0.11)');
    s.setProperty('--accent', '#2563eb');
  } else {
    s.setProperty('--text', '#eef1f5');
    s.setProperty('--muted', 'rgba(238, 241, 245, 0.66)');
    s.setProperty('--border', 'rgba(255, 255, 255, 0.16)');
    s.setProperty('--soft', 'rgba(255, 255, 255, 0.07)');
    s.setProperty('--soft-2', 'rgba(255, 255, 255, 0.14)');
    s.setProperty('--accent', '#60a5fa');
  }
  s.setProperty('--font-size', `${note.fontSize}px`);
  s.setProperty('--line-height', String(note.lineHeight));
  s.setProperty('--handle-color', note.handleColor || '#2563eb');
  appEl.dataset.plainHandle = note.hideHandleTitle === true ? 'true' : 'false';
  appEl.dataset.hideToolbar = note.hideToolbar === true ? 'true' : 'false';
  if (previewEl) previewEl.classList.toggle('links-disabled', note.allowLinks !== true);
}

function updateTitles() {
  const title = note.title || '未命名便签';
  toolbarTitle.textContent = title;
  handleTitle.textContent = title;
  document.title = title;
}

function updateCharCount() {
  charCountEl.textContent = `${currentText.length.toLocaleString('zh-CN')} 字符`;
}

function updateEmptyHint() {
  const empty = !currentText.trim();
  emptyHint.hidden = !(empty && mode === 'preview');
}

function renderPreview() {
  previewEl.innerHTML = md.render(currentText || '');
  // open links externally instead of navigating the note window
  previewEl.querySelectorAll('a[href]').forEach((a) => {
    a.addEventListener('click', (e) => {
      e.preventDefault();
      if (note && note.allowLinks === true) {
        api.openExternal(a.getAttribute('href'));
      } else {
        showToast('超链接已禁用，可在 🎨 设置里允许点击打开');
      }
    });
  });
  previewEl.classList.toggle('links-disabled', !(note && note.allowLinks === true));
  updateEmptyHint();
  updateCharCount();
}

// ---------------------------------------------------------------------------
// Editor
// ---------------------------------------------------------------------------
function ensureEditor() {
  if (cmView) return cmView;
  const updateListener = EditorView.updateListener.of((u) => {
    if (u.docChanged) {
      currentText = u.state.doc.toString();
      scheduleSave();
      updateCharCount();
      updateEmptyHint();
    }
  });
  const state = EditorState.create({
    doc: currentText,
    extensions: [
      cmPhrases,
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightActiveLine(),
      highlightSpecialChars(),
      history(),
      drawSelection(),
      dropCursor(),
      EditorState.allowMultipleSelections.of(true),
      markdown({ base: markdownLanguage }),
      syntaxHighlighting(mdHighlight),
      search({ top: true }),
      highlightSelectionMatches(),
      EditorView.lineWrapping,
      keymap.of([...defaultKeymap, ...searchKeymap, ...historyKeymap, indentWithTab]),
      updateListener,
      EditorView.contentAttributes.of({ spellcheck: 'false' }),
    ],
  });
  cmView = new EditorView({ state, parent: editorEl });
  return cmView;
}

function commitEditorToText() {
  if (cmView) {
    const t = cmView.state.doc.toString();
    if (t !== currentText) currentText = t;
  }
}

// ---------------------------------------------------------------------------
// Saving
// ---------------------------------------------------------------------------
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushSave, 380);
}

function flushSave() {
  clearTimeout(saveTimer);
  saveTimer = null;
  if (!note) return;
  const t = deriveTitle(currentText);
  if (t && t !== note.title) {
    note.title = t;
    updateTitles();
  }
  api.saveContent(currentText, note.title || '未命名便签');
}

function queuePatch(patch) {
  Object.assign(pendingPatch, patch);
  clearTimeout(patchTimer);
  patchTimer = setTimeout(flushPatch, 90);
}

function flushPatch() {
  clearTimeout(patchTimer);
  patchTimer = null;
  const p = pendingPatch;
  pendingPatch = {};
  if (Object.keys(p).length) api.update(p);
}

// Explicit scope confirmation for the panels: "仅应用到本便签" keeps the default per-note behaviour.
function applyToSelf(scope) {
  flushPatch();
  showToast(scope === 'appearance' ? '已仅将外观改动应用到本便签' : '已仅将设置改动应用到本便签');
}

// "应用到全部便签": copy this note's options of the given panel to every note.
async function applyToAll(scope) {
  flushPatch();
  const n = await api.applyAll(scope);
  showToast(`已把${scope === 'appearance' ? '外观' : '设置'}应用到全部便签（${n || 0} 张）`);
}

// ---------------------------------------------------------------------------
// Mode handling
// ---------------------------------------------------------------------------
function setMode(nextMode, notifyMain = true) {
  const m = nextMode === 'edit' ? 'edit' : 'preview';
  const changed = m !== mode;
  mode = m;
  appEl.dataset.mode = mode;
  btnMode.textContent = mode === 'edit' ? '👁 预览' : '✎ 编辑';
  btnMode.classList.toggle('active', mode === 'edit');

  if (mode === 'edit') {
    closePreviewFind();
    ensureEditor();
    if (cmView.state.doc.toString() !== currentText) {
      cmView.dispatch({ changes: { from: 0, to: cmView.state.doc.length, insert: currentText } });
    }
    previewEl.hidden = true;
    editorEl.hidden = false;
    emptyHint.hidden = true;
    if (changed) cmView.focus();
    event_setEditing(true);
  } else {
    commitEditorToText();
    if (cmView) {
      try { closeSearchPanel(cmView); } catch (e) { /* ignore */ }
    }
    editorEl.hidden = true;
    previewEl.hidden = false;
    renderPreview();
    syncEditingFromFocus();
  }
  if (notifyMain) api.setMode(mode);
}

// editing flag wrapper (kept simple)
let lastEditingSent = null;
function event_setEditing(v) {
  if (lastEditingSent !== v) {
    lastEditingSent = v;
    api.setEditing(v);
  }
}
function syncEditingFromFocus() {
  // keep editing true if focus is in findbar / settings / menu / editor
  setTimeout(() => {
    const a = document.activeElement;
    event_setEditing(!!(a && a.closest && a.closest('#editor, #findbar, #appearance, #settings, #more-menu')));
  }, 0);
}

function toggleMode() {
  setMode(mode === 'preview' ? 'edit' : 'preview');
}

// ---------------------------------------------------------------------------
// Preview find (CSS Custom Highlight API)
// ---------------------------------------------------------------------------
function supportsHighlight() {
  return !!(window.CSS && CSS.highlights && typeof Highlight === 'function');
}

function clearPreviewFindHighlights() {
  if (supportsHighlight()) {
    try {
      CSS.highlights.delete('ep-find-match');
      CSS.highlights.delete('ep-find-current');
    } catch (e) { /* ignore */ }
  }
  findRanges = [];
  findIndex = -1;
}

function closePreviewFind() {
  findbar.hidden = true;
  clearPreviewFindHighlights();
  findCount.textContent = '0/0';
}

function collectTextNodes(root) {
  const nodes = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(n) {
      if (!n.nodeValue || !n.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  let n;
  while ((n = walker.nextNode())) nodes.push(n);
  return nodes;
}

function findRangesInRoot(root, query, max = 4000) {
  const ranges = [];
  const ql = String(query || '').trim().toLowerCase();
  if (!ql) return ranges;
  const nodes = collectTextNodes(root);
  for (const node of nodes) {
    const text = node.nodeValue.toLowerCase();
    let from = 0;
    while (ranges.length < max) {
      const idx = text.indexOf(ql, from);
      if (idx === -1) break;
      const r = document.createRange();
      r.setStart(node, idx);
      r.setEnd(node, idx + ql.length);
      ranges.push(r);
      from = idx + Math.max(1, ql.length);
    }
    if (ranges.length >= max) break;
  }
  return ranges;
}

function runPreviewFind(query, selectFirst = true) {
  clearPreviewFindHighlights();
  const q = (query || '').trim();
  if (!q) {
    updateFindCount();
    return;
  }
  findRanges = findRangesInRoot(previewEl, q, 4000);
  if (findRanges.length && selectFirst) {
    findIndex = 0;
    showFindMatch();
  } else {
    updateFindCount();
  }
}

function showFindMatch() {
  if (!findRanges.length) {
    updateFindCount();
    return;
  }
  findIndex = ((findIndex % findRanges.length) + findRanges.length) % findRanges.length;
  if (supportsHighlight()) {
    try {
      CSS.highlights.set('ep-find-match', new Highlight(...findRanges));
      CSS.highlights.set('ep-find-current', new Highlight(findRanges[findIndex]));
    } catch (e) { /* fallback: no highlight */ }
  }
  const range = findRanges[findIndex];
  let el = range.startContainer;
  if (el.nodeType === Node.TEXT_NODE) el = el.parentElement;
  if (el && el.scrollIntoView) {
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
  }
  updateFindCount();
}

function updateFindCount() {
  if (!findRanges.length) findCount.textContent = '0/0';
  else findCount.textContent = `${findIndex + 1}/${findRanges.length}`;
}

// ---------------------------------------------------------------------------
// Toast + external sync + AI focus commands
// ---------------------------------------------------------------------------
function showToast(message, ms = 2400) {
  if (!toastEl) return;
  toastEl.textContent = message;
  toastEl.hidden = false;
  // force reflow so the transition plays every time
  void toastEl.offsetWidth;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.classList.remove('show');
    setTimeout(() => { if (!toastEl.classList.contains('show')) toastEl.hidden = true; }, 200);
  }, ms);
}

function handleExternalUpdate(data) {
  if (!initialized || !data) return;
  const changed = typeof data.content === 'string' && data.content !== currentText;
  if (typeof data.content === 'string') currentText = data.content;
  if (data.title && note && data.title !== note.title) {
    note.title = data.title;
    updateTitles();
  }
  if (cmView && cmView.state.doc.toString() !== currentText) {
    cmView.dispatch({ changes: { from: 0, to: cmView.state.doc.length, insert: currentText } });
  }
  if (!findbar.hidden) closePreviewFind();
  if (mode === 'preview') renderPreview();
  updateEmptyHint();
  updateCharCount();
  if (changed) showToast('已从外部同步更新');
}

function handleFocusCommand(cmd) {
  if (!cmd || cmd.type !== 'focus' || !cmd.text) return;
  const text = String(cmd.text);
  const occurrence = Math.max(1, Math.trunc(Number(cmd.occurrence) || 1));
  const highlightMs = Math.max(1000, Number(cmd.highlightMs) || 8000);
  const needle = text.toLowerCase();

  if (mode === 'edit' && cmView) {
    const doc = cmView.state.doc.toString();
    const hay = doc.toLowerCase();
    const positions = [];
    let from = 0;
    while (true) {
      const pos = hay.indexOf(needle, from);
      if (pos === -1) break;
      positions.push(pos);
      from = pos + Math.max(1, needle.length);
    }
    if (!positions.length) {
      showToast(`未找到：${text}`);
      return;
    }
    const idx = Math.min(occurrence, positions.length) - 1;
    const start = positions[idx];
    cmView.dispatch({
      selection: { anchor: start, head: Math.min(doc.length, start + text.length) },
      effects: EditorView.scrollIntoView(start, { y: 'center' }),
    });
    cmView.focus();
    showToast(`已定位到第 ${idx + 1}/${positions.length} 处`);
    return;
  }

  // preview mode
  if (previewEl.hidden) {
    renderPreview();
    previewEl.hidden = false;
    editorEl.hidden = true;
  }
  const ranges = findRangesInRoot(previewEl, text, 4000);
  if (!ranges.length) {
    showToast(`未找到：${text}`);
    return;
  }
  const idx = Math.min(occurrence, ranges.length) - 1;
  const range = ranges[idx];
  if (supportsHighlight()) {
    try {
      CSS.highlights.set('ep-find-match', new Highlight(...ranges.slice(0, 2000)));
      CSS.highlights.set('ep-focus', new Highlight(range));
    } catch (e) { /* ignore */ }
  }
  let el = range.startContainer;
  if (el.nodeType === Node.TEXT_NODE) el = el.parentElement;
  if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
  showToast(`已定位到第 ${idx + 1}/${ranges.length} 处`);
  clearTimeout(focusHighlightTimer);
  focusHighlightTimer = setTimeout(() => {
    if (!supportsHighlight()) return;
    try {
      CSS.highlights.delete('ep-focus');
      CSS.highlights.delete('ep-find-match');
      CSS.highlights.delete('ep-find-current');
    } catch (e) { /* ignore */ }
  }, highlightMs);
}

function handleMainCommand(cmd) {
  if (!cmd) return;
  if (cmd.type === 'open-settings') {
    hideAllPopups(false);
    openSettings();
    return;
  }
  if (cmd.type === 'open-appearance') {
    hideAllPopups(false);
    openAppearance();
    return;
  }
  handleFocusCommand(cmd);
}

function openPreviewFind() {
  findbar.hidden = false;
  findInput.focus();
  findInput.select();
  if (findInput.value) runPreviewFind(findInput.value, true);
  event_setEditing(true);
}

function previewFindStep(delta) {
  if (!findRanges.length) return;
  findIndex += delta;
  showFindMatch();
}

function findAction() {
  if (mode === 'edit') {
    hideAllPopups(false);
    ensureEditor();
    openSearchPanel(cmView);
    cmView.focus();
    event_setEditing(true);
  } else {
    hideAllPopups(false);
    openPreviewFind();
  }
}

// ---------------------------------------------------------------------------
// Settings & popups
// ---------------------------------------------------------------------------
let appearanceOpen = false;
let settingsOpen = false;
let moreOpen = false;

function refreshUiLock() {
  api.setUiLock(appearanceOpen || settingsOpen || moreOpen);
}

function closeAppearance() {
  if (!appearanceOpen) return;
  appearanceOpen = false;
  appearanceEl.hidden = true;
  btnStyle.classList.remove('active');
  refreshUiLock();
}

function closeSettings() {
  if (!settingsOpen) return;
  settingsOpen = false;
  settingsEl.hidden = true;
  btnSettings.classList.remove('active');
  refreshUiLock();
}

function openAppearance() {
  closeSettings();
  closeMore();
  appearanceOpen = true;
  appearanceEl.hidden = false;
  btnStyle.classList.add('active');
  syncControls();
  refreshUiLock();
}

function openSettings() {
  closeAppearance();
  closeMore();
  settingsOpen = true;
  settingsEl.hidden = false;
  btnSettings.classList.add('active');
  syncControls();
  refreshUiLock();
}

function closeMore() {
  if (!moreOpen) return;
  moreOpen = false;
  moreMenu.hidden = true;
  btnMore.classList.remove('active');
  refreshUiLock();
}

function openMore() {
  closeAppearance();
  closeSettings();
  moreOpen = true;
  moreMenu.hidden = false;
  btnMore.classList.add('active');
  refreshUiLock();
}

function closePreviewFindIfOpen() {
  if (!findbar.hidden) closePreviewFind();
}

function closeCmSearchIfOpen() {
  if (mode === 'edit' && cmView) {
    try { closeSearchPanel(cmView); } catch (e) { /* ignore */ }
  }
}

function hideAllPopups(includeFind = true) {
  closeAppearance();
  closeSettings();
  closeMore();
  if (includeFind) {
    closePreviewFindIfOpen();
    closeCmSearchIfOpen();
  }
}

function buildSwatches() {
  swatchesEl.innerHTML = '';
  for (const color of SWATCHES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swatch';
    b.style.background = color;
    b.dataset.color = color;
    b.title = color;
    b.addEventListener('click', () => {
      note.bgColor = color;
      setBg.value = color;
      applyVisual();
      syncControls();
      queuePatch({ bgColor: color });
    });
    swatchesEl.appendChild(b);
  }
}

function formatCollapseDelay(ms) {
  const v = ms ?? 450;
  return v === 0 ? '0（立即）' : `${v}ms`;
}

function formatAnimMs(ms) {
  const v = ms ?? 170;
  return v === 0 ? '0（无动画）' : `${v}ms`;
}

function syncControls() {
  if (!note) return;
  setOpacity.value = Math.round(note.opacity * 100);
  setOpacityVal.textContent = `${Math.round(note.opacity * 100)}%`;
  setBg.value = note.bgColor;
  buildSwatchesActive();
  textModeEl.querySelectorAll('.seg-btn').forEach((el) => {
    el.classList.toggle('active', el.dataset.v === (note.textMode || 'auto'));
  });
  setFont.value = note.fontSize;
  setFontVal.textContent = `${note.fontSize}px`;
  setLine.value = note.lineHeight;
  setLineVal.textContent = Number(note.lineHeight).toFixed(2).replace(/0$/, '');
  setAutohide.checked = !!note.autoHide;
  setPinned.checked = !!note.pinned;
  setCollapseDelay.value = note.collapseDelay ?? 450;
  setCollapseDelayVal.textContent = formatCollapseDelay(note.collapseDelay);
  setCollapseAnim.value = note.collapseAnimMs ?? 170;
  setCollapseAnimVal.textContent = formatAnimMs(note.collapseAnimMs);
  setExpandAnim.value = note.expandAnimMs ?? 170;
  setExpandAnimVal.textContent = formatAnimMs(note.expandAnimMs);
  setHandlePlain.checked = note.hideHandleTitle === true;
  setHandleColor.value = note.handleColor || '#2563eb';
  setHideToolbar.checked = note.hideToolbar === true;
  setProtect.checked = note.contentProtection !== false;
  setLinks.checked = note.allowLinks === true;
  setApi.checked = !!apiInfo.enabled;
  setApiPort.textContent = String(apiInfo.port || 17890);
  settingsEl.querySelectorAll('.edge-btns [data-edge]').forEach((el) => {
    el.classList.toggle('active', el.dataset.edge === note.edge);
  });
  btnUndock.disabled = !note.edge;
  updateCharCount();
}

// ---------------------------------------------------------------------------
// State from main
// ---------------------------------------------------------------------------
function handleState(s) {
  if (!s || !s.note) return;
  const first = !initialized;
  note = { ...(note || {}), ...s.note };
  if (first) {
    currentText = note.content || '';
    initialized = true;
    mode = note.mode === 'edit' ? 'edit' : 'preview';
    appEl.dataset.mode = mode;
    btnMode.textContent = mode === 'edit' ? '👁 预览' : '✎ 编辑';
    btnMode.classList.toggle('active', mode === 'edit');
  }
  appEl.dataset.edge = note.edge || 'none';
  appEl.dataset.collapsed = s.collapsed ? 'true' : 'false';
  if (note.pinned) appEl.dataset.collapsed = 'false';
  if (typeof s.apiEnabled === 'boolean') {
    apiInfo.enabled = s.apiEnabled;
    apiInfo.port = s.apiPort || 0;
    if (settingsOpen || appearanceOpen) syncControls();
  }
  if (s.collapsed) {
    closeAppearance();
    closeSettings();
    closeMore();
    closePreviewFindIfOpen();
    const ae = document.activeElement;
    if (ae && ae !== document.body && typeof ae.blur === 'function') ae.blur();
    event_setEditing(false);
  }

  applyVisual();
  updateTitles();
  if (settingsOpen || appearanceOpen) syncControls();
  buildSwatchesActive();
  updateCharCount();

  if (first) {
    renderPreview();
    updateEmptyHint();
    if (mode === 'edit') {
      ensureEditor();
      previewEl.hidden = true;
      editorEl.hidden = false;
    } else {
      editorEl.hidden = true;
      previewEl.hidden = false;
    }
  }
}

function buildSwatchesActive() {
  if (!note) return;
  swatchesEl.querySelectorAll('.swatch').forEach((el) => {
    el.classList.toggle('active', el.dataset.color.toLowerCase() === String(note.bgColor).toLowerCase());
  });
}

// ---------------------------------------------------------------------------
// Event wiring
// ---------------------------------------------------------------------------
function wireToolbar() {
  btnMode.addEventListener('click', () => toggleMode());
  btnFind.addEventListener('click', () => findAction());
  btnStyle.addEventListener('click', () => (appearanceOpen ? closeAppearance() : openAppearance()));
  btnSettings.addEventListener('click', () => (settingsOpen ? closeSettings() : openSettings()));
  btnNew.addEventListener('click', () => api.newNote());
  btnMore.addEventListener('click', () => (moreOpen ? closeMore() : openMore()));
  btnCollapse.addEventListener('click', () => {
    hideAllPopups(true);
    flushSave();
    const ae = document.activeElement;
    if (ae && ae !== document.body && typeof ae.blur === 'function') ae.blur();
    event_setEditing(false);
    api.collapse();
  });

  moreMenu.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    closeMore();
    if (act === 'new') api.newNote();
    else if (act === 'import') api.importMd();
    else if (act === 'export') {
      flushSave();
      api.exportMd(currentText, deriveTitle(currentText) || (note && note.title) || '便签');
    } else if (act === 'copy-prompt') {
      api.copyAiPrompt();
      showToast('已复制 AI 提词稿提示词，可直接粘贴给 AI');
    } else if (act === 'data') api.openDataDir();
    else if (act === 'quit') {
      flushSave();
      api.quit();
    }
  });
}

function wireDrag() {
  dragZone.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    hideAllPopups(true);
    try { dragZone.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    dragging = true;
    appEl.dataset.dragging = 'true';
    api.moveStart();
  });
  const endDrag = (e) => {
    if (!dragging) return;
    dragging = false;
    delete appEl.dataset.dragging;
    try { dragZone.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    api.moveEnd();
  };
  dragZone.addEventListener('pointerup', endDrag);
  dragZone.addEventListener('pointercancel', endDrag);
  dragZone.addEventListener('lostpointercapture', () => {
    if (dragging) {
      dragging = false;
      delete appEl.dataset.dragging;
      api.moveEnd();
    }
  });
  dragZone.addEventListener('dblclick', () => api.dock(note && note.edge ? 'left' : 'right'));
}

function wireResize() {
  const start = (e) => {
    const el = e.currentTarget;
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const dir = el.dataset.dir || 'se';
    try { el.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    resizePointer = e.pointerId;
    appEl.dataset.resizing = 'true';
    api.resizeStart(dir);
  };
  const end = (e) => {
    if (resizePointer === null) return;
    resizePointer = null;
    delete appEl.dataset.resizing;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    api.resizeEnd();
  };
  document.querySelectorAll('.rz').forEach((el) => {
    el.addEventListener('pointerdown', start);
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  });
  const grip = $('size-grip');
  grip.dataset.dir = 'se';
  grip.addEventListener('pointerdown', start);
  grip.addEventListener('pointerup', end);
  grip.addEventListener('pointercancel', end);

  window.addEventListener('blur', () => {
    if (resizePointer !== null) {
      resizePointer = null;
      delete appEl.dataset.resizing;
      api.resizeEnd();
    }
    if (dragging) {
      dragging = false;
      delete appEl.dataset.dragging;
      api.moveEnd();
    }
  });
}

function wireFindbar() {
  findInput.addEventListener('input', () => {
    clearTimeout(findDebounce);
    findDebounce = setTimeout(() => {
      runPreviewFind(findInput.value, false);
      if (findRanges.length) {
        findIndex = 0;
        showFindMatch();
      } else {
        updateFindCount();
      }
    }, 100);
  });
  findInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (e.shiftKey) previewFindStep(-1);
      else previewFindStep(1);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closePreviewFind();
      previewEl.focus();
    }
  });
  findPrev.addEventListener('click', () => previewFindStep(-1));
  findNext.addEventListener('click', () => previewFindStep(1));
  findClose.addEventListener('click', () => closePreviewFind());
}

function wireSettings() {
  setOpacity.addEventListener('input', () => {
    const v = Number(setOpacity.value) / 100;
    note.opacity = v;
    setOpacityVal.textContent = `${setOpacity.value}%`;
    applyVisual();
    queuePatch({ opacity: v });
  });
  setBg.addEventListener('input', () => {
    note.bgColor = setBg.value;
    applyVisual();
    buildSwatchesActive();
    queuePatch({ bgColor: setBg.value });
  });
  textModeEl.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    note.textMode = btn.dataset.v;
    applyVisual();
    syncControls();
    queuePatch({ textMode: note.textMode });
  });
  setFont.addEventListener('input', () => {
    note.fontSize = Number(setFont.value);
    setFontVal.textContent = `${note.fontSize}px`;
    applyVisual();
    queuePatch({ fontSize: note.fontSize });
  });
  setLine.addEventListener('input', () => {
    note.lineHeight = Number(setLine.value);
    setLineVal.textContent = note.lineHeight.toFixed(2).replace(/0$/, '');
    applyVisual();
    queuePatch({ lineHeight: note.lineHeight });
  });
  setAutohide.addEventListener('change', () => {
    note.autoHide = setAutohide.checked;
    queuePatch({ autoHide: note.autoHide });
  });
  setPinned.addEventListener('change', () => {
    note.pinned = setPinned.checked;
    if (note.pinned) {
      note.autoHide = false;
      setAutohide.checked = false;
    }
    api.update({ pinned: note.pinned, autoHide: note.pinned ? false : note.autoHide });
  });
  setCollapseDelay.addEventListener('input', () => {
    const v = Number(setCollapseDelay.value);
    note.collapseDelay = v;
    setCollapseDelayVal.textContent = formatCollapseDelay(v);
    queuePatch({ collapseDelay: v });
  });
  setCollapseAnim.addEventListener('input', () => {
    const v = Number(setCollapseAnim.value);
    note.collapseAnimMs = v;
    setCollapseAnimVal.textContent = formatAnimMs(v);
    queuePatch({ collapseAnimMs: v });
  });
  setExpandAnim.addEventListener('input', () => {
    const v = Number(setExpandAnim.value);
    note.expandAnimMs = v;
    setExpandAnimVal.textContent = formatAnimMs(v);
    queuePatch({ expandAnimMs: v });
  });
  setHandlePlain.addEventListener('change', () => {
    if (setHandlePlain.checked && !window.confirm('隐藏标题后，收起时边缘细条只剩一个色块；把鼠标移到色块上即可展开便签。确定继续吗？')) {
      setHandlePlain.checked = false;
      return;
    }
    note.hideHandleTitle = setHandlePlain.checked;
    applyVisual();
    queuePatch({ hideHandleTitle: note.hideHandleTitle });
    showToast(note.hideHandleTitle ? '收起时仅显示色块' : '已恢复显示细条标题');
  });
  setHandleColor.addEventListener('input', () => {
    note.handleColor = setHandleColor.value;
    applyVisual();
    queuePatch({ handleColor: note.handleColor });
  });
  setHideToolbar.addEventListener('change', () => {
    note.hideToolbar = setHideToolbar.checked;
    applyVisual();
    queuePatch({ hideToolbar: note.hideToolbar });
    showToast(note.hideToolbar ? '已隐藏标题栏；可在托盘图标右键菜单打开「便签设置」' : '已恢复显示标题栏');
  });
  setProtect.addEventListener('change', () => {
    note.contentProtection = setProtect.checked;
    queuePatch({ contentProtection: note.contentProtection });
  });
  setLinks.addEventListener('change', () => {
    note.allowLinks = setLinks.checked;
    previewEl.classList.toggle('links-disabled', !note.allowLinks);
    queuePatch({ allowLinks: note.allowLinks });
    showToast(note.allowLinks ? '已允许点击打开超链接' : '已禁止点击打开超链接');
  });
  setApi.addEventListener('change', () => {
    api.setApiEnabled(setApi.checked);
    showToast(setApi.checked ? '正在开启本地 AI 接口…' : '已关闭本地 AI 接口');
  });
  settingsEl.querySelectorAll('.edge-btns [data-edge]').forEach((btn) => {
    btn.addEventListener('click', () => {
      api.dock(btn.dataset.edge);
    });
  });
  btnUndock.addEventListener('click', () => api.undock());
  btnExport.addEventListener('click', () => {
    flushSave();
    api.exportMd(currentText, deriveTitle(currentText) || note.title || '便签');
  });
  btnDelete.addEventListener('click', () => api.remove());
  appearanceApplySelf.addEventListener('click', () => applyToSelf('appearance'));
  appearanceApplyAll.addEventListener('click', () => applyToAll('appearance'));
  settingsApplySelf.addEventListener('click', () => applyToSelf('settings'));
  settingsApplyAll.addEventListener('click', () => applyToAll('settings'));
}

function wireGlobal() {
  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      e.stopPropagation();
      findAction();
    } else if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'e') {
      e.preventDefault();
      toggleMode();
    } else if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') {
      e.preventDefault();
      flushSave();
      if (note) api.saveContent(currentText, note.title || '未命名便签');
    } else if (e.key === 'Escape') {
      if (appearanceOpen || settingsOpen || moreOpen) {
        e.preventDefault();
        hideAllPopups(false);
      } else if (!findbar.hidden) {
        e.preventDefault();
        closePreviewFind();
      } else if (mode === 'edit' && cmView) {
        // close search panel if it's open (CM does not always stop propagation)
        const panel = cmView.dom.querySelector('.cm-search');
        if (panel) {
          e.preventDefault();
          closeSearchPanel(cmView);
          cmView.focus();
        }
      }
    }
  }, true);

  // click outside closes popups and clears editor focus collapse lock
  document.addEventListener('pointerdown', (e) => {
    const t = e.target;
    if (appearanceOpen && !t.closest('#appearance') && !t.closest('#btn-style')) closeAppearance();
    if (settingsOpen && !t.closest('#settings') && !t.closest('#btn-settings')) closeSettings();
    if (moreOpen && !t.closest('#more-menu') && !t.closest('#btn-more')) closeMore();
  }, true);

  // focus tracking for auto-hide
  document.addEventListener('focusin', (e) => {
    if (e.target.closest && e.target.closest('#editor, #findbar, #appearance, #settings, #more-menu')) {
      event_setEditing(true);
    }
  });
  document.addEventListener('focusout', syncEditingFromFocus);

  // context menu for input/copy/paste
  document.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    api.contextMenu();
  });
}

function wireMisc() {
  handleEl.addEventListener('click', () => api.expand());

  previewEl.addEventListener('dblclick', (e) => {
    if (e.target.closest('a')) return;
    setMode('edit');
  });
  previewEl.addEventListener('pointerdown', () => {
    // clicking preview closes overlays
    if (appearanceOpen) closeAppearance();
    if (settingsOpen) closeSettings();
    if (moreOpen) closeMore();
  });

  emptyEditBtn.addEventListener('click', () => setMode('edit'));

  // flush pending edits on unload
  window.addEventListener('beforeunload', () => {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
      if (note) api.saveContent(currentText, note.title || '未命名便签');
    }
  });

  // prevent drag/scale gestures from doing browser things
  document.addEventListener('dragstart', (e) => e.preventDefault());
  window.addEventListener('resize', () => {
    if (cmView) cmView.requestMeasure();
  });
}

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------
async function boot() {
  buildSwatches();
  wireToolbar();
  wireDrag();
  wireResize();
  wireFindbar();
  wireSettings();
  wireGlobal();
  wireMisc();
  api.onState(handleState);
  if (api.onExternal) api.onExternal(handleExternalUpdate);
  if (api.onCommand) api.onCommand(handleMainCommand);
  const state = await api.getState();
  if (state) handleState(state);
}

boot();
