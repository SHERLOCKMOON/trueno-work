# TruenoWork — 智能体驱动的网页应用生成器

> 笔试作品。用一句话描述需求，智能体（pi coding agent 内核 + DeepSeek）在工作区里写出
> `index.html / styles.css / app.js`，右侧实时预览、可回溯版本、一键发布公开链接。
> 生成的小应用有真实的持久化（localStorage 桥接到服务端 SQLite），刷新 / 换设备不丢数据。
> 对标 Atoms（笔试题面称 "Atoms Demo"，平台名定为 TruenoWork）。

- 公开 Demo：`http://47.243.179.110:8787`（本机运行见第 1 节；`docker-compose.local.yml` 可起一个 `:8788` 验收实例）
- 仓库：`trueno_work/`（本目录）
- 架构文档：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)（系统怎么工作、为什么这样设计）；对标底稿：[docs/BENCHMARK.md](docs/BENCHMARK.md)

---

## 1. 五分钟跑起来

```bash
cd trueno_work
npm ci
cp .env.example .env          # 填 DEEPSEEK_API_KEY（或本地网关的 DSH_NEWAPI_KEY）
npm run build                 # 构建前端到 web/dist
npm start                     # http://localhost:8787
```

要求 Node ≥ 22.13（用了内置 `node:sqlite`，无原生编译）。开发时 `npm run dev`（后端 watch）+ `npm run dev:web`（Vite :5173，代理 /api）。

第一次打开首页：上面是 4 张「从成品开始」卡（番茄钟 / 数据面板 / 看板 / 待办清单，缩略图是真实渲染，点开 <50ms 出 v1，再用对话改），
下面「我的应用」里有一个内置的「习惯打卡」示例项目（`server/seed.mjs`，两个版本），点进去能体验预览 / 版本 / 发布，不用先等一次生成。

**部署到公网（阿里云轻量 / 任何有 Docker 或 Node 22 的 Linux）**：

```bash
node scripts/deploy.mjs root@<公网IP>              # 有 docker compose：compose build + up（容器内构建）
node scripts/deploy.mjs root@<公网IP> --no-docker  # 兜底：宿主机 npm ci + build + nohup
```

脚本会先跑 `scan:secrets` 闸门、要求工作区干净、把 `.env` 单独 scp（key 不进 tar / 命令行 / 日志），
远端原子换目录、等 health、最后**从本机走公网 IP** 验证 `/api/health` 和 `/`。
公网不通而远端 localhost 通 → 去阿里云控制台「防火墙」放行 TCP 8787（轻量服务器默认只开 22/80/443）。
细节见 `scripts/deploy.mjs` / `scripts/deploy-remote.sh` 头部注释。

**本机先验一遍 Docker 镜像（不用服务器）**：

```bash
docker compose -f docker-compose.yml -f docker-compose.local.yml up -d --build   # http://localhost:8788
docker compose -f docker-compose.yml -f docker-compose.local.yml down -v          # 收尾
```

`docker-compose.local.yml` 只覆盖两处：端口 `8788`（不撞本机开发实例）和数据目录 `./data-local-deploy`（不碰 `data/` 里的真实项目）。
这是和服务器上**同一个 Dockerfile、同一个镜像**，所以镜像能不能 build、容器里的 node 用户能不能写挂载卷、重启后数据在不在，都能在本机先验。
验收时可以给脚本指端口和工作目录（两个变量都跟上 server 的）：`BASE_URL=http://127.0.0.1:8788 ATOMS_WORK_DIR=./data-local-deploy/work npm run e2e:showcase` → 31/31。
2026-12-09 本机 Docker Desktop 28.0.1 实测：首次构建约 3.5 分钟（拉 `node:22-bookworm-slim` + `npm ci` + vite build），镜像 761 MB，容器 2s 内 health、Docker 自身 HEALTHCHECK `healthy`，`docker restart` 后项目与版本仍在（数据在挂载卷上）。容器内跑一轮真实生成 14.0s：工具集 == 白名单、无 bash、`assets/empty.svg` 进版本、发布页 svg 内联为 data URI。
   **用最终提交重建（`bb0c2d3`，2026-12-10 16:24）**：`docker compose … build` 4 分 21 秒（`npm ci` 层缓存命中，vite 构建 0.8s），镜像 `60ffb0839d0a` 761 MB；容器启动 8s 内 `/api/health` ok、Docker HEALTHCHECK `healthy`。对 `:8788` 跑了 5 个不调模型的 REST 探针全过：`probe:publish` 24/24 · `probe:gate` 19/19 · `probe:export` 18/18 · `probe:save` 25/25 · `probe:race` 17 通过 / 0 失败 / 2 跳过；容器数据卷里原有的 3 个项目完好、无临时项目残留。这一轮没有在容器里重跑真实生成（上面那轮 14.0s 的记录是旧镜像上的；代码路径与开发实例同一份，开发实例上 10 个真实模型 e2e 套件刚全过）。
   **用最终提交重建（`5092033`，2026-12-11 11:40）**：镜像 `4f51c21a725c` 761 MB，`docker compose … build` 131 秒；容器 `running/healthy`，`/api/health` 一次即通。**镜像内的 `server/*.mjs` 与提交 `5092033` 里的逐字节相同**（在容器内用 `sha256sum` 比对 `intent.mjs` / `routes.mjs` / `kernel.mjs` / `zip.mjs` 4 个文件，与 `git show 5092033:<f>` 的哈希全一致；对照——上一版镜像在这一步报的是"不同"，而且没有 `zip.mjs`）。数据卷重建前后一致：3 个项目 / 6 个版本 / 36 条消息，完整性 `ok`，7 个工作区文件哈希不变。对 `:8788` 跑 6 个不调模型的套件全过：`probe:publish` 24 · `probe:gate-api` 19 · `probe:export` 37 · `probe:save` 25 · `probe:race` 17（2 跳过）· `probe:tree` 20（真浏览器）。**并在容器里真跑了一轮生成**：`e2e:showcase` 31/31（真调模型，v1 → 改一轮得 v2 → `DELETE → 200`），跑完 `/api/health` 的 `toolsOk: true`、工具表 == 白名单 6 个、无 shell 工具；数据卷回到 3 / 6 / 36、7 个文件，无临时项目残留。

**验收脚本**（需要本机 Chrome；会真的调一次模型，约 30s）：

