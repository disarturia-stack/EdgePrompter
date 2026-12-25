# EdgePrompter AI 使用指南

EdgePrompter 是本地优先的工具，本身**不联网、不调用任何大模型、不上传数据**。这里的“AI 友好”指三件事：

1. **便签就是 Markdown 文件**：AI 或任何编辑器可以直接读、改、写便签文件夹里的 `.md` 文件，界面自动热更新。
2. **本地 AI 接口（127.0.0.1 + Token）**：AI 助手或脚本可以通过 HTTP 调用创建便签、替换正文、吸附到侧边、定位某句话并滚动高亮。
3. **开箱即用的 CLI 与提示词模板**：`ep` 命令行封装了全部接口；内置「复制 AI 提词稿提示词」让 ChatGPT / Claude / DeepSeek 等直接输出适合提词的 Markdown。

---

## 1. Markdown 便签文件（最直接的方式）

数据目录：

- Windows：`%APPDATA%\EdgePrompter\notes\`
- 每张便签是其中一个 `<id>.md` 文件，开头是 frontmatter，后面是 Markdown 正文：

```markdown
---
id: "3f2c1a9b-7d4e-4c1a-9b2e-1a2b3c4d5e6f"
title: "季度汇报提词稿"
x: 2100
y: 110
width: 460
height: 480
edge: "right"
dockOffset: 110
autoHide: true
pinned: false
opacity: 0.92
bgColor: "#fffdf3"
textMode: "auto"
fontSize: 18
lineHeight: 1.75
contentProtection: true
collapseDelay: 450
collapseAnimMs: 170
expandAnimMs: 170
hideHandleTitle: false
handleColor: "#2563eb"
hideToolbar: false
mode: "preview"
updatedAt: 1798036532185
---
# 季度汇报提词稿

## 开场

各位好，今天汇报三个重点……
```

### 可以怎么用

- **直接编辑文件**：用任何编辑器或 AI 改文件正文并保存，正在显示的便签会在约 0.2 秒内自动刷新（预览/编辑两种模式都会同步）。
- **直接丢一个 `.md` 文件进 `notes\` 文件夹**：即使没有 frontmatter，也会被自动识别为一张新便签，补齐元数据并打开窗口。
- **改外观/吸附**：修改 frontmatter 里的 `opacity`、`bgColor`、`fontSize`、`edge`、`pinned` 等字段，保存后立即生效。
- **删除文件**：对应便签窗口会自动关闭。

> 文件由应用规范化写入：外部写入后应用会把元数据补全并按统一顺序重写，正文内容原样保留。

### 推荐的提词稿 Markdown 约定

| 写法 | 用途 |
|---|---|
| `# 标题` | 便签标题（自动同步到标题栏） |
| `## 小节` | 分段，方便快速跳读和检索 |
| `**关键词**`、`数字` | 关键信息加粗，扫一眼就能看到 |
| `> [停顿]`、`> [看镜头]`、`> [切到第 2 页]` | 舞台提示，渲染为引用块 |
| `- [ ] 检查麦克风` | 会前/演讲中检查清单 |
| 表格 | 议程、数据、分工 |

`prompts/teleprompter-zh.md` 是可直接复制的提示词模板；应用内 `⋯` 菜单 →「复制 AI 提词稿提示词」也会复制同样的内容。

---

## 2. 本地 AI 接口（HTTP）

- 只监听 **`127.0.0.1`**（本机回环），不会被局域网其他设备访问。
- 所有接口（除 `GET /ping`）都需要 Token：请求头 `X-EP-Token: <token>` 或 `Authorization: Bearer <token>`。
- Token 保存在数据目录的 `api-token.txt`；接口当前端口与 Token 写在 `api-info.json`（端口默认 `17890`，被占用时自动顺延）。
- 开关：便签 🎨 设置里的「本地 AI 接口（127.0.0.1:xxxx）」或托盘菜单；关闭后不监听任何端口，并删除 `api-info.json`。
- 无 CORS 头，浏览器网页无法读取响应；写操作也必须有 Token。

