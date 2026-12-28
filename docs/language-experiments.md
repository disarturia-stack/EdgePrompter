# EdgePrompter 语言替代实验小结

- 日期：2026-12-28
- 基线：EdgePrompter v1.2.0（`main` @ `c89a256`，Electron 37 + JavaScript）
- 问题：当前项目使用 JavaScript + Electron 是最优方案吗？换其他语言重新实现会怎样？

这次调研用**同一套界面与数据格式**，分别用 C# WPF 和 Rust（Tauri v2 + 系统 WebView2）各实现了一版可运行原型，并在同一台机器上实测对比。

完整源码、构建脚本、测量脚本和实测截图保存在两个实验分支里（均为基于 `main` 的只读快照，不合并进 `main`，不影响现有 Electron 版本的开发与发布）：

| 分支 | 语言 / 技术栈 | 内容 |
|---|---|---|
| [`experiment/csharp-wpf`](https://github.com/disarturia-stack/EdgePrompter/tree/experiment/csharp-wpf) | C# · WPF · .NET Framework 4.8 | `experiments/cs-wpf/`（零第三方依赖原型）、`experiments/wpf-baseline/`、`experiments/scripts/` |
| [`experiment/tauri-rust`](https://github.com/disarturia-stack/EdgePrompter/tree/experiment/tauri-rust) | Rust · Tauri v2 · 系统 WebView2 | `experiments/tauri/`（Rust 后端 + 复用现有渲染层）、`experiments/scripts/`、`experiments/_tools/shim/` |

> 两个分支的 `experiments/README.md` 与本文内容一致；`experiments/scripts/` 是本次使用的进程树内存/启动耗时测量脚本（`measure-tree.ps1` 等）与 WebView2 CDP 调试脚本。

---

## 1. 实测结果（Ryzen 7 7800X3D / 32GB / Windows 11 2560×1440@100%）

| 指标 | Electron 版（v1.2.0 便携版） | C# WPF 原型 | Tauri v2 + Rust |
|---|---|---|---|
| 可执行文件 | 204.5 MB | **87.5 KB** | **5.0 MB** |
| 安装包 / 便携目录 | 100.4 MB / 319 MB | 87.5 KB（依赖系统 .NET Framework 4.8） | 5.0 MB 单 exe（依赖系统 WebView2 运行时） |
| 进程数 | 4 | **1** | 7 |
| 工作集内存（稳态） | 342–346 MB | **~128 MB** | 380–386 MB |
| 私有内存（稳态） | 189–193 MB | **~128 MB** | 197–199 MB |
| 启动到本地 API 可响应 | 0.85–1.5 s | ~0.8 s | 0.85–0.98 s |
| 前端/界面代码复用 | — | 全部重写（WPF 自绘 Markdown） | **bundle.js / styles.css 逐字节复用** |
| 后端代码量 | main.js 2,093 行 + lib 284 行 | 3,801 行 C# | 3,770 行 Rust + 53 行桥接脚本 |
| 构建耗时（release） | — | 0.3 秒 | ~2 分 20 秒（首次全量依赖 ~10 分钟） |

参考基线：空白 WPF 窗口 122 MB WS / 112 MB 私有；空白 WinForms 窗口 38 MB WS / 25 MB 私有。

## 2. 结论

1. **Electron / JavaScript 不是资源最优，但在“开发效率 + 功能完整度”上仍是合理选择。**
   现有约 5,000 行 JS/HTML/CSS 就拿到了 CodeMirror 6 编辑器、markdown-it 渲染、CSS Custom Highlight 查找等成熟能力；换成原生 C# 需要 3,800 行才覆盖核心功能，编辑器与查找能力仍明显退化。
2. **Tauri（Rust + 系统 WebView2）的最大收益是体积，不是内存。**
   单文件 5 MB vs 204 MB exe / 100 MB 安装包 / 319 MB 便携目录（约 40 倍），不再打包 Chromium；但 WebView2 内核仍是 Chromium，稳态内存与 Electron 基本持平（甚至略高，因多出 crashpad/utility 进程）。
3. **纯 C# WPF 内存最优（~128 MB，1 进程），但受限于 WPF/.NET Framework 自身基线（空白窗口已 122 MB），且需重写全部界面能力。**
4. **建议**：
   - 能接受 100 MB 安装包和 ~340 MB 内存 → 继续用 Electron/JS；
   - 想减小安装包且保留现有 Web UI → 选 Tauri 或 C# + WebView2 混合外壳（复用 `app/` 渲染层）；
   - 目标“零 Web 运行时、纯 Windows 原生单文件” → 选 C# WPF，并接受编辑器/查找需要补做。

## 3. 两个实现分别做了什么

### 3.1 C# WPF 原型（分支 `experiment/csharp-wpf`）

- 位置：`experiments/cs-wpf/`（`src/*.cs` 7 个文件、`build.sh`、`README.md`、`sample.md`、实测截图）
- 编译：Windows 自带 .NET Framework 4.8 `csc.exe`（C# 5 语法），`bash experiments/cs-wpf/build.sh` → `bin/EdgePrompterWpf.exe`（87.5 KB）
- 已实现并实测：无边框透明置顶窗口、贴边吸附、14px 点击穿透细条与悬停展开/收起动画、四边缩放、防共享捕获（`WDA_EXCLUDEFROMCAPTURE`）、Markdown 渲染（标题/粗体/引用/表格/任务列表/代码块等）、编辑/预览切换、外观面板、同一份 Markdown + frontmatter 格式、外部 `.md` 热同步/接管、托盘、全局快捷键、单实例、本地 HTTP API（`ep` CLI 全部命令通过，含 `focus` 高亮）。
- 未实现：CodeMirror 6 的行号/语法高亮/搜索替换、预览查找栏、完整设置面板、导入导出对话框等。
- 工具链：无需安装任何东西（.NET Framework 4.8 是 Windows 10/11 自带组件）。

### 3.2 Tauri v2 + Rust 实现（分支 `experiment/tauri-rust`）

- 位置：`experiments/tauri/`（`src/*.rs` 6 个文件、`frontend/`、`build.sh`、`README.md`、实测截图）
- 前端复用：`frontend/bundle.js`、`frontend/styles.css` 与原版逐字节相同；`frontend/index.html` 仅增加 CSP `connect-src ipc: http://ipc.localhost` 和 `<script src="preload-tauri.js">`；`preload-tauri.js`（53 行）把 `window.edgeNotes` 映射到 Tauri IPC/事件。
- Rust 侧实现：25 个 IPC 命令、多窗口透明置顶、贴边/收起/动画/拖拽/缩放/悬停轮询、防共享捕获、托盘菜单、全局快捷键、单实例、本地 HTTP API、文件热同步（300ms 轮询）、`focus` 高亮。
- 已实测：`ep` CLI 全链路（status/list/create/update/focus/dock/hide/show/delete + 401）、真实鼠标拖动吸附、折叠细条与悬停展开、防捕获开关、外部 `.md` 丢入自动接管、CodeMirror 编辑模式挂载、单实例。
- 工具链部署（实验机无 MSVC Build Tools）：rustup + `stable-x86_64-pc-windows-gnu`（rustc/cargo 1.101.0，经 `rsproxy.cn` 镜像），Cargo 镜像 `~/.cargo/config.toml`，另需 MSYS2 的 mingw-w64 binutils（`dlltool`/`windres`/`as`）和一个 `gcc -E` 预处理 shim（`windres` 嵌资源时调用，源码见 `experiments/_tools/shim/gcc_shim.rs`）。工具链二进制目录（约 69 MB）未提交仓库。
- 已知差异：文件热同步用轮询代替 `fs.watch`；右键菜单用原生菜单 + `execCommand`；删除确认框按钮为英文；未生成安装包（`bundle.active=false`，仅单 exe）；未做代码签名；强杀进程可能短暂锁住 WebView2 用户数据目录。

## 4. 复现

```bash
# 获取实验代码
git fetch origin
git checkout experiment/tauri-rust     # 或 experiment/csharp-wpf

# Electron 基线（隔离数据目录，避免影响真实数据）
EP_BASE_DIR=... EP_DATA_DIR=...\notes EP_API_PORT=17991 \
  dist/EdgePrompter/EdgePrompter.exe --user-data-dir=...\userdata

# C# WPF 原型（分支 experiment/csharp-wpf）
bash experiments/cs-wpf/build.sh
EP_BASE_DIR=... EP_DATA_DIR=...\notes EP_API_PORT=17992 experiments/cs-wpf/bin/EdgePrompterWpf.exe

# Tauri 实现（分支 experiment/tauri-rust）
bash experiments/tauri/build.sh
EP_BASE_DIR=... EP_DATA_DIR=...\notes EP_API_PORT=17998 experiments/tauri/target/release/edge-prompter.exe
```

两个实现都兼容本仓库的 `scripts/ep.mjs`：设置 `EP_BASE_DIR` 指向其数据目录即可直接操作。

## 5. 许可

与主仓库一致：MIT License。实验代码按现状提供，仅用于技术验证与对比。