```bash
npm run check                 # 类型闸门 + 检查器自测 + 工具白名单闸门（tsc --noEmit + 非 ASCII 扫描 / check-syntax 状态机自测 10 例 / check-tools：pi 暴露给模型的工具集必须 == AGENT_TOOLS）。注意 npm run build 只转译不查类型，类型错误只有这里抓得到
npm start &                  # 另开终端，服务在 8787
npm run e2e                  # 87 项检查：首页→生成→预览/代码/素材切换→KV 桥→可视化选取(含设计师归属)→发布→回放→多轮(思考流/Markdown/架构卡)→门卫→清理，末尾断言运行中服务实际暴露的工具集 == 白名单
npm run e2e:showcase         # 31 项检查：成品模板→秒开 v1→在成品上迭代出 v2→DELETE 清磁盘
npm run probe:tools          # 29 项：边界的能力证据（点名 bash / 无关键词诱饵 / 干净需求→pi 会话实际工具集 == 白名单）
npm run probe:gate           # 19 项：意图门卫 API（分类 / 拦截 / 不产生版本 / 落库 / 设计模式归属不绕过门卫）
npm run probe:intent         # 24 项：分类器单测（含糊 / 越界 / 注入 / 合理请求 / 出错按 unclear）+ 空产出文案 4 条断言；进程内直调模型，脚本自带 --env-file=.env
npm run probe:save           # 25 项：手动存版 API（400 / 422 / 409 / 落库形状 / 下一轮 agent 读到手改内容）+ build vs edit 轮耗时
npm run e2e:save             # 30 项：真浏览器在线编辑（改 → 存 → 版本 +1 → 不跳预览 → agent 下一轮基于手改）
npm run e2e:edit             # 10 项：真浏览器发一句修改需求 → edit 轮（不出计划卡）→ 出新版本 → 跳到预览
npm run probe:export         # 37 项：导出 HTML API（单文件、CSS/JS 内联、svg 转 data URI、无外链、文件名、404）
npm run probe:zip           # 22 项：ZIP 字节格式（本地头 / 中央头 / EOCD、UTF-8 文件名标志、目录项在前、固定日期）+ 两个导出入口的一致性
npm run mutate:zip          # 7：逐个把 ZIP 写入器的 7 处改坏，每处恰好红对应断言
npm run probe:tree          # 20 项：代码视图的工程文件树（真浏览器量 DOM：目录 / 文件、二级缩进、顺序、折叠）
npm run mutate:tree         # 5：把文件树的 5 处规则改坏，每处红对应断言，收尾在真实源码上重建
npm run probe:gate-stop     # 7 项：门卫阶段停止（桩模型，不调真实模型）——用户取消 vs 自己的超时 必须走不同结果
npm run mutate:gate-stop    # 4/4：把「取消来源判别」改坏，恰好红对应断言
npm run probe:gate-chat     # 20 项：门卫的「产品 vs 对话」边界——「做一个AI聊天工具」等 8 条必须放行、「我们来聊天」等 6 条必须拦、「继续做聊天应用」等 4 条不被寒暄/注入正则误伤；每条 ×3 全一致才过
npm run mutate:gate-chat    # 3：把 prompt 退回旧写法（必须红）/ 只拆一半（两半互为冗余，不该红），收尾逐字节复原 intent.mjs
npm run e2e:gate-chat       # 14 项：建临时项目 → 真跑「做一个AI聊天工具」→ 落版本且文件像聊天界面 → agent 的总结里**单独说明**回复不是真实模型 → 锁释放 → 删项目。默认打本地 8787，可传 BASE 覆盖
npm run test:locate          # 17 项：元素路径 → 源码行的纯函数单测（id / class / nth-of-type 平局 / 脚本生成 / 歧义）
npm run e2e:locate           # 24 项：真浏览器，在沙箱 iframe 里点元素 → chip 带行号 → 跳代码视图闪行 → 刷新保持
npm run probe:race           # 17 项 + 2 跳过：竞速 API（409 互斥 / lane 版本不动 current_version / 采用 / 回放形状）；跳过的 2 项需模型
npm run e2e:race             # 33 项：真调模型跑一次竞速 → 两个不同产物 → 采用 B → 当前版本 = B
npm run probe:restart        # 7 项：起独立实例验证"重启归零"（残留 running 归 idle / idle 不动 / 启动后不再清）；不调模型、不碰开发库
npm run e2e:race-ui          # 47 项：真浏览器竞速全流程（开关 → 并排两列实时过程 → 采用 → 不弹回预览 → 刷新保持）；每跑一次 = 两个真实模型会话
npm run e2e:no-version       # 17 项：真浏览器 + fetch 垫片回放 SSE（不调模型）：agent 没产出文件时给一句说明 +「没产出新版本」标签，刷新后还在；收尾后实时区不残留
npm run e2e:stop             # 45 项，两阶段：真浏览器 + 真实轮次。A 阶段在门卫还在分类时点「停止」（此时 intent=0、没有任何工具事件）；B 阶段等第一张工具卡出现后再点（intent=1）。两阶段都断言：只落一条「已停止」气泡、不落版本、文件逐字节不变、输入框解锁
npm run check:contrast       # 皮肤闸门：224 组对比度 + 字面颜色扫描（styles.css 和 web/css/ 下的规则文件都扫）；再跑 7 种缺陷注入，每种必须恰好抓到一次
npm run e2e:theme            # 22 项：真浏览器「主题」下拉——四组合（两皮肤 × 明暗）计算样式、色样取值 = 对应令牌、刷新保持、脏值回默认、菜单开合（点选/外点/Esc/Tab 离开）、焦点归还、↑↓ Enter、顶栏与「发布」等高不溢出
npm run probe:publish        # 24 项：公开页署名条契约（在 /view 上、不在预览上、404 带品牌、?n= 钉旧版）——纯 REST 不调模型
npm run e2e:credit           # 15 项：真 Chrome + 敌意全局 CSS，证明署名条宿主没被藏、字色没被置透明、手机视口不溢出
npm run scan:secrets         # 推送前闸门：扫 git 全历史 + 工作区 + dist，确认 .env 里的 key 没进任何会被推送的字节
node scripts/shoot-docs.mjs  # 生成 docs/screens/*.png（界面截图，不入库）：真跑 agent，建临时项目，结束时删；素材图要求那一版真有 assets/*.svg 且视图渲染出卡片，设计图要求页面出现「设计师」卡，否则报错
node scripts/shoot-docs-v2.mjs  # 生成 docs/screens/*.png 全部 13 张（不入库）：每个工作流建临时项目、真跑 agent、结束即删；逐张检查 PNG 头与尺寸并打印判定表。ONLY=<正则> 只跑匹配的工作流
```

## 2. 它能做什么（已验证的能力）

