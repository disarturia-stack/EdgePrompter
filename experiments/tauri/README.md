# EdgePrompter — Tauri v2 + Rust + 系统 WebView2 实现

按上一轮评估的「方案一（Tauri：Rust + 系统 WebView2）」完整实现一遍：
**界面层（HTML/CSS/JS + CodeMirror 6 + markdown-it）原样复用**，把 Electron 主进程（`main.js` + `preload.js` + `lib/*`）替换为 Rust 后端，
窗口渲染改用 Windows 11 自带的 WebView2 运行时（不再打包 Chromium）。

- 源码：`src/*.rs`（6 个文件，约 3,770 行 Rust）+ `frontend/preload-tauri.js`（53 行桥接脚本）
- 产物：`target/release/edge-prompter.exe`（**5.0 MB** 单文件，release / LTO / strip）
- 前端复用情况：`frontend/bundle.js`、`frontend/styles.css` 与原版**逐字节相同**；`frontend/index.html` 仅新增 `connect-src ipc: http://ipc.localhost` 与 `<script src="preload-tauri.js">` 两处改动

---

## 1. 本机 Rust 工具链部署记录

本机没有安装 Visual Studio / MSVC Build Tools，因此采用 **rustup + GNU 宿主工具链**（不依赖 MSVC）：

| 组件 | 位置 / 版本 | 说明 |
|---|---|---|
| rustup / cargo / rustc | `C:\Users\10255\.cargo\bin`，**rustc 1.101.0 / cargo 1.101.0** | 通过 `rsproxy.cn` 镜像安装（直连 `static.rust-lang.org` 仅 ~20–150 KB/s）；默认宿主 `x86_64-pc-windows-gnu` |
| Cargo 镜像 | `~/.cargo/config.toml` → `sparse+https://rsproxy.cn/index/` | 国内镜像，crates 下载正常 |
| mingw-w64 binutils | `experiments/_tools/mingw64/mingw64/bin`（`dlltool.exe`、`windres.exe`、`as.exe`、`ld.exe` 等） | 来自清华 MSYS2 镜像的 `mingw-w64-x86_64-binutils 2.47` 及依赖包（gettext-runtime / libiconv / zlib / zstd / libwinpthread）；**仅本机工具目录，未提交仓库** |
| `gcc.exe` 预处理 shim | 同上目录（`experiments/_tools/shim/gcc_shim.rs` 编译） | `windres` 嵌入图标/清单时需要调用 `gcc -E` 预处理，本机无 gcc；shim 仅做 `-E` 透传（资源文件无 `#include`） |
| 用户 PATH | 已追加 `%USERPROFILE%\.cargo\bin` 与上述 mingw bin 目录 | 新开终端即可直接使用 `cargo` / `rustc` / `rustup` |

> 说明：Rust 的 `x86_64-pc-windows-gnu` 工具链自带 `rust-lld` 与 `dlltool/ld`（`rust-mingw` 组件），但缺 `as.exe` / `windres.exe`，
> 所以额外部署了 MSYS2 的 mingw-w64 binutils 目录。Tauri 官方推荐 MSVC 工具链；如以后安装 VS Build Tools，
> 可 `rustup toolchain install stable-x86_64-pc-windows-msvc` 切换，构建脚本无需改动（除 PATH 外）。

## 2. 构建与运行

```bash
bash experiments/tauri/build.sh        # 等价于 cargo build --release（脚本会补好 PATH）
# 产物：experiments/tauri/target/release/edge-prompter.exe

# 运行（默认使用 %APPDATA%\EdgePrompter，与 Electron 版同一数据目录、同一文件格式）
experiments/tauri/target/release/edge-prompter.exe

# 隔离测试：
EP_BASE_DIR=D:\tmp\ep-data EP_DATA_DIR=D:\tmp\ep-data\notes EP_API_PORT=17998 \
WEBVIEW2_USER_DATA_FOLDER=D:\tmp\ep-data\webview \
  experiments/tauri/target/release/edge-prompter.exe
```

环境变量与 Electron 版一致：`EP_BASE_DIR` / `EP_DATA_DIR` / `EP_API_PORT`（另支持 WebView2 自带的 `WEBVIEW2_USER_DATA_FOLDER`）。
`ep` CLI（`edge-prompter/scripts/ep.mjs`）可直接驱动本实现，无需修改。

