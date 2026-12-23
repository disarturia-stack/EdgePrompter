#!/usr/bin/env node
// EdgePrompter CLI — talks to the local AI API (127.0.0.1 + token).
// Requires Node.js 18+ (built-in fetch). No external dependencies.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

function baseDir() {
  if (process.env.EP_BASE_DIR) return process.env.EP_BASE_DIR;
  if (process.env.EP_DATA_DIR) return path.dirname(process.env.EP_DATA_DIR);
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'EdgePrompter');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'EdgePrompter');
  }
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'EdgePrompter');
}

function fail(msg, code = 1) {
  console.error(msg);
  process.exit(code);
}

function loadInfo() {
  const file = path.join(baseDir(), 'api-info.json');
  if (!fs.existsSync(file)) {
    fail(
      '无法连接 EdgePrompter：未找到本地 AI 接口信息。\n' +
      '请先启动 EdgePrompter，并在便签设置（🎨）或托盘菜单中确认「本地 AI 接口」已开启。'
    );
  }
  let info;
  try {
    info = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    fail(`无法读取 ${file}：${e.message}`);
  }
  if (!info || !info.port || !info.token) fail(`接口信息不完整：${file}`);
  return info;
}

async function request(method, apiPath, body) {
  const info = loadInfo();
  const url = `http://127.0.0.1:${info.port}${apiPath}`;
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: {
        'X-EP-Token': info.token,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) {
    fail(
      `无法连接 EdgePrompter（${url}）：${e && e.message ? e.message : e}\n` +
      '请确认应用正在运行，且本地 AI 接口没有被关闭。若刚异常退出，可删除旧的 api-info.json 后重启应用。'
    );
  }
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch (e) {
    data = { ok: false, error: `非 JSON 响应（HTTP ${res.status}）：${text.slice(0, 200)}` };
  }
  if (!res.ok || data.ok === false) {
    fail(`请求失败（HTTP ${res.status}）：${data.error || text.slice(0, 300)}`);
  }
  return data;
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith('--')) {
      const key = a.slice(2);
      if (key.startsWith('no-')) {
        flags[key.slice(3)] = false;
      } else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) {
        flags[key] = argv[i + 1];
        i++;
      } else {
        flags[key] = true;
      }
    } else if (/^-[a-zA-Z]$/.test(a)) {
      const key = a[1];
      if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('-')) {
        flags[key] = argv[i + 1];
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

const bool = (v, fallback) => {
  if (v === undefined) return fallback;
  if (typeof v === 'boolean') return v;
  if (v === 'true' || v === '1' || v === 'yes' || v === 'on') return true;
  if (v === 'false' || v === '0' || v === 'no' || v === 'off') return false;
  return fallback;
};

function readText(flags) {
  if (flags.file !== undefined) {
    if (String(flags.file) === '-') return fs.readFileSync(0, 'utf8');
    const f = path.resolve(String(flags.file));
    if (!fs.existsSync(f)) fail(`文件不存在：${f}`);
    return fs.readFileSync(f, 'utf8');
  }
  if (flags.content !== undefined) return String(flags.content);
  if (flags.c !== undefined) return String(flags.c);
  return undefined;
}

function commonPayload(flags) {
  const p = {};
  const title = flags.title ?? flags.t;
  if (title !== undefined && title !== true) p.title = String(title);
  if (flags.mode !== undefined) p.mode = String(flags.mode);
  const num = (names, key) => {
    for (const n of names) {
      if (flags[n] !== undefined && flags[n] !== true && Number.isFinite(Number(flags[n]))) {
        p[key] = Number(flags[n]);
        return;
      }
    }
  };
  num(['width'], 'width');
  num(['height'], 'height');
  num(['opacity'], 'opacity');
  num(['font-size', 'fontSize'], 'fontSize');
  num(['line-height', 'lineHeight'], 'lineHeight');
  if (flags['bg-color'] || flags.bgColor) p.bgColor = String(flags['bg-color'] || flags.bgColor);
  if (flags['text-mode'] || flags.textMode) p.textMode = String(flags['text-mode'] || flags.textMode);
  if (flags.pinned !== undefined) p.pinned = bool(flags.pinned, true);
  if (flags['auto-hide'] !== undefined) p.autoHide = bool(flags['auto-hide'], true);
  if (flags.autohide !== undefined) p.autoHide = bool(flags.autohide, true);
  if (flags.protect !== undefined) p.contentProtection = bool(flags.protect, true);
  if (flags['no-protect']) p.contentProtection = false;
  return p;
}

function usage() {
  console.log(`EdgePrompter CLI — 通过本地接口操控桌面提词便签

用法:
  ep status                              查看应用与接口状态
  ep list [--json] [--full]              列出所有便签
  ep get <id> [--raw]                    读取一张便签（默认输出 Markdown 正文）
  ep create --file draft.md [选项]       新建便签（也支持 --content "..."）
  ep update <id> --file draft.md [选项]  更新便签内容或外观
  ep focus <id> <文字> [--occurrence N]  在便签中定位文字并高亮滚动
  ep dock <id> <left|right|top|bottom>   吸附到屏幕边缘
  ep show <id> [--hold 8000]             展开便签（默认保持 8 秒后恢复自动收起）
  ep hide <id>                           收起便签
  ep delete <id>                         删除便签
  ep show-all | ep collapse-all          展开 / 收起全部
  ep version                             显示 CLI 版本

create / update 常用选项:
  --title T             标题
  --file PATH           从 Markdown 文件读取正文（- 表示 stdin）
  --content TEXT        直接给出正文
  --mode preview|edit   默认预览 / 编辑模式（create 默认 preview）
  --edge left|right|top|bottom   创建后直接吸附到指定边缘
  --width N --height N  窗口尺寸
  --opacity 0~1         背景透明度
  --font-size N         字号 12~40
  --line-height N       行距 1.2~2.6
  --bg-color "#fffdf3"  背景色
  --pinned / --no-pinned
  --auto-hide / --no-auto-hide
  --protect / --no-protect   防屏幕共享捕获
  --json                输出原始 JSON

示例:
  ep create --file talk.md --edge right --pinned
  ep update 3f2c1a9b-... --file talk-v2.md
  ep focus 3f2c1a9b-... "关键结论"
  ep dock 3f2c1a9b-... left
`);
}

const [cmd = 'help', ...rest] = process.argv.slice(2);
const { positional, flags } = parseArgs(rest);
const jsonOut = !!flags.json || !!flags.j;

async function main() {
  switch (cmd) {
    case 'help':
    case '--help':
    case '-h':
      usage();
      return;
    case 'version':
    case '--version':
    case '-v':
      console.log('ep CLI 1.0.0');
      return;
    case 'status': {
      const d = await request('GET', '/api/status');
      if (jsonOut) { console.log(JSON.stringify(d, null, 2)); return; }
      console.log(`EdgePrompter ${d.version} · 本地接口 127.0.0.1:${d.port} · 便签 ${d.noteCount} 张`);
      console.log(`数据目录：${d.dataDir}`);
      return;
    }
    case 'list': {
      const q = flags.full ? '?full=1' : '';
      const d = await request('GET', `/api/notes${q}`);
      if (jsonOut) { console.log(JSON.stringify(d.notes, null, 2)); return; }
      if (!d.notes.length) { console.log('（没有便签）'); return; }
      for (const n of d.notes) {
        const edge = n.edge || 'free';
        const pin = n.pinned ? ' 📌' : '';
        console.log(`${n.id}  ${edge.padEnd(6)} ${String(n.charCount).padStart(6)} 字  ${n.title}${pin}`);
      }
      return;
    }
    case 'get': {
      const id = positional[0];
      if (!id) fail('用法：ep get <id>');
      const d = await request('GET', `/api/notes/${encodeURIComponent(id)}`);
      if (jsonOut) { console.log(JSON.stringify(d.note, null, 2)); return; }
      if (flags.raw) { process.stdout.write(d.note.content); return; }
      console.log(`# ${d.note.title}\n`);
      console.log(`id: ${d.note.id} · ${d.note.charCount} 字符 · edge: ${d.note.edge || 'free'} · pinned: ${d.note.pinned}`);
      console.log('---');
      console.log(d.note.content);
      return;
    }
    case 'create': {
      const payload = commonPayload(flags);
      const text = readText(flags);
      if (text !== undefined) payload.content = text;
      const edge = flags.edge || flags.dock;
      if (edge) payload.edge = String(edge);
      if (flags.edit) payload.mode = 'edit';
      const d = await request('POST', '/api/notes', payload);
      if (jsonOut) { console.log(JSON.stringify(d.note, null, 2)); return; }
      console.log(`已创建便签：${d.note.id}`);
      console.log(`标题：${d.note.title} · ${d.note.charCount} 字符 · 吸附：${d.note.edge || '未吸附'}`);
      return;
    }
    case 'update': {
      const id = positional[0];
      if (!id) fail('用法：ep update <id> --file draft.md');
      const payload = commonPayload(flags);
      const text = readText(flags);
      if (text !== undefined) payload.content = text;
      const edge = flags.edge || flags.dock;
      if (edge) payload.edge = String(edge);
      const d = await request('PUT', `/api/notes/${encodeURIComponent(id)}`, payload);
      if (jsonOut) { console.log(JSON.stringify(d.note, null, 2)); return; }
      console.log(`已更新便签：${d.note.id}（${d.note.charCount} 字符）`);
      return;
    }
    case 'focus': {
      const id = positional[0];
      const text = positional.slice(1).join(' ') || flags.text;
      if (!id || !text) fail('用法：ep focus <id> <文字> [--occurrence N]');
      const body = { text: String(text) };
      if (flags.occurrence !== undefined) body.occurrence = Number(flags.occurrence);
      if (flags['highlight-ms'] !== undefined) body.highlightMs = Number(flags['highlight-ms']);
      const d = await request('POST', `/api/notes/${encodeURIComponent(id)}/focus`, body);
      if (jsonOut) { console.log(JSON.stringify(d, null, 2)); return; }
      if (!d.found) { console.log(`未找到匹配文字：${text}`); process.exitCode = 2; return; }
      console.log(`已定位：${text}（第 ${d.occurrence}/${d.count} 处）`);
      return;
    }
    case 'dock': {
      const id = positional[0];
      const edge = positional[1] || flags.edge;
      if (!id || !edge) fail('用法：ep dock <id> <left|right|top|bottom>');
      const d = await request('POST', `/api/notes/${encodeURIComponent(id)}/dock`, { edge });
      console.log(jsonOut ? JSON.stringify(d, null, 2) : `已吸附到 ${d.edge}`);
      return;
    }
    case 'show':
    case 'expand': {
      const id = positional[0];
      if (!id) fail('用法：ep show <id> [--hold 8000]');
      const body = {};
      if (flags.hold !== undefined || flags['hold-ms'] !== undefined) body.holdMs = Number(flags.hold || flags['hold-ms']);
      const d = await request('POST', `/api/notes/${encodeURIComponent(id)}/show`, body);
      console.log(jsonOut ? JSON.stringify(d, null, 2) : '已展开便签');
      return;
    }
    case 'hide':
    case 'collapse': {
      const id = positional[0];
      if (!id) fail('用法：ep hide <id>');
      const d = await request('POST', `/api/notes/${encodeURIComponent(id)}/hide`, {});
      console.log(jsonOut ? JSON.stringify(d, null, 2) : '已收起便签');
      return;
    }
    case 'delete':
    case 'rm': {
      const id = positional[0];
      if (!id) fail('用法：ep delete <id>');
      const d = await request('DELETE', `/api/notes/${encodeURIComponent(id)}`);
      console.log(jsonOut ? JSON.stringify(d, null, 2) : `已删除便签：${id}`);
      return;
    }
    case 'show-all': {
      await request('POST', '/api/show-all', {});
      console.log('已展开全部便签');
      return;
    }
    case 'collapse-all': {
      await request('POST', '/api/collapse-all', {});
      console.log('已收起全部便签');
      return;
    }
    default:
      usage();
      process.exitCode = 1;
  }
}

main().catch((e) => fail(String(e && e.stack ? e.stack : e)));