| 能力 | 说明 | 怎么验证的 |
|---|---|---|
| 自然语言 → 可运行应用 | 首页输入一句话，agent 规划 → 写文件 → 自检 → 修正（≤2 轮）→ 产出 v1；首轮实测 53.0s（含思考过程；界面不承诺更短的数字），之后的修改轮 3.7–4.5s | e2e「version appears after run」；耗时见 `probe:save` 末两项 |
| 意图门卫 | 每条消息先分类 `build / edit / question / unclear / off_scope`：只有前两种进 agent；含糊的回一句"想改哪里"，越界的（讲笑话 / 装依赖 / 起服务器）回一句"平台只做什么"、不动 agent、不产生版本；分类器出错或超时按 `unclear` 处理（宁可多问一句，不误操作）。回复带「没动手 · 原因」标签，刷新后还在。**边界按「用户要什么」判，不按句子里的名词判**：「做一个AI聊天工具」是做一个产品 → 放行；「我们来聊天 / 扮演一个角色」是要平台陪聊 → 拦（曾经两件事混在一起，聊天类应用被误拦，见 `docs/issue-gate-blocks-chat-app.md`） | `probe:intent` 24/24（分类器 + 空产出文案）· `probe:gate` 19/19（API：拦截不产生版本 / 落库顺序 / 设计模式不绕过门卫）· `probe:gate-chat` 20/20（产品 vs 对话，每条 ×3）· `mutate:gate-chat` 3/3（退回旧 prompt 必红）· `e2e:gate-chat` 14/14（聊天应用真生成）· `probe:tools` 29/29（边界的能力证据）· e2e「off-scope prompt gets a guarded reply」等 8 项 |
| 角色呈现 | 同一个 agent 按"此刻在做什么"归属到五个角色：产品经理（需求 / 计划）· 架构师（文件结构）· 工程师（写码）· 质检（校验，粉色）· 设计师（在预览里点选元素后的视觉打磨轮，橙色）。归属由服务端判定并随消息落库，刷新后回放一致 | e2e「pick-prefixed turn attributes file tools to 设计师 (live)」+「intent event persisted with mode=design」；`shoot-docs` 2d 段断言页面出现设计师卡 |
| 过程可见 | 左侧对话流实时显示 agent 的**思考过程**（流式、完成后折叠可回看）、每个工具调用（文件名 / 行数 / 校验结果）、耗时；agent 回复按 **Markdown** 渲染；架构报告默认展开，一键「调整架构」把要点带回输入框 | e2e「thinking text rendered」+「markdown rendered」+「调整架构 prefills」 |
| 实时预览 | 生成完右侧 iframe 立即可用；预览 / 代码 / 素材三视图见下行 | e2e「preview iframe loads」 |
| 工作台三视图 | 右栏 **预览 / 代码 / 素材** 切换（对标 Atoms Preview / Code / Assets，视图选择记在 sessionStorage）：预览带「桌面 / 手机」宽度切换（390px）；**代码是在线编辑器**（文件 tab、可编辑、未保存圆点、「存为新版本」）；素材列出 agent 写的 `assets/*.svg`，点开看原图 | e2e 视图切换 6 项 + 「桌面 / 手机」3 项 + 刷新后视图记忆 1 项（含 iframe 不塌陷的真实尺寸守卫）；编辑另见下行 |
| **在线改代码存为新版本** | 对标 Atoms / v0 / Lovable 的在线编辑：在代码视图直接改，「存为新版本」把整份文件集过一遍 `validateApp`，通过才落成一个新版本（`model: manual`），agent 下一轮以它为基线；有校验错误 422 拒绝并存不进去；agent 运行中 / 看历史版本 / 还没有 v1 时锁定编辑；**手动存版不跳到预览**（连续改几个文件的人正停在代码页），agent 存版才跳。早先的判断"在线编辑必然造成代码与对话不一致"是错的：存成一个版本、让 agent 以它为基线，就一致了 | `e2e:save` 30 项（真浏览器：编辑 → 保存 → 版本 +1 → agent 下一轮 `read` 到手改内容）· `probe:save` 25 项（API：400 / 422 / 409 / 落库形状） |
| **build / edit 双模式** | 首轮走完整五步（brief → 架构 → 实现 → 校验 → 结束），之后每轮走三步（读+改最小变更 → 必过校验 → 结束），不再对"把按钮改成蓝色"弹两张计划卡 | 实测 edit 轮 10.0s、0 计划事件；build 轮 53.0s（`probe:save` 末两项） |
| **两套皮肤 × 明暗外观** | 方案一（暖纸 + 赭橙）/ 方案二（冷灰 + 朱红），各有浅色和深色；入口是**一个「主题」按钮**，点开下拉四个组合任意选（带色样预览，键盘 ↑↓ Enter / Esc 可用）；首页 hero 和工作台顶栏都有，刷新后记得；生成出来的应用**永远浅色**，不随平台变暗 | `check:contrast` 224 组对比度 + 字面颜色扫描（`web/styles.css` + `web/css/*.css` 全扫）；`check-contrast.mutations.mjs` 往 CSS 注入 7 种缺陷要求每种恰好抓到一次（7/7，其中一种打在拆出去的 `race.css` 上）；`e2e:theme` 22 项（真浏览器四组合计算样式、色样 = 对应令牌、刷新保持、脏值回默认、菜单开合/焦点/键盘、顶栏与「发布」等高不溢出） |
| SVG 素材链路 | agent 用 `write` 画 `assets/x.svg` → 进版本快照 → 下一轮 seed 回工作区（agent 能看到并改）→ 预览与发布页内联为 data URI，产物仍是单文档零外链 | 真实两轮：第一轮写 `sun.svg`，第二轮 agent `read` 到它后改画 `moon.svg`，两轮 28s；`scripts/shoot-docs.mjs` 的 2c 段断言数据层有 svg 且素材视图出卡片 |
| 可视化选取 | 点「✦ 选取」后在预览里点选元素，元素路径（`body > #pick-me`）/ 标签 / 文本以 chip 附在输入框上，随下一句 prompt 一起发给 agent，不用手动描述"改哪个"；Esc 取消 | e2e「clicked 选取 toggle」起 10 项（含鼠标点穿 opaque iframe、选取态点击不泄漏到应用 handler） |
| **选取元素 → 源码行** | 选中的元素 chip 直接标出它在源码里的位置（`index.html:13 ↘`），点一下切到代码视图、滚到那一行并闪一下；定位是确定性的（解析元素路径打分），**不调模型**；定位不到就明说原因（脚本生成的元素 / 源码里有多个无法区分 / 没有标记），不猜一个行号 | `test:locate` 17/17（纯函数）· `e2e:locate` 24/24（真浏览器：点穿 iframe → chip 带行号 → 跳转闪行 → 刷新保持） |
| **竞速 A\|B** | 拿不准要哪种时，打开「竞速」再发：同一句需求并行生成两个方案，右栏并排实时预览各自的过程和产物，比完点「采用」；**竞速不替用户做决定**——没采用之前当前版本不动，两个候选都留在版本列表里（之后还能反悔恢复另一个） | `probe:race` 17 通过 / 0 失败 · `e2e:race` 33/33（API）· `e2e:race-ui` 47/47（真浏览器：开关 → 并排两列 → 实时片段 → 采用 → 刷新保持） |
| 多轮修改 | 继续对话 = 在当前版本上改（工作区从上一版快照恢复），每个回合一个新版本 | 手测 |
| **停止（服务端真取消）** | 一轮跑着的时候输入框位置是「停止」按钮。点下去服务端**真的不再往下跑**：写到一半的内容丢弃，不落成版本，当前应用还是停止前的那个；对话里留一条「已停止」气泡（刷新后还在，不会显得"我发了消息什么都没发生"）；等按钮变回发送就可以继续。关掉标签页等同点停止 | `e2e:stop` 22 项（真浏览器 + 一次真实轮次，1.2s 后掐断：点之前服务端确在 `running`、点之后版本号和版本数不变、恰好一条「已停止」气泡、刷新后气泡仍在）。把服务端的中止分支禁掉 → 恰好 7 项变红 |
| 版本回溯 | 版本列表不可变快照，任何一版可「恢复为当前」（恢复只移动当前指针并把文件写回工作区，不新建版本；旧版本行从不删除，历史不丢） | API |
| 持久化 | 生成应用的 `localStorage` 被桥接到服务端：项目 KV 表；下次渲染时内联回 HTML，所以刷新/换浏览器数据都在 | e2e「KV bridge」3 项 |
| 发布 | 生成 `/view/<slug>` 公开链接，无需登录；访客的数据存在访客自己的浏览器；右下角带平台署名条（shadow DOM，应用样式影响不到） | e2e「public page reachable」；`probe:publish` 24 + `e2e:credit` 15 |
| 下载 HTML | 发布对话框里「下载 HTML」得到**一个**自包含文件（`<slug>-vN.html`）：CSS / JS 内联、svg 转 data URI、无外链，双击即开；和预览、公开页走同一个渲染函数，所以三处不会长得不一样 | `probe:export` 18/18（单文件 / 无外链 / 文件名 / 历史版本 `?n=` / 404） |
| 成品模板 | 首页 4 个真实产物（番茄钟 / 数据面板 / 看板 / 待办清单），点击秒开 v1（不跑 agent，实测 39–46ms），再对话迭代；一句话需求模板（记账本 / 习惯打卡）降为次级入口 | 本机实测 POST ×5 + `npm run e2e:showcase`（迭代出 v2） |
| 产物设计规范 | 系统提示里 6 条可执行规则（底色 / 字体栈 / 白卡 / 单一强调色 / hover+active+空状态+过渡 / 禁 emoji 图标+`alert()`），A/B 同一 prompt 各 2 次：旧提示 5/9、4–6 波动 → 新提示 8/9、8–8 稳定 | 见 §4 两条取舍的数字 |
| 安全边界 | agent 的工具集是硬白名单 `read / write / edit` + 三个自定义工具，**不含 bash**（`createAgentSession({ tools })`）；这道边界曾经失效过——传了 pi SDK 不认的参数名 `allowedToolNames`，被静默丢弃，e2e 全绿但 agent 实际有 bash——现在的检查分两层：**声明层** `npm run check`（进程内断言 registry == 白名单）+ e2e 末尾断言 `/api/health` 报的工具集 == 白名单；**能力层** `npm run probe:tools`：真发请求，断言越界的零工具调用、干净的需求放行后 pi 会话**实际暴露**的工具集 == 白名单（health 的 `tools` 只是"上次暴露了什么"的声明，新起服务上是 `null`，不能当能力证据）。意图门卫是额外一层（省 token、防误操作），不是边界本身。生成的应用跑在 `sandbox="allow-scripts"` 的 opaque origin iframe 里，无法访问父页面；postMessage 校验 `event.source` | `npm run check` + `probe:tools` 29/29 + e2e「live server exposes exactly the agent tool allowlist (no bash)」+「source verified」 |
| 无登录 | 单机单用户模型，注册即用，零账号 | — |

## 3. 架构

