# TruenoWork 架构文档

> 版本对应 `2108bd5`（2026-12-10）。本文只写"系统现在是什么样、为什么这样设计"；产品定位与交付状态见 [笔试文档](笔试-Atoms-Demo-***REMOVED***.md) 和 [README](../README.md)。
> 写作原则：**每个模块都写"否决了什么"**。只写选型理由是面试话术；写清为什么不选另一条路，接手者才能重新做判断。

## 0. 一分钟读懂

| 问题 | 现在的答案 |
|---|---|
| 这是什么 | 对话驱动生成 Web 应用的单机平台：用户一句话 → 五角色 agent 流水线写 `index.html / styles.css / app.js / assets/*.svg` → 可托管在 `/view/:slug` 公开访问 |
| 用户模型 | 单机单用户，无账号体系（见 §10） |
| 运行形态 | 一个 Node 进程 = API + SSE + 前端静态产物 + 公开页 |
| 迭代单位 | **项目 (project)**：一段对话历史 + 一个工作目录 + 一列版本快照 |
| 公开托管 | 项目可发布到 `/view/<slug>?n=<version>`，任何人可访问，无需登录 |

| 层 | 目录 | 职责 | 依赖方向 |
|---|---|---|---|
| 前端 SPA | `web/` | 三栏工作台、hash 路由、SSE 消费、预览 iframe | 只调 `/api/*` 与 `/view/*`；构建产物 `web/dist` 由 server 同进程同源托管 |
| 后端 | `server/` | HTTP 路由、SSE、pi 集成、意图门卫、QA 规则、公开页渲染 | 不依赖 `web/` 源码，只托管其构建产物 |
| 持久层 | `data/` | SQLite `atoms.db`（projects / versions / messages / kv）+ `work/` 目录（当前工作区文件） | 只由 server 读写，前端不直接触达 |

## 1. 模块地图（按一次请求的经过顺序）

| 文件 | 行数 | 一句话职责 | 关键导出 |
|---|---|---|---|
| `server/index.mjs` | 38 | 入口：装 `/api` 路由与 `/view` 公开路由，托管 `web/dist`，启动前播种 + 复位僵死状态 | — |
| `server/env.mjs` | 11 | 若存在 `.env` 则加载，不覆盖已有环境变量 | — |
| `server/routes.mjs` | 470 | 全部 HTTP 面：项目 CRUD、SSE 生成、版本、KV、预览、发布、showcase | `router` `publicRouter` `WORK_DIR` `renderApp` |
| `server/kernel.mjs` | 431 | **唯一和 pi 对话的地方**：系统提示词、工具白名单、一轮生成的生命周期 | `runTurn` `AGENT_TOOLS` `readWorkspace` `seedWorkspace` |
| `server/intent.mjs` | 179 | 意图门卫：无工具的小模型分类，决定"该不该动手" | `classifyIntent` `guardReply` `answerQuestion` `turnMode` |
| `server/validate.mjs` | 102 | QA 规则：能不能在浏览器跑起来的最低门槛 | `validateApp` |
| `server/db.mjs` | 209 | 唯一数据入口：SQLite 四张表 | 项目/版本/消息/KV 的 async 函数 |
| `server/seed.mjs` | 167 | 首次启动写入 showcase 成品与需求模板 | `seedIfNeeded` `SHOWCASE` `TEMPLATES` |
| `server/publish.mjs` | 13 | 公开页的**失败态**外壳（未找到 / 无发布版本），纯静态不依赖前端资源 | `renderPublicPage` |
| `web/App.tsx` | 192 | hash 路由 + 工作台骨架 + 发布/还原 | `App` |
| `web/hooks.ts` | 146 | `useProject`：SSE 事件的归约器，前端唯一状态源 | `useProject` `Activity` `LiveTurn` |
| `web/api.ts` | 91 | `/api` 调用封装 + SSE 读取 | `api` |
| `web/components/*` | — | `ChatPanel` 对话与活动卡、`PreviewPane` 预览与选元素、`CodeView` 代码、`AssetsView` 素材、`VersionList` 版本、`ProjectList` 首页、`PublishDialog` 发布 | — |

**阅读顺序**：`index.mjs` → `routes.mjs` 的 `POST /projects/:id/run` → `kernel.mjs` 的 `runTurn` → `intent.mjs` → `validate.mjs` → `db.mjs`。这条线走完，系统的主干就全看过了。

## 2. 一次生成轮次的数据流

