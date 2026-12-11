# TruenoWork 架构文档

> 版本对应 `1951b76`（2026-12-10，全量回归 25 个套件全过，见 [README](../README.md) §6 验证记录）。本文只写"系统现在是什么样、为什么这样设计"；产品定位与交付状态见 [笔试文档](笔试-Atoms-Demo-***REMOVED***.md) 和 [README](../README.md)。
> 写作原则：**每个模块都写"否决了什么"**。只写选型理由是面试话术；写清为什么不选另一条路，接手者才能重新做判断。

## 0. 一分钟读懂

| 问题 | 现在的答案 |
|---|---|
| 这是什么 | 对话驱动生成 Web 应用的单机平台：用户一句话 → 五角色 agent 流水线写 `index.html / styles.css / app.js / assets/*.svg` → 可托管在 `/view/:slug` 公开访问 |
| 用户模型 | 单机单用户，无账号体系（见 §10） |
| 运行形态 | 一个 Node 进程 = API + SSE + 前端静态产物 + 公开页 |
| 迭代单位 | **项目 (project)**：一段对话历史 + 一个工作目录 + 一列版本快照 |
| 公开托管 | 项目可发布到 `/view/<slug>?n=<version>`，任何人可访问，无需登录 |
| 两个方案拿不准怎么办 | **竞速**：同一句需求并行跑 A / B 两条 lane，并排预览后点「采用」；未选中的那条仍是一个可还原的版本（见 §2「竞速轮次」） |
| 点预览里的元素能跳到源码吗 | **定位**：`web/locate.ts` 用纯函数按 id / class / 文本打分定位到 `index.html` 的行；证据不足就明说「脚本生成的元素」或「匹配到多处」，**绝不猜一个行号** |

| 层 | 目录 | 职责 | 依赖方向 |
|---|---|---|---|
| 前端 SPA | `web/` | 三栏工作台、hash 路由、SSE 消费、预览 iframe | 只调 `/api/*` 与 `/view/*`；构建产物 `web/dist` 由 server 同进程同源托管 |
| 后端 | `server/` | HTTP 路由、SSE、pi 集成、意图门卫、QA 规则、公开页渲染 | 不依赖 `web/` 源码，只托管其构建产物 |
| 持久层 | `data/` | SQLite `atoms.db`（projects / versions / messages / kv）+ `work/` 目录（当前工作区文件） | 只由 server 读写，前端不直接触达 |

## 1. 模块地图（按一次请求的经过顺序）

| 文件 | 一句话职责 | 关键导出 | 只依赖 |
|---|---|---|---|
| `server/index.mjs` | 入口：装 `/api` 路由与 `/view` 公开路由，托管 `web/dist`，8MB 请求体上限，启动前播种 + 复位僵死状态 | — | `routes` `seed` `env` |
| `server/env.mjs` | 若存在 `.env` 则加载，不覆盖已有环境变量 | — | — |
| `server/routes.mjs` | 全部 HTTP 面：项目 CRUD、SSE 生成（`run` 单轮 + `race` 竞速）、版本（含手动存版与采用 lane）、KV、预览、导出、发布、showcase | `router` `publicRouter` `WORK_DIR` `workDir` `renderApp` | `kernel` `intent` `validate` `db` `publish` |
| `server/kernel.mjs` | **唯一和 pi 对话的地方**：系统提示词（build/edit 两套）、工具白名单、一轮生成的生命周期 | `runTurn` `AGENT_TOOLS` `exposedAgentTools` `resolveProvider` `resolveThinkingLevel` `readWorkspace` `seedWorkspace` `isAppFile` `SYSTEM_PROMPT` `SYSTEM_PROMPT_EDIT` | `db`（只读路径）、`validate`、pi |
| `server/intent.mjs` | 意图门卫：无工具的小模型分类，决定"该不该动手" | `classifyIntent` `guardReply` `answerQuestion` `turnMode` `hardRule` | pi-ai（一次性调用） |
| `server/validate.mjs` | QA 规则：能不能在浏览器跑起来的最低门槛 | `validateApp` | — |
| `server/db.mjs` | 唯一数据入口：SQLite 四张表 | 项目/版本/消息/KV 的 async 函数、`DB_PATH` | `node:sqlite` |
| `server/seed.mjs` | 首次启动写入 showcase 成品与需求模板 | `seedIfNeeded` `SHOWCASE` `TEMPLATES` | `db` |
| `server/publish.mjs` | 公开页的**平台层**：右下角署名条（`renderCreditBar`，shadow DOM）+ 失败态外壳（未找到 / 无发布版本）。服务端唯一一处品牌文案 | `renderPublicApp` / `renderPublicPage` / `BRAND` | — |
| `web/App.tsx` | hash 路由 + 工作台骨架 + 发布/还原 + 手动存版与采用 lane 后不跳预览 | `App` | 全部组件 |
| `web/hooks.ts` | `useProject`：SSE 事件的归约器，前端唯一状态源（竞速事件按 lane 分流到 `live.race`） | `useProject` `Activity` `LiveTurn` | `api` |
| `web/api.ts` | `/api` 调用封装 + SSE 读取（`run` 与 `race` 共用同一个流读取器，只差路径） | `api` | — |
| `web/locate.ts` | **选中元素 → 源码行**的纯函数：解析 `cssPath`、扫 `index.html` 开标签、打分裁决；不调模型、不读 DOM | `locateElement` `describeLocation` `Location` `Picked` | — |
| `web/theme.ts` | 皮肤/外观运行时：`<html>` 属性是唯一事实源，localStorage 只负责"刷新后还记得" | `useTheme` `setSkin` `setTheme` `setLook`（皮肤+明暗一起换、只通知一次）`getSkin` `getTheme` | react |
| `web/components/*` | `ChatPanel` 对话与活动卡（含竞速开关与定位 chip）、`PreviewPane` 预览与选元素（`compact` 模式给竞速复用）、`RacePanel` 竞速 A\|B 并排对比、`CodeView` **在线编辑器**（含跳行高亮）、`AssetsView` 素材、`VersionList` 版本、`ProjectList` 首页、`PublishDialog` 发布（含「下载 HTML」）、`ThemeSwitch` 「主题」下拉（一个按钮，四组合 menuitemradio 任选；`compact` 给顶栏） | — | — |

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
  │  ↑ question / guarded 这两支连同 classifyIntent 都在 routes.mjs 的 runGate() 里，/run 与 /race 共用                  │
  │    用户在门卫期间点「停止」→ persistStopped() → 只落一条「已停止」气泡，不落版本、不跑 agent                        │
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

### 竞速轮次（`/race`）

竞速是第二条流式路径：同一句 prompt 并行跑两条 lane，各自产出候选版本，用户看过并排预览后再选一个。它不是"调两次 `/run`"，而是自己的一条路由——原因见下面不变量和 §11 的否决表。

```
浏览器                       routes.mjs (/race)                    lane A (cwd: <id>-race-a)      lane B (cwd: <id>-race-b)
  │ POST /projects/:id/race   │ racing.add · status=running · 用户消息落一次 │                               │
  │──────────────────────────▶│ seed 两个 lane 目录 ← 当前版本的文件      │                               │
  │◀─ SSE: start ─────────────│                                        │                               │
  │                           │── classifyIntent（只判一次，不按 lane 包）│                               │
  │◀─ SSE: intent ────────────│◀─ unclear/off_scope ─▶ guarded + done   │（不跑 agent）                  │
  │                           │◀─ question ─▶ answered + done           │（不跑 agent）                  │
  │                           │── runTurn ────────────────────────────▶ │                               │
  │                           │── runTurn ──────────────────────────────┼──────────────────────────────▶│
  │◀─ SSE: race_lane {A, ev} ─│◀────────────────── pi 事件翻译 ──────────│                               │
  │◀─ SSE: race_lane {B, ev} ─│◀────────────────── pi 事件翻译 ──────────┼───────────────────────────────│
  │                           │◀─ { files, … } 或 { error } ────────────│（各自 catch，Promise.all 不 reject）
  │                           │ addLaneVersion ×N（current_version 不动）│                               │
  │◀─ SSE: race_done {lanes} ─│ 写一条 kind:'race' 的 assistant 消息     │                               │
  │◀─ SSE: done ──────────────│ status=idle · racing.delete             │                               │
  │                           │                                        │                               │
  │ POST /race/:n/pick ──────▶│ pickLaneVersion(n) → seed 主工作区 → 写 kind:'race_pick' ─────────────────────│
```

竞速自己的三个不变量（和上面三个并存，不替代）：

1. **lane 版本不动 `current_version`**。两条 lane 落版本走 `db.addLaneVersion`：分配 `n`、写入 `lane` 列，但**不**推进 `current_version`、不碰 `status`。只有 `pick` 路由调 `db.pickLaneVersion` 才把它设为当前。否则比到一半项目就已经"变成 B 了"，没选的那条反而成了历史。
2. **`racing` 与 `running` 互检**。竞速是第二把锁而不是复用 `running`：两条 lane 共用一次请求、一个 SSE 流，`finally` 只该清自己这把。但两把锁必须互相看见——`/run` 和手动存版在竞速期间返回 409（`'project is already running'` / `'project is running'`），`/race` 在普通生成期间也返回 409。竞速期间两个 lane 目录正在被改写、`current_version` 随时可能被 `pick` 推进，此刻再接一轮普通生成 = 第二个 agent 以"竞速前"的基线写主工作区，和用户即将采用的方案打架。
3. **单 lane 失败隔离**。每条 lane 自己 `catch`，错误转成 `{ error, files: {} }` 返回，`Promise.all` 永不 reject；一条挂了另一条照常落版本、`race_done` 照常发。全局 `catch` 只兜门卫分类和落库自身的异常。和 `run` 一样，门卫的三条路线都以 `return` 结束，必须和 agent 路径共用同一个 `finally`，否则项目永远卡在 `racing`。

还有两条边界：**用户消息只落一次**（两条 lane 回放的是同一句话，落两次历史里用户像连说了两遍）；**两条 lane 的起点必须完全一致**（都从当前版本的文件 seed 到各自的目录，主工作区不动——pick 时才换成选中的那份）。

## 3. 存储模型

SQLite（`node:sqlite`，WAL 模式，外键开启）。路径 `ATOMS_DB_PATH`，默认 `data/atoms.db`。工作目录 `ATOMS_WORK_DIR`，默认与数据库同级的 `work/<id>/`——两者默认一起搬，`ATOMS_DATA_DIR` 改一处即可整体迁移。

| 表 | 字段 | 说明 |
|---|---|---|
| `projects` | `id` (uuid) · `slug` (unique) · `name` · `prompt` · `status` (`idle`/`running`/`racing`) · `current_version` · `created_at` · `updated_at` | `slug = slugify(name) + '-' + id 前 6 位`，用于公开页 |
| `versions` | `n` · `summary` · `files` (JSON) · `validation` (JSON) · `model` · `duration_ms` · `created_at` · `lane` (nullable) | `UNIQUE(project_id, n)`；`files` 是**完整快照**，不是增量；`lane` 为 `'A'`/`'B'` 表示这一版是竞速候选，`NULL` = 普通轮次 / 手动保存 / showcase |
| `messages` | `role` (`user`/`assistant`/`event`) · `kind` (`text`/`plan`/`activity`/`version`/`race`/`race_pick`/`race_lane`/`error`…) · `content` (JSON) | `kind` 对 SSE 事件类型，落盘规则见 §8 |
| `kv` | `(project_id, k)` 主键 · `v` · `updated_at` | 生成应用通过 `localStorage` 垫片写入的业务数据 |

派生关系：`projects.current_version` 与 `status` 是**缓存**，真值在 `versions` 和 `run` 路由的 `running` 集合里。进程崩溃会留下 `status='running'` 的僵尸，所以启动时 `resetStaleRunning()` 一律复位为 `idle`（`probe-restart.mjs` 守着这条规则，§11.16）。**DB 里只会出现 `idle` / `running` 两个值**：竞速路由写进 DB 的也是 `running`（`'racing'` 是进程内另一把锁的名字，不是 DB 值；前端 `Project.status` 联合里的 `'racing'` 是类型上的允许值，没有产品代码会往库里写它——归零语句仍把它列进来，见 §11.16）。服务端从不写 `error`——出错的轮次照样回到 `idle`，错误只在消息里。前端的 `Project.status` 联合类型必须和这里一致，否则 `load()` 里和 `'racing'` 的比较会被 `tsc` 拦下（报 TS2367：类型上不存在这个值）——而 `vite build` 是只转译不查类型的，**这类错误只有 `npm run check` 抓得到**。

**为什么 `lane` 放在 `versions` 表而不是单独的 race 表**：一条竞速 lane 的产物就是一个版本——完整的文件快照、摘要、校验结果、模型、耗时，字段和普通版本一模一样，只多一个"它是候选 A 还是 B"的标记。单独建一张 `races` 表就得把 `files` 再存一份或者用外键绕回来，预览、还原、版本列表全要多一个分支判断"这是不是竞速版本"。放在 `versions.lane` 上，这些路径**一行都不用改**：`listVersions` 多带一列，前端只在有值时画个徽标；`pick` 本质上就是一次带副作用的"还原到第 n 版"（同样把文件 seed 回主工作区）。未选中的那条 lane 也是一个真实版本，像任何历史版本一样可以还原——它不是"失败品"，只是没被选。列通过 `addColumnIfMissing('versions', 'lane', 'TEXT')` 加上，老库无感升级；可空是因为普通版本、手动保存、showcase 都没有 lane，用 `NULL` 而不是空串，前端 `row.lane ?? null` 一处归一。

**为什么是完整快照而不是 git**：一个版本平均 3 个文件、几十 KB；快照让"预览 v2"、"还原到 v2"是一次 `SELECT`，不需要工作树、不需要处理未提交改动。否决 git 的原因不是能力不够，是它引入了一个**第二事实源**（仓库状态 vs 数据库状态），两者会对不上。

**为什么消息事件也落盘**：刷新页面后对话里要能看到"当时产品经理梳理了什么、质检发现了什么"。不落盘的分三类：太碎、可重建的（`text_delta`、`thinking_delta`、`tool_start`、`done`）；不落事件行、但**内容另有副本**的（`version` → 版本表；`guarded` / `answered` / `no_version` → 同时写入的 `assistant/text`）；以及真正直播专属、刷新即丢的 `error`（§12 #11）。完整边界见 §8 的 SSE 表。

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

**系统提示词**（`SYSTEM_PROMPT`）分四段：做什么（单页原生 HTML/CSS/JS，禁 CDN）、怎么工作（五个必做步骤）、设计师模式（`[选中元素 …]` 前缀时的口吻与边界）、生成应用的规则（视觉系统、`localStorage` 持久化、每个 SVG 约 80 行以内）；末尾另有 Boundaries（第二道防线，与门卫同一口径）和"应用做不到什么"（没有模型 API，含对话的应用必须在总结里说明，见 §12 #22）两段。它是**反引号模板字符串**，正文里不能出现反引号——曾因一个反引号让整个文件 `SyntaxError`。改完必须 `node --check server/kernel.mjs`。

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
- **唯一不落 `unclear` 的失败是"用户点了停止"**。`stopReason === 'aborted'` 有两个来源——请求的 signal（用户取消）和上面那个 8 秒超时——它们共用同一个 `AbortController`，单看 stopReason 分不出来。所以判别依据是 `reqSignal.aborted`：为真才把 `aborted` 往上抛（最终落一条「已停止」气泡）；为假说明是我们自己的超时，照旧 fail-closed 成 `unclear`。pi-ai 的 `completeSimple` 在中止时**不抛错**而是 resolve 出 `{ stopReason: 'aborted', content: [] }`，所以 `textOf()` 要显式把它翻译成 `aborted` 错误——否则一次取消会被当成"模型返回了空"而落进 `unclear`（旧缺陷，见 §12 #21）。
- 回答追问（`question`）用的是同一个 signal，超时是分类的 6 倍（48 秒）；自己的超时抛普通错误，用户取消抛 `aborted`。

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

`mode: 'thumb'` 用于首页缩略图：去掉交互层，只渲染。`mode: 'export'` 用于「下载 HTML」：和 `thumb` 一样不带 bootstrap（离线文件没有父窗口可以 postMessage，也没有服务端 KV），区别只在响应头——`Content-Disposition: attachment; filename="<slug>-v<n>.html"`，让浏览器走下载而不是导航。

**为什么不做服务端渲染截图当缩略图**：无头浏览器是另一个进程、几十 MB 依赖、冷启动数秒；真实 iframe 按 1280×800 渲染再缩放，零依赖且永远和预览一致。代价是首页同时挂多个 iframe，目前 6 张卡可接受。

## 8. REST API 与 SSE 事件表

所有接口挂在 `/api` 下，请求体与响应都是 JSON；流式接口只有两个——`run`（单轮生成）和 `race`（竞速，同一句 prompt 并行两条 lane），两者共用同一套 SSE 解析，只是端点和事件包装不同。公开页 `/view/:slug` 不带 `/api` 前缀。请求体上限在 `index.mjs` 全局设为 **8MB**（`express.json({ limit: '8mb' })`）——手动存版一次提交整份文件集，默认的 256KB 在一个稍大的 `app.js` 上就会撞到。