```
浏览器 (React 19 SPA, hash 路由)
  │  /api/*  JSON + SSE(run)
  ▼
Express 5 (单进程)  ── 静态托管 web/dist
  ├─ routes.mjs     项目 / 版本 / run(SSE) / KV / 预览 HTML / 发布
  ├─ kernel.mjs     pi coding agent 封装：工具白名单、自定义工具、系统提示、事件→SSE
  ├─ validate.mjs   产物校验（HTML 结构、脚本语法、体积上限）
  ├─ publish.mjs    预览/公开页 HTML 渲染（服务端内联 css/js + KV 引导脚本）
  ├─ db.mjs         node:sqlite：projects / versions / messages / kv
  └─ seed.mjs       一句话需求模板（2 个）+ 成品模板加载器（server/showcase/*.json，启动校验，坏文件跳过）+ 首次启动放一个示例项目
        │
        ▼  pi session（cwd = data/work/<projectId>）
   DeepSeek API（或任意 OpenAI-compatible 网关）
```

**一个生成回合的流水线**（`routes.mjs` → `kernel.mjs`）：

1. `POST /projects/:id/run` 建 SSE；把当前版本快照恢复到工作区；历史对话注入 pi session。
2. pi 按 `report_plan(brief)` → `report_plan(architecture)` → `write/edit` → `validate_app` → `finish_turn(summary)`
   的顺序工作；`validate_app` 失败时系统提示要求修正，最多 2 轮。**这是首轮（build）**；项目有了版本之后走 edit 模式：
   读+改最小变更 → 必过 `validate_app` → `finish_turn`，不强制报计划（`kernel.mjs` 的 `HOW_TO_WORK`，模式在 `routes.mjs` 的 run 路由里选）。
3. 工作区文件进 `versions` 表（不可变），`projects.current_version` 指针前移。
4. 前端收到 `version` 事件后拉预览 HTML（`GET /projects/:id/preview?n=`），iframe `srcdoc` 渲染。

**KV 桥**（`publish.mjs` 的 `renderBootstrap` + `web/components/PreviewPane.tsx`）：

- 渲染时 `var mem = __KV__ || {}` 内联，iframe 里的 `localStorage` shim 优先读 `mem`，再回退真实 localStorage。
- 写操作 `postMessage({type:'atoms:kv', key, value})` → 父页校验 `event.source === iframe.contentWindow` → `PUT /projects/:id/kv/:key`。
- 公开页（`MODE === 'public'`）不发消息，只用访客浏览器自己的 localStorage。

## 4. 关键取舍

- **内核用真 pi，不用自己写 agent loop。** `@mariozechner/pi-coding-agent` 是 npm 依赖（0.73.1），
  我们只做封装：`createAgentSession` + 显式 `tools` 白名单 + 3 个自定义工具（`report_plan` / `validate_app` / `finish_turn`）。
  理由：工具调用、重试、流式事件这些最容易出错的底层逻辑交给经过大量使用的内核，demo 的工程量集中在产品层。
  注意白名单走的是 `tools`，**不是** `allowedToolNames`——后者在 0.73.1 里被静默忽略，曾经因此让 agent 跑过一次 `bash`（见 ARCHITECTURE §4）。
- **产物是静态三件套，不是 React 工程。** 一个 6–8h 的 demo，生成物的可预览性 > 工程完备性。静态文件
  可以直接 `srcdoc` 渲染、服务端内联、发布页零依赖。代价：没有构建期类型检查；体积上限由校验器的硬限制兜底
  （≤12 个文件、单文件 ≤400KB），提示词里只对 SVG 提了"约 80 行以内"的软建议。
- **单进程 + SQLite，不引入 Redis/消息队列。** 一个 `running` Set 做并发互斥（同项目 409），SSE 用
  Express 原生 `res.write`。够用、可部署在一台轻量服务器上。
- **不登录、不做多用户。** 需求明确 "no signup"；代价是任何人都能删任何项目——demo 范围内接受，
  真要上线加一层 session cookie + `projects.owner` 即可，API 形状不变。
- **不给 agent bash。** bash 是最大安全缺口，而且生成静态页不需要它。`validate_app` 作为自定义工具替代
  "跑一下看看"的反馈回路。
- **恢复版本不新建版本。** 版本不可变，`restore` 只把当前指针移到旧版并把文件写回工作区；下一轮对话才产生新版本。
  若恢复本身也建版本，列表里会多出一份与旧版逐字节相同的快照。旧版本行从不删除，历史完整可回溯。
- **产物有一套设计规范，平台壳不跟它同色。** `kernel.mjs` 系统提示里把"visually polished"这句空话换成了具体值
  （底色 `#f6f7fb` + 一处 radial 柔光、`system-ui` 字体栈不加载 web 字体、12px 白卡、单一强调色、禁 `alert()`/emoji 图标）。
  这些值不是我定的，是统计了 9 个真实产物发现模型**已经自发收敛**到这套（7/9 用同一个底色套路、靛蓝 `#4f46e5` 出现 10 次），
  只是把共识写明让剩下 30% 不跑偏。A/B 同一 prompt 各跑 2 次：旧提示 5/9、4–6 波动；新提示 8/9、8–8 稳定——
  底色 0/2→2/2、`alert/confirm` 1/2→0/2、emoji 图标 2/2→0/2。强调色有意不锁死（"选一个适合主题的"）。
  平台壳保持暖调 `#f6f5f3` + 橙 `#e8590c`：壳是工作台、产物是画布，同色就分不清边界（Figma 深灰 UI 不影响画稿）。
  **别"统一"它们。**
- **模板是预置成品，不是 prompt 快捷方式。** 首页「从模板开始」原来是 4 个文字按钮，点一下重新让模型生成：
  10–30s、每次结果不同、点之前不知道会得到什么（`description` 字段甚至不存在，渲染成空 span）。
  现在模板 = 从真实产物固化的 v1（`server/showcase/*.json`），点一下秒开，用户在成品上对话迭代。
  代价：模板内容不随模型进步自动更新，要人工挑好的产物固化进去——Atmos/Lovable 的模板也是这么做的。

## 5. 目录

```
server/        后端：index / env / db / routes / kernel(pi 集成) / intent(门卫) / validate(QA) / publish(署名条) / seed(成品模板)
web/           React SPA：App / hooks / api / types / locate(元素→源码行，纯函数) / theme / brand + components×11 + styles.css + css/{code-editor,race}.css
scripts/
  check-syntax.mjs       提交前闸门：node --check + 非 ASCII 字符扫描 + tsc --noEmit
  check-tools.mjs        工具白名单闸门：用自己的 createAgentSession 实例断言 pi 暴露的 registry/active == AGENT_TOOLS、无 shell 工具；--live 再断言运行中服务 /api/health 的 toolsOk
  check-contrast.mjs     皮肤闸门：对比度 + 字面颜色扫描（含 web/css/）；check-contrast.mutations.mjs 注入 7 种缺陷验证闸门真能抓到
  key-leak-scan.mjs      推送前闸门：扫 git 全历史 + 工作区 + dist，确认 .env 里的 key 没进任何会被推送的字节
  lib/cdp.mjs            浏览器 e2e 共用的 CDP 传输层（含沙箱 iframe 的子 target 附加与上下文生命周期）；新写浏览器 e2e 一律用它
  e2e-browser.mjs        无头 Chrome CDP 验收（87 项），结束时清理测试项目（若该项目的 run 还没结束，服务端返回 409，会残留一个「e2e 桥探针」，可手动删）
  e2e-showcase.mjs / e2e-save-edit.mjs / e2e-edit-turn.mjs / e2e-theme.mjs / e2e-credit.mjs / e2e-locate.mjs / e2e-race-ui.mjs   分项真浏览器验收，见 §1 命令块的项数
  probe-intent.mjs       意图分类器探针（24 项）：规则层 + 模型层 + 出错按 unclear + 空产出文案
  probe-gate-api.mjs     意图门卫 API 探针（19 项）：拦截 / 放行 / 落库顺序 / 设计模式归属不绕过门卫
  probe-tools.mjs        工具边界的能力探针（29 项）：点名 bash / 无关键词诱饵 / 干净需求 → pi 会话实际工具集 == 白名单
  probe-save-edit.mjs / probe-export.mjs / probe-publish.mjs / probe-race.mjs   分项 REST 探针（25 / 18 / 24 / 17+2 项）
  probe-restart.mjs                                                              重启归零探针（7 项；独立数据目录 + 独立端口 :8792 的子进程实例）
  test-locate.mjs        元素 → 源码行定位的纯函数单测（17 项）
  e2e-race.mjs           竞速 REST 端到端（33 项，真调模型）
  shoot-docs.mjs         界面截图（真跑 agent，建临时项目，结束时删；产物 docs/screens/*.png 不入库）
  build.mjs              vite 构建包装：TEMP 指到项目内 + 成功后才清旧 hash（vite 失败不会把线上首页打成 500）
  deploy.mjs             本机侧部署：闸门 → tar → scp(.env 单独) → ssh 调 deploy-remote.sh → 公网验证
  deploy-remote.sh       远端侧：探 docker → compose 或裸 node，原子换目录，等 health
  smoke-deepseek.mjs     DeepSeek 连通性冒烟
Dockerfile / docker-compose.yml   容器化部署用；docker-compose.local.yml 叠加层起本机验收实例（:8788，数据卷 ./data-local-deploy，镜像构建已在 Docker Desktop 实测）
.env.example
```