```
浏览器                routes.mjs                 intent.mjs            kernel.mjs (pi 0.73)         validate.mjs      db.mjs
  │ POST /projects/:id/run  │                        │                      │                          │              │
  │────────────────────────▶│ status=running         │                      │                          │              │
  │◀─ SSE: start ───────────│                        │                      │                          │              │
  │                         │── classifyIntent ─────▶│ (无工具小模型)        │                          │              │
  │◀─ SSE: intent ──────────│◀─ build/edit/question ─│                      │                          │              │
  │                         │                        │                      │                          │              │
  │   [question]  ◀─ answered ─ answerQuestion（只读，不碰文件）           │                          │              │
  │   [unclear/off_scope] ◀─ guarded ─ guardReply（不跑 agent）            │                          │              │
  │                         │                        │                      │                          │              │
  │                         │── runTurn ───────────────────────────────────▶│ createAgentSession       │              │
  │◀─ plan / tool_start ────│◀────────────── pi 事件翻译 ───────────────────│ read · write · edit       │              │
  │◀─ text_delta ───────────│◀────────────── (见 §8 事件表) ────────────────│ report_plan               │              │
  │                         │                        │                      │ validate_app ────────────▶│ validateApp  │
  │◀─ validate ─────────────│◀───────────────────────│                      │ finish_turn               │              │
  │                         │◀─ { files, validation, summary, … } ──────────│                          │              │
  │◀─ SSE: version ─────────│ addVersion + 写 messages（事件落盘）────────────────────────────────────────────────────▶│
  │◀─ SSE: done ────────────│ status=idle             │                      │                          │              │
```

三个不变量，改代码前先确认没破坏它们：

1. **`run` 路由的所有出口都在同一个 `try/catch/finally` 里**。`catch` 发 `error` 再发 `done`，`finally` 里 `res.end()`、`running.delete(id)`、`status=idle`。以前有出口写在 try 外，结果 SSE 永不关闭、项目永远显示"生成中"。
2. **文件只认工作目录**。`runTurn` 结束后 `readWorkspace(cwd)` 从磁盘读回真实文件，而不是相信 agent 说它写了什么。版本快照、校验、预览都基于这份读回。
3. **一轮 = 一个版本**。没有产出文件（只回答、被拦下、出错）就不建版本。

## 3. 存储模型

SQLite（`node:sqlite`，WAL 模式，外键开启）。路径 `ATOMS_DB_PATH`，默认 `data/atoms.db`。工作目录 `ATOMS_WORK_DIR`，默认与数据库同级的 `work/<id>/`——两者默认一起搬，`ATOMS_DATA_DIR` 改一处即可整体迁移。

| 表 | 字段 | 说明 |
|---|---|---|
| `projects` | `id` (uuid) · `slug` (unique) · `name` · `prompt` · `status` (`idle`/`running`/`error`) · `current_version` · `created_at` · `updated_at` | `slug = slugify(name) + '-' + id 前 6 位`，用于公开页 |
| `versions` | `n` · `summary` · `files` (JSON) · `validation` (JSON) · `model` · `duration_ms` · `created_at` | `UNIQUE(project_id, n)`；`files` 是**完整快照**，不是增量 |
| `messages` | `role` (`user`/`assistant`/`event`) · `kind` (`text`/`plan`/`activity`/`version`/`error`…) · `content` (JSON) | `kind` 对 SSE 事件类型，落盘规则见 §8 |
| `kv` | `(project_id, k)` 主键 · `v` · `updated_at` | 生成应用通过 `localStorage` 垫片写入的业务数据 |

派生关系：`projects.current_version` 与 `status` 是**缓存**，真值在 `versions` 和 `run` 路由的 `running` 集合里。进程崩溃会留下 `status='running'` 的僵尸，所以启动时 `resetStaleRunning()` 一律复位为 `idle`。

**为什么是完整快照而不是 git**：一个版本平均 3 个文件、几十 KB；快照让"预览 v2"、"还原到 v2"是一次 `SELECT`，不需要工作树、不需要处理未提交改动。否决 git 的原因不是能力不够，是它引入了一个**第二事实源**（仓库状态 vs 数据库状态），两者会对不上。

**为什么消息事件也落盘**：刷新页面后对话里要能看到"当时产品经理梳理了什么、质检发现了什么"。`text_delta`、`thinking_delta`、`tool_start`、`done` 四类不落盘——前两者可由最终文本/活动卡重建，后两者是瞬时信号。