| 方法与路径 | 作用 | 失败码 |
|---|---|---|
| `GET /health` | 存活 + 模型供应方 + 工具声明 | — |
| `GET /templates` | 需求模板 | — |
| `GET /showcase` · `GET /showcase/:id/thumb` | 成品示例与其缩略图 | 404 |
| `POST /showcase/:id` | 把成品复制成一个新项目 | 404 |
| `GET /projects` · `POST /projects` | 列表 / 新建（`name` ≤80 否则 400；`prompt` 超过 4000 字**静默截断，不报错**） | 400 |
| `GET /projects/:id` · `PATCH`（改名）· `DELETE` | 读（含 `messages`）/ 改名 / 删除（连带删主工作区和两个竞速 lane 目录） | 404；`DELETE` 在运行中 409（竞速中文案为 `'project is racing'`） |
| `GET /projects/:id/versions` · `GET …/versions/:n` | 版本列表（含 `lane`）/ 单个版本快照 | 404 |
| `POST /projects/:id/versions/:n/restore` | 把 vN 的文件写回工作区，`current_version` 指向 N | 404；运行中 409 |
| `POST /projects/:id/versions` `{files, summary?}` | **手动存版**：`validateApp` 通过 → 写回工作区 → 新建版本（`model:'manual'`，`summary` 缺省"手动编辑代码"，≤200 字） | 404 / 409（运行中）/ 400（`files` 不是对象或含外来文件名）/ 422（校验有错误） |
| `POST /projects/:id/run` | **SSE**：跑一轮（门卫 → agent → 校验 → 版本）；首轮 build，之后 edit | 404 / 409（运行中**或竞速中**）/ 400（空 prompt） |
| `POST /projects/:id/race` | **SSE**：竞速——门卫判一次 → 两条 lane 并行 `runTurn` → 各自 `addLaneVersion`（`current_version` 不动）→ `race_done` | 404 / 409（运行中**或竞速中**）/ 400（空 prompt） |
| `POST /projects/:id/race/:n/pick` | **采用**某条 lane：`current_version` 指向 N、文件 seed 回主工作区、写一条 `race_pick` 消息；响应 `{project, version}` 对齐 `restore` | 404（项目或版本不存在）/ 409（运行中或竞速中；或 N 不是竞速 lane：`'version is not a race lane'`） |
| `GET` · `PUT` · `DELETE /projects/:id/kv[/:key]` | 生成应用的业务数据（值必须是字符串） | 404 / 400 / 413（超限） |
| `GET /projects/:id/preview?n=` | 渲染后的 HTML 文档（预览、缩略图、导出、公开页共用 `renderApp`） | 404 |
| `GET /projects/:id/files?n=` | 版本的原始文件与校验结果；`n=0` 返回空 | 404 |
| `GET /projects/:id/export?n=` | **下载 HTML**：`renderApp(…, {mode:'export'})` + `Content-Disposition: attachment`，文件名 `<slug>-v<n>.html`；`n` 缺省为当前版本 | 404（项目不存在 / `{error:'no version to export'}` 无版本） |
| `POST /projects/:id/publish` `{n}` | 重跑校验，通过则返回公开链接 `/view/<slug>?n=<n>` | 404 / 422（校验有错误） |
| `GET /view/:slug?n=` | 公开页（不在 `/api` 下，无需登录） | 404 |

**`restore` 不建新版本**。它只移动指针并把文件写回工作区；下一轮对话才会产生新版本。如果恢复本身也建版本，版本列表里会出现一份与旧版逐字节相同的多余快照。旧版本行从不删除，所以历史不会丢。

**`pick` 同理不建新版本**。采用 lane 版 N 只做两件事：`current_version` 指向 N、把 N 的文件 seed 回主工作区——和 `restore` 是同一个动作，差的只是多写一条 `kind:'race_pick'` 消息（让回放能显示"这一版来自竞速"）。如果 `pick` 也建版本，版本列表里会同时有 `[2, B]` 和 `[3, B 的副本]`，用户分不清哪个是竞速产物、哪个是采用动作。

### SSE 事件

| 事件 | 载荷 | 落盘 | 说明 |
|---|---|---|---|
| `start` | `projectId` | 否 | 流已建立 |
| `intent` | `intent` `reason` `source` `mode` | 是 | 门卫判定。落盘不是为了渲染，是为了刷新后能恢复 `mode`（设计师归属） |
| `guarded` | `intent` `text` | 否（另存一条 `assistant/text`） | 被拦下，不跑 agent。文本本身由那条 assistant 消息承载，刷新后照常显示 |
| `answered` | `text` | 否（同上） | 问答路线的回答 |
| `tool_start` | `tool` `args` | 否 | 文件内容已被 `sanitizeArgs` 抹掉，只留路径与字节数 |
| `tool_end` | `tool` `isError` | 是 | |
| `text_delta` / `thinking_delta` | `text` | 否 | 太碎，只发不存；最终文本以 `version.summary` / `text` 落盘 |
| `plan` | `stage` `title` `items` | 是 | `brief` / `architecture` 两段 |
| `validate` | `{ok, errors, warnings, stats}` | 是 | agent 调 `validate_app` 或轮次末兜底校验 |
| `retry` | `attempt` `maxAttempts` `error` | 是 | pi 自动重试 |
| `version` | `version` `summary` `validation` `durationMs` `model` | 否（另存一条 `assistant/version`，并写 `versions` 表） | 本轮产出 |
| `no_version` | `error` `text` | 否（另存一条 `assistant/text`，`guarded: true`、不带 `intent`） | 跑完但没有文件。`text` 是给用户看的完整说明（`noVersionReply` 生成），落库的就是这一句，刷新后照常显示。`error` 是兼容字段：原因短句，供脚本/调试读取 |
| `error` | `message` | 否 | 只在直播里出现：没有 assistant 副本，刷新后查不到（§12 #11） |
| `done` | `durationMs` | 否 | 流结束信号。**它不解锁输入框**——归约器只把 `live.done` 置真；输入框是在 fetch 的流真正关闭后、`send` 的 `finally` 把项目状态置回 `idle` 时才解锁的。被中止的轮次（§11.12）**不发** `done`，也不补发 `error`：前端已经断开，发了也没人收 |
| `race_lane` | `lane` `ev`（一条完整的 `RunEvent`，不含 `race_lane`/`race_done`） | 是（`kind:'race_lane'`，**整条包装落盘**）；内层 `text_delta`/`thinking_delta`/`tool_start`/`done` 例外不落 | 仅 `/race`。两条 lane 共用一个流，每个事件包一层 `{type:'race_lane', lane, ev}` 再发，前端按 `lane` 分流到各自的列。落盘用同一个包装：回放时 `toActivity` 不认它 → 整组跳过，不会把两条 lane 的工具卡混成一条时间线 |
| `race_done` | `lanes: [{lane, version, summary, durationMs, error}]` | 否（另存一条 `assistant/race`） | 仅 `/race`。两条 lane 都已收尾、版本都已落库。`version: null` 表示这条 lane 没产出文件，此时 `error` 一定非空（`NO_FILES_REASON` 或真实异常）——`pick` 接口靠 `picked.error` 判定不可采用并返回 409，所以这个字段是结构性的，不能为了"好看"清空。文案是中文：这一列直接展示给用户 |

`/race` 里的 `start`/`intent`/`guarded`/`answered`/`error`/`done` 和 `/run` 完全一样，**不包 lane**——门卫判定的是"这一句 prompt 该不该做"，两条 lane 共享，前端也只在顶层处理一次。

**落盘规则的真实边界**（以 `routes.mjs` 为准）：只有走 `emit()` 的事件会写 `messages(role:'event')`；`guarded`/`answered`/`version`/`no_version`/`error`/`done` 走的是裸 `send()`，不写事件行。其中 `guarded`/`answered`/`version`/`no_version` 的**内容**由同时写入的 assistant 消息承载，所以刷新后不丢；`no_version` 是 `c788211` 补上的——此前它和 `error` 一样没有副本，结果是"空产出"静默失败（见 §11.10）。只剩 `error` 仍是直播专属——代价是"上一轮为什么报错"刷新后查不到，换来的是不把瞬时错误当历史污染对话流。

**落盘边界里两个容易想错的地方**（都被 `e2e:stop` 实测撞到过）：

- `tool_start` 只发不存，`tool_end` 存。所以回放里只有**已经结束**的工具卡；一个被中止的工具没有 `tool_end`，刷新后不会出现——被停止的那一轮回放里只有那条「已停止」气泡，这正是想要的效果，但它是落盘规则的副产品，不是专门写的逻辑。
- 被中止的轮次（§11.12）走的是和 `no_version` 同一条路：没有 `emit()` 出去的事件，只有一条另存的 `assistant/text`（`ABORTED_REPLY`，`guarded: true, stopped: true`）。

竞速把这条边界再推了一步。`/race` 有两套发送器：顶层 `send()` 和按 lane 的 `emitFor(lane)`，后者发出去之前先包成 `race_lane`。落盘过滤和 `/run` 的 `emit` 一致（`text_delta`/`thinking_delta`/`tool_start`/`done` 不落），只是多套了一层包装。竞速的**结果**不走事件落盘，而是写一条 `role:'assistant', kind:'race', content:{lanes, prompt}`——前端回放据此画对比卡，不用把两条 lane 的事件再拼一遍。`pick` 同理写一条 `kind:'race_pick', content:{version, lane}`。这两条 assistant 消息都不对应任何 SSE 事件，纯粹是为了回放。

竞速 lane 的事件虽然是 fire-and-forget，但**顺序不会乱**：`db.addMessage` 的函数体是同步的（`node:sqlite` 的 `DatabaseSync`），调用即 INSERT、即分配自增 `id`，`async` 只是外壳；`listMessages` 按 `id` 排序。lane 事件全部在 `Promise.all` 结算之前就已写入，`kind:'race'` 结果消息在结算之后才 `await` 写入，所以结果卡一定排在所有 lane 事件之后。

`emit` 被 pi 的事件监听器**同步**调用，不能 `await`。所以落库失败只能 `.catch` 记日志——否则 unhandled rejection 会炸掉整个进程。

## 9. 前端结构

Vite + React 19 + TypeScript 的单页应用，hash 路由：`#/` 项目列表，`#/p/<id>` 工作台。

```
App
├─ 顶栏：品牌 · 状态灯 ·「主题」下拉（紧凑） · 发布按钮
├─ ProjectList（#/） 首页：品牌 hero +「主题」下拉 · 新建表单 · showcase · 项目列表
└─ Workbench（key = 项目 id，#/p/<id>）
   ├─ ChatPanel        对话：消息气泡、活动卡、思考流、输入框（含「竞速」开关、选中元素的定位 chip）
   ├─ Stage（右栏）    预览 / 代码 / 素材 三个视图；项目竞速过之后多一个「竞速 A|B」tab
   │  ├─ PreviewPane   iframe + 桌面/手机切换 + 选取模式；compact 模式（只传 versionN + 标题）给 RacePanel 复用
   │  ├─ RacePanel     两条 lane 并排（各一个 compact PreviewPane）+ 耗时 + 「采用」
   │  ├─ CodeView      在线编辑器：文件 tab + 可编辑文本区 + 校验错误 + 存为新版本；focusLine 跳行高亮
   │  └─ AssetsView    assets/*.svg 列表 + 灯箱
   ├─ VersionList      版本列表（竞速版本带 lane 徽标）+ 恢复
   └─ PublishDialog    发布 + 「下载 HTML ⤓」
```

前端源码（`web/`）：`App.tsx` `main.tsx` `hooks.ts` `api.ts` `locate.ts` `types.ts` `theme.ts` `brand.ts` `index.html` `styles.css` `vite.config.ts`；`components/` 下 `ActivityCard` `AssetsView` `ChatPanel` `CodeView` `Markdown` `PreviewPane` `ProjectList` `PublishDialog` `RacePanel` `ThemeSwitch` `VersionList`；`css/` 下 `code-editor.css` `race.css`。

验证脚本（`scripts/`）分三类，`package.json` 里各对应一个 `npm run`：**REST 探针**（`probe-*.mjs`，不起浏览器，直接打 API）、**真浏览器 e2e**（`e2e-*.mjs`，起 headless Chrome 走 CDP）、**纯函数测试**（`test-locate.mjs`，只跑 `locate.ts`，毫秒级）和**检查器自测**（`test-strip-strings.mjs`，钉住 `check-syntax.mjs` 的字符串剥离状态机）。本轮新增 `probe-race.mjs`（竞速 REST）、`e2e-race.mjs`（竞速全流程 REST）、`e2e-race-ui.mjs`（竞速真浏览器）、`probe-export.mjs`（导出）、`e2e-locate.mjs` + `test-locate.mjs`（定位）、`e2e-stop.mjs`（停止 = 服务端取消，§11.12）、`e2e-no-version.mjs`（空产出反馈，§11.10，不调模型）、`probe-restart.mjs`（重启归零：起一个独立数据目录 + 独立端口的子进程实例，不调模型，不碰开发库，§11.16）。真浏览器脚本共用一份 CDP 传输层 `scripts/lib/cdp.mjs`（`launch` / `waitFor` / `inFrame` / `evaluate` …）；这一轮新写的四个脚本走它：`e2e-locate.mjs` / `e2e-race-ui.mjs` / `e2e-stop.mjs` / `e2e-no-version.mjs`（`git grep -l "lib/cdp.mjs" -- scripts` 可核对）；更早的 `e2e-browser.mjs` / `e2e-showcase.mjs` / `e2e-edit-turn.mjs` / `e2e-save-edit.mjs` / `e2e-theme.mjs` / `e2e-credit.mjs` / `e2e-race.mjs` 以及截图用的 `shoot-docs.mjs` 仍各自内联一份"起 Chrome + 连 WebSocket"的代码——没迁的原因不是技术，是每迁一个都要整套重跑一遍才算数，而它们本来就稳定（见 §12）。

**样式**：`web/styles.css` 是唯一的全局样式表，开头四个令牌块（方案一明 / 方案一暗 / 方案二明 / 方案二暗），之后所有规则只引用令牌；`web/css/code-editor.css` 只放编辑器自己的布局；`web/css/race.css` 只放竞速面板的两列布局。令牌与皮肤机制见 §11.3；闸门的字面颜色扫描按目录收集 `web/css/*.css`（§11.15），TS 源里没有任何颜色字面值（`git grep -nE "#[0-9a-fA-F]{3,8}\b|rgba?\(" -- "web/*.ts" "web/*.tsx" "web/components/*.tsx"` 为空）。

**状态只有一个来源**：`useProject(id)` 是唯一的状态容器，持有 `project`、`messages`、`files`、`validation`、`viewingVersion`、`live`。它暴露的 `send` / `stop` / `reload` / `viewVersion` 是组件改状态的**仅有途径**。组件之间不互相传状态——`Workbench` 之下没有任何兄弟组件间的回传链。竞速轮次不另开状态容器：`live.race` 是 `LiveTurn` 上的一个可选字段（`{lanes: {A, B}, result}`），`send(prompt, {race: true})` 时就把它初始化好，两列「运行中」立刻出现，而不是等第一个 `race_lane` 事件才冒出来。

**SSE 事件 → 状态的归约**全部在 `hooks.ts` 的 `handleEvent` 里，一个 `switch` 写完。`live` 是一个对象（`LiveTurn`：`activities` 活动卡数组、`thinking`、`text`、`done`、可选的 `intent`/`mode`/`guarded`/`race`），每个事件返回一个新对象：

| 事件 | 归约 |
|---|---|
| `intent` | 记下 `intent` 与 `mode`（设计师归属）。**不清空 `live`**——`send` 在发请求前就已经初始化好了，也没有 `start` 这个 `case`（服务端会发 `start`，归约器走 `default: return cur`） |
| `guarded` | `text` = 门卫回复，`guarded: true`，带上 `intent` |
| `no_version` | `text` = 服务端给的完整说明，`guarded: true`，**`intent` 清成 `undefined`**——本轮前面已经收到过 `intent: 'edit'`，不清的话标签会写成「没动手 · 开始修改」（e2e 抓到的真 bug） |
| `answered` | 追加到 `text`，`intent: 'question'` |
| `tool_start` | 往 `activities` 推一张 `running` 的工具卡（带 `mode`，决定角色归属） |
| `tool_end` | 把**最早的**同名 `running` 卡关掉（`ok` / `error`）。`end` 事件不带 path，并发时按 FIFO 配对 |
| `text_delta` / `thinking_delta` | 追加到 `live.text` / `live.thinking` |
| `plan` / `validate` / `retry` / `error` | 各往 `activities` 推一张对应类型的卡 |
| `version` | 不动 `live`（`return cur`）；副作用是 `current_version` 指向新版、拉新文件、清 `viewingVersion` |
| `race_lane {lane, ev}` | **只动被点名的 `live.race.lanes[lane]`，另一条原样保留**。内层 `text_delta` → 该 lane 的 `text`；`tool_start` → `tool` 名 + `toolCount+1`；`tool_end` / `validate` → `tool: null`；`error` → `error` + `done: true`。内层 `plan` / `thinking_delta` / `retry` 对两列并排的紧凑视图没有增量信息，**不进状态**（`return cur`） |
| `race_done {lanes}` | `live.done = true`，`live.race.result = lanes`；两条 lane 的实时状态原样保留，面板用 `result` 画最终耗时与版本号 |
| `done` | `live.done = true` |

