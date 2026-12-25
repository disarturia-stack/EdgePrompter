'use strict';

// Markdown note file format:
//
//   ---
//   id: "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
//   title: "标题"
//   x: 1050
//   ...
//   ---
//   <markdown content>
//
// Values are JSON-encoded scalars so the file stays human readable while being
// parseable without any YAML dependency. Files without a frontmatter block are
// treated as plain Markdown and adopted automatically.

const META_KEYS = [
  'id', 'title', 'x', 'y', 'width', 'height',
  'edge', 'dockOffset', 'autoHide', 'pinned',
  'opacity', 'bgColor', 'textMode', 'fontSize', 'lineHeight',
  'contentProtection', 'allowLinks', 'collapseDelay', 'collapseAnimMs', 'expandAnimMs', 'hideHandleTitle', 'handleColor', 'hideToolbar',
  'mode', 'updatedAt',
];

function serializeNote(note) {
  const lines = ['---'];
  for (const key of META_KEYS) {
    let value;
    if (key === 'x' || key === 'y' || key === 'width' || key === 'height' || key === 'dockOffset' || key === 'updatedAt' || key === 'collapseDelay' || key === 'collapseAnimMs' || key === 'expandAnimMs') {
      value = Math.round(Number(note[key]) || 0);
    } else if (key === 'opacity' || key === 'fontSize' || key === 'lineHeight') {
      value = Number(note[key]);
    } else if (key === 'autoHide' || key === 'pinned' || key === 'contentProtection' || key === 'allowLinks' || key === 'hideHandleTitle' || key === 'hideToolbar') {
      value = key === 'allowLinks' ? note[key] === true : key === 'contentProtection' ? note[key] !== false : key === 'autoHide' ? note[key] !== false : !!note[key];
    } else if (key === 'edge') {
      value = note.edge || null;
    } else {
      value = note[key];
    }
    lines.push(`${key}: ${JSON.stringify(value)}`);
  }
  lines.push('---', '');
  return lines.join('\n') + (typeof note.content === 'string' ? note.content : '');
}

function parseFrontmatter(text) {
  const src = String(text == null ? '' : text).replace(/^﻿/, '');
  if (!/^---\r?\n/.test(src)) return { meta: null, content: src };
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(src);
  if (!m) return { meta: null, content: src };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const raw = line.slice(idx + 1).trim();
    if (!key) continue;
    try {
      meta[key] = JSON.parse(raw);
    } catch (e) {
      meta[key] = raw.replace(/^["']|["']$/g, '');
    }
  }
  return { meta, content: src.slice(m[0].length) };
}

module.exports = { serializeNote, parseFrontmatter, META_KEYS };