### 接口一览

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/ping` | 存活探测（无需 Token） |
| GET | `/api/status` | 应用版本、端口、数据目录、便签数量 |
| GET | `/api/notes` | 便签摘要列表；`?full=1` 返回含正文的完整数据 |
| POST | `/api/notes` | 新建便签，返回 `201 {ok, note}` |
| GET | `/api/notes/:id` | 读取单张便签（含 content 与全部设置） |
| PUT / PATCH | `/api/notes/:id` | 更新正文（`content` 或 `markdown`）、标题与外观 |
| DELETE | `/api/notes/:id` | 删除便签（同时删除 `.md` 文件） |
| POST | `/api/notes/:id/focus` | 按文字定位：`{ "text": "关键结论", "occurrence": 1, "highlightMs": 8000 }`，自动滚到匹配处并高亮 |
| POST | `/api/notes/:id/dock` | 吸附到屏幕边：`{ "edge": "left" \| "right" \| "top" \| "bottom" }` |
| POST | `/api/notes/:id/show` | 展开便签（默认保持 8 秒，`holdMs` 可调；贴边时自动滑出） |
| POST | `/api/notes/:id/hide` | 收起便签（贴边收起 / 隐藏窗口） |
| POST | `/api/show-all` / `/api/collapse-all` | 展开 / 收起全部便签 |

### POST `/api/notes` 可用字段

```json
{
  "title": "季度汇报提词稿",
  "content": "# 季度汇报提词稿\n\n## 开场\n\n各位好……",
  "mode": "preview",
  "edge": "right",
  "width": 480,
  "height": 520,
  "opacity": 0.85,
  "bgColor": "#fffdf3",
  "textMode": "auto",
  "fontSize": 20,
  "lineHeight": 1.75,
  "autoHide": true,
  "pinned": false,
  "contentProtection": true,
  "allowLinks": false,
  "collapseDelay": 450,
  "collapseAnimMs": 170,
  "expandAnimMs": 170,
  "hideHandleTitle": false,
  "handleColor": "#2563eb",
  "hideToolbar": false
}
```

- `content` 也可写成 `markdown`；不传 `title` 时会自动取正文第一个标题/首行。
- `mode`：`preview`（默认，直接提词）或 `edit`。
- `pinned: true` 会固定展开（等价于同时 `autoHide: false`）。
- `allowLinks`：是否允许点击预览中的 `http/https/mailto` 超链接（默认 `false`，与 🎨 设置里的「允许点击打开超链接」一致）。
- `collapseDelay`：贴边收起延迟（毫秒）。`0` 表示立即收起，其余取值限制在 `100`–`5000`（默认 `450`）。
- `collapseAnimMs` / `expandAnimMs`：收起 / 展开动画时长（毫秒），独立可调；取值 `0`–`1000`，`0` 表示无动画（默认 `170`）。
- `hideHandleTitle`：`true` 时收起后的边缘细条只显示色块，不显示标题文字（默认 `false`）。
- `handleColor`：边缘色块颜色，`#RRGGBB`（默认 `#2563eb`）。
- `hideToolbar`：`true` 时隐藏展开状态的整个顶部标题栏（默认 `false`）；隐藏后可从托盘图标右键「外观与颜色…」/「便签设置…」重新打开对应面板。
- 失败返回 `{ "ok": false, "error": "..." }` 与对应 HTTP 状态码；`focus` 找不到文字时返回 `200 {ok:true, found:false, count:0}`。

### curl 示例（Git Bash / macOS / Linux）

```bash
BASE="$APPDATA/EdgePrompter"          # 旧版 Git Bash 用 "/c/Users/<你>/AppData/Roaming/EdgePrompter"
PORT=$(node -p "require(process.env.APPDATA+'/EdgePrompter/api-info.json').port")
TOKEN=$(cat "$BASE/api-token.txt")

curl -s -H "X-EP-Token: $TOKEN" "http://127.0.0.1:$PORT/api/status"

curl -s -X POST "http://127.0.0.1:$PORT/api/notes" \
  -H "X-EP-Token: $TOKEN" -H "Content-Type: application/json" \
  --data-binary @- <<'JSON'
{"title":"测试提词","content":"# 测试提词\n\n## 开场\n\n**关键结论**在第二屏。","edge":"right","pinned":true}
JSON
```

PowerShell 示例：

```powershell
$info = Get-Content "$env:APPDATA\EdgePrompter\api-info.json" -Raw | ConvertFrom-Json
$h = @{ 'X-EP-Token' = $info.token }
Invoke-RestMethod -Uri "http://127.0.0.1:$($info.port)/api/status" -Headers $h
```

---

## 3. 命令行工具 `ep`

需要 Node.js 18+（使用内置 `fetch`，无第三方依赖）。在项目根目录可直接用 `ep.cmd`（Windows）或 `node scripts/ep.mjs`；也可以把项目目录加入 `PATH` 后在任何地方调用 `ep`。