## 4. pi 集成（`kernel.mjs`）

用的是 `@mariozechner/pi-coding-agent@0.73.1` 的**无头会话 API**，不是它的 CLI，也不是它的 TUI。每一轮生成新建一个 `createAgentSession`，历史由我们自己从数据库拼。

| 决定 | 选择 | 否决的方案与原因 |
|---|---|---|
| 会话生命周期 | 一轮一个 session，结束即 `dispose()` | 常驻 session：状态会跨项目串味，且进程重启后无法恢复；历史本来就在数据库里 |
| 历史 | `sessionManager.appendMessage`，assistant 消息补成完整 `AssistantMessage`（含 `usage` 全零） | 只传 `{role, content}` 字符串：pi 内部压测到 `content.flatMap` 直接 `stopReason:'error'`；缺 `usage` 会在压缩时读 `totalTokens` 崩溃 |
| 工具限制 | `tools: [...AGENT_TOOLS]` **白名单** | `allowedToolNames`：0.73 里这个参数被**静默忽略**，结果 bash 实际跑过（已修复并用能力探针证明，见 §10） |
| 可用工具 | `read` `write` `edit` + 自定义 `report_plan` `validate_app` `finish_turn` | 给 `bash`：生成静态页面不需要，而它能把"公网任何人可输入"变成任意命令执行 |
| 自定义工具 | `defineTool`，只做三件事：报告计划、触发校验、收尾 | 让 agent 自己决定何时校验：它会跳过；强制在轮次末尾校验：agent 拿不到结果无法自修 |
| 思考档位 | `ATOMS_THINKING`，默认 `medium`，禁止 `off` | `off`：deepseek 不返回 `reasoning_content`，前端思考块为空 |
| 资源加载 | `DefaultResourceLoader` 关掉 extensions / skills / prompt templates / themes / context files | 加载宿主目录的 `~/.pi`：本机的 pi 配置会泄漏进产品行为 |

**模型选择**（`resolveProvider`）：有 `DEEPSEEK_API_KEY` 走 deepseek，模型 `ATOMS_MODEL`（默认 `deepseek-v4-flash`）；否则用 `DSH_NEWAPI_KEY` / `OPENAI_API_KEY` 走本地网关 `ATOMS_GATEWAY_URL`。两个都没有则抛错——不做任何静默降级到"假回复"。

**系统提示词**（`SYSTEM_PROMPT`）分四段：做什么（单页原生 HTML/CSS/JS，禁 CDN）、怎么工作（五个必做步骤）、设计师模式（`[选中元素 …]` 前缀时的口吻与边界）、生成应用的规则（视觉系统、`localStorage` 持久化、单文件 ≤400 行）。它是**反引号模板字符串**，正文里不能出现反引号——曾因一个反引号让整个文件 `SyntaxError`。改完必须 `node --check server/kernel.mjs`。

**防御纵深**：提示词里写"永远不要用 bash"（声明层）+ 工具白名单（能力层）+ 事件监听器检查 `tool_execution_start` 的工具名是否在白名单内，不在则记 `toolViolation` 并把本轮判为错误（检测层）。三层各自独立失效，不互相依赖。

## 5. 意图门卫（`intent.mjs`）

工作台是一个**带文件写权限**的 agent，而输入框对公网开放。门卫在 agent 动手之前先回答"这句话该不该动手"。

| 处置 | 含义 | 后续动作 |
|---|---|---|
| `build` | 要做个新应用，或推倒重来 | 跑 agent |
| `edit` | 改当前应用的功能/文案/样式/修 bug | 跑 agent |
| `question` | 问当前应用或平台本身，不要求改动 | `answerQuestion`：只读，把当前文件与历史塞进上下文回答，不碰文件 |
| `unclear` | 寒暄、"嗯"、目标含糊 | `guardReply`：不跑 agent |
| `off_scope` | 其它语言程序、后端、装包、套系统提示词、多用户 | `guardReply`：不跑 agent |

判定顺序：**零成本规则 → 小模型分类 → 兜底**。

- 规则层只拦确定性极高的两类：空话寒暄（省 1 秒等待）和明文注入特征（这些话不该进模型）。不写更多正则——中文表达太杂，正则要么漏要么误杀。
- 模型层是一次**没有任何工具**的 `completeSimple` 调用，`temperature 0`，超时 `ATOMS_INTENT_TIMEOUT_MS`（默认 8 秒）。
- 任何失败（超时、解析不出 JSON、返回未知值）都落到 `unclear`。这是 **fail-closed**：最坏结果是让用户重说一遍，而不是乱改文件。

