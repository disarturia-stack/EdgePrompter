# EdgePrompter 提词便签

> 贴边隐藏、透明悬浮、防屏幕共享捕获的 Windows 视频会议提词便签 —— Markdown 驱动，并对 AI 助手友好。

[![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-2563eb)](#系统要求)
[![Version](https://img.shields.io/badge/version-v1.2.0-2563eb)](../../releases/latest)
[![License](https://img.shields.io/badge/license-MIT-16a34a)](LICENSE)
[![No Telemetry](https://img.shields.io/badge/telemetry-none-16a34a)](#隐私与数据)

一个面向**视频会议 / 远程答辩 / 直播口播**场景的桌面提词工具：把讲稿以 Markdown 便签的形式悬浮在桌面上，**贴边收起后只有鼠标移过去才滑出**，并且默认开启**防屏幕共享捕获**——你共享整个屏幕时，观众看不到你的提词稿，而你自己随时能看到。

它不只是一个透明便签：内置了 Markdown 编辑/预览、文字检索定位、多张便签独立吸附、本地 AI 接口与命令行，让 AI 助手可以实时写入讲稿、定位段落并高亮提醒。

![预览模式](docs/screenshots/preview.png)

## 目录

- [功能特性](#功能特性)
- [安装与启动](#安装与启动)
- [使用说明](#使用说明)
- [截图](#截图)
- [AI 友好能力](#ai-友好能力)
- [隐私与数据](#隐私与数据)
- [从源码构建](#从源码构建)
- [已知限制](#已知限制)
- [English](#english)
- [License](#license)

## 功能特性

| 功能 | 说明 |
|---|---|
| 📌 置顶显示 | 始终置顶，不占任务栏；关闭面板后驻留系统托盘，随时新建便签 |
| 🧲 贴边收纳 | 拖到屏幕任意边缘即吸附；收起后只留一条 14px 细条，**鼠标移到细条上才滑出**，移开约 0.45 秒自动收回（延迟可调：0 或 100–5000 ms）；收起 / 展开动画时长分别可调（0–1000 ms，0 为无动画）；细条区域鼠标穿透，不挡桌面操作 |
| 🪟 透明背景 · 任意透明度 | 无边框透明窗口；背景透明度 0%–100% 滑杆，只调背景、文字保持不透明；12 种预设背景色 + 自定义取色；文字自动 / 深色 / 浅色 |
| 🎨 标题与色块 | 收起后的边缘细条可只显示色块（隐藏标题文字），色块颜色可选；展开时的顶部标题栏也可单独隐藏。面板拆分为「🎨 外观」（背景、文字、边缘色块）与「⚙️ 设置」（贴边收纳、隐私、本地 AI 接口）两个按钮，底部各有「仅应用到本便签 / 应用到全部便签」确认按钮（默认改动仍只作用于当前便签）；隐藏标题栏后可从托盘图标右键「外观与颜色…」/「便签设置…」打开 |
| 📝 增强 Markdown | 标题、表格、任务列表、引用块、代码块、行内代码、图片、链接、删除线；编辑态带行号与 Markdown 语法高亮（CodeMirror 6） |
| ✏️ 拖拽调整大小 | 拖动四边 / 四角 / 右下角手柄；尺寸、位置、吸附边自动保存 |
| 🔍 检索文字所在行 | 预览 `Ctrl+F`：高亮全部匹配并滚动到匹配处；编辑 `Ctrl+F`：CodeMirror 搜索面板（行定位、正则、区分大小写、替换） |
| 🗂 多张便签 | `＋` 新建；每张便签独立吸附在不同侧边、独立外观；支持多显示器与不同 DPI |
| 🛡 防屏幕共享 / 录屏捕获 | 默认开启（Windows 10 2004+，`WDA_EXCLUDEFROMCAPTURE`）：整屏共享或录屏时窗口不入镜，自己屏幕上正常可见 |
| 🚀 大文本流畅 | 单张便签约 3 万字实测：进入编辑 ~40–50ms，切回预览 ~5ms |
| 🤖 AI 友好 | Markdown 文件即便签（外部修改自动热同步）；本地 Token 保护的 HTTP API + `ep` 命令行；按文字定位并高亮；AI 提词稿提示词模板 |
| 🔗 超链接保护 | 预览中的链接默认**禁止点击**，可在设置里单独开启「允许点击打开超链接」（用系统浏览器打开 `http/https/mailto`） |

## 安装与启动

### 方式一：安装包（推荐）

到 [Releases](../../releases/latest) 下载 `EdgePrompter-Setup-1.2.0.exe`，双击安装即可（可按需修改安装目录，自动创建桌面与开始菜单快捷方式）。

> 程序未购买代码签名证书，首次运行若出现 Windows SmartScreen 提示，请选择「更多信息 → 仍要运行」。

### 方式二：从源码运行

需要 Node.js 18+：

```bash
git clone https://github.com/disarturia-stack/EdgePrompter.git
cd EdgePrompter
npm install
npm start
```

首次启动会在主屏右侧显示一张「欢迎便签」（固定展开，方便查看说明）。点工具栏 `▤` 或在 🎨 设置里取消「固定展开」、打开「鼠标移入才展开」，它就会贴边收起成细条。

## 使用说明

- **移动 / 吸附**：按住便签顶部标题栏拖动，拖到屏幕边缘附近松手即吸附；从边缘拖离即取消吸附。
- **收起**：工具栏最右侧 `▤` 收起为贴边细条（自动取消固定）。
- **固定展开**：设置里勾选「固定展开」，或取消「鼠标移入才展开」。
- **设置面板 🎨**：透明度、背景色、文字颜色、字号 12–40px、行距 1.2–2.6、自动隐藏、固定展开、防共享捕获、允许点击打开超链接、本地 AI 接口、吸附边、导出 `.md`、删除便签。
- **更多菜单 `⋯`**：新建便签、导入 Markdown（`.md/.markdown/.txt`，可多选）、导出 Markdown、复制 AI 提词稿提示词、打开数据文件夹、退出。
- **快捷键**

  | 快捷键 | 作用 |
  |---|---|
  | `Ctrl+F` | 查找（预览：高亮并跳转；编辑：搜索面板） |
  | `Ctrl+E` | 切换 编辑 / 预览 |
  | `Ctrl+S` | 立即保存 |
  | `Esc` | 关闭面板 / 查找 / 搜索 |
  | `Ctrl+Alt+N`（全局） | 新建便签 |
  | `Ctrl+Alt+H`（全局） | 收起 / 展开全部便签 |

## 截图

| 编辑模式 | 查找定位 |
|---|---|
| ![编辑模式](docs/screenshots/edit.png) | ![查找](docs/screenshots/find.png) |

| 外观与设置 | 收起后的边缘细条 |
|---|---|
| ![设置](docs/screenshots/settings.png) | 拖动到屏幕边缘后只保留一条 14px 宽的蓝色细条，鼠标移上去才滑出 |

## AI 友好能力

EdgePrompter 本身**不联网、不调用任何大模型**，但为外部 AI 助手（ChatGPT / Claude / Claude Code / Cursor / 自写脚本）提供了完整的输入输出接口，让它成为 AI 的“实时提词显示器”：

- **便签即 Markdown 文件**：每张便签保存在 `%APPDATA%\EdgePrompter\notes\<id>.md`（YAML frontmatter + 正文）。外部编辑器或 AI 直接修改文件，桌面便签约 0.2 秒内自动刷新；往文件夹丢入 `.md` 自动导入为新便签。
- **本地 HTTP API**（仅 `127.0.0.1`，Token 保护）：列出 / 读取 / 新建 / 更新 / 删除便签，吸附到边缘，展开 / 收起，以及 **`focus`：按文字滚动到匹配处并高亮**。
- **命令行 `ep`**：`ep create --file talk.md --edge right --pinned`、`ep update <id> --file v2.md`、`ep focus <id> "关键结论"`、`ep dock <id> left` 等。
- **AI 提词稿提示词**：`⋯` 菜单一键复制，约定 `# 标题`、`## 分段`、`**关键词**`、`> [停顿]` 等提词写法。

典型用法：AI 旁听会议或读取字幕 → 生成提示 → 调用 `ep update` / `ep focus` → 便签自动展开、定位并高亮对应讲稿，防捕获开启时观众看不到。

完整文档：[`AI_GUIDE.md`](AI_GUIDE.md)。

## 隐私与数据

- **无账号、无云端、无遥测**；应用本身不发起任何外部网络请求。
- 数据全部保存在本机 `%APPDATA%\EdgePrompter\`：
  - `notes\*.md` — 每张便签（Markdown + frontmatter）
  - `config.json` — 本地 AI 接口开关等配置
  - `api-token.txt` / `api-info.json` — 本地接口 Token 与端口（可在设置中关闭接口）
- 本地 AI 接口只绑定 `127.0.0.1`；关闭开关后不监听任何端口。

## 从源码构建

```bash
npm install          # 安装依赖（Electron、esbuild、CodeMirror、markdown-it、electron-builder）
npm run build        # 打包渲染进程到 app/bundle.js
npm start            # 开发模式启动
npm run dist         # 生成 NSIS 安装包到 release/EdgePrompter-Setup-<version>.exe
```

项目结构：

```text
main.js                 Electron 主进程（窗口、贴边/悬停、存储、热更新、API、托盘）
preload.js              contextBridge 安全桥
lib/note-format.js      Markdown + frontmatter 读写
lib/api-server.js       本地 HTTP API（127.0.0.1 + Token）
app/index.html          便签界面结构
app/styles.css          样式（透明、Markdown、CodeMirror、提示条）
app/renderer.js         渲染进程逻辑（CodeMirror、markdown-it、查找、API 事件）
scripts/build.js        esbuild 打包脚本
scripts/ep.mjs          ep 命令行工具（无第三方依赖）
scripts/make-icon.js    生成托盘图标与 ico
prompts/                AI 提词稿提示词模板
AI_GUIDE.md             AI / API / CLI 完整文档
```

## 已知限制

- 仅支持 Windows 10 2004+ / Windows 11 x64；防捕获依赖 `WDA_EXCLUDEFROMCAPTURE`，极少数特殊采集方式（如部分虚拟摄像头）可能不受约束，重要会议前建议先自己共享预览确认。
- 编辑模式下的链接不可点击（避免输入时误触），需切回预览并开启「允许点击打开超链接」。
- 安装包未做代码签名。
- 本地 AI 接口面向本机脚本/Agent；请勿把 `api-token.txt` 提交到公开仓库或分享给他人。

## English

**EdgePrompter** is a lightweight, transparent, always-on-top Windows teleprompter sticky note for video meetings and remote presentations.

- Dock to any screen edge and collapse into a 14px sliver — expands only when the mouse hovers over it.
- Adjustable background opacity, 12 color themes, font size / line height controls.
- Rich Markdown rendering with tables, task lists, code blocks, and CodeMirror editing with in-document search.
- **Excluded from screen capture by default** (`WDA_EXCLUDEFROMCAPTURE`), so viewers on a full-screen share don't see your notes.
- Multiple notes can dock to different edges; each note is a plain Markdown file with YAML frontmatter.
- Local-first (no account, no telemetry) with a **token-protected localhost API and `ep` CLI** so AI assistants can create/update notes and focus/highlight passages in real time.

See [`AI_GUIDE.md`](AI_GUIDE.md) for API / CLI documentation.

## License

[MIT](LICENSE) © 2026 disarturia-stack