## 6. 当前进度与已知缺口

**完成**：核心链路（生成 / 预览 / 多轮 / 版本 / 发布 / 持久化）全部可用。最新全量回归见下方「验证记录（2026-12-11，全量回归 29 个套件）」。
**意图门卫 + 五个角色（含设计师模式）+ 工具边界能力探针**：提交 `75a6d16`。探针：`probe:intent` 20/20（当时 20 项，现为 24 项，见下方最新记录）· `probe:gate` 19/19 · `probe:tools` 29/29。门卫的两个 fail-closed 决定和"声明 ≠ 能力"的教训见 [docs/DESIGN-NOTES.md](docs/DESIGN-NOTES.md) §1 / §2。
**工作台三视图（预览 / 代码 / 素材）+ SVG 素材链路 + 工具白名单修复**：见 §2 表「工作台三视图」「SVG 素材链路」「安全边界」三行；两个根因的完整复盘在 [docs/DESIGN-NOTES.md](docs/DESIGN-NOTES.md) §2「踩过的坑」。
**扩展能力（≥1 项）**：版本回溯 + 公开页分享（见上表）。
**可视化选取**：已完成（见 §2 表），提交 `8e81720`。
**思考流 + Markdown + 架构审查卡**：提交 `36f34f5`。
**成品模板 + 产物设计规范**：提交 `7bf7689`（`npm run e2e:showcase`）。
**在线改代码存为新版本 + build/edit 双模式**：提交 `6407507`（`e2e:save` 30/30 · `probe:save` 25/25）。
**两套皮肤 × 明暗外观**：提交 `e2e76e6`（`check:contrast` 224/224 + 变异 6/6 · `e2e:theme` 13/13）。早先"代码视图只读"的判断已推翻，理由见 ARCHITECTURE §11.1。
**「主题」下拉（两组分段控件合一）**：用户要的——「皮肤 方案一/方案二」+「外观 浅色/深色」两个开关合成一个「主题」按钮，点开四个组合任意选。状态模型不动（仍是 `<html data-skin data-theme>` + 两个存储键，老用户的选择原样保留），只换入口；色样不抄令牌值，靠色样元素自带 `data-skin/data-theme` 直接命中顶部四个令牌块。`e2e:theme` 重写为 22/22。
**发布页署名条 + 发布对话框「下载 HTML」**：提交 `6b74008` / `6b1747f`（`probe:publish` 24 · `e2e:credit` 15 · `probe:export` 18）。导出和预览走同一个 `renderApp`。当时否决了 ZIP（理由：要新依赖）——**这个结论已被推翻**，ZIP 已做，见下一条。
**竞速 A|B + 选取元素定位源码 + 共享 CDP 测试传输层**：提交 `7d0ba7f`（`probe:race` 17 · `e2e:race` 33 · `e2e:race-ui` 47 · `test:locate` 17 · `e2e:locate` 24）。竞速的浏览器 e2e 抓到一个只有真人操作才会撞上的 bug：点「采用」后被弹回预览页——修法与理由见 ARCHITECTURE。
**agent 没产出文件时不再静默**：提交 `c788211`（`e2e:no-version` 17/17，不调模型）。此前若一轮没写出任何文件，界面只显示"完成"、什么都不出现；现在给一句明确的说明 +「没产出新版本」标签，刷新后还在。同一次修掉"每轮结束后实时区和回放各画一遍"（`c788211` 时只覆盖正常结束，`7d4c94d` 补上停止这一支）。
**停止 = 服务端真取消**：提交 `7d4c94d`（`e2e:stop` 22/22；把服务端的中止分支禁掉后恰好红 7 项，恢复后全绿）。此前点「停止」只是前端不听了，服务端会把这一轮跑完并落库——用户以为没改，实际改了。现在被中止的轮次不落版本，只落一条「已停止」气泡；前端轮询到服务端真正空闲再重载。为什么当初没做、漏了什么，见 ARCHITECTURE §11.12。
**检查器误报修复 + 自测**：提交 `d19a80b`。`npm run check` 里的非 ASCII 扫描在 HEAD 上是红的（把 `server/intent.mjs` 里两处合法写法误报了）。修的是状态机本身而不是加豁免，并加 `scripts/test-strip-strings.mjs` 10 例钉住，已接进 `npm run check`。
**竞速面板实时进度兜底**：提交 `c5f94a1`。竞速列在模型"只想不写"的窗口里只有「正在生成…」；现在按 工具调用 → 文本尾巴 → 「已执行 N 步」三级兜底，第三级是单调递增的计数，不依赖时序。
**工程 ZIP 导出 + 工程文件树**：提交 `c07778e`。代码视图左侧是可折叠的文件树（目录 / 文件、二级缩进），工具栏和发布对话框各有一个「下载 ZIP」，指向同一个 `GET /projects/:id/export.zip?n=`；包是零依赖手写的 STORE 写入器产出（`server/zip.mjs`），顶层文件夹 `<slug>-v<n>/`，内附 `README.md` 和可双击打开的 `app.html`。§11.8 否决 ZIP 的理由（要新依赖）被推翻：不压缩就不需要依赖。探针用三份互不相关的实现交叉校验（自测 EOCD 遍历 / `tar.exe` / Python `zipfile`），`probe:zip` 22/22 + 变异 7/7；`probe:tree` 20/20 + 变异 5/5（第 5 例是「无版本项目不得渲染下载 ZIP」——评审发现的用户可见 bug）。完整取舍见 ARCHITECTURE §11.17。
**门卫阶段停止 = 真取消（上一条"停止"漏掉的半个）**：提交 `5092033`（2026-12-11）。上一条修复（`7d4c94d`）只覆盖了 agent 已经在跑的时候；如果用户在**门卫还在分类**的那一两秒里点「停止」，落下的是「没动手 · 没听明白要做什么」而不是「已停止」。根因：pi-ai 的 `completeSimple` 被中止时不抛错，而是正常 resolve 出空内容，门卫把它读成"模型没返回内容"，照 fail-closed 落进了 `unclear`。而且当时 `/run` 和 `/race` 各写了一份门卫块，两处都有这个缺陷（agent 阶段的取消两处本来就处理对了，漏的只是门卫这一支）。修法：取消的判别看「是不是**请求的 signal** 被取消」（区别于我们自己的 8 秒超时——两者共用同一个 `AbortController`）；门卫抽成 `runGate()` 给 `/run` 和 `/race` 共用，「已停止」的落库抽成 `persistStopped()`。**这个缺陷是被测试的重写抓出来的**：旧的 `e2e:stop` 靠 `sleep(1200)` 蒙阶段，而分类实测只要 1.1–1.7 秒，所以有时落在门卫里、有时落在 agent 里；它"通过"是因为断言只写了"有气泡"，没写"气泡写的是什么"。把断言收紧成"必须是『已停止』"后稳定报 17 过 / 5 红。现在 `e2e:stop` 是两阶段 45 项（A = 门卫中停止，B = 第一张工具卡出现后停止；两阶段都断言不落版本、文件逐字节不变）+ `probe:gate-stop` 7 项（桩模型，分别模拟取消 / 超时 / 空输出）+ `mutate:gate-stop` 4/4。详见 ARCHITECTURE §12 #21。
**门卫不再误拦「做一个AI聊天工具」**：见 §2 表「意图门卫」行与 `docs/issue-gate-blocks-chat-app.md` §九。门卫的 `off_scope` 规则按**名词**判（句子里有 chatbot / login 就拦），没区分「要平台陪聊」和「做一个含聊天框的应用」。修法：`CLASSIFY_PROMPT` 改成按**用户要什么**判（一个产品 ↔ 一次对话），并加中文判别口径；两处改动互为冗余（`mutate:gate-chat` 的 M2 / M3 证明只留一半也全绿）。实测**还改了 `kernel.mjs` 的 `SYSTEM_PROMPT`**——它的 Boundaries 段有同一个混淆，而且全篇没写"生成的应用没有模型 API"：加规则前 agent 把聊天应用包装成「AI 聊天工具…内置规则回复」，用户会以为能真聊；现在总结里单独一句说明回复不是真实模型、接真的要自己提供后端。顺带修掉同类误伤「做一个带登录界面的应用原型」（报告 §7 预警的三处里实测只有这一处真的误伤）。