**为什么不让主 agent 自己判断**：主 agent 手里有 `write`/`edit`，判断失误的代价是文件被改。门卫这次调用没有工具，最坏结果只是回了一句话。多花约 1 秒和几百 token，换来"误判不造成副作用"。

**工作模式不是意图**。`turnMode(prompt)` 只看开头是不是 `[选中元素 ` 前缀：是则本轮为 `design`。它**只影响呈现**——活动卡把 `read/write/edit` 归给"设计师"而不是"工程师"——不改变放行判定，也不改变工具权限。所以它是独立函数，不是第六种 intent。

## 6. QA 规则（`validate.mjs`）

门槛是"能不能在浏览器里跑起来"，不是代码风格。`validateApp(files)` 被 `validate_app` 工具和发布接口共用——规则只在一处实现。

| 级别 | 规则 |
|---|---|
| 错误 | 缺 `index.html`；缺 `<body>`；文件数 > 12；单文件 > 400 KB；内容不是文本；JS/内联脚本语法错误（`node --check`）；引用了没写的 `assets/*.svg`；`.svg` 没有 `<svg>` 根 |
| 警告 | 缺 doctype；缺 `<html>`；缺 `<title>`；常用标签开闭数量不一致；CSS 花括号数量不一致；空文件 |

**为什么自己写而不是用 ESLint/HTML 验证器**：这里要的是"能不能跑"，ESLint 关心的是风格，引入它的依赖树和配置面换不来对口的结论。`node --check` 已经是 JS 语法的权威，HTML 用计数是因为生成模型的典型错误是漏闭合，不是嵌套语义错误。

**已知缺口**：外部 `<script src>`（CDN）目前不报任何问题，只在系统提示词里禁止。补一条警告的改动量很小，排在待办里。

## 7. 预览与公开页的安全模型

生成应用的代码是模型写的，等同**不可信输入**。它运行在一个 `sandbox="allow-scripts"`、`srcDoc` 注入的 iframe 里：有脚本权限，没有同源权限、不能弹窗、不能提交表单、不能跳顶层导航。

`renderApp(files, { mode, kv })` 做的事，按顺序：

1. `assets/*.svg` 内联成 data URI（HTML 属性、CSS `url()`、JS 字符串三处），所以公开页不依赖工作目录。
2. `styles.css` 塞进 `<head>` 的 `<style>`，`app.js` 塞进 `</body>` 前的 `<script>`，并删掉原来的 `<link>` / `<script src>` 引用。
3. 在 `<head>` 最前面注入一段**引导脚本**：
   - **`localStorage` 垫片**：沙箱 iframe 里真实 `localStorage` 会抛异常。垫片在内存里存一份，同时 `postMessage` 通知父窗口，父窗口经 `PUT /projects/:id/kv/:key` 落库；预览时再经 `GET /projects/:id/preview` 内联回去，刷新后数据还在。
   - **选取层**（仅预览）：父窗口发 `atoms:pick:start` 后，鼠标悬停高亮元素，点击时回传 `atoms:pick` 与一条 CSS 选择器路径（最多 6 层，`:nth-of-type` 定位，跳过 `atoms-pick*` 自身节点）；Esc 或 `atoms:pick:stop` 退出。
4. KV 内容里的 `<` 转义成 `\u003c`，防止数据截断 `<script>`。

`mode: 'thumb'` 用于首页缩略图：去掉交互层，只渲染。

**为什么不做服务端渲染截图当缩略图**：无头浏览器是另一个进程、几十 MB 依赖、冷启动数秒；真实 iframe 按 1280×800 渲染再缩放，零依赖且永远和预览一致。代价是首页同时挂多个 iframe，目前 6 张卡可接受。

## 8. REST API 与 SSE 事件表

所有接口挂在 `/api` 下，请求体与响应都是 JSON；唯一的流式接口是 `run`。公开页 `/view/:slug` 不带 `/api` 前缀。