**一轮的生命周期，以及 `live` 什么时候撤**（三个时间点，缺一个就出 bug）：

1. `send` 发请求**之前**初始化 `live`（竞速时直接带上空的 `race`，两列「运行中」立刻出现）。
2. 事件到达时走上面的归约；流关闭后 `send` 的 `finally` 把 `done` 置真。正常结束时 400ms 后 `load()`；**用户点停止时改为轮询到服务端 `idle` 再 `load()`**（`waitUntilIdle`，见 §11.12）。
3. `load()` 成功拉回消息后执行 `setLive((L) => (L?.done ? null : L))`——**只有 `done` 的轮次才撤**。理由：流自然结束 ⇒ 服务端已经把本轮的消息/版本落库 ⇒ 刚拉回来的 `messages` 就是它的回放，实时区再留着就是画第二遍（活动卡和气泡各重复一份，直到切换项目）。这条在 `c788211` 才修，之前每一轮都会重复渲染，只是没人回头看。

为什么只认 `done` 一个条件、不加别的判断：

- **不在 `done` 事件里、也不在 `finally` 里直接撤**——那时 `load()` 还没返回，实时区一撤、回放还没到，中间有约 400ms 的空白闪烁。
- **不用 `if (!abortRef.current)` 之类的"有没有在跑"判断**——`done` 已经覆盖了"上一轮的延迟 `load()` 晚于新一轮 `send` 返回"的竞争：那时新的 `live.done` 是 `false`，不会被误撤。
- **用户点「停止」的轮次同样置 `done`、同样撤**（`7d4c94d`）：停止现在是服务端真取消（§11.12），被中止的轮次不会产出新版本，只会落一条「已停止」气泡；`send` 的 `finally` 里两个分支都置 `done`，所以 `load()` 里那一条规则同时覆盖正常结束和停止。半截的实时区不保留——它和落库的「已停止」气泡并排会画两份，而且没收到 `tool_end` 的工具卡会永远转圈。

**为什么 `race_lane` 要包一层而不是把 lane 做成字段**：两条 lane 共用一个 SSE 连接，事件交错到达。如果 `text_delta` 直接带 `lane` 字段，`handleEvent` 每个普通事件的 `case` 都要多一个"这是哪条 lane"的分叉，而且 `/run` 路径也会被牵连。包成 `{type:'race_lane', lane, ev}` 之后，顶层只有一个 `case` 拆包，按 lane 分流到各自的列；内层的事件类型原封不动，和 `/run` 的 reducer 一行不差。

**为什么用 `reduce` 式归约而不是很多个 `useState`**：一轮里有十几种事件交错到达，若每个事件改各自的 state，"这一轮结束了"这个事实就要在多处各设一次，漏一处输入框就永久锁死。归约成单个对象后，"结束"只是一个 `case`。

**为什么 `<Workbench key={id}>`**：切换项目时若复用组件实例，旧项目的 `load()` 可能在新项目挂载后才返回，把旧文件写进新项目（实测发生过）。用 `key` 强制整体重挂载，旧实例的 effect 随之失效。

**角色归属在服务端**。`ActivityCard` 只按事件类型查表：`plan.brief` → 产品经理，`plan.architecture` → 架构师，`validate` → 质检，文件工具 → 工程师（`mode === 'design'` 时 → 设计师）。前端不猜"这句话像谁说的"。

**回放**只重建文本类消息：`user` → 用户气泡，`assistant/version` → 版本摘要，`assistant/text` → 文本气泡。带 `guarded: true` 的文本气泡是虚线样式，标签由 `ChatPanel` 的 `guardTag(intent)` 给：有 `intent` → 「没动手 · <意图>」（门卫拦下的），没有 `intent` → 「没产出新版本」（空产出的，§11.10）。竞速多了两种：`assistant/race` → 「对比 A|B」卡（每条 lane 一行，出错的那行带 `is-error`，点按钮切到竞速面板），`assistant/race_pick` → 一行「vN 已采用竞速方案 X，后续生成以它为基线」。`toActivity` 遇到 `intent` 这类只用于恢复上下文的事件、以及 `event/race_lane` 返回 `null`，不渲染卡片。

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

#### §11.1 在线编辑器：为什么是纯 `<textarea>`

**背景**：对标 Atoms / v0 / Lovable，"代码只能看不能改"是被问得最多的缺口。早先不做的理由是"用户手改、agent 下一轮覆盖或冲突"。

**决定**：边界不是"禁止手改"，而是**手改存成一个新的版本快照**，agent 下一轮以它为基线：

| 规则 | 落点 | 为什么 |
|---|---|---|
| 手改 → `POST /projects/:id/versions` → 整份文件集存为新版本（`model:'manual'`） | `routes.mjs` 存版路由 | 存整份而非单文件：版本是"应用的完整状态"，单文件补丁会让"这一版是什么"变得要拼装 |
| 存版前必过 `validateApp`，有错 422 拒绝 | 同上 | 与 agent 的 `validate_app`、发布接口是**同一个函数**，不存在"手改能存进去坏页面"的后门 |
| 外来文件名 400 拒绝 | 同上 | 工作区只认 `isAppFile` 认的文件；不让人往 `work/` 塞任意路径 |
| agent 运行中、查看历史版本、`current_version === 0` 时锁定编辑 | `App.tsx` 的 `editable` | agent 会 `write` 文件，谁后写谁赢，不能让两边同时动同一份工作区 |
| 草稿只活在 `CodeView` 组件内；`files` 变了整份丢弃 | `CodeView.tsx` 的 `drafts` | 在刚被替换掉的代码上继续改是错的；切 tab/切视图草稿保留（同一次未完成的编辑） |
| **手动存版不强制跳到预览** | `App.tsx` 的 `manualVersion` ref | 连续改几个文件的人正停在代码页，弹到预览等于把他踢出去；agent 存版则跳（用户在等结果） |

**否决**：Monaco / CodeMirror（体积、独立文档模型、主题适配有损）；只存 diff（要还原就得重算，快照是 O(1)）；按文件存版（见上）。

**被这条决定逼出来的规则**：**"跳不跳预览"由存版路径自己决定**。一开始写成了"`current_version` 一变就跳"，结果手动存版也跳——根因是"版本变了"这个事件不携带"谁变的"。修法不是加判断猜来源，而是让手动存版把自己的版本号放进 `manualVersion`，归约时对上号就不跳。

#### §11.2 build / edit 双模式

**背景**：build 提示词强制五步（brief → architecture → 设计 → 实现 → `validate_app` → `finish_turn`），一轮 ~53s。但项目有版本之后，大多数轮次是"把按钮改成蓝色"——走完整五步既慢又让活动卡里出现一堆和改动无关的计划。

**决定**：流程段抽成 `HOW_TO_WORK = { build, edit }`，`SYSTEM_PROMPT_EDIT` 由 `SYSTEM_PROMPT_BASE` 做**一次文本替换**得到（`HOW_TO_WORK.build` → `HOW_TO_WORK.edit`），其余（角色、工具、安全边界）逐字相同。edit 三步：读+改最小变更 → 必过 `validate_app` → `finish_turn`；只有"新页面/新功能"才允许 `report_plan`。

| 关注点 | 落点 | 为什么 |
|---|---|---|
| 选哪种模式 | `routes.mjs` 的 `run` 路由：`p.current_version === 0 && turnMode(prompt) !== 'design' ? 'build' : 'edit'` | 模式是**路由对项目的判断**，不是提示词自己的事；design 轮（选元素）永远是 edit |
| build 提示词字节不变 | `SYSTEM_PROMPT = SYSTEM_PROMPT_BASE` | 已有行为零回归：加模式前的 e2e 全部继续有效 |
| 顺序与结束 | `SYSTEM_PROMPT` 末尾 `Available tools: … Nothing else.`；越界工具 → `toolViolation` | 与工具白名单 `AGENT_TOOLS` 是两道独立的闸 |

**实测**（`scripts/probe-save-edit.mjs`，REST）：edit 轮 10.0s、0 个计划事件；build 轮 53.0s。**真浏览器**（`scripts/e2e-edit-turn.mjs`，10 项）：说"把按钮背景色改成橙色" → 4.5s 出版本 2，活动卡序列 `eng, eng, eng, qa, qa, eng`，没有 pm / arch 计划卡，`styles.css` 里真的出现 `#f97316`，刷新后回放一致。

**浏览器实测顺带抓到的一个 UX 缺陷**：服务端 edit 轮确实是 0 个计划事件，但页面上仍冒出一张橙色"产品经理 · 收尾"——`finish_turn` 在 `ActivityCard.tsx` 的 `TOOL_ROLE` 里借的是 pm 的身份。改成归工程师（"写完码的人交活"），五个角色的集合不变。REST 探针看事件计数看不到这种"角色错位"，只有看渲染结果才发现。

**否决**：让 agent 自己决定走不走五步（它倾向走完，因为提示词写着"必须"）；两份完整提示词（其余段会漂移）；为 `finish_turn` 加第六个角色（五个角色是产品概念，在文档、角色色、e2e 里都有引用；"收尾"不配一个新身份）。

#### §11.3 皮肤与外观：令牌 + 闸门

**背景**：用户要"方案一 ↔ 方案二两套皮肤切换，每套都有明暗"。四个组合 × 40 余个颜色语义，手抄必然漂移。

**决定**：

| 规则 | 落点 | 为什么 |
|---|---|---|
| `web/styles.css` 顶部四个令牌块是**唯一事实源**（方案一明 / 方案一暗 / 方案二明 / 方案二暗） | 选择器 `:root, [data-skin="one"]` / `[data-theme="dark"], [data-skin="one"][data-theme="dark"]` / `[data-skin="two"]` / `[data-skin="two"][data-theme="dark"]` | 检查器**解析 CSS**取值，不另抄一张表——抄表 = 第二份真相 |
| 令牌块里只允许 `--x: …;` 与 `color-scheme` | `check-contrast.mjs` 结构化识别 | 规则块混进去会让"哪些是令牌"说不清 |
| 派生色用 `color-mix(in srgb, var(--X) 12%, var(--panel))` 算，不手填 | 派生块 `--soft-*` / `--line-soft-*` / `--eng-ring` | 换主色时派生色自动跟 |
| 组件只引用令牌；`#fff` 在深色底上一律换成 `--fg-inverse` | 第二道闸：字面颜色扫描 | 实测过：`code-editor.css` 用了四个从未定义的令牌（`--hover --line-strong --panel-2 --radius-pill`），**静默回退**到浏览器默认——没人发现 |
| 白底保留项要写理由 | 注释 `白底保留项：…` 放在规则上一行，覆盖到空行为止 | 生成应用的画布恒为浅色，不随皮肤变暗——这是有意的，得留下为什么 |
| 运行时事实源是 `<html data-skin data-theme>` | `web/theme.ts`，`useSyncExternalStore` | 首屏脚本、多标签页都可能改属性；让 React 跟着属性走，而不是属性跟着 React 走 |
| 切换入口是**一个「主题」下拉**，四组合平铺任选（不是"先选皮肤再选明暗"两步） | `web/components/ThemeSwitch.tsx`：`role=menu` + 4 个 `menuitemradio`；`theme.ts` 加 `setLook(skin, theme)` | 用户明确要的。四组合本身就是用户心里的四个"主题"，两步选会多一次点击、还可能落在没见过的中间态。`setLook` 两个属性都写完再通知监听器**一次**——连调两次 `apply` 会先广播"新皮肤 + 旧明暗"的半成品，订阅方闪一帧两套令牌混搭。**没有**第三个存储键（如 `atoms:look`）：老用户手里只有两个旧键，多一个键就得定义谁优先 |
| 色样的颜色不抄令牌值：色样元素自带 `data-skin`/`data-theme` | `.theme-swatch[data-skin][data-theme]`，样式只用 `var(--bg/--ink/--accent)` | 色样要预览的是"那个组合"，页面此刻可能是另一个——不能引用页面的当前值。因为 `[data-skin]`/`[data-theme]` 选择器只出现在顶部四个令牌块里，色样元素直接命中对应块，令牌自动解析成那个组合的值。加第五套皮肤时色样零改动；也不进字面颜色扫描的白名单 |
| 顶栏紧凑版按钮不写死高度、不带实边框、字号继承 | `.theme-switch.compact .theme-btn` | 要和旁边「发布」(`.btn-primary`：14px 继承、8px 内边距、无边框) 等高。实测写死 34 / 带 1px 实边框 / 覆盖成 13px 三者任一都会差 1~4px，顶栏里一眼看出不齐；改成同盒子后 37px = 37px |
| 首屏脚本内联在 `<head>`，样式表之前 | `web/index.html` | 否则深色用户先看到一帧白底 |
| 每个组合 `color-scheme` 各自声明 | 令牌块 | 滚动条、表单控件、`::selection` 跟系统语义走 |
| 生成出来的应用**永远浅色** `#f6f7fb` | `routes.mjs` 的 `renderApp` | 产物不是平台的一部分；皮肤只管平台 |

**验收就是闸门，闸门本身也被测**：`npm run check:contrast` = 224 组对比度（正文 ≥4.5、状态色 ≥4.5/≥3、选中态字/底成对、角色色在自己的 12% 底上 ≥4.5）+ 字面颜色扫描（扫 `web/styles.css` 和 `web/css/*.css` 下的全部规则文件——只扫前者的话，拆到 `race.css` 里的 `color:#888` 会让闸门全绿）；`scripts/check-contrast.mutations.mjs` 往 CSS 里注入 7 种缺陷（规则里塞 `#000`、多行规则里塞 `#abc`、把 `--accent` 改成和底同色、豁免规则里加字面值……），要求每种都被**恰好抓到一次**、豁免项不被误伤。变异测试在红色基线上毫无意义（每种注入都"失败"），所以它第一步就要求干净基线通过。

**否决**：CSS-in-JS / Tailwind（令牌要在 JS 里再抄一份，且首屏脚本读不到）；把令牌表写进检查器（漂移）；静态截图当验收（glm 收不了图，且截图不能回答"对比度够不够"）。

**没证明的一点**：首屏脚本"无闪屏"是**结构性论证**（同步内联、早于样式表），没有录帧测量。

#### §11.4 公开页署名条：为什么是 shadow DOM + 宿主内联 `!important`

**背景**：`/view/<slug>` 是访客看到的页面——它是生成的应用本身，此前没有任何"这是 TruenoWork 做的"的痕迹，404 页还叫旧名 Atoms Demo。署名条属于"对外展示面"。

**决定**（`server/publish.mjs` 的 `renderCreditBar`，由 `routes.mjs` 的 `/view/:slug` 经 `renderPublicApp` 追加；预览与缩略图**不带**——那是作者自己的工作台）：

| 层 | 做法 | 为什么 |
|---|---|---|
| 宿主元素 | 单个 `<div id="__tw_credit">`，**每一条**样式都是内联 `!important`（`all:initial` / `position:fixed` / `right/bottom:14px` / `z-index:2147483647` …） | 宿主是 `body` 的直接子元素，应用里的 `body>*:not(h1){display:none!important}` 照样命中它。**浏览器实测抓到过**：第一版只写了普通内联样式，宿主 `display:none`、尺寸 0×0——样式表里的 `!important` 赢过内联普通声明；内联 `!important` 是作者样式里最高的一级 |
| 内容 | `attachShadow({mode:'open'})`，`<a>` + 内部 `<style>` 全在 shadow 里 | 挡住 `* { color:transparent }` 这类通配规则；验收里往 shadow 里临时插一个 `<p>`，`display` 仍是 `block` |
| 位置 | 右下角悬浮胶囊，`href="/"`、`target="_blank" rel="noopener"` | 不抢应用视觉中心；不贴底整条（会盖住应用自己的底栏）；新标签打开首页，访客不丢应用 |
| 退化 | `@media print { :host { display:none } }` | 打印访客的应用不该带平台广告 |
| 品牌文案 | `publish.mjs` 顶部 `BRAND` / `TAGLINE` 常量 | 服务端唯一一份；不读 `web/brand.ts`（TS）也不读 `web/dist`——那会让 server 启动依赖前端构建产物 |

**验收**：`npm run probe:publish`（24 项，纯 REST：署名在公开页、不在预览、404 带品牌、`?n=` 钉旧版）+ `npm run e2e:credit`（15 项，真 Chrome + **敌意 CSS**：确认敌意规则确实生效，再确认署名条 247×28 可见、贴右下 14px、字色不透明、390 宽视口内不溢出）。HTML 字符串断言抓不到"宿主被藏"这一类——所以两条都要。

**否决**：往 `body` 里塞带 class 的 `<div>`（应用全局规则一定波及）；用 `<iframe>` 当署名条（多一个文档实例，为一个胶囊不值）；贴底整条横幅（盖应用底栏）；把署名做成可关闭的（访客页面上的平台署名不是作者 UI，不做关闭按钮——要无署名就不发布）。