```bash
# 查看状态与便签列表
ep status
ep list

# 从文件新建便签并直接吸附到右侧、固定展开
ep create --file talk.md --edge right --pinned --opacity 0.85 --font-size 20

# 把 AI 新生成的稿子更新到已有便签（立即刷新桌面）
ep update <id> --file talk-v2.md

# 也支持标准输入
cat talk.md | ep update <id> --file -

# 让便签滚动到「关键结论」并红色高亮
ep focus <id> "关键结论"
ep focus <id> "关键结论" --occurrence 2

# 贴边 / 展开 / 收起 / 删除
ep dock <id> left
ep show <id> --hold 6000
ep hide <id>
ep delete <id>

# 机器可读输出
ep list --json
ep get <id> --json
ep focus <id> "关键词" --json
```

- `ep focus` 找不到文字时退出码为 `2`，未启动应用/未开接口时为 `1`。
- CLI 通过 `api-info.json` 自动发现端口与 Token；如果应用刚异常退出留下旧的 `api-info.json`，CLI 会提示无法连接，重新启动应用即可覆盖。

---

## 4. 和 AI 助手配合的典型工作流

### 工作流 A：AI 写稿 → 一键上屏（推荐）

1. 在对话框里粘贴提示词（应用内 `⋯` →「复制 AI 提词稿提示词」，或 `prompts/teleprompter-zh.md`），填好主题、时长、听众、要点。
2. 让 AI 把结果保存为 `talk.md`（或直接复制到文件）。
3. 执行：

```bash
ep create --file talk.md --edge right --pinned --opacity 0.88
```

4. 演讲中需要提词时，`ep hide <id>` 收起为边缘细条；鼠标移过去自动展开。

### 工作流 B：AI 边改稿边实时同步

把现有便签的 `.md` 文件路径告诉 AI（`ep list --json` 或 `ep status` 可拿到数据目录），让 AI 每次修改后覆盖保存该文件，或调用：

```bash
ep update <id> --file revised.md
```

桌面上的便签会立即刷新，不会打断当前共享屏幕（防捕获开启时观众看不到）。

### 工作流 C：AI 根据进度/关键词定位提词

在自动化脚本或 Agent 里，根据当前话题调用：

```bash
ep focus <id> "进入下一部分：风险与应对"
```

便签会自动展开、滚动到该句并高亮显示，适合把提词便签和会议议程/实时字幕工具联动。

### 工作流 D：Claude Code / Cursor / Codex 等 Agent 直接操作

在 Agent 的项目规则（如 `CLAUDE.md`、`.cursor/rules`）里写：

```markdown
## EdgePrompter 提词便签
- 需要展示提词稿时，把 Markdown 写入文件后执行：
  `node <仓库路径>/scripts/ep.mjs create --file <文件> --edge right --pinned`
- 更新当前提词稿：`node <仓库路径>/scripts/ep.mjs update <id> --file <文件>`
- 定位到某句话：`node <仓库路径>/scripts/ep.mjs focus <id> "<文字>"`
- 完整用法见 `<仓库路径>/AI_GUIDE.md`
```

Agent 也可绕过 CLI，直接往 `%APPDATA%\EdgePrompter\notes\` 写入带 frontmatter 或无 frontmatter 的 `.md` 文件。

---

## 5. 提词稿写作约定（告诉 AI 即可）

- 第一行 `# 标题`；每 3–5 句一个 `## 小节`，便于检索与跳转；
- 短句、口语化，单句尽量不超过 40 字；
- 数字、关键词、转折词用 `**加粗**`；
- 停顿/看镜头/翻页等提示用引用块单独成行：`> [停顿]`、`> [看镜头]`、`> [切到第 2 页]`；
- 开头可放 3 条以内的「提词卡」要点列表；
- 不输出代码块、寒暄或提词无关内容。

---

## 6. 安全与隐私

- 应用本身不发起任何外部网络请求；本地 AI 接口只绑定 `127.0.0.1`。
- Token 文件位于数据目录（`api-token.txt`），仅当前用户可读；把 Token 当作密码，不要提交到公开仓库。
- 不使用时可在 🎨 设置或托盘菜单关闭「本地 AI 接口」，关闭后删除 `api-info.json`，不监听端口。
- 防屏幕共享捕获默认开启；如果你在直播/录屏中演示 AI 操作便签，可临时关闭「防屏幕共享 / 录屏捕获」。
