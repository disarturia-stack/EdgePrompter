# EdgePrompter C# WPF 原型（语言替代实验）

用 C#（.NET Framework 4.8 自带 `csc.exe`，无任何第三方依赖）重写的 EdgePrompter 核心原型，
用于验证"不用 Electron/JS，改用原生 C# 能否做出同样功能、体积/内存/启动是否更优"。

## 构建

```bash
bash build.sh          # 调用 C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe
# 产物：bin/EdgePrompterWpf.exe（约 87.5 KB，单文件）
```

## 运行

```bash
# 使用独立数据目录，避免影响真实数据（也兼容默认 %APPDATA%\EdgePrompter）
EP_BASE_DIR=D:\path\to\data EP_DATA_DIR=D:\path\to\data\notes EP_API_PORT=17992 \
  bin/EdgePrompterWpf.exe
```

## 已实现（与 Electron 版对照验证）

- 无边框、透明、置顶便签窗口（WPF `AllowsTransparency` + `Topmost`），圆角、背景透明度/颜色/文字颜色/字号/行高
- 贴边吸附（拖动靠近屏幕边缘 20px 松手）、收起为 14px 边缘细条（点击穿透 + 全局光标轮询悬停展开）、展开/收起缓动动画
- 四边四角拖拽缩放、位置尺寸持久化
- 防屏幕共享捕获：`SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)`（截图实测：开启时窗口不出现在截图中，关闭后可见）
- Markdown 预览（标题、粗体/斜体/删除线、行内代码、代码块、引用、无序/有序列表、任务列表、表格、链接、分隔线）
- 编辑/预览切换（Ctrl+E / 双击预览 / 工具栏按钮）
- 外观面板（透明度滑杆、字号滑杆、8 种背景色）
- 同一份 Markdown + frontmatter 数据格式（与 `lib/note-format.js` 字段/顺序/编码一致）
- 外部文件热同步：`FileSystemWatcher` + 200ms 防抖；外部丢入的无 frontmatter `.md` 自动接管、改名 `<uuid>.md`、开窗
- 托盘图标与菜单、全局快捷键 Ctrl+Alt+N / Ctrl+Alt+H、单实例
- 本地 HTTP API（纯 `TcpListener`，127.0.0.1 + Token）：
  `/ping`、`/api/status`、`/api/notes` CRUD、`/api/notes/:id/{focus,dock,show,hide,expand,collapse}`、`/api/show-all`、`/api/collapse-all`
  → 已用原仓库 `scripts/ep.mjs` 实测：status/list/create/update/focus/dock/hide/show/delete 全部通过，未授权返回 401
- `focus` 命令：展开便签、定位段落、黄色高亮（可配置时长后自动清除）
- 写入 `api-info.json` / `api-token.txt` / `config.json`，格式与 Electron 版兼容

## 未实现（原型与完整版的差距）

- CodeMirror 6 编辑器能力：行号、Markdown 语法高亮、搜索/替换面板、31k 字大文本优化
- 预览查找栏（Ctrl+F 计数/上下跳转/高亮）、编辑搜索
- 完整设置面板（自动隐藏开关、收起延迟、动画时长、隐藏工具栏、边缘色块颜色/隐藏标题、允许点击链接 UI、应用到全部便签）
- 右键菜单、导入/导出 Markdown 对话框、AI 提词稿提示词复制、托盘"外观/设置"入口
- 文档链接点击需在设置里开启（原型默认禁用，API 可改 `allowLinks` 但无 UI 开关）

## 实测数据（本机：Ryzen 7 7800X3D / 32GB / Win11 2560x1440@100%）

| 指标 | Electron 版（v1.2.0 便携版） | C# WPF 原型 |
|---|---|---|
| 可执行文件 | 204.5 MB（主 exe） | 87.5 KB |
| 便携目录 / 安装包 | 319 MB / 100.4 MB | 87.5 KB（依赖系统自带 .NET Framework 4.8） |
| 进程数 | 4 | 1 |
| 工作集内存 | 339–345 MB | 128–129 MB |
| 私有内存 | 189–192 MB | 128–129 MB |
| 冷启动（到本地 API 可响应） | ~4.0 s（首次） | ~1.4 s（首次） |
| 热启动 | ~0.8 s | ~0.8 s |
| 最小空窗口基线 | — | WPF 122 MB WS / 112 MB 私有；WinForms 38 MB WS / 25 MB 私有 |

## 文件

- `src/Note.cs` — 数据模型、frontmatter 序列化/解析、MiniJson
- `src/Native.cs` — Win32 P/Invoke
- `src/MarkdownRenderer.cs` — Markdown → WPF FlowDocument
- `src/NoteWindow.cs` — 窗口 UI 与交互
- `src/ApiServer.cs` — 本地 HTTP API（TcpListener）
- `src/EpApp.cs` — 应用逻辑（几何/贴边/跟踪/托盘/快捷键/文件监听/API 路由）
- `src/Program.cs` — 入口、单实例
- `crop-*.png` — 实测截图（预览渲染、表格/任务列表、折叠细条、focus 高亮、编辑模式）