**验证记录（2026-12-11，门卫「产品 vs 对话」修复，本轮新增与受影响的 14 个套件，全部 exit=0；未跑全量回归，上一次全量仍是上面 `e260491` 那条）**：`check-syntax` 全过 · `test-strip-strings` 10/10 · `check-tools` OK · `scan:secrets` CLEAN · `probe:intent` 24/0 fail · `probe:gate` 19/0 fail · `probe:tools` 29/0 fail · `probe:gate-stop` 7/0 failed · `mutate:gate-stop` 4/4 killed（复原后 `bytes=17837`）· **新增 `probe:gate-chat` 20/20**（每条 ×3 全一致；另跑过 ×5 同样 20/20）· **新增 `mutate:gate-chat` 3/3 判据符合**（M1 退回旧 prompt：红 2–3 条，复原后 `bytes=17837`）· **新增 `e2e:gate-chat` 14/14**（真跑「做一个AI聊天工具」43.2s：落版本、文件像聊天界面、总结含说明）· `e2e:edit` 10/10 · `e2e:no-version` 17/0 failed。基线留证：同一 20 条用旧 prompt 是 **16/20**（4 条 build 句被拦）。开发库 11 个项目完好、无临时项目残留。**两处如实留档**：① 旧 prompt 在这些句子上是**边界抖动**而不是稳定误拦——同一条句子在不同轮次里出现过 3/3 拦、也出现过 3/3 放行，所以 M1 的判据只能是"至少一条 ×3 不一致或误拦"，不能要求"错满 N 条"；② `e2e:gate-chat` 的诚实性断言第一版是脆的（枚举整句措辞），模型换成「不是真实的大模型」就假红，已改成看两个必要成分（否认是真的 + 点名所指）同时在场，并用 6 条真值表钉住。另两组对照（一次性脚本，不入库，结论记在 ARCHITECTURE §12 #22–#23）：① 分类器边界 9 条 ×3 全对——「加一个登录功能，用户可以注册账号」和「给我讲个笑话 / 陪我聊会儿天」**仍拦**，「做一个登录界面 / 类似微信的聊天界面 / 服务器状态仪表盘」放行；② 真实链路 13 项全过——「我们来聊天 / 给我讲个笑话」走门卫 `off_scope`、无工具无版本，番茄钟照常出版本且总结里**没有**多余的"不是真实模型"。顺带发现一个**未修**的潜伏缺陷（agent 被叫起来却没调 `finish_turn` 时兜底摘要说「已生成 N 个文件」），现网触发不到，详见 ARCHITECTURE §12 #23。

**验证记录（2026-12-11，全量回归 29 个套件，全部 exit=0，合计 517.9 秒）**：`npm run check` 全过（`tsc` + 状态机自测 10/10 + 工具白名单）· `scan:secrets` CLEAN · `npm run e2e` 103/103 · `e2e:showcase` ALL PASS · `probe:intent` 24/0 fail · `probe:gate` 19/0 fail · `probe:tools` 29/0 fail · `probe:save` 25/0 failed · `e2e:save` 30/0 failed · `e2e:theme` 13/13 · `e2e:credit` 15/15 · `e2e:edit` 10/10 · `probe:export` 37/37 · `probe:publish` 24/0 failed · `probe:race` 17/0 failed / 2 skipped · `e2e:race` 33/0 failed · `e2e:race-ui` 47/0 failed · `test:locate` 17/17 · `e2e:locate` 24/0 failed · `e2e:no-version` 17/0 failed · **`e2e:stop` 45/0 failed（两阶段重写）** · `check:contrast` 224/0 failed · `probe:restart` 7/0 failed · `probe:zip` 22/0 failed · `probe:tree` 20/0 failed · `mutate:zip` 7/7 killed · `mutate:tree` 5/5 killed · **`probe:gate-stop` 7/0 failed** · **`mutate:gate-stop` 4/4 killed**。这套结果是**对着最终代码**跑的（修复之后的代码，见上方门卫阶段停止那一条）；每个套件的日志留档，数字由脚本从日志解析（不是手抄）。过程留痕：缺陷是在**上一轮**全量回归里被抓出来的——把 `e2e:stop` 的断言从"有气泡"收紧成"是『已停止』"之后，它报 17 过 / 5 红（那一轮 26/27）；修完才有上面这份 29/29。
**验证记录（2026-12-11，`c07778e`，仅本轮新增与受影响的套件，未跑全量回归）**：`npm run check` 全过（`tsc` + 状态机自测 10/10 + 工具白名单）· `npm run e2e` 103/103（34.0 s，`console errors: none`；评审修复后重跑）· `probe:export` 37/37 · `probe:zip` 22/22 · **新增 `mutate:zip` 7/7**（每次恢复后 `bytes=6821`，与磁盘上的 `server/zip.mjs` 一致）· **新增 `probe:tree` 20/20**（自建自删夹具，跑完 `temp=0`）· **新增 `mutate:tree` 5/5**（跑完在真实源码上重建并复跑探针 20/20）· `e2e:save` 30/30 · `check:contrast` 224/224。开发库 11 个项目完好、无临时项目残留。本轮**没有重跑**的套件不在此列，上一次全量回归仍是下方 `1951b76` 那一条。