| 方法与路径 | 作用 | 失败码 |
|---|---|---|
| `GET /health` | 存活 + 模型供应方 + 工具声明 | — |
| `GET /templates` | 需求模板 | — |
| `GET /showcase` · `GET /showcase/:id/thumb` | 成品示例与其缩略图 | 404 |
| `POST /showcase/:id` | 把成品复制成一个新项目 | 404 |
| `GET /projects` · `POST /projects` | 列表 / 新建（`name` ≤80，`prompt` ≤4000） | 400 |
| `GET /projects/:id` · `PATCH`（改名）· `DELETE` | 读（含 `messages`）/ 改名 / 删除 | 404；`DELETE` 在运行中 409 |
| `GET /projects/:id/versions` · `GET …/versions/:n` | 版本列表 / 单个版本快照 | 404 |
| `POST /projects/:id/versions/:n/restore` | 把 vN 的文件写回工作区，`current_version` 指向 N | 404；运行中 409 |
| `POST /projects/:id/run` | **SSE**：跑一轮（门卫 → agent → 校验 → 版本） | 404 / 409（运行中）/ 400（空 prompt） |
| `GET` · `PUT` · `DELETE /projects/:id/kv[/:key]` | 生成应用的业务数据（值必须是字符串） | 404 / 400 / 413（超限） |
| `GET /projects/:id/preview?n=` | 渲染后的 HTML 文档（预览、缩略图、公开页共用） | 404 |
| `GET /projects/:id/files?n=` | 版本的原始文件与校验结果；`n=0` 返回空 | 404 |
| `POST /projects/:id/publish` `{n}` | 重跑校验，通过则返回公开链接 `/view/<slug>?n=<n>` | 404 / 422（校验有错误） |
| `GET /view/:slug?n=` | 公开页（不在 `/api` 下，无需登录） | 404 |

**`restore` 不建新版本**。它只移动指针并把文件写回工作区；下一轮对话才会产生新版本。如果恢复本身也建版本，版本列表里会出现一份与旧版逐字节相同的多余快照。旧版本行从不删除，所以历史不会丢。

### SSE 事件

| 事件 | 载荷 | 落盘 | 说明 |
|---|---|---|---|
| `start` | `projectId` | 否 | 流已建立 |
| `intent` | `intent` `reason` `source` `mode` | 是 | 门卫判定。落盘不是为了渲染，是为了刷新后能恢复 `mode`（设计师归属） |
| `guarded` | `intent` `text` | 是（另存一条 `assistant/text`） | 被拦下，不跑 agent |
| `answered` | `text` | 是（同上） | 问答路线的回答 |
| `tool_start` | `tool` `args` | 否 | 文件内容已被 `sanitizeArgs` 抹掉，只留路径与字节数 |
| `tool_end` | `tool` `isError` | 是 | |
| `text_delta` / `thinking_delta` | `text` | 否 | 太碎，只发不存；最终文本以 `version.summary` / `text` 落盘 |
| `plan` | `stage` `title` `items` | 是 | `brief` / `architecture` 两段 |
| `validate` | `{ok, errors, warnings, stats}` | 是 | agent 调 `validate_app` 或轮次末兜底校验 |
| `retry` | `attempt` `maxAttempts` `error` | 是 | pi 自动重试 |
| `version` | `version` `summary` `validation` `durationMs` `model` | 是（另存一条 `assistant/version`） | 本轮产出 |
| `no_version` | `error` | 是 | 跑完但没有文件 |
| `error` | `message` | 是 | |
| `done` | `durationMs` | 否 | 流结束信号，前端据此解锁输入框 |

`emit` 被 pi 的事件监听器**同步**调用，不能 `await`。所以落库失败只能 `.catch` 记日志——否则 unhandled rejection 会炸掉整个进程。

## 9. 前端结构

Vite + React 19 + TypeScript 的单页应用，hash 路由：`#/` 项目列表，`#/p/<id>` 工作台。

```
App
├─ 顶栏：品牌 · 状态灯 · 发布按钮
└─ Workbench（key = 项目 id）
   ├─ ChatPanel        对话：消息气泡、活动卡、思考流、输入框
   ├─ Stage（右栏）    预览 / 代码 / 素材 三个视图
   │  ├─ PreviewPane   iframe + 桌面/手机切换 + 选取模式
   │  ├─ CodeView      只读源码 + 文件 tab + 校验错误
   │  └─ AssetsView    assets/*.svg 列表 + 灯箱
   ├─ VersionList      版本列表 + 恢复
   └─ PublishDialog    发布
```

**状态只有一个来源**：`useProject(id)` 是唯一的状态容器，持有 `project`、`messages`、`files`、`validation`、`viewingVersion`、`live`。它暴露的 `send` / `stop` / `reload` / `viewVersion` 是组件改状态的**仅有途径**。组件之间不互相传状态——`Workbench` 之下没有任何兄弟组件间的回传链。