## 3. 架构

```
frontend/                   ← 直接拷贝自 edge-prompter/app（bundle.js、styles.css 未改）
  index.html                ← 仅 CSP 增加 connect-src ipc: http://ipc.localhost + 引入 preload-tauri.js
  preload-tauri.js          ← 定义 window.edgeNotes（与 Electron preload.js 同 API），映射到 Tauri IPC / 事件
src/
  main.rs                   ← 入口：单实例、全局快捷键插件、命令注册、setup（加载便签→建窗→托盘→API→后台线程）
  core.rs                   ← AppState：便签数据/持久化、几何与贴边、动画、拖拽/缩放/悬停轮询、托盘菜单、文件扫描
  model.rs                  ← Note 模型、frontmatter 序列化/解析（与 lib/note-format.js 字段/顺序一致）、deriveTitle
  commands.rs               ← 25 个 #[tauri::command]（对应 preload.js 暴露的全部方法）+ 托盘/右键菜单事件
  api.rs                    ← 纯 TcpListener 的本地 HTTP API（127.0.0.1 + Token），路由与 lib/api-server.js 完全一致
  win.rs                    ← Win32 FFI：SetWindowPos / GetCursorPos / GetAsyncKeyState / MonitorFromPoint / SetWindowDisplayAffinity / ShellExecuteW / 剪贴板
```

关键设计：

- **多窗口**：每个便签一个 `WebviewWindow`（label `note-<id>`），`transparent + decorations(false) + always_on_top + skip_taskbar + shadow(false)`。
- **透明与点击穿透**：WebView2 透明窗口；收起为 14px 边缘细条时调用 `set_ignore_cursor_events(true)`（WS_EX_TRANSPARENT），配合 16ms 全局光标轮询实现悬停展开 / 移开延迟收起 / 拖动 / 缩放 / 缓动动画（与 `main.js` 同逻辑）。
- **事件隔离**：Tauri v2 的 JS `listen` 默认 target 为 `Any`（广播），`preload-tauri.js` 显式指定 `target: { kind: 'WebviewWindow', label: 当前窗口 }`，避免多便签之间状态串扰。
- **防共享捕获**：`SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE)`，随 `contentProtection` 字段实时开关。
- **数据与 API 兼容**：`notes/<id>.md` + frontmatter、`config.json`、`api-token.txt`、`api-info.json` 格式与 Electron 版一致；`ep` CLI 全部命令可用。

## 4. 实测验证（release 构建，隔离数据目录）

| 项目 | 结果 |
|---|---|
| 启动 & 首张欢迎便签创建 | ✅ `api-info.json` / `notes/<uuid>.md` 正常生成，frontmatter 与 Electron 版字段一致 |
| 透明窗口 + 圆角 + 背景透明度 + Markdown 预览（标题/粗体/斜体/引用/表格/任务列表/代码块） | ✅ 截图验证（`crop2.png`、`crop-final.png`） |
| 编辑 / 预览切换（CodeMirror 6 挂载、行号、语法高亮） | ✅ CDP 检查 `.cm-editor` 挂载与文本，切换正常 |
| `ep` CLI：status / list / create / update / focus / dock / hide / show / delete | ✅ 全部通过；未授权请求返回 401 |
| `focus` 定位：自动展开贴边便签 + CSS Custom Highlight 黄色高亮 + Toast | ✅ 截图验证（`crop-final.png`） |
| 贴边收起为 14px 细条（点击穿透，`ex=0xC0138`） | ✅ 截图验证（`crop-handle4.png`），鼠标移入细条自动展开、移开约 0.45s 自动收起 |
| 真实鼠标拖动顶部栏 → 靠近右边缘松手吸附 | ✅ 模拟真实鼠标事件（`mouse_event`）拖动后 `edge=right`、`autoHide=true` |
| 防屏幕共享捕获开关 | ✅ 开启时窗口从截图中消失（采样像素为桌面壁纸），关闭后可见 |
| 外部丢入无 frontmatter 的 `.md` → 自动接管/改名/开窗 | ✅ 文件被改名为 `<uuid>.md`，列表出现新便签，新窗口打开 |
| 删除便签（API） | ✅ 文件删除、窗口关闭、列表更新 |
| 单实例 | ✅ 第二个进程立即退出并通知已有实例展开全部便签 |
| 全局快捷键 Ctrl+Alt+N / Ctrl+Alt+H、托盘菜单 | ✅ 注册/构建成功（未做按键级自动化验证） |