**提交前评审（同一提交，独立评审员读未提交改动，SEVERE 0 / CORRECTNESS 2 / NIT 5）后的修复**，每条都有"把 bug 放回去 → 恰好对应断言变红"的证据：① **用户可见 bug**——「下载 ZIP」曾无条件渲染，新项目（`version=0`）点代码页签会请求 `export.zip?n=0`，浏览器把 404 的 JSON 存成 `<slug>-v0.zip`。修法：入口按 `version > 0` 渲染（和 `App.tsx` 的导出门同一个条件）。探针加了一个**无版本**夹具断言链接不存在，`mutate:tree` 第 5 例把门换回恒真 → 2 条红。② `zipFiles` 的 `prefix` 曾按原值判断、按规范化值拼接，`prefix="."` 会拼出 `/index.html`；路由不会传这种值（潜在缺陷），但它是导出的可复用函数。修后 `probe:zip` 加一条断言（22 → 里含此条）。③–⑤ 探针脚本自身的可靠性：`probe-zip` 建临时目录在 `try` 之外（中途抛异常会留垃圾）；`probe-tree` 删掉一条恒真的 `check(true, …)`、`b.close()` 包进自己的 `try`（它抛异常会吞掉后面的 DELETE 清理）；`mutate-tree` 末行的"恢复校验"曾是自己和自己比（恒真），改成与开跑前抓的原始字节比。**没修、如实留档**：文件树没有键盘导航契约（`role="tree"` 只有语义，无方向键 / roving `tabIndex`）；`zipFiles` 的 `mtime` 选项用本地时间、超长文件名被 `u16` 截断、两个死常量——都从路由不可达。
**验证记录（2026-12-10，`1951b76`，全量回归 25 个套件）**：`npm run check` 全过（`tsc` + 状态机自测 10/10 + 工具白名单）· `npm run e2e` 87/87 · `e2e:showcase` 全过 · `probe:intent` 24/24 · `probe:gate` 19/19 · `probe:tools` 29/29 · `probe:save` 25/25 · `e2e:save` 30/30 · `e2e:theme` 13/13 · `e2e:credit` 15/15 · `e2e:edit` 10/10 · `probe:export` 18/18 · `probe:publish` 24/24 · `probe:race` 17 通过 / 0 失败 / 2 跳过 · `e2e:race` 33/33 · `e2e:race-ui` 47/47（过滤器同时命中两遍，两遍都绿）· `test:locate` 17/17 · `e2e:locate` 24/24 · `e2e:no-version` 17/17 · `e2e:stop` 22/22 · `check:contrast` 224/224 + 变异 7/7 · **新增 `probe:restart` 7/7**（零模型调用）· `scan:secrets` CLEAN。完整输出在 `.tmp-reports/regress/<套件名>.txt`（本地，不入库）。跑完开发库 11 个项目完好、无临时项目残留。`probe:restart` 做了两处变异验证：把归零语句退回 `= 'running'` → 恰好「类型上允许的 racing 残留也被归零」一条红；把探针里独立连接的写入改成 `idle` → 恰好「实例运行期间写入的 racing 不会被误清」一条红（证明这条断言不恒真）。
**验证记录（2026-12-10，`c5f94a1`，全量回归）**：`npm run check` 全过（`tsc` + 状态机自测 10/10 + 工具白名单）· `npm run e2e` 87/87 · `e2e:showcase` 全过 · `probe:intent` 24/24 · `probe:gate` 19/19 · `probe:tools` 29/29 · `probe:save` 25/25 · `e2e:save` 30/30 · `e2e:theme` 13/13 · `e2e:credit` 15/15 · `e2e:edit` 10/10 · `probe:export` 18/18 · `probe:publish` 24/24 · `test:locate` 17/17 · `e2e:locate` 24/24 · `probe:race` 17 通过 / 0 失败 / 2 跳过 · `e2e:race` 33/33 · `e2e:race-ui` 47/47 · `e2e:no-version` 17/17 · `e2e:stop` 22/22（变异 15 过 / 7 红）· `check:contrast` 224/224 + 变异 6/6 · `scan:secrets` CLEAN。上一版验证记录（`7d0ba7f`）如实留档：`npm run e2e` 87/87 · `e2e:showcase` 全过 · `probe:intent` 20/20 · `probe:gate` 19/19 · `probe:tools` 29/29 · `probe:save` 25/25 · `e2e:save` 30/30 · `e2e:theme` 13/13 · `e2e:credit` 15/15 · `e2e:edit` 10/10 · `probe:export` 18/18 · `probe:publish` 24/24 · `test:locate` 17/17 · `e2e:locate` 24/24 · `probe:race` 17 通过 / 0 失败 / 2 跳过 · `e2e:race` 33/33 · `e2e:race-ui` 47/47 · `check:contrast` 224/224 + 变异 6/6 · `scan:secrets` CLEAN。两处如实记录：① 主 e2e 第一遍 86/87、第二遍 87/87，**失败的是哪一项没有留存**（第一遍只保留了过滤后的输出，完整日志被覆盖）——已把回归输出改为全量落盘到 `.tmp-reports/regress/`，再出现就能定位；② `npm run probe:intent` 此前缺 `--env-file=.env`，照 README 敲会因没有凭据而全部判 `unclear`，已修。

**验证记录（2026-12-09，`7bf7689`）**：
- 成品秒开实测（本机 `:8787`，`POST /api/showcase/:id` 5 次）：39–46ms（首次 96ms 含冷启动），`current_version=1`、`status=idle`，消息流恰好 1 条 `assistant/version`；缩略图 `GET /showcase/pomodoro/thumb` 15ms / 18 KB。开项目不调模型，DELETE 后 `data/work/<id>` 一并消失。
- `scripts/e2e-showcase.mjs`（`npm run e2e:showcase`）覆盖完整链路——开项目断言 201 / <1500ms / `model=showcase` → 消息流只有 1 条 version（没伪造 plan/write 事件）→ 缩略图与预览同一渲染管线（CSS 内联、无外链）→ 在成品上迭代一轮出 v2（守字体栈、无 `alert/confirm`）→ DELETE 清磁盘。写此文时的留存运行日志：2026-12-09 20:09 本机 31/31 ALL PASS（`data/e2e/showcase-20261209-2009.log`，`data/` 不入库，重跑 `npm run e2e:showcase` 即可复现）。A/B 数字见 §4。
**验证记录（2026-12-09，`36f34f5`）**：e2e 48/48 × 3 轮（`data/e2e/run-chat{1,2,3}.log`，本地运行数据，不入库）。
- 思考流：SSE 每轮捕获 `thinking_delta` 47 / 188 / 358 个事件，DOM 在 done 后字符数与 SSE 完全一致（160 / 697 / 1482），完成后自动折叠、点击回看。
- Markdown：follow-up 回复渲染为 `<strong>`×2 + `<li>`×2，无裸 `**`。
- 多轮历史回放（见下方"修过的 bug"）：真实链路单独实证——`data/verify-followup.mjs` 在 server 上跑 R1 → R2，R2 产出 version 2，DB 消息序列 `U … A:version U … A:version`，`index.html` 的 `<title>` 真的改成了「我的待办」（项目 `61202938…` 留档）。

**修过的 bug（值得接手者知道）**：
- **多轮历史回放从初始提交起就是残缺的**（两处叠加）：① `routes.mjs` 回放历史的 filter 只认 `kind:'text'` 的 assistant，而 DB 里 assistant 只有 `kind:'version'` → **assistant 历史一条都没进过回放**，模型每轮只看得到用户消息、看不到自己上轮做了什么；② kernel 回放 assistant 时缺 pi 的 `AssistantMessage.usage`，一旦真放进去，`session.prompt()` 开头的压缩检查就 0s 崩（`reading 'totalTokens'`）。A/B 实证：HEAD kernel + user-only 历史 → 16s 正常；HEAD kernel + 一条 assistant → 15ms 崩；修复版同输入 → 65s 正常。**之前所有"多轮"宣称都是残缺上下文下跑的**，文档里已更正。
- **删项目不清磁盘 + 每个项目白建一个 pi 状态目录**（2026-12-09 用户问"项目存哪"时查出）。① `DELETE /projects/:id` 只删 DB 行，`data/work/<id>/` 留在盘上——e2e 跑几轮攒了 43 个孤儿目录；DB 层 `ON DELETE CASCADE` 本来是对的，漏的只是文件。修法：路由里 `rmSync(workDir)` 一行。② 更根本的：kernel 每项目建 `data/pi/<id>/` 给 pi 的 `AuthStorage.create` / `ModelRegistry.create`，但 key 是用 `setRuntimeApiKey` 放的——pi 源码注释明说 *not persisted to disk*——所以那个目录里永远只有一个 2 字节的 `{}`。这是把"pi 默认要文件"误当成"我们需要文件"。改用 pi 自带的 `AuthStorage.inMemory()` + `ModelRegistry.inMemory(authStorage)`（`modelsJsonPath=undefined` 时 `loadModels` 直接跳过读文件），`stateDir` 这个概念整个删掉。实证：真实生成一轮 16.9s / 154 个 SSE 事件 / 10 种类型全在，`data/pi` 零新增；DELETE 后 work 目录消失；e2e 48/48。
- **首页项目卡缩略图从初始提交起就是无样式的**（`7bf7689`）。项目卡用 `srcdoc` 塞预览 HTML，里面的 `<link href="styles.css">` 按**父页**解析成 `/styles.css`，而那是 SPA 回退路由返回的 `index.html`（200 `text/html`），样式表解析失败 → 一直显示裸 HTML。改成 `iframe src="/projects/:id/preview?n="`：同源、走和预览完全一样的渲染管线（css/js 内联），iframe 文档自己有 URL 就不存在相对路径解析问题。成品卡缩略图同理走 `/showcase/:id/thumb`。

**缺口（按优先级）**：