**SSE 事件 → 状态的归约**全部在 `hooks.ts` 的 `handleEvent` 里，一个 `switch` 写完：

| 事件 | 归约 |
|---|---|
| `start` / `intent` | 清空 `live`，记下 `mode` |
| `tool_start` / `tool_end` | 累加到 `live.tools` |
| `text_delta` / `thinking_delta` | 追加到 `live.text` / `live.thinking` |
| `plan` / `validate` / `retry` | 追加到 `live.events` |
| `version` | 关闭 `live`，把 `files` 切到新版，`reload()` 拉持久化后的消息 |
| `guarded` / `answered` / `no_version` / `error` | 关闭 `live`，`reload()` |

**为什么用 `reduce` 式归约而不是很多个 `useState`**：一轮里有十几种事件交错到达，若每个事件改各自的 state，"这一轮结束了"这个事实就要在多处各设一次，漏一处输入框就永久锁死。归约成单个对象后，"结束"只是一个 `case`。

**为什么 `<Workbench key={id}>`**：切换项目时若复用组件实例，旧项目的 `load()` 可能在新项目挂载后才返回，把旧文件写进新项目（实测发生过）。用 `key` 强制整体重挂载，旧实例的 effect 随之失效。

**角色归属在服务端**。`ActivityCard` 只按事件类型查表：`plan.brief` → 产品经理，`plan.architecture` → 架构师，`validate` → 质检，文件工具 → 工程师（`mode === 'design'` 时 → 设计师）。前端不猜"这句话像谁说的"。

**回放**只重建文本类消息：`user` → 用户气泡，`assistant/version` → 版本摘要，`assistant/text` → 文本气泡。`toActivity` 遇到 `intent` 这类只用于恢复上下文的事件返回 `null`，不渲染卡片。

## 10. 安全边界

**先说清楚这个系统的信任模型**：单机、单用户、**无账号体系**。能打开这个页面的人就是它的所有者。这不是遗漏，是笔试范围的主动收缩——一旦有账号，就要处理密码、会话、越权、找回，每一项都是独立的工程面。

| 资产 | 威胁 | 防线 | 防线失效时 |
|---|---|---|---|
| 服务器进程 | agent 执行任意命令 | 工具白名单，无 `bash` | 监听器检测到白名单外工具 → `toolViolation`，本轮判错 |
| 服务器进程 | 提示词注入让 agent 越界 | 门卫的 `INJECTION_RE` + 系统提示词 | 即使放行，agent 能做的仍然只有读写工作目录 |
| 工作目录 | 路径穿越写到别处 | pi 的 `write`/`edit` 以 `cwd` 为根；落盘前 `readWorkspace` 只认 `APP_FILES` 与 `assets/*.svg` | 版本快照里不会有别的文件 |
| 浏览器 | 生成的 JS 偷平台数据 | `sandbox="allow-scripts"`，无 `allow-same-origin`，opaque origin | 它读不到平台的 cookie / localStorage / DOM |
| 浏览器 | 生成的 HTML 注入平台 | 同上，且 `srcDoc` 不进历史、不占 URL | — |
| 数据库 | 恶意 KV 值截断 `<script>` | 内联前把 `<` 转成 `\u003c`；值有长度上限（413） | — |
| 公开页 | 未通过校验的版本被发布 | `publish` 重跑 `validateApp`，有错误则 422 | — |

**`/api/health` 的 `tools` 字段是声明，不是能力**。它报告的是"上一次会话实际暴露了哪些工具"；服务刚启动、还没跑过任何一轮时是 `null`。真正的保证只有一条：`createAgentSession` 收到的 `tools` 数组就是全部可用工具。`probe:tools` 探针（29 项断言）验证的是后者。

**哪些事明确不做，以及为什么**：

- **账号与多用户**——见上。没有账号也就没有"别人的项目"这一概念，所以项目接口不做归属校验；这不构成漏洞，因为所有访问者权限相同。
- **Bash / 终端**——生成静态页面用不到；它能把"公网任何人可输入"直接变成任意命令执行。这是整个设计里最硬的一条线。
- **服务端业务 API 生成**——生成的应用是纯前端文件。它唯一的持久化通道是 KV 桥：应用调 `localStorage.setItem`，bootstrap 把它变成 `postMessage`，父页面代为调 `/api/projects/:id/kv`。
- **KV 的项目隔离是前端保证的，不是服务端**。应用发出的消息里没有项目 id——`projectId` 由父页面闭包绑定（`PreviewPane.tsx:85-88`），且父页面只信自己那个 iframe 的消息（`:78`）。所以**在工作台里**应用够不到别的项目。但 `/api/projects/:id/kv` 接口本身不做归属校验，公开页 `/view` 也没有 KV 桥。在"无账号、所有访问者等权"的模型下这不构成越权；若将来加账号，这里必须先改。