## 5. 与 Electron 版对照（本机实测，同一台 Ryzen 7 7800X3D / 32GB / Win11 2560×1440@100%）

| 指标 | Electron 版（v1.2.0 便携版） | Tauri v2（本实现） | C# WPF 原型（上一轮） |
|---|---|---|---|
| 可执行文件 | 204.5 MB | **5.0 MB** | 87.5 KB |
| 安装包 / 便携目录 | 100.4 MB / 319 MB | 5.0 MB 单 exe（依赖系统 WebView2 运行时） | 87.5 KB（依赖系统 .NET Framework 4.8） |
| 进程数 | 4 | 7 | 1 |
| 工作集（稳态，启动 ≥8s） | 342–346 MB | 380–386 MB | ~128 MB |
| 私有内存（稳态） | 189–193 MB | 197–199 MB | ~128 MB |
| 启动到本地 API 可响应 | 0.85–1.5 s | 0.85–0.98 s | ~0.8 s |
| 构建耗时（release） | — | ~2 分 20 秒（首次全量依赖编译 ~10 分钟） | 0.3 秒 |

结论（与上一轮预测基本一致）：

1. **Tauri 最大的收益是体积**：单文件 5 MB vs 204 MB exe / 100 MB 安装包 / 319 MB 便携目录（约 40 倍），且不打包 Chromium（WebView2 运行时是 Windows 11 系统组件；Win10 需系统已装 Evergreen 运行时）。
2. **内存没有明显收益**：WebView2 内核仍是 Chromium，稳态工作集/私有内存与 Electron 基本持平（甚至略高，因 WebView2 多出 crashpad/utility 进程）。启动阶段（前 4 秒）Tauri 约 318–336 MB，之后 renderer/GPU 进程增长到与 Electron 持平。
3. **前端代码 100% 复用**：`bundle.js`、`styles.css` 零改动，只加了一个 53 行的 `preload-tauri.js` 桥接层 + CSP 一行；代价是重写 ~3,770 行 Rust 主进程代码（含 25 个 IPC 命令、贴边/动画/拖拽/托盘/快捷键/HTTP API/文件监听）。
4. 如果目标是**内存**而非体积，纯原生 C# WPF（~128 MB）仍更优；如果目标是**减小安装包且保留现有 Web UI**，Tauri 是正确选择。

## 6. 已知差异 / 限制

- **文件热同步**：用 300 ms 轮询扫描代替 `fs.watch`（功能等价，延迟略高）。
- **右键菜单**：通过 Tauri 原生菜单 + `document.execCommand` 实现撤销/重做/剪切/复制/粘贴/全选（粘贴受 WebView2 安全策略影响可能不可用）。
- **删除确认对话框**：使用 `rfd` 原生对话框（按钮为英文 OK/Cancel，而非 Electron 的「删除/取消」）。
- **未生成安装包**：`tauri.conf.json` 中 `bundle.active=false`，只产出单 exe；如需 NSIS/MSI 安装包需启用 bundle 并补 `tauri-cli`（npm 侧）或 `cargo tauri`。
- **未做代码签名**。
- **强杀进程会残留 WebView2 用户数据目录锁**：强制结束进程后立即重启可能报 `HRESULT 0x800700AA`（资源在使用中），删除/更换 `WEBVIEW2_USER_DATA_FOLDER` 或等待子进程退出即可。
- 全局快捷键与托盘点击只做了注册成功/代码路径验证，未做真实按键/鼠标自动化测试。

## 7. 目录内其它文件

- `build.sh` — 一键 release 构建（自动补齐 PATH）
- `crop2.png` / `crop-final.png` / `crop-handle4.png` — 实测截图（预览渲染、focus 高亮 + Toast、14px 折叠细条）
- `sample.md` — 测试用 Markdown 提词稿
- 实验脚本在 `../scripts/`（`measure-tree.ps1` 进程树内存/启动测量、`cdp-eval.mjs` WebView2 CDP 检查）
- 工具链在 `../_tools/`（mingw binutils + gcc shim 源码 `../_tools/shim/gcc_shim.rs`）