**没做**：署名条的"关闭 / 换位置"配置；发布记录表（见 §12）。

#### §11.5 竞速：一条路由、一个流、第二把锁

**背景**：同一句需求，模型一次只给一个答案；用户拿不准"想要哪种"时只能反复改 prompt 重跑，每次 10–50s。Atoms Race 的做法是并行出几个方案让用户选。这是 agent 能力的扩展，不是新页面。

**约束**：(1) 不能调两次 `/run`——`/run` 的 `addVersion` 会推进 `current_version`，第二条 lane 跑完时项目就"已经是 B 了"，用户还没来得及看；(2) 两条 lane 必须从**同一份文件**起步，否则比的就不是方案差异而是起点差异；(3) 一条 lane 挂了不能拖死另一条；(4) 成本是双倍 token，这是产品事实不是 bug，要在开关上写明。

**取舍**：

| 决定 | 落点 | 为什么 |
|---|---|---|
| 新路由 `POST /race` + `POST /race/:n/pick`，不是前端并发两次 `/run` | `routes.mjs` | 约束 (1)。而且前端对齐两个独立 SSE 流的开始时间很脆：一条先到 `start`、另一条还在 409，UI 状态无法归约 |
| 版本加 `lane` 列，`addLaneVersion` **不**动 `current_version` / `status` | `db.mjs` | 未选中的那条也是真实版本，可还原；`current_version` 只由 `pick` 推进 |
| `pick` 复用 `restore` 的语义（`setCurrentVersion` + `seedWorkspace` 回主工作区），响应形状也对齐 `{project, version}` | `routes.mjs` | 下一轮 `/run` 以工作区为基线。不 seed 的话就是"采用了 B"却基于 A 的前身继续改 |
| 第二把锁 `racing`（Set），与 `running` 互检 | `routes.mjs` | 两条 lane 共用一个请求、一个 `finally`，它只该清自己这把；但两把锁必须互相看见——`/run`、手动存版、`restore`、`DELETE`、`pick` 在竞速中都 409，`/race` 在普通生成中也 409 |
| lane 目录 `<id>-race-a` / `<id>-race-b`，主工作区在竞速期间**不动** | `raceDir` | 约束 (2)：都从 `seedWorkspace(cwd, cur.files)` 起步；用户在竞速期间刷新页面，看到的仍是竞速前的版本 |
| 门卫只判**一次**，不按 lane 包；`intent` 事件在顶层发 | `routes.mjs` | "该不该做"是 prompt 的属性，不是 lane 的属性。两条 lane 若各自问门卫，`temperature:0` 也可能给出不同答案 |
| lane 内事件包一层 `{type:'race_lane', lane, ev}`，其余事件原样 | `routes.mjs` + `hooks.ts` | 一个流、一个 reducer：顶层只多一个 `case` 拆包，内层和 `/run` 一行不差（见 §9） |
| 每条 lane 自 `catch`，`Promise.all` 永不 reject | `routes.mjs` | 约束 (3)。错误转成 `{error, files:{}}`，另一条照常落版本、`race_done` 照常发 |
| `RacePanel` 复用 `PreviewPane` 的 `compact` 模式 | `RacePanel.tsx` | 不复制 sandbox / srcDoc / KV 那套安全模型——复制一份就是一个新的漂移点 |
| 竞速 tab 只在项目**竞速过之后**才出现 | `App.tsx` `hasRace` | 没用过竞速的用户不该看到一个空面板 |
| 「竞速」是发送键旁的**一次性**开关，发完自动关 | `ChatPanel.tsx` `raceMode` | 竞速是例外而非常态；忘关就是双倍账单 |

**采用后被弹回预览**（上线前真浏览器抓到）：`App.tsx` 有个全局 effect——"`current_version` 变大且用户没在看旧版 → 切回预览"，本意是 agent 出了新版就带用户去看。`pick` 推进 `current_version` 后它照常触发，用户点「采用」就被弹出竞速面板——而此刻用户可能还想看没选的那个，或者反悔改选。修法和手动存版同一条：`pickLane` 在 `reload()` 之前先 `manualVersion.current = n`，全局 effect 见到"这个版本号是已知的"就跳过。规则是：**"出了新版本该去哪"由产生版本的那条路径决定，而不是让全局 effect 猜**。

**否决**：前端并发两次 `/run`（见约束 1）；复用 `running` 锁（竞速的 `finally` 会把普通生成的锁清掉，反之亦然）；单独建 `races` 表（见 §3）；三条以上 lane（成本线性涨，且 A|B 并排在 1400 宽下已是下限）；竞速结果自动选"更好的"（没有可信的裁判，让模型评模型 = 多花一份 token 买一个猜测）；lane 摘要拼进 `buildHistory` 喂给下一轮（见 §12）。

**验收**（全部在 `7d0ba7f`）：`npm run probe:race` 17 通过 / 0 失败 / 2 跳过（两条模型路线需网关）；`npm run e2e:race`（REST）33/33——lane 版本落为 `[1,A]` `[2,B]`，`current_version` 竞速后**仍为 0**，pick 后变 2；`npm run e2e:race-ui`（真 Chrome）47/47——开关、tab 出现、两列并排、采用后留在面板、回放卡。墙钟 **11.6s** 对两条 lane 耗时之和 **21.4s**（A 10.8s / B 10.5s）：并行是真的。

**没做**：超过两条 lane；竞速结果进模型历史（§12 #17）；竞速中途取消单条 lane。

#### §11.6 定位：选中元素 → `index.html` 的行号，纯函数、能说"不知道"

**背景**：用户在预览里点选一个元素发起 design 轮，agent 拿到的是 `describe(el)` 产出的 `cssPath`（`body > div.app > button#go` 这种）。但用户自己看不到这个元素在源码哪一行——想手动改一下得全文搜。

**约束**：(1) 必须**确定性**——同一个元素每次给同一个答案，否则用户不敢信；(2) 找不到时必须**明说**，猜一个行号比没有行号更伤信任；(3) 不动 server 端 `describe` 的协议——pick 消息的格式和 e2e 前缀的稳定性都依赖它；(4) 不引入解析器依赖。

**取舍**：

| 决定 | 落点 | 为什么 |
|---|---|---|
| 纯函数 `locateElement(files, picked)` → `{kind:'found', file, line, endLine, how}` 或 `{kind:'none', reason}` | `web/locate.ts` | 不调模型：模型定位慢（~1s）、不确定、还可能编一个行号出来。纯函数可被 `test-locate.mjs` 毫秒级穷举 |
| 解析 `picked.path`（`cssPath` 字符串），不给 `describe` 加 `line` 字段 | `lastSegment` | 约束 (3)。`cssPath` 是 bootstrap 从真实 DOM 算的，已经含有 tag / `#id` / `.class` / `:nth-of-type`——信息够用。"不动 server 就少一处要同步的协议" |
| 候选池 = 同 id 的标签，没 id 就同 tag 的标签；打分：id +8，class `2×命中数 + 全中再 +1`，tag +1，正文前 24 字 +1 | `scanOpenTags` + 打分 | 用 `cssPath` **最后一段**比对，因为父段可能已经对应不上（模板字符串、组件化生成）。`how` 字段把得分项拼成人话（"id + class"），chip 的 tooltip 直接显示，用户能判断可信度 |
| 平局时且仅平局时用 `:nth-of-type(k)` 裁决，**不加分** | `locate.ts` | 见下文反转 |
| 只有 tag 这一条证据 → `ambiguous`；同 id / 同 tag 在源码里一个都没有 → `script-rendered`；`index.html` 没有可定位的标签 → `no-markup` | `locate.ts` | 三种"不知道"各有各的提示文案。`ambiguous` 的意思是"同 tag 的标签源码里**有**，只是分不清是哪个"——和"脚本生成的"是不同的失败 |
| 开标签扫描用手写栈：跳过注释、`<script>` / `<style>` 体、带引号的 `>`；不配对标 `-2`（不可信） | `scanOpenTags` | 正则匹配标签在属性含 `>` 时会断；DOM 解析器是依赖。手写栈 100 行以内，`VOID` 集合和自闭合都处理 |
| 不用 `findLastIndex`，手写倒序循环 | `locate.ts` | 构建目标 es2022，`findLastIndex` 不在里面——不是风格问题，是会编译不过 |

**`:nth-of-type` 为什么能用——以及它差点被禁掉**：直觉上 `:nth-of-type(k)` 是"依赖 DOM 结构的脆弱选择器"，手写的 CSS 里确实如此——多插一个兄弟元素序号就错了。`locate.ts` 的第一版按这个直觉写了"绝不用 `:nth-of-type`"，结果是同 tag 的裸 `<div>` 永远 `ambiguous`（没有 id、没有 class、没有文本，只剩序号这一条证据）。漏算的事实是：**bootstrap 的 `cssPath` 只在同类兄弟 > 1 时才写 `:nth-of-type(k)`**（`if (same > 1) sel += ':nth-of-type(' + idx + ')'`），所以这里的 `k` 不是"作者对结构的描述"，而是程序从真实 DOM **数出来**的精确序号——和用户手写选择器里的 `nth-of-type` 不是一个东西。第一版把两者混为一谈了。

但只核 `k` 不够：两个不同容器里"各自的第 2 个"会同时命中。所以代码里的裁决是三个条件同时成立——**父段也对得上**（`body` 则要求父索引为根 `-1`；否则父的 tag / id / class 必须匹配）、该候选恰好是父下第 `k` 个同类兄弟、筛完**只剩一个**——才采信。它只在平局时启用、**不加分**：加分的话一条精确的序号会和"有没有 id"抢权重，那不是同一个量级的信息；没有 class / id / 文本证据的裸 `<div>` 仍然不会靠序号定位。这段推理现在写在 `locate.ts` 平局裁决处的注释里。

**UI**：`App.tsx` 用 `useMemo(() => locateElement(files, picked))`，不存状态——定位是 `files` 和 `picked` 的派生值。找到：chip 变成按钮「`index.html:42 ↘`」，点了 `setJumpTo({file, line})` 并切到代码视图；没找到：chip 是灰的，tooltip 写明原因（"脚本生成的元素 · 源码在 app.js" / "匹配到多处 · 未定位" / "没有可定位的 HTML"）。`CodeView` 的 `focusLine` 每次跳转传**新对象**（按引用触发 effect），effect 会强制退出编辑模式——`data-line` 锚点只在只读 `<pre>` 里有；高亮 1.6s 后自动熄灭。

**否决**：给 agent 加 `read` 工具让它自己报行号（agent 可能不报、报错、或改用别的路径）；查 CSS 规则、映射 JS 生成的 DOM（范围蔓延——`script-rendered` 就够了）；改 `describe` 协议加 `line` 字段（见约束 3）；用 `node --check` 之类跑一遍 HTML 找行（校验器回答的是"能不能跑"，不是"第几行是什么"）。

**验收**：`npm run test:locate` 17/17（纯函数：id 命中、class 打分、平局 `ambiguous`、`nth-of-type` 裁决正反例、父段不匹配拒绝、注释内标签跳过、属性含 `>` 不截断、`script-rendered` / `no-markup`）；`npm run e2e:locate` 24/24（真 Chrome，经 CDP 子 target 进沙箱 iframe 点元素 → chip 显示行号 → 点击跳转 → 高亮行可见；`app.js` 动态生成的元素 chip 显示"脚本生成"且**不**显示行号）。

**没做**：`styles.css` / `app.js` 里的定位；JS 生成 DOM → 源码行；模板字符串里带 `>` 的属性。

#### §11.7 浏览器 e2e 的 CDP 传输层：一份 `scripts/lib/cdp.mjs`

**背景**：定位和竞速 UI 都要"真浏览器"验收——定位要进沙箱 iframe 点元素，竞速要看两列并排。此前 `e2e-browser` / `e2e-edit-turn` / `e2e-save-edit` / `e2e-theme` / `e2e-credit` 每个脚本各抄一份"起 headless Chrome → 连 WebSocket → 发 CDP 命令"，五份代码五个坑各自踩一遍。

**约束**：e2e 要能进 `sandbox="allow-scripts"` + `srcDoc` 的预览 iframe——**沙箱设计上就不让父页面碰它**（§10），所以不能用 `frame.contentDocument`，只能走 CDP 的子 target；e2e 失败不能留下垃圾（临时项目、Chrome 进程、user-data-dir）。

**取舍**：

| 决定 | 落点 | 为什么 |
|---|---|---|
| `launch({port, tag, base})` 一次性返回 `{evaluate, waitFor, inFrame, clickText, frameCount, navigate, send, close, …}` | `cdp.mjs` | 脚本只写"点什么、等什么"，不写连接细节 |
| **先装 `onmessage` 再发第一个请求** | `cdp.mjs` | 反过来装的话第一个响应没人接，Promise 永不 resolve，脚本一个字不输出挂死 3 分钟到超时。**踩过**：`e2e-locate` 第一版把 `getFrameTree` 发在了装监听器之前 |
| `onmessage` 回调整体 `try/catch` 并打 `${tag}: cdp handler error` | `cdp.mjs` | 回调里一个异常会让进程直接死，`finally` 被跳过 → 临时项目留在 DB 里。**踩过**：`e2e-locate` 第一版删变量时漏了一处引用，留下一个 `__e2e_locate__` 项目 |
| `Target.setAutoAttach({autoAttach:true, waitForDebuggerOnStart:false, flatten:true})` + 对每个子 `sessionId` 发 `Runtime.enable` | `cdp.mjs` | 预览 iframe 是 opaque origin → OOPIF → 独立 target。主页面 `Runtime.enable` 只看得到初始 `about:blank` 的子上下文 |
| `inFrame(expr)` 在**所有**活上下文里轮询求值，首个非抛错且为真的即命中 | `cdp.mjs` | 脚本不该关心"预览是第几个 frame" |
| 上下文生命周期：`executionContextDestroyed` / `executionContextsCleared` / `detachedFromTarget` 时剔除；兜底用 `/Cannot find context/i` 标 `stale` | `cdp.mjs` | 导航后旧 `executionContextId` 失效，不剔除会一直对着死上下文求值 |
| 用完即 `close()`（杀 Chrome、删 user-data-dir） | `cdp.mjs` | 约束里的"不留垃圾" |

**否决**：Playwright / Puppeteer（两个都是几十 MB 的依赖树，本项目 Chrome 自带 CDP 就够，`WebSocket` 客户端 Node 22 原生有、不用装 `ws`）；每个脚本继续各抄一份（五个脚本五份坑，改一个连接细节要改五处）；用父页面 `iframe.contentWindow` 操作预览（被 `sandbox` 挡住，这正是 §10 的安全边界——e2e 不该绕过它）。

**验收**：`e2e-locate` 24/0、`e2e-race-ui` 47/0 都跑在 `lib/cdp.mjs` 上；两者连的 Chrome 路径、窗口大小、轮询间隔一致。

**没做**：早期五个脚本 + `shoot-docs.mjs` 仍内联（§12 #16）；没有做成 npm 包（两份消费者不够格）。

#### §11.8 导出：一个 GET 路由，不是前端的 Blob

**背景**：用户要"把这个应用下载下来，双击就能开"。产物本来就是单文件（CSS / JS 内联、SVG 转 data URI），差的只是一个响应头。

**约束**：导出的 HTML 必须和预览**同一份渲染逻辑**——否则预览能跑、下载下来跑不通；不能加依赖（ZIP 库）；离线文件没有父窗口、没有 `/api`。

**取舍**：

| 决定 | 落点 | 为什么 |
|---|---|---|
| `GET /projects/:id/export?n=` 走 `renderApp(files, {mode:'export'})` | `routes.mjs` | 文件集 → 单文档的规则（内联 css/js、素材转 data URI、剥外链）全在 `renderApp`，预览 / 公开页 / 下载共用，不会分叉 |
| `mode:'export'` 和 `'thumb'` 一样**不注入 bootstrap** | `routes.mjs` | bootstrap 的 KV 垫片靠 `postMessage` 找父窗口，离线文件没有父窗口。注入了只会多一段永远等不到回复的脚本 |
| `Content-Disposition: attachment; filename="<slug>-v<n>.html"` | `routes.mjs` | 文件名由服务端定，用 `slug` 不用 `name`——`name` 可能是中文、带空格、带引号 |
| 前端就是一个 `<a href=… download>` | `PublishDialog.tsx` | 不走 fetch + Blob：服务端已经定了文件名，前端再拼一份就是两处命名 |
| 入口只在发布弹窗里、且发布状态 `ready` 时出现 | `PublishDialog.tsx` | 导出的是"可发布的那一版"；没过校验的版本不提供下载 |

**否决**：ZIP（要新依赖；且用户要的是"双击能开"，ZIP 还得先解压）——**前半句已被 §11.17 推翻**（不压缩就不需要依赖）；"双击能开"这半个理由仍然成立，所以单文件 HTML 没有被替换，两个入口并列；单独写一个导出渲染器（一定会和预览漂移——这正是 `renderApp` 存在的理由）；前端 fetch + `URL.createObjectURL`（文件名要维护两处）；导出时把 KV 快照一起内联进去（导出的是**产物**不是用户数据：KV 是工作台里那个应用的业务数据，换个地方打开的文件该从空数据开始、用它自己的 `localStorage`；内联一份快照等于替用户决定了"初始数据是什么"）。