1. **回放的历史只有改动摘要，不是完整回答**（DB 没存 assistant 完整文本）；且回放的 `usage` 是零值 → `shouldCompact(0,…)` 恒 false，**长对话不会自动压缩**，最终撞上下文窗口。改法：`finish_turn` 落库时存完整文本 + `runTurn` 带出真实 usage。
2. 回放的事件缺 `args`/路径细节（`tool_end` 只存了结果），活动卡回放比实时略糙。
3. **"可视化选取 → agent 真按选中元素改出新版本"没有端到端覆盖**：e2e 的 pick 段已验到「这一轮的工具卡归设计师」+ `intent.mode=design` 落库（`75a6d16`），但在首个工具卡出现后就停掉（有意为之，不浪费一轮生成）——"agent 真的只改了选中元素、产出新版本"这一步只有 `shoot-docs` 2d 段的真实轮次作旁证，没有断言。
4. 生成应用只能用 localStorage 桥；没有服务端 API（表单提交到后端等）。
5. 思考过程只在实时运行时可见，刷新后不回放（有意不落库：每轮 600+ 条）。
6. e2e 清理有缺口：探针项目的 run 未结束时 `DELETE` 得 409，错误被 `.catch(() => {})` 吞掉，会残留一个「e2e 桥探针」项目；且 e2e 会删掉所有建的项目，**DB 层无法事后审计**。
7. `Dockerfile` 镜像构建已在本机 Docker Desktop 实测通过（见 §1「本机先验一遍 Docker 镜像」）；**没验的是 `scripts/deploy.mjs` → `deploy-remote.sh` 这条 ssh 远端链路本身**——它要在 Linux 服务器上才会真正跑（本机 sshd 是 Windows 的，`bash /opt/atoms/...` 和 `pkill` 语义都不同，拿它预演会验出一堆假问题）。
8. **首页缩略图是 iframe 实时渲染，不是静态快照**：4 张成品卡 +「我的应用」每张项目卡各一个 iframe 文档实例（`sandbox=""` 不跑脚本，但文档要下载/解析/排版；`loading="lazy"` 只推迟首屏外的）。**决定保留**：静态 PNG 要把 headless Chrome 放进服务端（镜像体积 + 中文字体），存版/发布时各截一次，平台换肤后图不跟，且验收方（glm）收不了图。项目数到上百时的正解是列表虚拟化（只渲染视口内的卡），比截图便宜且不引入新依赖。
9. **`messages` 表把 run 期间的事件也存了**（`plan` / `tool_end` / `validate` / `retry` / `error`，活动卡回放用；`text_delta` / `thinking_delta` / `tool_start` 只发不落库）。项目消息数随迭代轮次线性涨——每轮多 1 条 user + 每次工具调用 1 条 `tool_end` + 1–2 条 `validate` + 1 条 version，而 `GET /projects/:id` 每次进工作台全量拉、不分页。没做清理/归档策略。
10. **历史项目的消息流里留有修复前的 `bash` 事件**：工具白名单失效期间（见 §2「安全边界」），agent 在 2 个用户项目里成功执行过 3 次 bash。修的是边界，**没动用户数据**——这些事件在回放里仍能看到（显示为 `bash` 工具调用），是一段真实发生过的历史。要清的话是一条 SQL，但那会让回放和事实不一致。
11. **竞速的成本是双倍**（两条 lane 各跑一个完整 agent 会话），且两条 lane 用的是同一个模型——现在的差异来自采样随机性，不是"多模型"。真正的多模型竞速要等网关侧配好第二个稳定模型。竞速结果的 `kind:'race'` 消息在回放时可能排在一个尾部工具事件之前（事件落盘是 fire-and-forget），无害。
12. **源码定位只看 `index.html`**：脚本生成的 DOM（例如 `app.js` 里拼出来的 `<li>`）和 CSS 规则查不到行号，chip 上会写明原因而不是猜。浏览器脚本里还有 8 个各自内联一份 CDP 连接代码，没迁到 `scripts/lib/cdp.mjs`（`e2e-browser` / `e2e-showcase` / `e2e-edit-turn` / `e2e-save-edit` / `e2e-theme` / `e2e-credit` / `e2e-race` / `shoot-docs`；已迁的是 `e2e-locate` / `e2e-race-ui` / `e2e-stop` / `e2e-no-version`）。没迁不是难，是投入产出：它们现在稳定，迁一个就要整套重跑才算数，所以留给后面。

**上一轮验证记录（2026-12-09，`8e81720`，可视化选取）**：e2e 36/36，连续 3 轮全过（日志 `data/e2e/run-fix1/2/3.log`，本地运行数据，不入库）。
「clicked 选取 toggle」间歇失败的结论：3 轮均未复现（原始失败日志未保存）。根因判定为**路由切换时工作台整体重挂载的空窗**——`useProject` 的 load effect 先 `setProject(null)`（渲染「加载中…」，`.pick-toggle` 随之不在 DOM），要等 `GET /projects/:id` + `/files` 都回来才恢复；实测把该 GET 延迟 600ms，按钮就缺失 601–609ms，而 e2e 原先在 iframe 就绪后用一次性 `click` 找按钮，撞上空窗即失败。已把该步改成 `waitFor`（按钮存在且 `!disabled`）再点，并在失败时 dump 现场。
顺带修掉一个独立的真实 bug：上一个项目晚到的 `load()`（`send` 收尾的 `setTimeout(load, 400)`）会把它的 project/messages 写进当前项目的工作台（名字、版本号串台；延迟旧 GET 1500ms 可确定性复现）。修法是 `<Workbench key={route.id}>`，切项目即重挂载。该 bug **不是**上述 e2e 失败的原因（复现时按钮始终在 DOM）。

## 7. 可扩展点（怎么继续）

每一项"改哪里、为什么只需改那里"的完整对照表在 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) §11 末尾（"已有的扩展点"）；这里只列最常问的几条。

- **换模型**：`ATOMS_MODEL` + 网关 URL 即可，不需要改代码；`kernel.mjs` 的 `resolveProvider()` 是唯一入口。
- **加工具**：`kernel.mjs` 的 `customTools` 数组加一项，**同时**把它加进 `AGENT_TOOLS`（传给 `createAgentSession({ tools })` 的白名单，也是越界检测的依据），**再**在系统提示末尾那行 `Available tools: …` 里加一句说明——三处，少一处就是"工具存在但 agent 不知道"或"agent 想用却被判越界"。**不要用 `allowedToolNames`**：0.73.1 里被静默忽略（见 §4 第一条）。
- **加产物类型**：`validate.mjs` 当前只认 `index.html` 入口；要支持多页，在 `publish.mjs` 的路由里加 `<a>` 重写。
- **换/加成品模板**：替换 `server/showcase/<id>.json`（从 `versions.files` 原样导出的 `{index.html, styles.css, app.js}`），在 `seed.mjs` 的 `SHOWCASE_META` 登记 id → 名称 / 描述 / 原始需求。启动时 `loadShowcase()` 读文件 + 过 `validateApp`，缺文件或校验不过就 `console.warn` 后跳过这张卡，不拖垮服务。前端不用改：首页列表来自 `GET /api/showcase`。
- **多用户**：`projects.owner` + 中间件；所有 API 已经是 `/projects/:id/...` 形状，不用动路由。
- **改"停止"的行为**（比如改成"后台跑完再提醒"）：要同时改两处——服务端 `routes.mjs` 里 `abortWhenClientGone(res)` 的两个调用点（`/run`、`/race`）和前端 `hooks.ts` 的 `stop` / `send` 的 `finally`。只改一边就会回到原来的 bug：界面说停了，服务端没停。取舍见 ARCHITECTURE §11.12。
- **加一种"这轮没产出"的反馈**（例如校验不过时的专门文案）：文案放 `intent.mjs` 并从那里导出（和 `noVersionReply` / `ABORTED_REPLY` 同一处），不要写在路由里；前端 `hooks.ts` 的 `handleEvent` 加一个 `case`，把 `guarded: true` 和标签所需的字段填好即可，气泡的画法不用动（没有 `intent` 就显示「没产出新版本」，`stopped` 就显示「已停止」）。
