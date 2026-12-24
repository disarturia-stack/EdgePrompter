'use strict';

// Derive a short note title from Markdown content:
// first heading, else the first non-blank line that is not a horizontal rule.
// Shared by the main process (file import / API) and the renderer (live typing).

function stripMd(s) {
  return String(s)
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_~>#]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function deriveTitle(text) {
  if (!text) return '';
  const lines = String(text).split(/\r?\n/);
  for (const line of lines) {
    const h = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (h) return stripMd(h[1]).slice(0, 28);
  }
  for (const line of lines) {
    const t = line.trim();
    if (t && !/^([-*_]\s*){3,}$/.test(t)) return stripMd(t).slice(0, 28);
  }
  return '';
}

module.exports = { deriveTitle };