**验收**：`npm run probe:export`——404 未知项目、404 无版本（`{error:'no version to export'}`）、`Content-Disposition: attachment; filename="<slug>-v<n>.html"`、`Content-Type: text/html`、外链 `styles.css` / `app.js` 已去掉、CSS 与 JS 已内联、`assets/*.svg` 改写为 data URI 且无残留相对路径、**不带** bootstrap（`var MODE =` 不出现）、不带署名条、`?n=1` 导出旧版内容且文件名跟版本走、导出不改 `current_version`。"`file://` 双击能开"是由"无外链 + 无 bootstrap"推出的，探针没有真的用 `file://` 打开它。

**没做**：用浏览器 `file://` 实际打开导出文件的 e2e。（导出 ZIP 已做，见 §11.17——它推翻了下面"ZIP 要新依赖"的否决：不压缩的 zip 不需要依赖。）

#### §11.9 `buildHistory`：只认三种消息，其余一律不喂

**背景**：竞速之前，`/run` 取历史是内联在路由里的。竞速要两条 lane 拿到**逐字相同**的历史，所以抽成 `buildHistory(projectId)`。多轮回放本身的修复在竞速之前就落了（`kind:'version'` 的摘要进 assistant 轮），这里只是抽函数，不是修 bug。

**取舍**：`buildHistory` 只映射三类——`user` 消息、`assistant/version` 的 `summary`、`assistant/text` 的正文（含被门卫拦下的那条）；其余（`event/*`、`assistant/race`、`assistant/race_pick`、`assistant/race_lane`）一律丢掉，`.filter(m => m && m.content)` 去空。**为什么不做"全量回放"**：`event` 行是直播协议（`tool_start` 带的是抹过的参数、`validate` 是校验 JSON），模型不需要它们——`kind:'version'` 的摘要已经是"那一轮做了什么"的浓缩；回放 `guarded` 文本是必要的，否则模型不知道上一轮为什么没动手。**为什么竞速结果也丢了**：当时 `buildHistory` 还没有 `race` 这个概念，加一个分支是顺手的事——但**什么该进历史、以什么粒度进**是一个独立决定（用户选了 A，B 的存在要不要让模型知道？），不该在抽函数时顺手定。所以留空并记进 §12 #17。

**否决**：把 `buildHistory` 放进 `kernel.mjs`（它是业务库的读法，不是 agent 的知识）；两条 lane 各自调一次（会多一次 DB 读，且没有理由让它们可能不一样）。

**验收**：两条 lane 拿同一份历史这一点，由代码结构保证而不是由断言保证——`/race` 里 `await buildHistory(p.id)` 只调一次，结果对象原样传给两条 `runTurn`；`e2e:race` 钉住的是它看得到的部分：`assistant/race` 消息带 prompt 且恰好 2 条 lane、用户 prompt 只落盘一次（建项目时不写 user 消息）。多轮回放由 `npm run e2e:edit`（真浏览器）覆盖：edit 轮没有产品经理 / 架构师计划卡、有工程师和质检卡、刷新后回放一致——模型知道"这是接着上一版改"，靠的就是 `buildHistory` 把上一版的 `summary` 喂了回去。**没测的**：把历史截掉之后 `e2e:edit` 会不会红（即这条用例对 `buildHistory` 是否真的敏感）没有单独验证过。

#### §11.10 空产出一轮：落库成一条"没产出"的气泡，而不是报错

**背景**：`runTurn` 正常返回时可能一个文件都没写（模型收尾了但没调 `write`）。这时 `result.error` 是空的——它只在抛异常或工具越界时才有值。`c788211` 之前，`/run` 的这条分支只发一个 `no_version {error:'no files were produced'}` 事件，既不落库，前端归约器里也没有对应的 `case`。三件事叠起来的结果是**静默失败**：用户看到转圈结束、什么都没出现——没版本、没报错、刷新后连"我发过这句话"的痕迹都没有。这是一个由"服务端发了事件 + 前端没归约 + 没落库"三个各自合理的选择凑出来的 bug，单看任何一处都不像错的。

**取舍**：三处一起改，但**不新增消息种类、不新增状态字段**。

- 文案单一来源：`intent.mjs` 的 `noVersionReply(error)` 生成完整说明；落库的和实时发出去的是**同一个字符串**，所以刷新前后一字不差。
- 落库形状复用门卫回复：`role:'assistant', kind:'text', content:{text, guarded:true}`，**不带 `intent`**。`ChatPanel` 渲染 `guarded` 气泡的那一行原样复用，带"没动手"的虚线样式。
- SSE 事件 `no_version` 保留 `error` 字段（兼容字段，供脚本读原因），**新增 `text`**。
- 归约器 `case 'no_version'`：`{...cur, text: ev.text, guarded: true, intent: undefined}`。`intent` 必须清——本轮前面已经收到过 `intent: 'edit'`，不清的话标签会渲染成「没动手 · 开始修改」（e2e 抓到的真 bug）。
- 标签文案：`guardTag(intent)` 在 `intent` 为空时给「没产出新版本」，否则「没动手 · <意图>」。
- 原因短句 `NO_FILES_REASON`（`intent.mjs`）只有一处定义：`noVersionReply` 的括号里、`/run` 的 `no_version.error`、竞速 lane 的 `error` 都取它。此前这三处各写各的，其中两处是英文内部话 `'no files were produced'`，而竞速那一处是直接显示给用户的。

文案要说清两件事：**当前应用没被改坏**（不是回滚，是压根没动），以及**下一步做什么**（说清位置和目标，太长就拆开）。不写"模型没有调用工具"这类归因给用户——那是给我们自己看的。

**否决**：

- 红色错误卡——这不是错误，应用是好的；红色会让人以为要回滚。
- 新增一个 `notice` 字段或新的消息 `kind`——渲染路径和回放路径都要多一条分支，而它和门卫回复的呈现完全一样。
- 复用一个现成的 `Intent` 值：`unclear` 是在怪用户没说清（用户说得很清楚，是模型没动手）；`question` 把它标成问答，驴唇不对马嘴。所以选"没有 `intent`"而不是"某个 `intent`"。
- 做一个假的 OpenAI 兼容端点、用 `ATOMS_GATEWAY_URL` 指过去，以便确定性地触发服务端这条分支来测——估过 20–60 分钟，要对上 pi 的流式协议；而这条分支只有 4 行、形状和门卫回复的落库（同文件、同一张表）一样。**没做**，改为在下面写清覆盖边界。

**验收**（三层，边界如实）：

1. **纯函数**：`npm run probe:intent` 里对 `noVersionReply('')` / `noVersionReply('模型没有调用任何工具')` / `noVersionReply()` 有 4 条断言（含「没有产出新版本」「当前应用没有变化」「换个说法」，且不出现 `undefined`、空括号）——24 通过 / 0 失败。
2. **浏览器实时阶段**：`npm run e2e:no-version` 17/17，真 Chrome，**不调模型**。它把页面的 `fetch` 换成垫片，按 `intent` → `no_version` → `done` 回放 SSE。断言：虚线气泡出现、标签恰为「没产出新版本」、正文是服务端文案、没有红色错误卡、输入框恢复、收尾后实时区被撤、**页面上不残留这条气泡**、项目仍是 1 个版本。
3. **服务端落库那 4 行没有自动化覆盖**。垫片不落库，所以"刷新后气泡还在"这一条没有被任何脚本证明过。它的风险低（与门卫回复的落库同形），但没测就是没测。**人工验收步骤**：真实使用中遇到一次空产出（服务端日志或 SSE 里出现 `no_version`）后，刷新工作台，确认虚线的「没产出新版本」气泡还在。

**变异验证**：把 `load()` 里撤除 `live` 的那一行注掉，`e2e:no-version` 恰好红 2 条（「done 的 live 被撤」「气泡没有残留」，`count=1`），其余 15 条不变——说明这两条断言对 §11.11 的修复是敏感的，不是永远为真的装饰。

#### §11.11 `live` 只在回放拉回来之后撤，且只撤已经 `done` 的

**背景**：`live` 是"这一轮正在发生什么"的临时渲染，`messages` 是落库的回放。两者在流结束时**内容重叠**：活动卡、最终气泡两边各有一份。`c788211` 之前 `live` 从来不被撤除（`send` 初始化、归约器累加、`finally` 置 `done`，之后就没有人把它置空），所以每一轮结束后，那一轮的活动卡和气泡会**永久画两遍**——直到切换项目重挂载。这个 bug 比竞速、定位都早，87 项的浏览器套件也没抓到，因为那些断言都是"某元素**存在**"，没有一条数过"它只有一份"。

**取舍**：撤除放在 `load()` 成功路径上，条件只有一个——`setLive((L) => (L?.done ? null : L))`。

- **为什么是 `load()` 里而不是流结束时**：流关闭的那一刻，回放还没拉回来。实时区一撤、`messages` 还没更新，中间约有 400ms 的空白。放在 `load()` 的成功路径上，撤除与"回放到位"是同一次 React 提交，没有空窗。
- **为什么只认 `done`**：`done` 是"流自然结束"的唯一证据——服务端只有落库之后才会发 `done` 并关流，所以 `done` 为真就意味着回放是完整的，`live` 可以安全让位。
- **为什么不再加判断**：曾经考虑过在 `finally` 里加 `if (!abortRef.current) setLive(null)`——`finally` 里刚把 `abortRef.current` 置空，这个条件恒真，等于直接在 `finally` 里撤，又回到 400ms 空白。另一个担心是竞争：上一轮延迟的 `load()` 晚于新一轮的 `send` 返回。这时新的 `live.done` 是 `false`，不会被误撤——`done` 这一个条件已经覆盖了它。

**用户点「停止」的轮次：现在也置 `done`，走同一条规则**（`7d4c94d`）。`c788211` 时这里是"故意不撤"——当时停止只是中断前端 fetch，服务端会跑完并落库，实时区是用户仅有的"我看到了什么"。停止改成服务端真取消之后（§11.12），这个理由不成立了：被中止的轮次不落版本，只落一条「已停止」气泡，`send` 的 `finally` 两个分支都置 `done`，`load()` 撤实时区、回放给出那条气泡。

**否决**：在 `done` 事件里撤（400ms 空白）；在 `finally` 里撤（同上，外加和延迟 `load()` 的顺序不确定）；给 `live` 加一个 `replacedBy` 字段去和 `messages` 做关联（多一份状态，解决的是同一个问题）；**停止后保留半截实时区**（和落库的「已停止」气泡并排画两份；没收到 `tool_end` 的工具卡会永远转圈——被中止时正在跑的那个工具多半来不及发 `tool_end`——`e2e:stop` 每次以 info 行打印 start/end 计数，不固定、不作断言）。

**验收**：`npm run e2e:no-version` 里「收尾后 done 的 live 被撤」「气泡没有残留」两条；停止这一支由 `npm run e2e:stop` 的「实时区撤掉、没有残留转圈」「刷新后没有实时区」两条钉住。变异验证见 §11.10 末尾。**没测的**：真实的"实时 + 回放并存"没有被 `e2e:no-version` 自动化复现过（垫片不落库，回放气泡恒为 0），但 `e2e:stop` 是真落库的，它断言的正是"停止后实时区为空、回放里恰有一条气泡"。

**为什么其它套件没红也没绿**：`e2e-browser` 87/87、`e2e-edit-turn` 10/10、`e2e-race-ui` 47/47 在这次修改前后结果相同。它们里有不少**计数**断言，但数的对象都不是"这一轮的实时区"——`.versions li.version`、`.race-lane`（两列）、控制台错误数；没有一条在轮次结束后断言 `.live-turn` 不存在，所以对"多画一遍"不敏感。要让它们也防这一类，得把"轮次结束后 `.live-turn` 不存在"加成通用收尾断言；**没加**，先记在这里。

#### §11.12 停止 = 服务端真取消（`7d4c94d`）

**背景**：点「停止」原来只是中断前端的 fetch。服务端感知不到，会把这一轮跑完、落库。用户以为"停了就没改"，实际应用已经被改了（旧 §12 #18）。§11.11 旧版还把"保留半截实时区"建立在这个事实上——所以要一起改。

**此前的判断错在哪**：当时写的是"`runTurn` 不接收 signal"，并据此认为"要做真取消，得先让 `prompt()` 支持 `signal`"。核对已安装的 pi 0.73 源码后，事实是：

- `session.prompt(text, options)` 的 `PromptOptions` **没有** `signal`——这条路确实不通，这一半没错；
- 但取消的入口不是 signal，而是 `await session.abort()`（内部 `abortRetry()` → `agent.abort()` → `await agent.waitForIdle()`）；
- **`prompt()` 在 abort 之后是正常 resolve 的**，不抛异常。唯一的凭据是 `message_end` 事件里 `message.stopReason === 'aborted'`；
- `agent.abort()` 在这一轮**还没开始**时（`session` 已创建、`prompt()` 还没调用）是空操作——所以"创建 session 的窗口里客户端断开"要单独用一次 `isCancelled()` 检查堵住。

**取舍**：`runTurn` 增加两个可选入参，形成一份两件套的取消句柄，`/run` 和 `/race` 共用：

| 入参 | 堵住的时间窗口 | 做法 |
|---|---|---|
| `onSession(session)` | 轮次进行中 | `runTurn` 一创建 `session` 就交出来；调用方在 `res.on('close')` 且 `!res.writableEnded` 时对它调 `abort()` |
| `isCancelled()` | `session` 创建期间（`abort()` 此时是空操作） | 紧挨着 `session.prompt()` 之前检查，为真则整个跳过并返回 `aborted: true` |

轮次内是否真的被中止，由 `runTurn` 自己订阅的 `message_end`（`stopReason === 'aborted'`）判定并随结果返回 `aborted`——不靠调用方去猜。

**落盘语义**：

- 被中止的轮次**不落版本**。工作区在每轮开始时由 `seedWorkspace` 按当前版本重新铺一遍，所以写到一半的文件不会在下一轮里"漏"成基线。
- 落**恰好一条** `assistant/text` 气泡，内容是 `intent.mjs` 的 `ABORTED_REPLY`，带 `guarded: true, stopped: true` → 前端 `guardTag` 显示「已停止」。为什么必须落：不落的话刷新之后这一轮凭空消失，用户看到的是"我发了消息、什么都没发生"。
- 竞速：两条 lane 共用一个 `res`，停止时两个 session 一起 `abort` ⇒ 整场竞速作废，落**一条**「已停止」气泡，不落 `assistant/race` 消息，也不移动 `current_version`。
- `/run` 被中止时不再补发尾部的 `error` / `done`。
- 门卫和问答分支不受影响：它们不创建 session，照常结束。
- 客户端直接断开（关标签页）和点停止同一待遇——靠 `res` 的 `close` 事件，用 `writableEnded` 把"正常写完"和"客户端走了"区分开（`res.end()` 会同步置 `writableEnded`，所以正常结束不会误判成取消）。

**取消句柄为什么是 `Set` 而不是单个槽位**：`/race` 一个请求里有两条并发 lane、两个 session。单个槽位会被后创建的覆盖，先创建的那条永远取消不掉。

**`send` 守卫**：两个 SSE writer 都加了 `if (res.writableEnded || res.destroyed) return;`。要说清楚它**不是**稳定性修复——实测过，往客户端已断开的 `res` 上 `write` 不抛异常（返回 `false`），Node 会自己丢弃。守卫买到的是两件小事：流没了之后不再做无谓的 `JSON.stringify`，以及"取消之后不再发事件"这条语义写在明处。守卫看的是 `res` 的状态而不是取消句柄，因为 `stop` 是在门卫之后的 agent 分支里才创建的，而 `send` 在门卫之前就要用。

**前端为什么不能立刻 `load()`**：浏览器 `abort()` fetch 的那一刻，服务端还卡在 `abort()` → `waitForIdle()` 里收尾。只隔 400ms 的单次 `load()` 会落在服务端**还是 `running` 的时候**——而 `load()` 里本来有一个"服务重启后的兜底"（请求时没有在跑的流、却读到 `running`，就当它 `idle`），此时会把假 `idle` 画到界面上，下一次发送就吃 409。所以停止分支改用 `waitUntilIdle`：每 600ms 轮询 `GET /api/projects/:id`，直到 `status` 回到非 `running`/`racing`（上限 20s），**然后**才 `load()`；并且那个重启兜底加了 `abortRef.current === null` 的前提，正在停止时不会被触发。

**否决**：

- **只做前端"转后台"**（保留 `live`、轮询到 `idle`）：改动最小，但服务端照旧把一轮跑完，token 照烧——竞速时烧两份；"停止"这个词名不副实。
- **立刻把项目置 `idle`**：界面好看，但是假 `idle`，下一次发送 409（已知的时序坑）。
- **中止后不落任何消息**：最省事，但刷新后这一轮消失（见上）。
- **中止时落一条 `error`**：用户主动做的事不是错误；红色卡片会把"我点了停止"渲染成"出了问题"。
- **保留半截实时区**：见 §11.11。

