'use strict';
// Generates app/tray.png, build/icon.png and build/icon.ico without external image deps.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

function insideRound(u, v, x0, y0, w, h, r) {
  if (u < x0 || v < y0 || u > x0 + w || v > y0 + h) return false;
  const rx = Math.min(Math.max(u, x0 + r), x0 + w - r);
  const ry = Math.min(Math.max(v, y0 + r), y0 + h - r);
  const dx = u - rx, dy = v - ry;
  return dx * dx + dy * dy <= r * r;
}

// Sample colour at a point in 32x32 design space. Returns [r,g,b,a] or null.
function sample(u, v) {
  if (!insideRound(u, v, 1, 1, 30, 30, 7)) return null;
  const t = Math.max(0, Math.min(1, (v - 1) / 30));
  let r = Math.round(59 + (29 - 59) * t);
  let g = Math.round(130 + (78 - 130) * t);
  let b = Math.round(246 + (216 - 246) * t);
  let a = 255;
  // white note lines
  const line = u >= 8 && u <= 23 && ((v >= 10 && v <= 11) || (v >= 15 && v <= 16) || (v >= 20 && v <= 21));
  const dot = (u - 10) * (u - 10) + (v - 25.5) * (v - 25.5) <= 2.2;
  if (line) { r = 255; g = 255; b = 255; }
  else if (dot) { r = 255; g = 255; b = 255; a = 235; }
  return [r, g, b, a];
}

function renderRGBA(size) {
  const out = Buffer.alloc(size * size * 4, 0);
  const SS = 4;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let sumA = 0, sumR = 0, sumG = 0, sumB = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const u = ((px + (sx + 0.5) / SS) / size) * 32;
          const v = ((py + (sy + 0.5) / SS) / size) * 32;
          const c = sample(u, v);
          if (!c) continue;
          const a = c[3] / 255;
          sumA += a;
          sumR += c[0] * a;
          sumG += c[1] * a;
          sumB += c[2] * a;
        }
      }
      const n = SS * SS;
      const alpha = sumA / n;
      if (alpha <= 0) continue;
      const i = (py * size + px) * 4;
      out[i] = Math.round(sumR / sumA);
      out[i + 1] = Math.round(sumG / sumA);
      out[i + 2] = Math.round(sumB / sumA);
      out[i + 3] = Math.round(alpha * 255);
    }
  }
  return out;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(size) {
  const px = renderRGBA(size);
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function buildIco(sizes) {
  const images = sizes.map((s) => ({ size: s, png: encodePng(s) }));
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  const entries = [];
  let offset = 6 + 16 * images.length;
  for (const img of images) {
    const e = Buffer.alloc(16);
    e[0] = img.size >= 256 ? 0 : img.size;
    e[1] = img.size >= 256 ? 0 : img.size;
    e[2] = 0; e[3] = 0;
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(img.png.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += img.png.length;
    entries.push(e);
  }
  return Buffer.concat([header, ...entries, ...images.map((i) => i.png)]);
}

const appDir = path.join(__dirname, '..', 'app');
const buildDir = path.join(__dirname, '..', 'build');
fs.mkdirSync(buildDir, { recursive: true });
fs.writeFileSync(path.join(appDir, 'tray.png'), encodePng(32));
fs.writeFileSync(path.join(buildDir, 'icon.png'), encodePng(256));
fs.writeFileSync(path.join(buildDir, 'icon.ico'), buildIco([16, 24, 32, 48, 64, 128, 256]));
console.log('wrote app/tray.png, build/icon.png, build/icon.ico');