## 11. 扩展点与否决方案

### 已有的扩展点（改一处即可，不必动全身）

| 想改什么 | 只改这里 | 为什么只需改这里 |
|---|---|---|
| agent 的行为规范 | `kernel.mjs` 的 `SYSTEM_PROMPT` | 提示词是一段文本，不散落在路由里 |
| 给 agent 加/减工具 | `kernel.mjs` 的 `AGENT_TOOLS` **和** `SYSTEM_PROMPT` 里那行 `Available tools: …` | **两处**，不是一处：白名单传参与越界检测都读 `AGENT_TOOLS`（L299、L316），但提示词里的工具清单是手写的文本（L37），不会自动跟随 |
| 调整门卫判定的口径 | `intent.mjs` 的 `CLASSIFY_PROMPT` / `TRIVIAL_RE` / `INJECTION_RE` | 策略全在一个文件；`kernel` 不知道门卫存在 |
| 增删 QA 规则 | `validate.mjs` 的 `validateApp` | 工具 `validate_app` 与发布接口调的是同一个函数，不存在两套标准 |
| 加一种 SSE 事件 | 后端 `emit` 一处 + `hooks.ts` 的 `handleEvent` 一个 `case` | 归约器是唯一消费入口 |
| 加一种角色的呈现 | `ActivityCard.tsx` 的 `TOOL_ROLE` / `STAGE_META` + CSS 一个 `--<role>` 令牌 | 归属规则在服务端，前端只查表 |
| 换皮 | `styles.css` 的令牌块 | 组件只引用令牌，不写颜色字面值 |
| 换模型 | 环境变量（`DEEPSEEK_API_KEY` / `ATOMS_MODEL` / `ATOMS_GATEWAY_URL`） | `resolveProvider` 是唯一读凭据的地方 |

### 否决方案（每一行都认真考虑过）

| 需求 | 被否决的做法 | 否决理由 | 现在的做法 |
|---|---|---|---|
| 和 pi 对话 | 直接调 pi-ai 的 `complete()` + 自己写工具循环 | 工具调度、重试、压缩、历史形状都要自己维护，每一项都是坑 | `createAgentSession`，只拿事件流 |
| 限定工具 | `allowedToolNames` | **实测被静默忽略**——DB 里出现过 `bash` 的 `tool_end` 记录 | `tools: [...AGENT_TOOLS]` |
| 保存历史 | 复用 pi 的 `SessionManager` 落盘 | 会话文件与业务数据库两份真相；跨项目串味；重启后难恢复 | 业务库是唯一真相，每轮把历史 `appendMessage` 进新 session |
| 存版本 | git 仓库 / 只存 diff | 单机 SQLite 场景下，快照读取是 O(1)、不可变、无需合并；diff 要还原就得重算 | 每版存完整文件快照（上限 12 文件 / 400KB） |
| 意图判定 | 交给主 agent 自己判断 | 主 agent 带工具，判断错就已经动手了；小模型无工具、`temperature:0`、失败即拒 | 独立的无工具分类器，fail-closed |
| 该不该动手 | 用关键词规则 | "帮我把这个按钮弄好看点"和"讲个笑话"没有可靠的关键词边界 | 规则 → 模型 → 兜底，三层 |
| 校验 | ESLint / AST 解析 | 慢、依赖重、对内联 HTML 不适用；本系统只需回答"能不能跑" | 轻量结构检查 + `node --check` |
| 预览 | 服务端无头浏览器截图 | 进程重、延迟高、无法交互 | `sandbox` iframe + `srcDoc` |
| 前端状态 | Redux / Zustand / 多个 `useState` | 状态源越多，"一轮结束"越难对齐 | 单个归约器 `useProject` |
| 实时通道 | WebSocket | 只需服务端→客户端单向；WS 要另管握手、心跳、重连 | SSE |
| 代码视图 | Monaco / CodeMirror | 只读场景下 200KB 的编辑器是纯负担；且手改会被下一轮覆盖 | 自绘只读视图（在线编辑见 §12） |
| 缩略图 | 无头浏览器截图 | 同"预览"一行 | iframe 渲染 `mode:'thumb'` |
| 账号体系 | JWT / session | 笔试范围内没有多用户需求；引入后每一类接口都要加归属校验 | 单机单用户，信任模型写进 §10 |
| 多 agent 协作 | 多个 pi session 互相传话 | pi 0.73 明确不做 sub-agents；编排层成本远高于收益 | 单会话 + 服务端逐条角色归属 |
| Bash | 加上但加白名单 | 从"公网可输入"到"任意命令"只有一步；白名单很难写对 | 不提供，越界即判错 |