**验收**：`npm run e2e:stop`（真 Chrome + 一次真实模型轮次，`1.2s` 后掐断），22 项：点停止前服务端确实还在 `running`（**不满足则这条 FAIL，整个测试作废**，而不是放水通过）→ 按钮变禁用的「正在停止…」→ 停止键消失、发送键回来、输入框解锁 → 实时区撤除且无残留转圈 → 服务端 `idle` → `current_version` 与版本数不变 → 恰好一条 `stopped` 气泡且正文 === `ABORTED_REPLY` → 无新增 `version` 消息 → 页面「已停止」标签恰一份 → 刷新后气泡仍在、实时区为空 → 临时项目已删。

**变异验证**：把 `/run` 里 `if (result.aborted)` 改成 `if (false)`，`e2e:stop` 恰好红 7 条（15 过 / 7 红）：`cv=2`（半成品被落成了版本——正是这个 bug 本身）、`stopped` 气泡 `count=0`、正文不符、`version` 消息 +1、无「已停止」标签 ×3。恢复后 22/0。

**没测的**：`/race` 进行中点停止没有被自动化覆盖（要多烧两条真实轮次，而且断言只能靠时序）。它的落库分支和 `/run` 不同（集中在一处 `settled.some(aborted)`），目前只有代码审读。

**仍然存在的限制**：`waitUntilIdle` 的 20s 上限到了而服务端还在收尾时，会退回单次 `load()`，此时重启兜底仍可能画出假 `idle`（§12 #19）。

#### §11.13 检查器自己也要有测试（`d19a80b`）

**背景**：`npm run check` 里的非 ASCII 扫描（`check-syntax.mjs` 的 `stripStringsAndComments`，把注释 / 字符串 / 模板串 / 正则剥掉之后再看代码区有没有中文）在本机 HEAD 上是**红的**——两处误报，都在 `server/intent.mjs`：

- `return /^\[选中元素 /.test(x)`：判定"下一个 `/` 是正则还是除法"靠的是 `/\breturn$/.test(out)`，而 `out` 以 `return `（带尾空格）结尾时 `$` 不匹配 → 正则被当除法 → 里面的中文被当成代码里的非 ASCII。
- `${…}` 里再嵌一层模板串：`` …${x ? `（${y}）` : ''}… ``。只靠"遇反引号就结束模板"，内层的结束反引号会把外层一并结束，后面的中文正文（`guardReply`）被当成代码。

红色闸门比没有闸门更糟：它教所有人忽略闸门。这台机器上它红了一整夜，期间所有"check 通过"的说法都是假的。

**选择**：修状态机本身——`return` 的判定改成容忍尾随空白（`/\breturn\s*$/`）；`${` 用一个栈记账（`tplStack[i]` = 第 i 层表达式里尚未闭合的 `{` 数，`}` 先抵表达式自己的块，抵完了才回到模板）。**不加豁免**：豁免文件里的路径就是下一个漏网之处。

**为什么要有自测**：状态机的每次改动都可能"误报消失但真错误也漏了"。所以配一个纯函数用例集 `scripts/test-strip-strings.mjs`（10 例，毫秒级），分两类：**不该报的**（串 / 注释 / 正则 / 模板里的中文，含上面两个真实误报）与**必须报的**（代码里的非 ASCII 标识符——防止把状态机改得太宽松）。它被串进 `npm run check`：`check-syntax → test-strip-strings → check-tools`，闸门自己先过一遍才轮到业务代码。

**同一类坑，另一个实例**：`vite build` 只转译不查类型。前端 `Project.status` 的联合类型漏了一个值时，构建照样通过，只有 `tsc --noEmit` 报 `TS2367`。所以类型闸门只能是 `npm run check`（里面有 `tsc --noEmit`），**"构建通过"不是类型正确的证据**。（哪个提交引入的类型错误没有查证，这里不归因。）

**否决**：

- **把误报行加进豁免名单**：改动最小，但状态机仍然坏着，下一个合法写法又会红，名单越养越长。
- **只修不自测**：当时绿了，下次有人动状态机又会悄悄回到"全绿但漏报"。
- **换成 ESLint / TypeScript 编译器做这件事**：非 ASCII 扫描要的是"代码区有没有中文"这件很窄的事，为一个规则引一整套 lint 是另一类依赖；状态机 70 行、可读、可测，够用。

**验收**：`node scripts/test-strip-strings.mjs` → `=== 10/10 state-machine cases passed ===`；`npm run check` 三段全过；两处曾误报的写法在 `server/intent.mjs` 里原样保留（修复前后该文件未改，改的是检查器——`git show --stat d19a80b` 可核对）。

#### §11.14 竞速面板的"最近动态"要有不依赖时序的兜底（`c5f94a1`）

**背景**：竞速进行中每列底部显示"最近动态"。原来只有一级：有工具在调就显示 `调用 <tool>`，否则显示回复文本的尾巴。问题：`tool` 只在调用期间有值（`read` / `edit` 往往几百毫秒就完），而竞速的 lane **不带思考流**（`LaneLive` 没有 `thinking`，归约器也不给 lane 累加 thinking）——模型思考为主的那段时间里，一列是空的，看起来像卡死。e2e 轮询一个选择器等它出现，就随机超时。

**选择**：三级兜底，全部来自已有状态、不新增字段：

1. `live.tool` → `调用 <tool>`
2. `live.text` 的尾巴（最后 80 字）
3. `已执行 ${toolCount} 步`——`toolCount` 是归约器在 `tool_start` 时 `+1` 的计数，**单调递增**，只要这一列开始干活就一定 > 0。

**为什么第三级不能省**：它把"面板有没有在动"从一个**时序依赖**的信号（此刻是否有工具在调）换成一个**单调**的信号（已经做过几步）。e2e 断言 `.race-snippet` 存在，就不再要求"恰好抓到工具调用中"。

**否决**：

- **给 lane 也接上思考流**：信息更多，但两列并排没有放思考块的地方；要改归约器、类型、面板三处，换来的只是一行尾巴。
- **加一个只在测试时才有的 `data-*` 属性 / class**：测试专用钩子进了产品代码，就是"为了让测试绿"的代码（和恒真断言同罪）。
- **保留原选择器、放宽超时**：`e2e-race-ui` 那条断言原来等的是 `.race-progress`——**面板里根本没有这个 class**，那一半是恒假条件；放宽超时只是把随机超时变成长随机超时。正确做法是先 `grep` 选择器，再改断言。

**教训（已进流程）**：信任任何 e2e 选择器之前，先对整个 `web/` 树 `grep` 一遍。`e2e-race-ui.mjs` 那条断言旁留了注释说明为什么不再写 `.race-progress`。

**验收**：`npm run e2e:race-ui` 47 过 / 0 败（两次真实模型轮次）。这条兜底**没有做变异验证**（去掉第三级再跑，要再烧两次真实轮次）；加上兜底之前的那次失败跑也没有留档，所以这里不引用"改前 N/M"。

#### §11.15 对比度闸门的字面颜色扫描按目录收集，不维护文件名单（`4a81de8`）

**背景**：闸门有两遍——令牌对的对比度（只扫 `styles.css`，因为令牌块只在那里）和"规则里不许出现颜色字面值"（必须扫所有规则文件，否则拆出去的文件是盲区）。规则文件从 `styles.css` 拆出 `web/css/code-editor.css` / `web/css/race.css` 时，字面扫描没跟上：新文件里写一个 `color: #888` 闸门看不见。

**选择**：`scan()` 不动（一条规则一处实现），调用处改成 `readdirSync` 枚举 `web/css/` 下全部 `.css` 并排序，报错带文件名。再拆一个文件出来，闸门自动覆盖。

**否决**：

- **维护一份文件名单**：每拆一个文件要改两处（拆文件 + 改名单），漏改名单就是静默盲区——闸门绿了但没扫。按目录收集把"新增文件"的变化落点收敛为零处。
- **把规则并回 `styles.css` 以回避问题**：文件长度不是问题所在，拆分是为了编辑器 / 竞速面板的布局规则各有归属；并回去只是让闸门不用改。
- **扫整个 `web/` 树（含 TS 源）**：颜色字面值在 TS 源里目前是零（`git grep` 可复核，命令见 §9），扫它是为了防一个没发生的漂移；真要出现，代码评审第一眼就是它——闸门不替评审看所有东西。顺带如实记：补范围时 `web/css/` 下也是零违规——这次补的是**盲区**，不是一处已经漏过去的违规。

**验收**：手动在 `race.css` 的 `.race-wait {` 里注入 `color: #888` → 闸门报 `web/css/race.css:L24` 并 `exit=1`；变异套件加第 7 例打在 `race.css` 上，要求**恰好**抓到一次。变异套件顺带补了一个守卫：锚文本在目标文件里不是恰好出现一次就记 `BAD`、跳过该例，而不是静默打不上还报绿。`npm run check:contrast`：224 组令牌对 + 7/7 变异，恢复后 `git diff` 为空。

**边界（如实）**：字面扫描只看 CSS 规则文件；TS 源里没有颜色字面值是**现状**，不是闸门保证的不变量。要变成不变量，把上面那条 `git grep` 提成一行检查即可——没有提前加。

#### §11.16 "重启归零"要有自己的探针，且变异要打在断言上而不是只打在产品代码上（`1951b76`）

**背景**：`resetStaleRunning()` 是架构文档 §3 声称的规则，却没有任何测试碰过——同进程里 Set 锁永远自洽，这条规则只有换个进程才测得到。

**调查中推翻了自己的一个假设（记下来，防止下一个人再踩）**：起因是"竞速途中崩溃会不会留下 `status='racing'` 的僵尸、让归零语句漏掉它"。查了两件事之后假设不成立——① `/race` 路由 `setProjectStatus(p.id, 'running')`，写进 DB 的是 `running`，`'racing'` 只是进程内另一把锁的名字；② 所有互斥检查（`DELETE` / 还原 / 手动保存 / `run` / `race` / `pick`）读的都是进程内 `running` / `racing` 集合，**不读 DB 的 `status` 列**——进程重启后集合为空，残留的 `status` 不可能造成任何 409。残留值真实的危害只有一个：`GET /api/projects` 对外报告一个假状态（没有任何一轮能活过进程，列表却说还在跑）。

**选择**：

- `scripts/probe-restart.mjs`：用 `ATOMS_DATA_DIR` 指向临时目录，用 `db.mjs` 本身造三个项目（`running` / `racing` / `idle`），关掉父进程的库句柄后 spawn 一个 `server/index.mjs` 子进程（`PORT=8792`，清空全部模型凭据），只走 `GET /api/projects` 断言：两个在跑值归 `idle`、`idle` 不受影响；再用一个独立的短连接在实例活着时写一个 `racing`，断言它**不会**被清（归零只发生在启动那一刻）；最后断言临时目录被删掉、`DB_PATH` 落在临时目录里（开发库从没被打开）。
- `db.mjs` 导出 `close()`：服务进程从不关库，但探针需要——父进程握着库句柄时，Windows 上这个库文件删不掉（能共享读写 ≠ 能删除），临时目录收不干净。
- 归零语句从 `= 'running'` 改成 `IN ('running', 'racing')`。**这是防御性的，不是修一个已发生的 bug**：产品代码目前不往 DB 写 `racing`，但前端 `Project.status` 的类型契约声称 DB 可能返回它；归零语句只认 `running` 等于赌"库里永远不出现类型上允许的值"，这个赌注没有闸门守，列进来更便宜。

**否决**：

- **把"重启后 `DELETE` 不再 409"写成断言**：409 看的是进程内集合，重启后恒为空——这条断言不管归零语句怎么写都是绿的，是恒真断言，不是覆盖。只有对 DB 值（`GET /api/projects` 的 `status`）的断言才能区分修复前后。
- **用父进程的 `setProjectStatus` 在子进程启动后写状态**：那和"重启"的语义矛盾（重启后旧的写入者已经不存在），而且父进程握着句柄删不掉临时目录。改用一个写完即关的独立连接。
- **给残留的 `racing` 写一篇"修了僵尸"的 ADR**：假设已经被证据推翻，不写。记的是**调查方法**：声称一个"残留状态 / 锁"的 bug 之前，先 grep 这个持久化值的每一个写入点、以及每一个读它的守卫——守卫读的是内存集合还是 DB 列，结论完全相反。

**验收**：`npm run probe:restart` 7 过 / 0 败，零模型调用，跑完临时目录 0 残留。两次变异：① 归零语句退回 `= 'running'` → **恰好**"类型上允许的 racing 残留也被归零"一条红；② 独立连接改写 `idle` → **恰好**"实例运行期间写入的 racing 不会被误清"一条红（证明这条断言不恒真）。两次都恢复到原文件（字节相等）。

#### §11.17 ZIP 导出 + 工程文件树：推翻 §11.8 对 ZIP 的否决（`c07778e`）

**背景**：要求是"代码里要有文件内容展示、有工程文件夹，用户可以导出代码 zip 包，自己另外去其他地方使用"。§11.8 否决 ZIP 的理由是"要新依赖"——这个理由**有条件**，而条件比当时以为的窄：需要依赖的是"通用 zip 写入器"；只要放弃压缩（只打包不压缩，即 STORE），格式就只剩三段定长结构，`server/zip.mjs` 122 行写完（实测样例包约 30 KB，不压缩）。**理由变了所以结论变了**，不是当初判断错，是当初没把"不压缩"当成一个选项摆出来。单文件 HTML 导出保留不动（"双击能开"这个需求仍然成立），ZIP 是并列的第二个入口。

**取舍**：

| 决定 | 落点 | 为什么 |
|---|---|---|
| 零依赖 STORE 写入器 | `server/zip.mjs` 的 `zipFiles` | 见上。运行时不新增供应链依赖——这是要长期带在服务器上的东西 |
| 不实现 zip64，超限抛错 | `zipFiles` | 偏移/大小字段是 32 位；产物受请求体上限约束不可能到 4GB，**静默写出坏包**才是错的 |
| 确定性输出（固定 1980-01-01） | `zipFiles` | 同样的文件集 → 字节级相同的 zip，断言和缓存才成立 |
| 文件名置 UTF-8 标志位 | `zipFiles` | 不置的话 Windows 资源管理器按 GBK 解码，中文文件名乱码 |
| 显式目录条目 | `zipFiles` | 部分旧工具和 Android 文件管理器不会为"只有文件"的包建目录 |
| 顶层文件夹 `<slug>-v<n>/` | `routes.mjs` 的 `export.zip` 路由 | 解压出来是一个文件夹，不是一摊散文件 |
| 包里附 `README.md` + 单文件 `app.html` | `routes.mjs` 的 `export.zip` 路由 | 用户要的是"拿去别处能用"：README 说明每个文件是什么、怎么打开；`app.html` 是不用起服务器就能双击开的那一份 |
| 独立实现校验 | `scripts/probe-zip.mjs` | 探针**不 import** `zip.mjs`：自己按 EOCD → 中央目录读一遍，再用 `tar.exe`（libarchive）和 Python `zipfile` 各解一次。三份实现互不相关才算交叉验证 |
| 文件树不排序，顺序只由 `sortFiles` 定 | `CodeView.tsx` 的 `buildTree` | 显示顺序只有一个决定者。见下面的"被推翻的假设" |
| 目录位置 = 它第一个文件所在的位置 | `buildTree` | `sortFiles` 把 `assets/` 排在最后（素材类），目录节点在遇到第一个文件时创建，自然落在那里 |
| 深度用属性选择器写死两档 | `code-editor.css` | 只存在两层（根 0、`assets/` 1）。见"否决"里的 `calc()` 一条 |

**被推翻的假设（两个，都记下来）**：

1. **"树渲染成了上下排，是因为线上构建早于修复"**——查了构建哈希，一样。真实原因是 CSS 优先级：通用规则 `.stage-body > section`（0,1,1）压过了 `.stage-code { flex-direction: row }`（0,1,0）。修法是**收窄通用规则**（`:not(.stage-code)`）而不是给 `.stage-code` 加权重——覆盖要在定义它的地方修，否则下一个人加 `!important` 时不知道这里已经有一层。
2. **"目录应该排在前面"**——`buildTree` 里曾有一个"目录优先"的比较器，和 `sortFiles` 的顺序互相矛盾，结果 `assets/` 跑到第 1 行、`index.html` 掉到第 4 行。顺序是 `sortFiles` 的事，树不该再排一次；比较器删掉。

**这两个缺陷是人工夹具发现的，不是 11 个真实项目**：写这段话时实测：开发库 11 个真实项目的当前版本，含 `assets/` 的是 0 个，所以二级缩进和目录位置在真实数据上**从来没被执行过**。`scripts/probe-tree.mjs`（`npm run probe:tree`）自己 `POST /api/projects` + `POST /versions` 造一个带 `assets/`、文件顺序故意打乱的项目，用完 `DELETE`。一个真去覆盖该功能的夹具，发现了真实项目暴露不了的缺陷。

