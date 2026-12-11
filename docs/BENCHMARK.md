# 对标调研底稿（Atoms / v0 / Lovable / pi / DSH）

> 2026-12-10 由调研子 agent 产出，lead 逐条对照代码复核后收下。结论已并入 [ARCHITECTURE.md §11](ARCHITECTURE.md)；本文件保留证据与来源，供接手者复查。
> 图例：✅ 有且完整 · ⚠️ 部分/受限 · ❌ 没有。pi 官方无 Web UI，pi 列按 harness 能力记。

## 1. 产品定位

| 产品 | 定位 | 来源 |
|---|---|---|
| Atoms（DeepWisdom） | 面向非技术创业者的 AI 原生创业平台：自然语言→全栈应用 + Atoms Cloud 后端，Team / Engineer / Race 三模式，带发布、域名、版本回溯、可视化编辑 | [atoms.dev](https://atoms.dev/zh/usecases/ai-coding-assistant)、[Design and preview](https://help.atoms.dev/en/articles/12129553-design-and-preview)、[Publish](https://help.atoms.dev/en/articles/12129577-publish-your-project) |
| v0（Vercel） | Vercel 的 AI 编码 agent：GitHub 集成、Projects（多 chat 共享一个 app + 部署/环境变量/域名）、VS Code 式编辑器 | [v0 FAQ](https://v0.app/docs/faqs)、[Projects](https://v0.app/docs/projects)、[Design Mode](https://v0.app/docs/api/v2/guides/design-mode) |
| Lovable | 全栈 AI 开发平台：自然语言→React/TS 应用，内置 Supabase（DB/鉴权/存储）、Stripe、Git 双向同步 | [Welcome](https://docs.lovable.dev/introduction/welcome.md)、[Preview](https://docs.lovable.dev/features/projects/preview.md)、[Version history](https://docs.lovable.dev/features/projects/history.md) |
| pi（Earendil） | 极简可扩展 agent harness，"skips features like sub-agents and plan mode"；官方无 Web UI，只有 npm 库与 CLI/RPC/SDK | [pi.dev](https://pi.dev/)、[coding-agent README](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/README.md) |
| DSH（DeepSeek Harness） | MIT 开源"一切皆插件"编码工作台；`npx @deepseek-ai/dsh web` 起 Web UI | [deepseek.com/harness](https://www.deepseek.com/harness/en/) |

## 2. 功能矩阵（本项目 = `1951b76` 时点）

| # | 能力 | 本项目 | Atoms | v0 | Lovable | pi | DSH |
|---|---|---|---|---|---|---|---|
| C1 | 自然语言→可运行应用 | ✅ 静态 HTML/CSS/JS | ✅ 全栈 | ✅ | ✅ 全栈 | ⚠️ 可写文件 | ⚠️ 改仓库代码 |
| C2 | 实时预览 | ✅ srcdoc iframe | ✅ | ✅ | ✅ | ❌ | ⚠️ browser sidebar |
| C3 | 多轮修改 | ✅ 历史回放 | ✅ | ✅ | ✅ | ✅ | ✅ |
| C4 | 可视化选取修改 | ⚠️ 单元素→文本；选中元素可定位到源码行 | ✅ 工具栏 + 5 草稿 | ✅ Design Mode | ✅ 4 模式 | ❌ | ❌ |
| C5 | 代码查看/编辑 | ✅ 在线编辑存为新版本（纯 textarea，无高亮） | ⚠️ 文件浏览 | ✅ 完整编辑器 | ⚠️ Code mode（付费） | ⚠️ | ✅ |
| C6 | 版本历史/回溯 | ✅ 不可变版本 + 恢复 | ✅ 卡片 + 预览 + 分支 | ⚠️ Git 分支 | ✅ 书签 + diff | ⚠️ 会话树 | ⚠️ worktree/Git |
| C7 | 发布公开链接 | ✅ `/view/<slug>?n=` | ✅ | ✅ | ✅ | ❌ | ❌ |
| C8 | 自定义域名 / 下线 | ❌ | ✅ | ✅ | ✅ | ❌ | ❌ |
| C9 | 意图门卫 / 范围拦截 | ✅ 5 类 fail-closed | ❌ | ❌ | ❌ | ❌ | ⚠️ 审批/权限预设 |
| C9b | 校验闸门（发布前） | ✅ | ⚠️ | ⚠️ | ✅ | ❌ | ❌ |
| C10 | 过程可见 | ✅ 计划/工具/思考流 | ✅ | ✅ | ✅ | ⚠️ JSON 事件流 | ✅ |
| C11 | 角色呈现 | ✅ 5 角色逐条归属 | ✅ Team 5 角色 | ❌ | ❌ | ❌ | ✅ agent team |
| C12 | 中断 / 停止 | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| C12b | 应用数据持久化 | ✅ KV bridge | ✅ Cloud DB | ✅ | ✅ Supabase | ❌ | ❌ |
| C13 | 成品模板 / 示例 | ✅ 4 成品 + 2 需求 | ⚠️ | ⚠️ | ✅ | ❌ | ❌ |
| C14 | 移动端预览 | ⚠️ 桌面/手机两档 | ✅ | ✅ | ✅ 三档 | ❌ | ❌ |
| C15 | 多模型选择 / Race | ⚠️ 竞速 A\|B 已做，但两条 lane 同为 DeepSeek（差异来自采样）；无模型选择 | ✅ Race | ✅ | ✅ | ✅ | ✅ |
| C16 | 多 agent / 团队模式 | ❌ 单会话角色标签 | ✅ Team | ⚠️ | ❌ ❌（明确不做） | ✅ agent team |
| C17 | 子代理 / 计划 / 目标 | ❌ | ⚠️ | ⚠️ | ❌ | ❌ 明确不做 | ✅ |
| C18 | GitHub 同步 / 导出 | ⚠️ 可下载单文件 HTML + 工程 ZIP；无 GitHub 同步 | ✅ | ✅ 双向 | ✅ | ⚠️ gist | ✅ |
| C19 | 后端 / DB / 鉴权 / 支付 | ❌ | ✅ | ✅ | ✅ | ❌ | ❌ |
| C20 | 文件 / 图片上传 | ❌ | ✅ | ✅ | ✅ | ❌ | ✅ |
| C21 | 图片 / 视频生成 | ❌ | ✅ | ❌ | ✅ | ❌ | ❌ |
| C21b | 协作 / 评论 / 分享 | ❌ | ⚠️ | ⚠️ | ✅ | ❌ | ⚠️ |
| C22 | 终端 / Bash | ❌ 白名单无 bash | ❌ | ✅ | ❌ | ✅ | ✅ |
| C22b | 插件 / 扩展 | ❌ | ❌ | ⚠️ | ✅ | ✅ | ✅ 市场 |
| C23 | 调度 / 后台任务 | ❌ | ❌ | ❌ | ❌ | ❌ | ✅ |

## 3. 本项目现状证据（按标识符，`1951b76`；不写行号——`kernel.mjs` / `routes.mjs` 改动频繁，行号一改就错）

- C1/C10：`server/kernel.mjs` 的 `AGENT_TOOLS` / `createAgentSession` + `tools` / 事件监听；`server/routes.mjs` 的 `run` 路由（SSE）
- C2/C14：`web/components/PreviewPane.tsx`（srcdoc iframe + 桌面/手机）
- C3：`server/routes.mjs` 的 run 路由历史回放段（`history` 注入 pi session）
- C4：`server/intent.mjs` 的 `turnMode`；`web/components/ChatPanel.tsx` 的 `pickContext`
- C5：`web/components/CodeView.tsx`（`CodeView` + `drafts` + 存版）；`server/routes.mjs` 的 `POST /projects/:id/versions`；详见 ARCHITECTURE §11.1
- C6：`server/routes.mjs` 的 restore 路由（指针移动 + reseed，**不产生新版本**）
- C7/C8：`server/routes.mjs` 的 publish 路由（重校验 + 422）；无发布记录表、无下线
- C9/C9b：`server/intent.mjs` 的 `classifyIntent` / `guardReply`；`server/validate.mjs` 的 `validateApp`
- C12b：`server/routes.mjs` 的 KV 路由
- C13：`server/seed.mjs` 的 `SHOWCASE` / `TEMPLATES`
- C4（定位）：`web/locate.ts` 的 `locateElement` / `describeLocation`（纯函数，不调模型）；`web/components/CodeView.tsx` 的 `focusLine`；`scripts/test-locate.mjs` 17 项 + `scripts/e2e-locate.mjs` 24 项
- C6（竞速候选）：`server/db.mjs` 的 `addColumnIfMissing` / `addLaneVersion` / `pickLaneVersion`；`versions.lane`
- C15：`server/routes.mjs` 的 race 路由（`RACE_LANES` / `racing` / `raceDir`）；`web/components/RacePanel.tsx`；`scripts/probe-race.mjs` 17 项 + `scripts/e2e-race.mjs` 33 项 + `scripts/e2e-race-ui.mjs` 47 项。多模型选择仍未做：`resolveProvider` 仍是单路由
- C18（导出）：`server/routes.mjs` 的 export 路由 + `renderApp` 的 `mode: 'export'`；`scripts/probe-export.mjs` 37 项（HTML + ZIP 两个端点）。ZIP 见 `server/zip.mjs` 的 `zipFiles` + `scripts/probe-zip.mjs` 22 项 + `scripts/mutate-zip.mjs` 7 个变异；工程文件树的布局/顺序由 `scripts/probe-tree.mjs` 20 项 + `scripts/mutate-tree.mjs` 5 个变异钉住。GitHub 同步未做
- C16–C23（除上述）：`server/kernel.mjs` 的 `resolveProvider`（单路由）；`server/db.mjs` 的四张表
- 皮肤（不在矩阵里，是平台层能力）：`web/styles.css` 顶部四个令牌块 + `web/theme.ts` + `web/components/ThemeSwitch.tsx`（用户能选到什么由它决定）；ARCHITECTURE §11.3

## 4. lead 复核结论

**矩阵属实**，其中一条牵出文档错误：

- README 曾写"恢复本身产生新版本"（L78、L131）。代码事实相反：`restore` 只把 `current_version` 指针移回旧版并把文件写回工作区，**不建新版本**。
- **保留代码，改文档**。理由：恢复后下一轮对话自然产生新版本；若恢复本身也建版本，会出现一份与旧版逐字节相同的多余快照，版本列表被噪音稀释。历史不会丢——旧版本行从未被删除。

## 5. 缺口归类

| 类 | 缺口 | 处置 |
|---|---|---|
| 已做（2026-12-10 凌晨） | 在线改代码并存为新版本（C5）；简单修改不必走完整五步（build/edit）；两套皮肤 × 明暗；发布页署名（C7） | `6407507` / `e2e76e6` / `6b74008`；ARCHITECTURE §11.1–11.4 |
| 已做（2026-12-10 夜间） | 竞速 A\|B 并行生成与采用（C15 的 Race 部分）；选中元素 → 源码行定位（C4）；下载单文件 HTML（C18 的导出部分）；测试共用 CDP 传输层；停止 = 服务端真取消；空产出一轮有明确反馈 | `6b1747f` / `7d0ba7f` / `c788211` / `7d4c94d`；`probe:race` 17 · `e2e:race` 33 · `e2e:race-ui` 47 · `test:locate` 17 · `e2e:locate` 24 · `probe:export` 18 |
| 已做（2026-12-10 深夜 → 12-11） | 工程 ZIP 导出 + 代码视图文件树（C18 的下载部分）；门卫阶段停止 = 真取消（停止语义的收尾） | `c07778e` / 门卫修复见提交记录；`probe:zip` 22 · `mutate:zip` 7 · `probe:tree` 20 · `mutate:tree` 5 · `e2e:stop` 45（两阶段）· `probe:gate-stop` 7 · `mutate:gate-stop` 4 |
| 仍缺 | 模型选择 / 多模型竞速（C15 的另一半）：两条 lane 现在同为 DeepSeek | 等网关侧有第二个稳定模型；`resolveProvider` 加第二个 provider 即可，lane 结构不用改 |
| 候补（没做完就留到之后） | 生成应用的服务端数据 API | 要改产物模型（现在只有 KV 桥）。（ZIP 导出已做完：不压缩的 zip 不需要新依赖，见 ARCHITECTURE §11.17） |
| 明确不做（定位决定） | 账号/协作/组织（G7）、后端/DB/鉴权/支付生成（G4）、Bash/终端（G9）、插件市场与调度（G8） | 写进否决理由 |
| 依赖外部服务，不在笔试范围 | 域名/下线（G3）、GitHub 同步（G5）、图片/视频生成（G4b） | 记入路线图 |