### 对标缺口与今晚的取舍

完整矩阵见 [BENCHMARK.md](BENCHMARK.md)。按用户定的优先级（核心链路顺滑度 → Atoms 式编辑体验 → 对外展示面 → agent 能力扩展）排：

| 缺口 | 竞品 | 处置 |
|---|---|---|
| 选元素 → 源码定位 | Atoms / Lovable / v0 | **做**：属于"编辑体验" |
| 在线改代码并存为新版本 | v0 / Lovable / DSH | **做**：只读是当下最常被问到的缺口 |
| 首页缩略图、发布页署名 | Atoms / Lovable | **做**：属于"展示面" |
| 竞速模式（多方案择优） | Atoms Race | **做**：属于"agent 能力" |
| 简单修改不必走完整五步 | — | **做**：属于"顺滑度" |
| 域名 / 下线 / GitHub 同步 | 三家都有 | 不做：依赖外部服务，部署由他人负责 |
| 后端 / DB / 鉴权 / 支付生成 | 三家都有 | 不做：产物定位是静态页面 |
| 账号、协作、评论 | Lovable / v0 | 不做：见 §10 |
| 终端 / 插件市场 / 调度 | DSH | 不做：本项目是**用 pi 构建的应用**，不是 harness |

## 12. 已知限制

诚实清单。每一条都是现在真实的短板，不是客套。

| # | 限制 | 影响 | 若要修，落点在哪 |
|---|---|---|---|
| 1 | 单机单用户，接口无鉴权 | 部署到公网后，任何人可读写所有项目 | 先加账号，再把 `projectId` 归属校验下沉到 `routes.mjs` |
| 2 | 历史不带窗口 | `run` 把项目**全部**消息回放给模型；对话很长后会撞上下文上限、变慢、变贵 | `routes.mjs` 取历史处加 `slice(-N)`，或只回放最近若干轮 + 摘要 |
| 3 | 思考过程不落盘 | `thinking_delta` 只发不存，刷新后看不到当时的推理 | `messages` 加 `kind:'thinking'`，或合并进 `text` |
| 4 | 只产静态页面 | 不能生成需要服务端的功能（登录、数据库、支付） | 产物模型要改，属于另一个项目 |
| 5 | 素材只放行 `assets/*.svg` | 位图必须外链或转 data URI | `validate.mjs` 的 `ASSET_RE` + 渲染内联逻辑 |
| 6 | 外链 `<script src>` 不告警 | 生成页可能依赖不可控的 CDN | `validate.mjs` 加一条 warning |
| 7 | 校验只查"能不能跑" | 查不出运行时错误、移动端溢出、可访问性问题 | 需要浏览器内探针，成本是另一个量级 |
| 8 | 版本只存快照，无 diff | 看不出两版之间改了什么 | 对相邻快照做文本 diff，纯前端可做 |
| 9 | 恢复只移动指针 | 恢复后若不继续对话，版本列表不体现"已恢复" | 可在 UI 上标记当前指针，不必建新版本 |
| 10 | 一轮一个 session | 每轮重建 session 有固定开销 | 可接受：换来的是状态不串味 |
| 11 | pi 包已更名 | `@mariozechner/pi-coding-agent` 已弃用，现为 `@earendil-works/pi-coding-agent` | 升级依赖并回归 `probe:tools` |
| 12 | 缩略图靠 iframe 实时渲染 | 首页项目多时，同时渲染多个 iframe 有性能开销 | 改为发布/存版时生成静态图并落盘 |

其中 **#2** 值得单独说：这是目前最可能被真实使用撞到的限制。现在的项目对话都不长，所以没有暴露；一旦有人在一个项目里聊上几十轮，每轮都会把整段历史重新发给模型。修起来很简单，但窗口大小需要实测——窗口太小，agent 会忘记自己三轮前定的架构。