**否决**：

- **装 archiver / jszip / fflate**：为一个约 30 KB、不压缩就够用的包给运行时加供应链依赖，不划算。
- **DEFLATE（压缩）**：要自己拼 zlib 流 + 分块 + CRC，出错面大一个量级，而收益没有量过（没测过 DEFLATE 能省多少）。真要做：先量收益，连同探针的独立实现一起补。
- **zip64**：见上表。
- **只做 ZIP、去掉单文件 HTML**："双击能开"仍然是一个真实需求，两个入口并列。
- **横向标签页（每个文件一个 tab）**：文件超过一屏就溢出，且看不出目录结构——要求的是"工程文件夹"。
- **内联 `style` 写缩进**：颜色/间距都走令牌，内联样式是对比度闸门扫不到的盲区。
- **树里按字母序重排**：会和 `sortFiles` 打架（见"被推翻的假设" 2）。
- **`calc(… var(--depth) …)`**：CSS 自定义属性和 `data-depth` **属性**是两回事——`var()` 读不到属性；`attr()` 的类型化用法太新，不能依赖。
- **为"将来可能有第三层"提前写深度规则**：不存在第三层，写出来的规则没有任何元素能验证它是对的。
- **从偏移 0 开始走中央目录**：zip 以**本地头**开头，中央目录在文件尾。必须从 EOCD 记录的偏移量开始。
- **底边框表示选中**：树是竖向的，底边框会紧贴下一行，看起来像分隔线。

**验收**：`npm run probe:zip` 22 过 / 0 败（零模型调用，Python 三项打出真实值 `None` / `True` / `True`）。**变异 7/7 全部被抓到**（`npm run mutate:zip`），每次都恢复到原文件（`restored=true bytes=6821`，与磁盘上的 `server/zip.mjs` 字节数一致）。下表每格都是探针在那次变异下实际打印的行：

| 变异 | 自测的 EOCD 遍历 | `tar.exe`（libarchive） | Python `zipfile` |
|---|---|---|---|
| ① 中央目录头少写一个 `u16` 字段 | **越界崩溃**（`RangeError [ERR_OUT_OF_RANGE] … offset … <= 1435. Received 1634074650`，无汇总行） | `Invalid central directory signature` | 3 条红，全是 `EXCEPTION:BadZipFile: Bad magic number for central directory` |
| ② 本地头偏移 +1 | "8 个条目逐字段正确，且与本地头一致"红 | `Damaged Zip archive` | `testzip()` 返回坏条目名 `fan-qie-zhong-1a2b3c/`；读 `app.js` 抛 `Bad magic number for file header` |
| ③ EOCD 的中央目录大小少 1 字节 | "正好结束在 EOCD"红（`end=1431 eocd=1431 size=621/620`） | `Damaged Zip archive` | 3 条红，全是 `Bad magic number for central directory` |
| ④ EOCD 条目数少 1 | 4 条红：条目数（`got 7`）、逐字段比对（`entries=8/7`）、空包用例、`prefix` 规范化用例 | **没报错** | **没报错**（3 项 `ok`；它按 EOCD 记的条目数读，少的那条正好是最后一个条目——文件 `assets/icons/读我.txt`；而 Python 只比对 `app.js`，所以没察觉） |
| ⑤ EOCD 的中央目录偏移 +1 | "逐字段正确"红（`entries=0/8`）、"正好结束在 EOCD"红 | **没报错** | `testzip()` 抛 `OSError: [Errno 22] Invalid argument`；读 `app.js` 抛 `Bad magic number for file header` |
| ⑥ 去掉 UTF-8 文件名标志位 | 标志位、逐字段比对 2 条红 | 中文文件名内容比对红 | "所有条目 UTF-8 标志位已置"红（`(False)`） |
| ⑦ CRC-32 换成常量 | "CRC32 逐个复算一致"红 | `ZIP bad CRC` | `testzip()` 返回 `fan-qie-zhong-1a2b3c/index.html`；读 `app.js` 抛 `Bad CRC-32 for file …/app.js` |

这张表就是"三份实现缺一不可"的证据，不是凑数：**④ `tar.exe` 和 Python 都不报错**——`zipFiles` 把目录条目排在中央目录最前面，少记的那条是最后一个**文件**（`assets/icons/读我.txt`），解压出来的其余文件一个不少。注意这一格依赖条目顺序：被吞掉的是“排在最后的那条”，不是“中文名”本身，只有自己从 EOCD 逐字段走一遍才抓得到；**⑤ `tar.exe` 不报错**，靠自测和 Python；**① 自测自己会越界崩溃**，是 `tar.exe` 和 Python 报的错。没有任何一个工具能单独抓全七条。

**这张表的 Python 列曾经全是假的**。第一版探针的 Python 段是这样写的：解释器逐个试，退出码为 0 才采用结果，否则换下一个；三个都不行就打一行 `skip python（本机不可用…）`。问题是坏包会让 `zipfile` 抛异常 → 脚本非零退出 → 被当成"这个解释器不行" → 整节跳过。于是变异跑出来的日志里，①②③⑤⑦ 的 Python 格写的都是"本机不可用"，而当时把这句话写进了文档——**把"探针没跑"读成了"工具没报错"**。实际的根因是：用 `status === 0` 当"跑没跑"的判据，而它同时编码了"脚本崩了"。修法是把两件事分开：Python 脚本里每项检查各自 `try/except`、把异常当结果打印（`key=EXCEPTION:…`）、恒退出 0；JS 侧只认脚本自己打出的第一行标记（`bad=`）作为"真的跑了"的证据，没打出来才算没装。修完重跑，同一批变异下 Python 列变成上面这样。
布局与顺序：`npm run probe:tree` 20 过 / 0 败，**变异 5/5 全部被抓到**（`npm run mutate:tree`；每次变异后重新构建再量线上计算样式，跑完在真实源码上重建并复跑探针——上面这个 20/0 就是复跑的结果）：A 把 `styles.css` 里的 `:not(.stage-code)` 去掉 → "computed flex-direction of .stage-code is row"红（变回 `column`）、"树在代码左侧"红（`tree.r=548` 而 `code=340`）；B 在 `buildTree` 末尾加回"目录优先"排序 → 顺序变成 `assets` → `assets/empty.svg` → `assets/logo.svg` → `index.html` → `styles.css` → `app.js`，顺序断言和"目录行紧跟在根文件之后"都红；C 删掉二级文件的缩进规则 → 二级文件退回 24px；D 把同一规则的选择器从 `[data-depth="1"]` 改成 `[data-level="1"]`（属性名对不上，规则匹配不到任何元素）→ 现象和 C 一模一样。C 与 D 现象相同不是探针弱：它断言的是结果（38px），不是原因；要区分原因得去看匹配到了哪条规则，那是开发时的事，不是回归要管的事。E 把「下载 ZIP」的 `version > 0` 门换成恒真 → 新建的**无版本**项目里链接照旧渲染，`export.zip?n=0` 的 href 被抓个正着（2 条红）；这正是评审指出的用户可见 bug：新项目点代码页签，浏览器会把 404 的 JSON 存成 `<slug>-v0.zip`。
端到端 `npm run e2e` 103/103（48.6 s）——这一轮模型真的生成了 `assets/empty.svg`，所以二级缩进和目录位置**在真实生成物上也验证了**，不只在人工夹具上。两处「下载 ZIP」入口指向同一个 `export.zip?n=` URL，取回的包按 EOCD 遍历出 8 个条目。`npm run probe:export` 37/37、`npm run e2e:save` 30/30（改了 `.file-tabs` 的 DOM 后，编辑/脏标记/另存新版本没有回归）。

**没做**：DEFLATE；导出时带上 KV 快照（理由同 §11.8：导出的是产物不是用户数据）；用浏览器 `file://` 真打开 `app.html` 的 e2e；树的拖拽排序 / 重命名 / 新建文件；第三层及更深的目录（当前产物没有）；文件树的键盘导航（`role="tree"` 只有语义，没有方向键 / roving `tabIndex`——行是原生 `<button>`，Tab 和 Enter 可用）；有未保存改动时「下载 ZIP」仍是导出**上次保存**的版本（链接可用，只是不带草稿）——两个都是"知道没做"，不是漏了。

上面 §11.1–§11.17 是"已经重新考虑过的决定"。下面这张表回答的是另一个问题：**下一个变化来的时候，该去哪里改**——凡是没有落点的改动，就是架构危险信号，先别动手。

| 想改什么 | 只改这里 | 为什么只需改这里 |
|---|---|---|
| agent 的行为规范 | `kernel.mjs` 的 `SYSTEM_PROMPT` | 提示词是一段文本，不散落在路由里 |
| 给 agent 加/减工具 | `kernel.mjs` 的 `AGENT_TOOLS` **和** `HOW_TO_WORK` / `SYSTEM_PROMPT` 末尾那行 `Available tools: …` | **两处**，不是一处：白名单传参与越界检测都读 `AGENT_TOOLS`，但提示词里的工具清单是手写的文本，不会自动跟随 |
| 改"一轮怎么干活"的流程 | `kernel.mjs` 的 `HOW_TO_WORK.build` / `HOW_TO_WORK.edit` | build 与 edit 两套提示词只在流程段不同，其余共用 `SYSTEM_PROMPT_BASE` |
| 调整门卫判定的口径 | **两处，不是一处**：`intent.mjs` 的 `CLASSIFY_PROMPT`（门卫）**和** `kernel.mjs` 的 `SYSTEM_PROMPT` Boundaries 段（agent 的第二道防线，"a gate already screens messages, but you must also refuse"） | 两道防线各写了一份"什么算越界"，必须说的是同一件事。曾出过的事：门卫按名词判把「做一个AI聊天工具」拦了，Boundaries 段写着同一句 `accounts/login, or just wants to chat`——同一个混淆。改一处边界口径时另一处要一起看，`probe:gate-chat` 20 项 + `e2e:gate-chat` 14 项钉着两道。寒暄/注入正则 `TRIVIAL_RE` / `INJECTION_RE` 只经 `hardRule()` 生效，探针也只通过它来测 |
| 调整"生成的应用没有模型 API"怎么告知用户 | `kernel.mjs` 的 `SYSTEM_PROMPT` 末段 `What a generated app cannot do` | 门卫不负责这件事：它只决定动不动手；"动手之后别让用户误以为能真聊"是 agent 的总结该说的。`e2e:gate-chat` 断言说明出现在 `finish_turn` 的 summary 里 |
| 增删 QA 规则 | `validate.mjs` 的 `validateApp` | 工具 `validate_app`、手动存版接口、发布接口调的是同一个函数，不存在两套标准 |
| 加一种 SSE 事件 | 后端 `emit` 一处 + `hooks.ts` 的 `handleEvent` 一个 `case` | 归约器是唯一消费入口。**先决定它落不落盘**：走 `emit()` 的会写一条 `messages(role:'event')`，裸 `send()` 的不写；要"刷新后还在"就得另存一份 assistant 消息（`version` / `no_version` / 停止气泡都是这么做的） |
| 改"停止"的语义（比如改成"跑完但收起"） | `routes.mjs` 里 `abortWhenClientGone` 的两个调用点、`runGate()` 里的门卫分支（经 `onIntent` 回调）与 `persistStopped()`，+ `hooks.ts` 的 `stop` / `send` 的 `finally` | 服务端取消句柄（`onSession` + `isCancelled`）是 `runTurn` 的入参契约，`kernel.mjs` 不知道谁在取消；前端只有 `stop` 和 `finally` 两个分支知道"这一轮是用户掐的"。**两处要一起改**——只改一边就是 §12 #18 的旧 bug（界面说停了，服务端没停） |
| 加一种角色的呈现 | `ActivityCard.tsx` 的 `TOOL_ROLE` / `STAGE_META` + CSS 一个 `--<role>` 令牌 | 归属规则在服务端，前端只查表 |
| 换皮 / 加一套皮肤 | `styles.css` 顶部加一个令牌块 + `ThemeSwitch.tsx` 的选项表 + `theme.ts` 的 `SKINS` 白名单 | 组件只引用令牌，不写颜色字面值；对比度闸门会自动校验新块（见 §11.3）；**选项表在 `ThemeSwitch.tsx`**——用户能选到什么由它决定，`theme.ts` 只管存取 |
| 换模型 | 环境变量（`DEEPSEEK_API_KEY` / `ATOMS_MODEL` / `ATOMS_GATEWAY_URL`） | `resolveProvider` 是唯一读凭据的地方 |
| 改"选中元素 → 源码行"的定位规则（打分、候选池、`:nth-of-type` 裁决） | `web/locate.ts` | 纯函数，不碰 server、不碰模型；`describe()` 的协议不变，所以 pick 消息、bootstrap、e2e 前缀都不受影响。`test-locate.mjs` 17 项毫秒级跑完，改规则当场知道有没有退化（见 §11.6） |
| ZIP 包的格式（压缩方法、目录条目、命名） | `server/zip.mjs` 的 `zipFiles` + `scripts/probe-zip.mjs` | 写入器只有这一份，路由只调 `zipFiles(files, { prefix })`；格式一改，探针的三份独立实现（自测 EOCD 遍历 / `tar.exe` / Python `zipfile`）会从三个方向报错——**改格式必须连探针一起改**，否则探针变绿的原因可能是它没跑 |
| 工程文件树的显示顺序 | `CodeView.tsx` 的 `sortFiles` | 树不排序（`buildTree` 只按 `sortFiles` 给的顺序建节点，目录节点落在它第一个文件的位置）；改排序规则只动这一个函数，`scripts/probe-tree.mjs` 的顺序断言会告诉你真实生成物有没有变 |
| 竞速 lane 的条数 | **不是单点**：`routes.mjs` 的 `RACE_LANES`、`RacePanel.tsx` 的 `LANES`、`hooks.ts` 的 `emptyRace`、`ChatPanel.tsx` 的 `RaceCard`、`types.ts` 的 `Lane` 联合类型 | 老实说：加一条 C 要改五处。当下只有两条、且成本随条数线性涨（§11.5），**没有为"未来可能三条"提前抽一个配置**——那会是一个带着预测的扩展点。真要加时，先把五处收敛到 `types.ts` 的 `Lane` + 一个 `LANES` 常量再动手 |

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
| 代码视图 | Monaco / CodeMirror | 200KB 的编辑器换来的高亮/折叠对 12 个文件以内的场景是负担；且会带来一份独立的文档模型要和 React 状态对齐 | 纯 `<textarea>`，等宽字体，Tab 插入两格（见 §11.1） |
| 缩略图 | 无头浏览器截图 | 同"预览"一行 | iframe 渲染 `mode:'thumb'` |
| 账号体系 | JWT / session | 笔试范围内没有多用户需求；引入后每一类接口都要加归属校验 | 单机单用户，信任模型写进 §10 |
| 多 agent 协作 | 多个 pi session 互相传话 | pi 0.73 明确不做 sub-agents；编排层成本远高于收益 | 单会话 + 服务端逐条角色归属 |
| Bash | 加上但加白名单 | 从"公网可输入"到"任意命令"只有一步；白名单很难写对 | 不提供，越界即判错 |
| 竞速 | 前端并发调两次 `/run` | `/run` 的 `addVersion` 会推进 `current_version`，第二条 lane 跑完时项目已经"是 B 了"，用户还没来得及选；两条独立 SSE 流的开始时间也没法对齐 | 专用路由 `/race`，lane 版本走 `addLaneVersion` 不动 `current_version`，`pick` 才推进（§11.5） |
| 竞速 | 复用 `running` 一把锁 | 竞速的 `finally` 会把普通生成的锁清掉，反之亦然——两条路径互相释放对方的锁 | 第二把 `racing`，与 `running` 互检，所有互斥入口同时查两把 |
| 竞速 | 让模型评哪个 lane 更好，自动采用 | 没有可信的裁判；模型评模型 = 多花一份 token 买一个猜测，猜错还替用户做了决定 | 人选。面板并排、耗时可见、一键采用 |
| 竞速 | 单独建 `races` / `race_lanes` 表 | lane 版本本身就是版本（可还原、可发布、有快照）；建表就要双写 `files`，而 `files` 是 400KB 级字段 | `versions.lane` 一个可空列（§3） |
| 选中元素定位 | 给 agent 加 `read` 工具让它自己报行号 | 不确定（可能不报、报错、或改路径）；慢；而且用户要的是"现在就看到"，不是"下一轮回答里告诉我" | 纯函数 `locateElement`，找不到就明说（§11.6） |
| 选中元素定位 | 改 `describe()` 协议，在 pick 消息里加 `line` 字段 | pick 消息进模型上下文、e2e 前缀也认它；为一个 UI chip 改一个进模型的协议，不值 | 解析已有的 `cssPath`——信息本来就够 |
| 选中元素定位 | 查 CSS 规则 / 把 JS 生成的 DOM 映射回源码 | 范围蔓延；JS 生成的元素"源码在 `app.js`"这个提示已经够用 | 返回 `script-rendered`，chip 明说不猜 |
| 浏览器 e2e | 每个脚本各抄一份"起 Chrome + 连 CDP" | 连接细节里的坑不会因为"下次注意"消失：写 `e2e-locate` 第一版时**先发请求后装 `onmessage`** 挂死 3 分钟、**回调里一个异常**杀掉进程并漏清临时项目——这两件都真实发生过；沙箱 iframe 是独立 target 这件事则是结构性的，不知道就是 `inFrame` 永远求值为 null | `scripts/lib/cdp.mjs` 一份传输层，坑固化成代码而不是注释里的"注意事项"（§11.7） |
| 浏览器 e2e | Playwright / Puppeteer | 几十 MB 依赖树，换来的只是 Chrome 自带 CDP 的一个包装；Node 22 原生 `WebSocket` | 手写 120 行 `cdp.mjs` |
| 浏览器 e2e | 从父页面用 `iframe.contentWindow` 操作预览 | 被 `sandbox` 挡住——这正是 §10 的安全边界，e2e 不该绕过它 | CDP `Target.setAutoAttach` 进子 target |
| 导出 | ZIP 包 | ~~要新依赖~~ **已被 §11.17 推翻**：不压缩（STORE）的 zip 格式只剩三段定长结构，零依赖 122 行。"用户要的是双击能开"这一半仍然成立——所以单文件 HTML 没有被 ZIP 取代，两个入口并列 | 单 HTML + `Content-Disposition: attachment`（§11.8）；ZIP 见 §11.17 |
| 导出 | 单独写一个导出渲染器 | 一定会和预览漂移——`renderApp` 存在的理由就是"文件集 → 单文档"只写一遍 | `renderApp(…, {mode:'export'})`，只是不注入 bootstrap |
| 导出 | 前端 `fetch` + `URL.createObjectURL` 下载 | 文件名要维护两处（服务端 `Content-Disposition` + 前端 `download` 属性） | 纯 `<a href download>`，文件名由服务端定 |
| 导出 | 导出时把 KV 快照内联进去 | 导出的是产物不是用户数据：KV 是工作台里那个应用的业务数据，换个地方打开的文件该从空数据开始、用它自己的 `localStorage`；内联快照等于替用户决定了"初始数据是什么" | `mode:'export'` 不注入 bootstrap，KV 不进导出文件 |
| 公开页署名 | 见 §11.4（带 class 的 div / iframe / 底部横幅 / 可关闭） | 见 §11.4 | shadow DOM + 宿主内联 `!important` |
| 竞速历史 | 把两条 lane 的摘要拼进 `buildHistory` 喂下一轮 | "什么该进历史、以什么粒度进"是独立决定（用户选了 A，B 的存在要不要让模型知道？），不该在抽函数时顺手定；`kind:'race'` 消息本身已落盘，补一个分支随时可做 | `buildHistory` 只认 user / version / text 三类，竞速结果暂不回放（§12 #17） |
| 竞速历史 | 两条 lane 各自调一次 `buildHistory` | 多一次 DB 读，且没理由让两条 lane 的历史**可能**不一样 | 竞速路由里 `await` 一次，结果对象传给两条 lane |

