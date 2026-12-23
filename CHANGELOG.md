# Changelog

## v1.2.0 (2026-12-23)

- 新增「允许点击打开超链接」设置项（默认关闭）：开启后，预览中的 `http/https/mailto` 链接会用系统默认浏览器打开；关闭时点击只显示提示。
- 新增 NSIS 安装包构建配置（electron-builder）与应用图标。
- 欢迎便签补充超链接与 AI 功能说明。
- 文档：新增 README 首页、AI 使用指南、截图、MIT License。

## v1.1.0 (2026-12-23)

- 便签存储改为 Markdown + YAML frontmatter（`notes\<id>.md`），旧版 `.json` 自动迁移。
- 文件热更新：外部编辑 `.md` 实时同步到便签；丢入新 `.md` 自动导入；删除文件自动关闭便签。
- 本地 AI 接口（仅 `127.0.0.1`，Token 保护）：便签 CRUD、聚焦高亮 `focus`、吸附 `dock`、展开/收起、全部展开/收起。
- 命令行工具 `ep`（`scripts/ep.mjs` / `ep.cmd`）。
- 便签内新增「AI 提示条」定位 Toast 与 `focus` 高亮；设置中可开关本地 AI 接口。
- `⋯` / 托盘菜单新增「复制 AI 提词稿提示词」；新增 `AI_GUIDE.md`、`prompts/teleprompter-zh.md`。

## v1.0.0 (2026-12-23)

- 首个版本：置顶透明便签、贴边收纳（鼠标移入才展开）、0–100% 背景透明度、Markdown 预览与 CodeMirror 编辑、`Ctrl+F` 检索定位、拖拽调整大小、多张便签独立吸附、防屏幕共享捕获、系统托盘与全局快捷键。