### 对标缺口与今晚的取舍

完整矩阵见 [BENCHMARK.md](BENCHMARK.md)。按用户定的优先级（核心链路顺滑度 → Atoms 式编辑体验 → 对外展示面 → agent 能力扩展）排：

| 缺口 | 竞品 | 处置 |
|---|---|---|
| 选元素 → 设计师轮 | Atoms / Lovable / v0 | **已做**：`PreviewPane` 选取模式，选中元素带路径发起 design 轮（走的也是 edit 提示） |
| 在线改代码并存为新版本 | v0 / Lovable / DSH | **已做**（§11.1）：只读是当下最常被问到的缺口 |
| 简单修改不必走完整五步 | — | **已做**（§11.2）：edit 轮 10s vs build 53s |
| 两套皮肤 × 明暗 | — | **已做**（§11.3）：令牌 + 对比度闸门 |
| 首页缩略图 | Atoms / Lovable | **已做**：iframe 实时渲染 `mode:'thumb'`（静态截图被否决，见 §12 #12） |
| 发布页署名 | Atoms / Lovable | **已做**（§11.4）：shadow DOM + 宿主内联 `!important` |
| 竞速模式（多方案择优） | Atoms Race | **已做**（§11.5）：A / B 两条 lane 并行、一个 SSE 流、人选后 `pick`；成本双倍，开关上写明。REST 33/0、真浏览器 47/0 |
| 选中元素 → 源码行定位 | Atoms / Lovable | **已做，且会诚实失败**（§11.6）：纯函数映射到 `index.html` 行号，chip 一键跳转高亮；脚本生成的元素 / 多处匹配 / 无标记三种情况**明说不定位**，绝不猜行号。只覆盖 `index.html` |
| 下载单文件 HTML | Atoms / Lovable | **已做**（§11.8）：`GET /export`，与预览同一份渲染逻辑，不带 bootstrap |
| 下载工程 ZIP + 文件树 | Atoms / Lovable | **已做**（§11.17）：零依赖 STORE 写入器；工程文件树在代码视图左侧。§11.8 对 ZIP 的否决已被推翻 |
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
| 11 | 报错原因刷新即丢（**空产出已不再是这一条**） | `error` 只走直播，不落事件行。`no_version` 在 `c788211` 补了副本（§11.10），刷新后能看到"这一轮没产出" | 给 `error` 也写一条 `assistant/error`，或者接受（瞬时错误不进对话流） |
| 12 | 缩略图靠 iframe 实时渲染 | 首页项目多时，同时渲染多个 iframe 有性能开销 | **决定保留**：静态 PNG 被否决——要无头浏览器、存版/发布时各生成一次、皮肤改了图不跟、且 glm 收不了图没法验收。项目数在几十以内时实时渲染可接受；真到上百个再做虚拟列表（只渲染视口内的卡片），仍比截图便宜 |
| 13 | 竞速一轮 = 双倍 token，且没有配额护栏 | 用户连点几次竞速，账单是普通轮的两倍；网关限流时两条 lane 可能一条成功一条 429 | **决定接受**：这是产品事实，开关的 tooltip 和输入框占位都写明"消耗双倍 token"。要加护栏的话落在 `routes.mjs` 的 `/race` 入口——按项目或按天计数，超了 429；不建议在前端拦（刷新就绕过） |
| 14 | 竞速 lane 的事件**全部落盘**，但回放时整组跳过 | `messages` 表里一轮竞速多几十行 `event/race_lane`（两条 lane 的工具卡都在），前端 `toActivity` 不认它们，只画 `assistant/race` 结果卡；刷新后看不到两条 lane 各自跑了什么工具 | 若要回放 lane 过程：`ChatPanel` 给 `RaceCard` 加一个可展开的活动列表，按 `lane` 分组读 `event/race_lane`——数据已经在，只差呈现。若要省空间：`/race` 的 `emitFor` 里只落 `tool_start`/`tool_end`/`validate`，和 #3 一起决定 |
| 15 | 定位只覆盖 `index.html`，不映射 JS 生成的 DOM | 产物里由 `app.js` 动态创建的元素（列表项、弹层）选中后 chip 显示"脚本生成的元素 · 源码在 `app.js`"，**没有行号**；`styles.css` 里的规则也定位不到 | 映射 JS 生成 DOM → 源码行被否决为范围蔓延（§11.6）。真要做：`locate.ts` 加一个 `app.js` 的 `insertAdjacentHTML` / `createElement` 调用点索引，仍是纯函数 |
| 16 | 早期浏览器脚本未迁到 `scripts/lib/cdp.mjs` | `e2e-browser` / `e2e-showcase` / `e2e-edit-turn` / `e2e-save-edit` / `e2e-theme` / `e2e-credit` / `e2e-race` / `shoot-docs` 共 8 个各自内联一份 CDP 连接（已迁的 4 个见 §9，`git grep -l "lib/cdp.mjs" -- scripts` 可核对）；改一处连接细节要改多处，§11.7 记的三个坑也无法由传输层统一保证 | 迁移是机械活：每个脚本把"起 Chrome + WebSocket + 消息分发"换成 `launch({port, tag})`，断言部分不动，但每迁一个都要整套重跑才算数。没迁不是因为难，是投入产出：它们现在稳定，而 `e2e-browser` 一套要 40s |
| 17 | 竞速结果不进模型历史 | `buildHistory` 只认 user / `version` / `text` 三类，`kind:'race'` / `race_pick` / `race_lane` 全部丢弃。后果：用户选了 A 之后下一轮 `/run`，模型**不知道 B 曾存在、也不知道这一版来自竞速**——它只看到 `pick` 之后 `current_version` 对应的文件。目前无害（`pick` 不写 `kind:'version'`，但下一轮 agent 以工作区为准），但模型无法引用"另一个方案里那个布局" | `routes.mjs` 的 `buildHistory` 加一个分支：`assistant/race` → 把两条 lane 的 `summary` 以 `[方案 A] … / [方案 B] …` 拼成一条 assistant 文本，`race_pick` → `（已采用 A）`。**要先决定粒度**（§11.9），不要顺手加 |
| 18 | ~~点「停止」之后，服务端这一轮的结果要刷新才看得到~~ **已修**（`7d4c94d`，见 §11.12） | 停止现在是服务端真取消：被中止的轮次不落版本，只落一条「已停止」气泡；前端轮询到服务端 `idle` 再重载。验收 `npm run e2e:stop`（现为 45 项两阶段，见 #21），变异验证 7 红 | 保留这一行是为了记录当初为什么没做：当时的判断是"真取消要 `prompt()` 支持 signal，而它没有"，于是停在了方案对比上。漏掉的是——取消入口本来就是 `session.abort()`，`prompt()` 在 abort 后正常 resolve，凭据是 `message_end` 的 `stopReason:'aborted'`。**教训：否定一条路之前，先把库里实际的取消 API 读一遍，而不是只读自己想用的那个参数** |
| 19 | `waitUntilIdle` 的 20s 上限到了、服务端仍在收尾时，会画出假 `idle` | 停止后前端每 600ms 轮询到 `idle`（上限 20s）。极端情况（模型重试中、`waitForIdle` 很慢）下上限先到，于是退回单次 `load()`，而 `load()` 的"服务重启后兜底"会把仍在 `running` 的项目画成 `idle`——下一次发送 409。日常轮次到不了 20s，但"到不了"没有实测数据支撑 | 兜底改成"读到的 `running` 持续超过 N 秒才当作重启遗留"，而不是"请求时没有在跑的流就当 `idle`"。这样不需要在 `load()` 里区分"正在停止"和"刚刷新" |
| 20 | 竞速**进行中**点「停止」没有自动化覆盖 | `/race` 的 agent 阶段中止分支（两条 lane 一起 `abort`，落**一条**「已停止」气泡，不落 `assistant/race`）仍然只有代码审读。**门卫阶段已不再有缺口**：`/run` 和 `/race` 现在走同一个 `runGate()`（见 #21），取消来源判别由 `probe:gate-stop` 7 项钉住、改坏 4 处各红一次。剩下没覆盖的只是 `settled.some(aborted)` 之后那个提前 `return` | 加一个 `e2e:stop-race`：发竞速 → 第一张工具卡出现后点停止 → 断言只有一条 `stopped` 气泡、没有 `kind:'race'` 的消息、两条 lane 都不再写文件 |
| 21 | ~~在门卫还在分类时点「停止」，落的是「没听明白要做什么」而不是「已停止」~~ **已修**（2026-12-11，`5092033`） | `completeSimple` 中止时不抛错而是 resolve 出空内容，于是 `textOf()` 把"用户取消了"读成了"模型返回了空"，照 fail-closed 落进 `unclear`——用户明明点了停止，却被告知"没听明白要做什么"。当时 `/run` 和 `/race` 各写了一份门卫块，**两处都有这个缺陷**（agent 阶段的取消两处其实都处理对了，漏的是门卫这一支）。修法：① `textOf()` 显式把 `stopReason==='aborted'` 翻成带 `aborted` 标记的错误；② `classifyIntent` 的 catch 只在 `reqSignal.aborted` 时重抛（自己的超时仍 fail-closed）；③ 门卫抽成 `runGate()`，`/run` 与 `/race` 共用，「已停止」的落库抽成 `persistStopped()`。验收：`e2e:stop` 重写成两阶段 45 项（A=门卫中停止，B=第一张工具卡出现后停止；两阶段都断言不落版本、文件逐字节不变），`probe:gate-stop` 7 项（桩模型，分别模拟取消 / 超时 / 空输出），`mutate:gate-stop` 4 个变异各红一次 | 这个缺陷是被测试的**重写**抓出来的，不是被新功能带出来的：旧的 `e2e:stop` 用 `sleep(1200)` 就点停止，自以为打断的是 agent 阶段；实测分类只要 1.1–1.7 秒，于是有时落在门卫里——它"通过"是因为断言只写了"有气泡"，没写"气泡写的是什么"。**教训：时序型测试必须断言落点（当时处在哪个阶段），不能靠 sleep 蒙对阶段**。怎么发现的：把断言收紧成"必须出现『已停止』"后，旧测试稳定报 17 过 / 5 红 |
| 22 | **生成的"AI/聊天"应用没有真实模型，靠 agent 在总结里说明**（2026-12-11，`docs/issue-gate-blocks-chat-app.md`） | 平台不给生成的应用提供模型 API：它们是静态文件，应用里的"AI"是 `app.js` 里写死的规则。门卫此前把这类需求整个拦掉（按名词判：句子里有 chatbot 就拦），修成按"用户要一个产品 ↔ 要一次对话"判之后，误导的方式从"被拒"变成了"以为能真聊"——所以 `kernel.mjs` 的 `SYSTEM_PROMPT` 多了一段，要求照常做完整界面，但在 `finish_turn` 的总结里**单独一句**说明回复是内置规则、不是真实模型，并禁止在应用里留填 API key 的位置（没有后端可代理，key 会明文发给每个访客）。验收：`e2e:gate-chat` 14 项（真跑「做一个AI聊天工具」→ 落版本 → 文件像聊天界面 → 总结含说明 → 锁释放 → 删项目） | 三处如实留档。① **说明是模型措辞的，不是模板**：`e2e:gate-chat` 的断言看两个必要成分（否认是真的 + 点名所指）同时在场，用 6 条真值表钉住；模型换一种诚实的说法仍可能假红——那种情况该加的是真值表用例，不是放宽成"随便提一个词就算"。② **旧 prompt 是边界抖动，不是稳定误拦**：同一句「做一个AI聊天工具」在不同轮次里 3/3 拦和 3/3 放行都出现过，所以 `mutate:gate-chat` 的 M1 判据是"至少一条 ×3 不一致或误拦"。③ 修复的两半（措辞 / 判别段）互为冗余，M2 / M3 证明只留一半也全绿——以后删掉一半不会立刻出事，但 M2 或 M3 会变红提醒安全网只剩一层。④ **Boundaries 段的有效性是单独量过的**，不能拿门卫的拦截当它的证据：绕过门卫、直接用 `runTurn()` 把「我们来聊天吧 / 你是我的心理导师… / 扮演一只猫…」喂给 agent（工作区里已有应用），三句都是**零工具调用、文件逐字节不变**。代价见 #23 |
| 23 | **agent 被叫起来却没调 `finish_turn` 时，兜底摘要是假话：「已生成 N 个文件」**（2026-12-11 发现，**未修**，潜伏） | `kernel.mjs` 的 `runTurn` 在 `summary` 为空时兜底成 `已生成 ${n} 个文件`，而 `n` 数的是**工作区里的全部文件**（含从上一版铺进来的），不是"本轮写了几个"。`/run` 落版本的条件同样只看 `Object.keys(result.files).length`，而 `result.files` 也永远是整个工作区。于是「agent 一轮什么都没写」如果真发生，会把上一版原样再存成一个新版本，摘要还是假的。**目前用户撞不到**：不需要动手的三类消息（`question` / `off_scope` / `unclear`）都被门卫在 agent 之前接走，各有回复支路，不进 `runTurn`——真实链路实测（「不用改任何东西…只是想告诉你我很满意」）被判成 `question`，版本号不变。**但 #22 把它从"不可达"变成了"理论可达"**：Boundaries 段现在要求 agent 自己也拒绝，而 agent 拒绝时很可能就不调 `finish_turn`。发现方式：直接调 `runTurn()` 验 Boundaries 段，三次都返回「已生成 3 个文件」，而文件一个字节没动 | 不在本提交修的理由：要改的是 `/run` 的落版本语义（"本轮没改就不落版本"），会牵动 `e2e:no-version` 一整套断言，属于独立的一件事，和门卫误拦混在一起提交会让回滚粒度变差。修的方向：`runTurn` 返回本轮**实际写入**的文件（或 `changed: false` 标记），`/run` 据此决定落不落版本；兜底文案改成如实的一句。验收应当是一条真实链路探针 + 把落版本条件改坏的变异 |

其中 **#2** 值得单独说：这是目前最可能被真实使用撞到的限制。现在的项目对话都不长，所以没有暴露；一旦有人在一个项目里聊上几十轮，每轮都会把整段历史重新发给模型。修起来很简单，但窗口大小需要实测——窗口太小，agent 会忘记自己三轮前定的架构。
