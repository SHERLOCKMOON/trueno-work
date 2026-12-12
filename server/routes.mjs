// server/routes.mjs — REST + SSE。外部只认识 db.mjs 和 kernel.mjs 暴露的接口。
import { Router } from 'express';
import path from 'node:path';
import { rmSync } from 'node:fs';
import * as db from './db.mjs';
import { runTurn, readWorkspace, seedWorkspace, sanitizeId, isAppFile, AGENT_TOOLS, exposedAgentTools } from './kernel.mjs';
import { classifyIntent, guardReply, noVersionReply, NO_FILES_REASON, ABORTED_REPLY, answerQuestion, turnMode } from './intent.mjs';
import { validateApp } from './validate.mjs';
import { renderPublicPage, renderPublicApp } from './publish.mjs';
import { TEMPLATES, SHOWCASE } from './seed.mjs';
import { zipFiles } from './zip.mjs';

// 工作区跟着数据库所在目录走（db.mjs 是数据目录的唯一真相：读 ATOMS_DATA_DIR / ATOMS_DB_PATH）。
// 之前这里自己算 __dirname/../data/work，和 DATA_DIR 是两份独立决定——部署时只改 ATOMS_DATA_DIR，
// SQLite 挪走了而 agent 的临时文件还留在旧目录，不在同一份备份 / 配额里。容器里两者碰巧重合，纯靠目录布局。
export const WORK_DIR = process.env.ATOMS_WORK_DIR || path.join(path.dirname(db.DB_PATH), 'work');
const BOOTSTRAP = renderBootstrap();

export const router = Router();

// 每个项目同一时刻只跑一个生成任务；多余的 409。
const running = new Set();
// 竞速是第二个锁而不是复用 running：两条 lane 共用一次请求、一个 SSE 流，它的 finally 只该清自己这把锁。
// 但两把锁必须互斥检查（run 看 racing、race 看 running）：竞速期间工作区正在被两条 lane 改写，
// 此刻再接一轮普通生成 = 三个 agent 同时写一个项目，谁也不知道最后落的是谁。
const racing = new Set();
const RACE_LANES = Object.freeze(['A', 'B']);

// 两条 lane 各有自己的工作区（同一个 cwd 会让两个 agent 互相覆盖文件）；用 lane 小写字母做后缀。
// 删项目时连带删掉（否则和早期"43 个孤儿目录"同一个坑：DB 行走了，草稿目录永远留着）。
function raceDir(projectId, lane) {
  return path.join(WORK_DIR, sanitizeId(projectId) + '-race-' + lane.toLowerCase());
}

/** 客户端断开时 abort 的信号——给门卫的无工具分类调用用（页面关了就别再烧 token）。 */
function clientGone(res) {
  const ac = new AbortController();
  res.on('close', () => ac.abort());
  return ac.signal;
}

/**
 * 把"客户端走了"接到"打断 agent"上。返回一个句柄：runTurn 建好会话后调 attach(session)，
 * 并在开跑前问一次 aborted。一个句柄可以被多条竞速 lane 共用——sessions 是集合，不是单个槽位
 * （单个槽位时后建的 lane 会覆盖先建的，先建的那条永远打不断）。
 * 为什么判断 writableEnded：res 的 close 事件在**正常收尾**时也会发（finally 里的 res.end() 同样触发 close），
 * 那一轮并没有被打断，不能再去 abort 已经跑完的会话。
 */
function abortWhenClientGone(res) {
  const gone = { aborted: false, sessions: new Set() };
  res.on('close', () => {
    if (res.writableEnded) return;
    gone.aborted = true;
    for (const s of gone.sessions) s.abort().catch((e) => console.error('[atoms] abort failed', e?.message || e));
  });
  return {
    attach(session) { gone.sessions.add(session); },
    // kernel 在 session.prompt() 之前问一次：已经断了就别开跑。
    // 只靠 attach 里补一次 abort() 不够——会话建好之前断开时还没有 activeRun，abort() 是空操作。
    // 还要看 res.destroyed：这个句柄在门卫分类（1~2s）之后才建立，close 可能早于上面的监听——
    // 那一轮 gone.aborted 永远不会置位，用户在门卫刚结束的瞬间点停止，agent 会照常开跑。
    get aborted() { return gone.aborted || res.destroyed; },
  };
}

/**
 * 意图门卫：先判断该不该动手，再决定跑不跑 agent。/run 和 /race 共用这一份——
 * "该不该做"是 prompt 的属性，两条路由各抄一遍的话，改规则时必然漏掉一边（这里就漏过"门卫阶段被停止"）。
 *
 * 三种结局（调用方只需看 handled）：
 *   - { handled: true }  门卫拦截（unclear / off_scope）、已答（question）、或**门卫阶段被用户停止**：事件已发、消息已落，调用方 return；
 *   - { handled: false } 放行给 agent。
 *
 * 门卫阶段被停止：项目在分类之前就置 running（否则并发的第二次发送会穿透 409），停止按钮因此早于 agent 出现；
 * 而真实分类耗时 1.1–1.8s（实测 12 次，中位 1.4s）——用户在这段窗口点停止并不罕见。
 * 在此之前这条路径落的是门卫的"没动手 · 没听明白要做什么"：取消被当成分类器故障、fail-closed 成 unclear，
 * 等于把自己的停止说成模型的困惑，而且没有"确实停了"的凭据（e2e-stop 抓到）。
 * 取消的事实由 intent.mjs 抛出的 aborted 错误携带（单一来源）；这里只把它翻译成对用户说的话——
 * 和 agent 被打断时同一句 ABORTED_REPLY，刷新后看到的是同一种「已停止」气泡。
 * 为什么不落进两条路由的通用 catch：那里会发 error 事件，把用户的停止报成"出错"。
 *
 * 为什么在 routes 层而不是 kernel：kernel 是"跑一轮"的纯机制，门卫是产品策略；策略会变，机制不该跟着改。
 *
 * @param {{p: object, prompt: string, curFiles: object, history: array, res: import('http').ServerResponse, send: Function, onIntent: Function}} a
 *   onIntent：/run 传 emit（intent 事件要落库，回放时才能恢复 mode）；/race 传裸 send（见该路由的注释）。
 */
async function runGate({ p, prompt, curFiles, history, res, send, onIntent }) {
  const hasApp = p.current_version > 0;
  // 门卫阶段的两次模型调用（分类 / 只答不改）任意一次被取消 → 落「已停止」并结束本轮。
  const stopped = async (fn) => {
    try { return { value: await fn() }; } catch (e) { if (e?.aborted) { await persistStopped(p.id); return { stopped: true }; } throw e; }
  };

  // Express 5 的 req 上没有 signal（实测 undefined）；用连接关闭做取消信号。
  const c = await stopped(() => classifyIntent(prompt, { appName: p.name, hasApp, signal: clientGone(res) }));
  if (c.stopped) return { handled: true, stopped: true };
  const verdict = c.value;
  // intent 事件落库不是为了渲染（ChatPanel 的 toActivity 会跳过它），而是为了回放时能恢复 mode：
  // 设计模式（点选元素后说话）的归属信号必须和工具事件存在一起，否则刷新后"设计师"卡会变回"工程师"。
  onIntent({ type: 'intent', intent: verdict.intent, reason: verdict.reason, source: verdict.source, mode: turnMode(prompt) });

  if (verdict.intent === 'unclear' || verdict.intent === 'off_scope') {
    const text = guardReply(verdict.intent, verdict.reason, { hasApp });
    await db.addMessage({ projectId: p.id, role: 'assistant', kind: 'text', content: { text, intent: verdict.intent, guarded: true } });
    send({ type: 'guarded', intent: verdict.intent, text });
    send({ type: 'done', durationMs: 0 });
    return { handled: true };
  }
  if (verdict.intent === 'question') {
    const q = await stopped(() => answerQuestion(prompt, curFiles, history, { signal: clientGone(res) }));
    if (q.stopped) return { handled: true, stopped: true };
    try {
      await db.addMessage({ projectId: p.id, role: 'assistant', kind: 'text', content: { text: q.value, intent: 'question' } });
      send({ type: 'answered', text: q.value });
    } catch (e) {
      send({ type: 'error', message: `回答失败：${e?.message || e}` });
    }
    send({ type: 'done', durationMs: 0 });
    return { handled: true };
  }
  return { handled: false };
}

/** 「已停止」气泡落库——agent 被打断（两条路由）和门卫阶段被停止（runGate）共用这一句，凭据只有一种。 */
async function persistStopped(projectId) {
  await db.addMessage({ projectId, role: 'assistant', kind: 'text', content: { text: ABORTED_REPLY, guarded: true, stopped: true } });
}

router.get('/health', (_req, res) => {
  const exposed = exposedAgentTools();
  res.json({
    ok: true,
    provider: providerLabel(),
    // 生产进程实际观测到的工具集 + 是否等于白名单。e2e 据此断言；null 表示本进程还没跑过 turn。
    tools: exposed,
    toolsOk: exposed ? JSON.stringify(exposed) === JSON.stringify([...AGENT_TOOLS].sort()) : null,
  });
});

router.get('/templates', (_req, res) => res.json({ templates: TEMPLATES }));

// ---------- showcase（成品模板）----------
// 列表不带 files：4 份产物共 ~85 KB，首页列表拉这个纯属浪费；缩略图走各自的 /thumb。
router.get('/showcase', (_req, res) => {
  res.json({ showcase: SHOWCASE.map(({ files, ...meta }) => meta) });
});

// 缩略图 = 和预览完全相同的渲染管线（css/js 内联、去掉外链），只是不带 bootstrap/KV：
// mode 不是 preview/public，bootstrap 第一行就 return，脚本零开销。
// 不能直接给裸 index.html：srcdoc 里的 <link href="styles.css"> 会按父页解析成 /styles.css，
// 而那是 SPA 回退的 index.html（200 text/html），样式表解析失败 → 缩略图是无样式的。
router.get('/showcase/:id/thumb', (req, res) => {
  const s = SHOWCASE.find((x) => x.id === req.params.id);
  if (!s) return res.status(404).json({ error: 'not found' });
  res.type('html').send(renderApp(s.files, { mode: 'thumb' }));
});

// 从成品开一个项目：不跑 agent，直接把产物落成 v1。
// 消息流只写一条真实的 version 消息（不伪造 plan/write 事件）：
// 前端历史回放能显示 v1 卡片，下一轮 /run 的历史过滤（只认 kind:'version'）也能把它喂给模型。
router.post('/showcase/:id', async (req, res) => {
  const s = SHOWCASE.find((x) => x.id === req.params.id);
  if (!s) return res.status(404).json({ error: 'not found' });
  const p = await db.createProject({ name: s.name, prompt: s.prompt });
  seedWorkspace(workDir(p.id), s.files);
  const summary = `来自模板「${s.name}」`;
  const validation = validateApp(s.files);
  const v = await db.addVersion({ projectId: p.id, summary, files: s.files, validation, model: 'showcase', durationMs: 0 });
  await db.addMessage({ projectId: p.id, role: 'assistant', kind: 'version', content: { version: v.n, summary: v.summary, validation: v.validation } });
  res.status(201).json({ project: await db.getProject(p.id) });
});

function providerLabel() {
  if (process.env.DEEPSEEK_API_KEY) return 'deepseek';
  return 'gateway';
}

// ---------- projects ----------
router.get('/projects', async (_req, res) => res.json({ projects: await db.listProjects() }));

router.post('/projects', async (req, res) => {
  const { name, prompt } = req.body || {};
  if (!name || typeof name !== 'string' || name.length > 80) return res.status(400).json({ error: 'name required (<=80 chars)' });
  const p = await db.createProject({ name, prompt: String(prompt || '').slice(0, 4000) });
  res.status(201).json({ project: p });
});

router.get('/projects/:id', async (req, res) => {
  const p = await db.getProject(req.params.id);
  if (!p) return res.status(404).json({ error: 'not found' });
  const messages = await db.listMessages(p.id);
  res.json({ project: p, messages });
});

router.delete('/projects/:id', async (req, res) => {
  const p = await db.getProject(req.params.id);
  if (!p) return res.status(404).json({ error: 'not found' });
  if (running.has(p.id)) return res.status(409).json({ error: 'project is running' });
  if (racing.has(p.id)) return res.status(409).json({ error: 'project is racing' });
  await db.deleteProject(p.id);
  // DB 是事实源（versions.files / messages 靠 CASCADE 一起走）；workspace 只是生成时的草稿，
  // 不删会永远留在 data/work 下——早期版本只删 DB 行，攒了 43 个孤儿目录才发现。
  rmSync(workDir(p.id), { recursive: true, force: true });
  for (const lane of RACE_LANES) rmSync(raceDir(p.id, lane), { recursive: true, force: true });
  res.json({ ok: true });
});

router.patch('/projects/:id', async (req, res) => {
  const { name } = req.body || {};
  if (!name || typeof name !== 'string' || name.length > 80) return res.status(400).json({ error: 'name required' });
  const p = await db.getProject(req.params.id);
  if (!p) return res.status(404).json({ error: 'not found' });
  await db.setProjectName(p.id, name.trim());
  res.json({ project: await db.getProject(p.id) });
});

// ---------- versions ----------
router.get('/projects/:id/versions', async (req, res) => {
  const p = await db.getProject(req.params.id);
  if (!p) return res.status(404).json({ error: 'not found' });
  res.json({ versions: await db.listVersions(p.id) });
});

router.get('/projects/:id/versions/:n', async (req, res) => {
  const p = await db.getProject(req.params.id);
  if (!p) return res.status(404).json({ error: 'not found' });
  const v = await db.getVersion(p.id, Number(req.params.n));
  if (!v) return res.status(404).json({ error: 'version not found' });
  res.json({ version: v });
});

router.post('/projects/:id/versions/:n/restore', async (req, res) => {
  const p = await db.getProject(req.params.id);
  if (!p) return res.status(404).json({ error: 'not found' });
  const v = await db.getVersion(p.id, Number(req.params.n));
  if (!v) return res.status(404).json({ error: 'version not found' });
  if (running.has(p.id) || racing.has(p.id)) return res.status(409).json({ error: 'project is running' });
  seedWorkspace(workDir(p.id), v.files);
  await db.setCurrentVersion(p.id, v.n);
  res.json({ project: await db.getProject(p.id) });
});

// 手动保存一版：用户在编辑器里改完代码点"保存"，把整份文件集落成一个新版本（不走 agent）。
// 和 showcase/restore 一样落一条 kind:'version' 的 assistant 消息，下一轮 /run 的历史回放和前端的版本卡都认它。
// 为什么先 409 再 400：项目在跑时工作区正在被 agent 改写，此刻接受任何提交都会让"用户以为保存了"和"工作区里是什么"分叉——
// 这是状态冲突而不是参数错误，先报冲突客户端才知道该等而不是改请求。
router.post('/projects/:id/versions', async (req, res) => {
  const p = await db.getProject(req.params.id);
  if (!p) return res.status(404).json({ error: 'not found' });
  if (running.has(p.id) || racing.has(p.id)) return res.status(409).json({ error: 'project is running' });

  const { files, summary } = req.body || {};
  // 为什么逐值检查而不是交给 validateApp：validateApp 对非字符串只记 error，但 types 冲突时 req.body 可能根本不是对象
  // （JSON 数组 / 字符串），那会在 Object.keys 上抛成 500——契约层的问题要在契约层挡，不劳烦 QA 规则。
  if (!files || typeof files !== 'object' || Array.isArray(files) || Object.values(files).some((v) => typeof v !== 'string')) {
    return res.status(400).json({ error: 'files (object) required' });
  }
  // 白名单外的 key 直接拒绝而不是像 seedWorkspace 那样静默跳过：客户端传了 evil.txt 说明它以为会被保存，
  // 201 之后发现文件没了比 400 更难排查；列出来让调用方一眼看到是哪几个 key。
  const foreign = Object.keys(files).filter((k) => !isAppFile(k));
  if (foreign.length) return res.status(400).json({ error: `files contains keys outside the app file set (index.html, styles.css, app.js, assets/*.svg): ${foreign.join(', ')}` });

  const validation = validateApp(files);
  if (!validation.ok) return res.status(422).json({ error: 'files have validation errors', validation });

  seedWorkspace(workDir(p.id), files);
  const v = await db.addVersion({
    projectId: p.id,
    // summary 可选：不传就用中文默认值，和 agent 轮的 fallback（"已生成 N 个文件"）区分开——版本列表里一眼看出是手改的。
    summary: typeof summary === 'string' && summary.trim() ? summary.trim().slice(0, 200) : '手动编辑代码',
    files,
    validation,
    model: 'manual',
    durationMs: 0,
  });
  // addVersion 已经把 current_version 推到新版本；再调 setCurrentVersion 是同一事实写两遍（source of truth 是 versions 行），
  // 这里不重复写。之后落消息，前端刷新后回放出版本卡。
  await db.addMessage({ projectId: p.id, role: 'assistant', kind: 'version', content: { version: v.n, summary: v.summary, validation: v.validation } });
  res.status(201).json({ project: await db.getProject(p.id), version: v });
});

// ---------- run (SSE) ----------
// ---------- run (SSE) ----------
// 回放给模型的历史。assistant 消息在 DB 里是 kind:'version'、content:{version,summary,validation}——
// 之前这里的 filter 只认 kind:'text'，而没有任何代码写 'text' 的 assistant，等于 assistant 历史**一条都没回放过**：
// 多轮一直跑在"只有用户消息"的残缺上下文上，模型看不到自己上一轮做了什么。
// 现在把 version 的 summary 当作 assistant 文本回放；kernel 那边会把它们补成 pi 的完整 AssistantMessage 形状
// （缺 usage 会在 session.prompt() 的压缩检查里 0s 崩——A/B 实证：user-only 16s 正常，加一条 assistant 15ms 崩）。
// 为什么抽成函数：/race 的两条 lane 必须拿到逐字相同的 history（否则比的就不是同一个上下文），不能各抄一份。
async function buildHistory(projectId) {
  return (await db.listMessages(projectId))
    .map((m) => {
      if (m.role === 'user') return { role: 'user', content: m.content?.text || '' };
      if (m.role === 'assistant' && m.kind === 'version') return { role: 'assistant', content: m.content?.summary || '' };
      // 门卫/问答产生的 kind:'text' assistant 消息也回放（含被拦下的）：模型看到"上一轮我拒绝过"，
      // 比只看到一条没人回应的越界请求更安全——后者像是在暗示它可以接。
      if (m.role === 'assistant' && m.kind === 'text' && m.content?.text) return { role: 'assistant', content: m.content.text };
      return null;
    })
    .filter((m) => m && m.content);
}

router.post('/projects/:id/run', async (req, res) => {
  const p = await db.getProject(req.params.id);
  if (!p) return res.status(404).json({ error: 'not found' });
  if (running.has(p.id) || racing.has(p.id)) return res.status(409).json({ error: 'project is already running' });
  const prompt = String((req.body || {}).prompt || '').trim();
  if (!prompt) return res.status(400).json({ error: 'prompt required' });

  running.add(p.id);
  await db.setProjectStatus(p.id, 'running');
  await db.addMessage({ projectId: p.id, role: 'user', kind: 'text', content: { text: prompt } });

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  // 客户端断开（点了停止 / 关了页面）之后不再往这个连接上写：Node 对已销毁的流写入会静默丢弃（实测不抛不崩），
  // 这里挡掉是为了让"停止之后服务端不再发事件"在代码里成立，而不是靠运行时丢弃——也省掉无意义的 JSON 序列化。
  const send = (obj) => { if (res.writableEnded || res.destroyed) return; res.write(`data: ${JSON.stringify(obj)}\n\n`); };
  send({ type: 'start', projectId: p.id });

  // 持久化每个事件（活动卡回放用），但 text_delta / thinking_delta 太碎，只发不落库。
  // emit 被 pi 的 subscribe 回调同步调用，不能 await：落库失败只能 catch（否则 unhandled rejection 会炸进程）。
  const emit = (ev) => {
    send(ev);
    if (ev.type === 'text_delta' || ev.type === 'thinking_delta' || ev.type === 'tool_start') return;
    if (ev.type === 'done') return;
    db.addMessage({ projectId: p.id, role: 'event', kind: ev.type, content: ev }).catch((e) => console.error('[atoms] persist event failed', e.message));
  };

  const cwd = workDir(p.id);
  let curFiles = {};
  if (p.current_version > 0) {
    const cur = await db.getVersion(p.id, p.current_version);
    if (cur) { seedWorkspace(cwd, cur.files); curFiles = cur.files; }
  }
  const history = await buildHistory(p.id);

  // ---- 意图门卫：先判断该不该动手，再决定跑不跑 agent ----
  // 为什么在 routes 层而不是 kernel：kernel 是"跑一轮"的纯机制，门卫是产品策略；策略会变，机制不该跟着改。
  // 为什么放在历史回放之后：门卫只需要 prompt 和"有没有应用"，但 question 路线要带历史答；放一起少一次 DB 往返。
  // 为什么整块在 try 里：三条路线都以 return 结束，必须和 agent 路线共用同一个 finally——
  // 否则门卫拦截后 res.end()/running.delete 不会执行：流不关、项目永远卡在 running（探针实测抓到）。
  try {
    const gate = await runGate({ p, prompt, curFiles, history, res, send, onIntent: emit });
    if (gate.handled) return;
    // 流程模式由这里决定（kernel 只认 mode，不猜）：没有版本 = 首建，走完整五步；已有应用 = 后续轮次，跳过计划卡。
    // 设计模式（点选元素后说话）也按 edit：应用必然已存在（预览里才有东西可点），且用户说的是"改我看到的东西"。
    const mode = p.current_version === 0 && turnMode(prompt) !== 'design' ? 'build' : 'edit';
    const stop = abortWhenClientGone(res);
    const result = await runTurn({
      projectId: p.id,
      cwd,
      prompt,
      emit,
      history,
      mode,
      onSession: stop.attach,
      isCancelled: () => stop.aborted,
    });
    if (result.aborted) {
      // 用户点了停止（或页面关了）：服务端真的打断了 agent，这一轮的产出**不落版本**。
      // 写到一半的文件留在本轮的临时工作区里，下一轮会从当前版本重新铺一遍，不会被带进去。
      // 仍落一条消息：否则用户刷新后又回到"发了一句话、什么都没发生"（e1c9d1d 修掉的那类静默失败）。
      await persistStopped(p.id);
    } else if (result.files && Object.keys(result.files).length) {
      const v = await db.addVersion({
        projectId: p.id,
        summary: result.summary || prompt.slice(0, 60),
        files: result.files,
        validation: result.validation,
        model: result.model,
        durationMs: result.durationMs,
      });
      await db.addMessage({ projectId: p.id, role: 'assistant', kind: 'version', content: { version: v.n, summary: v.summary, validation: v.validation } });
      send({ type: 'version', version: v.n, summary: v.summary, validation: v.validation, durationMs: v.duration_ms, model: v.model });
    } else {
      // 空产出也落库：否则这条提示只存在于实时流里，刷新后用户看到"发了一句话、什么都没发生"。
      // 形状沿用门卫回复（kind:'text' + guarded）：前端同一处渲染，带"没动手"的虚线气泡样式。
      const text = noVersionReply(result.error);
      await db.addMessage({ projectId: p.id, role: 'assistant', kind: 'text', content: { text, guarded: true } });
      send({ type: 'no_version', error: result.error || NO_FILES_REASON, text });
    }
    // 打断的那一轮不再往已断开的连接上发收尾事件（客户端已经不听了）。
    if (!result.aborted) {
      if (result.error) send({ type: 'error', message: result.error });
      send({ type: 'done', durationMs: result.durationMs });
    }
  } catch (e) {
    send({ type: 'error', message: e?.message || String(e) });
    send({ type: 'done' });
  } finally {
    // SSE 必须显式 end：Express 不会替 stream 响应收尾，漏掉会让客户端一直挂到超时。
    res.end();
    running.delete(p.id);
    await db.setProjectStatus(p.id, 'idle');
  }
});

// ---------- race (SSE)：一条 prompt 并行跑两条 lane，用户挑一个 ----------
//
// 为什么不拆成两次 /run：前端要的是"一个流里看到 A、B 各自的进度"，两条独立连接就得在客户端做时间对齐；
// 而且 pick 之前 current_version 不该动，/run 的 addVersion 会直接推进它。
// 为什么 lane 的版本用 addLaneVersion：见 db.mjs——它不碰 current_version / status，pick 才决定谁成为当前。
// 为什么门卫只判一次：两条 lane 拿到的是同一句 prompt，"该不该做"是 prompt 的属性，判两次只是多花一次分类调用。
// 为什么整块在 try 里：和 /run 一样，门卫三条路线都以 return 结束，必须共用同一个 finally 清锁，否则项目永远卡在 racing。
router.post('/projects/:id/race', async (req, res) => {
  const p = await db.getProject(req.params.id);
  if (!p) return res.status(404).json({ error: 'not found' });
  if (running.has(p.id) || racing.has(p.id)) return res.status(409).json({ error: 'project is already running' });
  const prompt = String((req.body || {}).prompt || '').trim();
  if (!prompt) return res.status(400).json({ error: 'prompt required' });

  racing.add(p.id);
  await db.setProjectStatus(p.id, 'running');
  // 用户消息只落一次：两条 lane 回放的是同一句话，落两次 = 历史里用户看起来连说了两遍。
  await db.addMessage({ projectId: p.id, role: 'user', kind: 'text', content: { text: prompt } });

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  // 同 /run：客户端走了就不再往这个连接上写（两条 lane 共用这一个 send，停止时一起静默）。
  const send = (obj) => { if (res.writableEnded || res.destroyed) return; res.write(`data: ${JSON.stringify(obj)}\n\n`); };
  send({ type: 'start', projectId: p.id });

  // 两条 lane 共用同一个流：每个事件都包成 { type:'race_lane', lane, ev } 再发，前端按 lane 分流。
  // 落库也用这个包装（kind:'race_lane'，content 里带 lane）：回放时 toActivity 不认它 → 整组跳过，
  // 不会把两条 lane 的工具卡混成一条时间线；竞速结果本身由下面 kind:'race' 的 assistant 消息承载。
  const emitFor = (lane) => (ev) => {
    const wrapped = { type: 'race_lane', lane, ev };
    send(wrapped);
    if (ev.type === 'text_delta' || ev.type === 'thinking_delta' || ev.type === 'tool_start' || ev.type === 'done') return;
    db.addMessage({ projectId: p.id, role: 'event', kind: 'race_lane', content: wrapped }).catch((e) => console.error('[atoms] persist race event failed', e.message));
  };

  // 两条 lane 的起点必须完全一致（同一个 current_version 的文件），否则比的就不是同一个基线。
  // seed 到各自的 lane 目录；主工作区 workDir 不动——pick 时才由 pick 路由把它换成选中的版本。
  const mode = p.current_version === 0 && turnMode(prompt) !== 'design' ? 'build' : 'edit';
  const lanes = RACE_LANES.map((lane) => ({ lane, cwd: raceDir(p.id, lane) }));
  let curFiles = {};
  if (p.current_version > 0) {
    const cur = await db.getVersion(p.id, p.current_version);
    if (cur) { curFiles = cur.files; for (const { cwd } of lanes) seedWorkspace(cwd, cur.files); }
  }
  const history = await buildHistory(p.id);

  try {
    // 门卫事件不包 lane：它是"这一句 prompt"的结论，两条 lane 共享，前端也只在顶层处理一次。
    const gate = await runGate({ p, prompt, curFiles, history, res, send, onIntent: send });
    if (gate.handled) return;
    // 两条 lane 并行（各 50s 级的 build 轮，串行 = 等两倍）。错误按 lane 隔离：一条挂了另一条照常落版本，
    // 所以每条 lane 自己 catch，Promise.all 永不 reject；全局 catch 只兜门卫/落库自身的异常。
    const started = Date.now();
    // 一个句柄两条 lane 共用：客户端走了就两条都停（不存在"A 停了、B 继续烧完"的合理状态）。
    const stop = abortWhenClientGone(res);
    const settled = await Promise.all(lanes.map(async ({ lane, cwd }) => {
      const emitLane = emitFor(lane);
      try {
        return { lane, ...(await runTurn({ projectId: p.id, cwd, prompt, emit: emitLane, history, mode, onSession: stop.attach, isCancelled: () => stop.aborted })) };
      } catch (e) {
        const message = e?.message || String(e);
        emitLane({ type: 'error', message });
        return { lane, error: message, files: {}, validation: { ok: false, errors: [message], warnings: [] }, summary: '', durationMs: 0 };
      }
    }));

    // 用户点了停止：两条 lane 都被打断，谁的结果都不落。也不写 kind:'race' 消息——那会回放成一张两列皆红的"对比"卡，
    // 而真实情况是"这场竞速没比"，用一条"已停止"说清楚（和 /run 被打断时同一句话）。
    if (settled.some((r) => r.aborted)) {
      await persistStopped(p.id);
      return;
    }

    // 落版本：有文件才落；current_version 全程不动（addLaneVersion），pick 才推进。
    const results = [];
    for (const r of settled) {
      if (r.files && Object.keys(r.files).length) {
        const v = await db.addLaneVersion({
          projectId: p.id,
          lane: r.lane,
          summary: r.summary || prompt.slice(0, 60),
          files: r.files,
          validation: r.validation,
          model: r.model,
          durationMs: r.durationMs,
        });
        results.push({ lane: r.lane, version: v.n, summary: v.summary, durationMs: v.duration_ms, error: r.error || null });
      } else {
        // 竞速里空产出 = 这条 lane 失败（另一条通常成了，用户选那条），所以保留在 error 字段走红色"失败"样式；
        // 但文案要是用户看得懂的中文——这一列是直接展示给用户的。
        results.push({ lane: r.lane, version: null, summary: '', durationMs: r.durationMs, error: r.error || NO_FILES_REASON });
      }
    }
    // 竞速结果只落一条 assistant 消息（kind:'race'）：前端回放据此画"对比 A|B"卡，不用把两条 lane 的事件再拼一遍。
    await db.addMessage({ projectId: p.id, role: 'assistant', kind: 'race', content: { lanes: results, prompt } });
    send({ type: 'race_done', lanes: results });
    send({ type: 'done', durationMs: Date.now() - started });
  } catch (e) {
    send({ type: 'error', message: e?.message || String(e) });
    send({ type: 'done' });
  } finally {
    res.end();
    racing.delete(p.id);
    await db.setProjectStatus(p.id, 'idle');
  }
});

// 采用某条 lane：把它设为当前版本，并把它的文件 seed 回主工作区（下一轮 /run 以它为基线，
// 否则下一轮 agent 读到的是竞速前的旧文件——"采用了 B"却基于 A 的前身继续改）。
// 返回形状对齐 POST /versions/:n/restore（{ project, version }），前端用同一套 reload 路径。
router.post('/projects/:id/race/:n/pick', async (req, res) => {
  const p = await db.getProject(req.params.id);
  if (!p) return res.status(404).json({ error: 'not found' });
  // pick 对 running/racing 的检查放在 pickLaneVersion 之前：竞速还在跑时 lane 版本已经落库了（A 先完成、B 还在跑），
  // 此刻 pick 会让 current_version 在竞速期间变动，race_done 之后前端拿到的结果和项目状态对不上。
  if (running.has(p.id) || racing.has(p.id)) return res.status(409).json({ error: 'project is running' });
  const picked = await db.pickLaneVersion(p.id, Number(req.params.n));
  if (!picked) return res.status(404).json({ error: 'version not found' });
  if (picked.error) return res.status(409).json({ error: picked.error });
  seedWorkspace(workDir(p.id), picked.files);
  await db.addMessage({ projectId: p.id, role: 'assistant', kind: 'race_pick', content: { version: picked.n, lane: picked.lane } });
  res.json({ project: await db.getProject(p.id), version: picked });
});

// ---------- KV（生成应用的业务数据桥）----------
router.get('/projects/:id/kv', async (req, res) => {
  const p = await db.getProject(req.params.id);
  if (!p) return res.status(404).json({ error: 'not found' });
  res.json({ kv: await db.kvAll(p.id) });
});

router.put('/projects/:id/kv/:key', async (req, res) => {
  const p = await db.getProject(req.params.id);
  if (!p) return res.status(404).json({ error: 'not found' });
  const v = typeof req.body?.value === 'string' ? req.body.value : null;
  if (v === null) return res.status(400).json({ error: 'value (string) required' });
  try {
    await db.kvSet(p.id, req.params.key, v);
    res.json({ ok: true });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

router.delete('/projects/:id/kv/:key', async (req, res) => {
  const p = await db.getProject(req.params.id);
  if (!p) return res.status(404).json({ error: 'not found' });
  await db.kvDelete(p.id, req.params.key);
  res.json({ ok: true });
});

// ---------- preview & publish ----------
// 生成应用的 HTML：注入 bootstrap（localStorage → postMessage → KV），在 sandboxed iframe 中运行。
router.get('/projects/:id/preview', async (req, res) => {
  const p = await db.getProject(req.params.id);
  if (!p) return res.status(404).json({ error: 'not found' });
  const n = Number(req.query.n) || p.current_version;
  const v = await db.getVersion(p.id, n);
  if (!v) return res.status(404).json({ error: 'no version' });
  // KV 直接内联进 HTML：app 的初始化脚本是同步读 localStorage 的，postMessage hydrate 永远晚一拍，
  // 会看到空数据。服务端渲染时就把数据放进去，iframe 一启动就是正确状态，没有竞态。
  res.type('html').send(renderApp(v.files, { projectId: p.id, mode: 'preview', kv: await db.kvAll(p.id) }));
});

router.get('/projects/:id/files', async (req, res) => {
  const p = await db.getProject(req.params.id);
  if (!p) return res.status(404).json({ error: 'not found' });
  const n = Number(req.query.n) || p.current_version;
  // 还没有版本（刚建的项目）是正常状态，不是错误：给空文件集，前端照常渲染空预览。
  if (n === 0) return res.json({ files: {}, validation: null });
  const v = await db.getVersion(p.id, n);
  if (!v) return res.status(404).json({ error: 'no version' });
  res.json({ files: v.files, validation: v.validation });
});

router.post('/projects/:id/publish', async (req, res) => {
  const p = await db.getProject(req.params.id);
  if (!p) return res.status(404).json({ error: 'not found' });
  const n = Number(req.body?.n) || p.current_version;
  const v = await db.getVersion(p.id, n);
  if (!v) return res.status(404).json({ error: 'no version to publish' });
  const check = validateApp(v.files);
  if (!check.ok) return res.status(422).json({ error: 'version has validation errors', validation: check });
  res.json({ url: `/view/${p.slug}?n=${v.n}`, slug: p.slug, n: v.n });
});

// 公开页：无需登录。按 slug + 版本号取文件，直接服务端渲染。
// 挂在 / 根下（不是 /api），链接更短：/view/<slug>
export const publicRouter = Router();
publicRouter.get('/view/:slug', async (req, res) => {
  const p = await db.getProject(req.params.slug);
  if (!p) return res.status(404).send(renderPublicPage('Not found', 'This app does not exist.'));
  const n = Number(req.query.n) || p.current_version;
  const v = await db.getVersion(p.id, n);
  if (!v) return res.status(404).send(renderPublicPage('Not found', 'This app has no published version.'));
  // 公开页 = 应用本身 + 右下角署名条（shadow DOM，应用样式影响不到）。预览 / 缩略图不带署名：那是作者自己的工作台。
  res.type('html').send(renderPublicApp(renderApp(v.files, { projectId: p.id, mode: 'public' })));
});

export function workDir(projectId) {
  return path.join(WORK_DIR, sanitizeId(projectId));
}

// ---------- export：下载应用为一个 HTML 文件 ----------
// 为什么单独一个路由而不是让前端拼 blob：文件集 → 单文档的规则（内联 css/js、素材转 data URI、去掉外链引用）
// 全在 renderApp 一处，预览 / 公开页 / 下载共用同一份，不会出现"预览能看、下载下来缺图"的分叉。
// 文件名用 slug 而不是项目名：项目名是用户随手输入的中文/空格/斜杠，进 Content-Disposition 要额外转义，slug 已经是安全的。
router.get('/projects/:id/export', async (req, res) => {
  const p = await db.getProject(req.params.id);
  if (!p) return res.status(404).json({ error: 'not found' });
  const n = Number(req.query.n) || p.current_version;
  const v = await db.getVersion(p.id, n);
  if (!v) return res.status(404).json({ error: 'no version to export' });
  const html = renderApp(v.files, { projectId: p.id, mode: 'export' });
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${p.slug}-v${v.n}.html"`);
  res.send(html);
});

// ---------- export.zip：下载应用为源码 ZIP ----------
// 和上面单文件导出的分工：HTML 是「拿去就能看」的产物（css/js 内联、素材转 data URI）；
// ZIP 是「拿去能改」的工程（index.html / styles.css / app.js / assets/ 各自是独立文件，保持原样）。
// 用户明确要求能把代码带走另作他用，所以两种都给，而不是用一种替代另一种。
// zip 里所有条目都在 <slug>-vN/ 顶层目录下：解压出来是一个文件夹，不会在下载目录里散落一摊文件。
// 另外附两样：(1) README.md 说明怎么跑；(2) app.html = 单文件版，双击即开——
// 源码里的 index.html 用相对路径引 styles.css/app.js，直接 file:// 双击在现代浏览器是能开的，
// 但被某些环境（iframe 沙箱、CSP 严格的内网）拦截时，还有一个不依赖任何外部请求的版本可用。
router.get('/projects/:id/export.zip', async (req, res) => {
  const p = await db.getProject(req.params.id);
  if (!p) return res.status(404).json({ error: 'not found' });
  const n = Number(req.query.n) || p.current_version;
  const v = await db.getVersion(p.id, n);
  if (!v) return res.status(404).json({ error: 'no version to export' });
  const folder = `${p.slug}-v${v.n}`;
  const files = {};
  for (const [name, content] of Object.entries(v.files)) {
    // 只带应用自己的文件：files 字段理论上只会有 index.html/styles.css/app.js/assets/*（见 kernel.isAppFile），
    // 这里再按同一规则过滤一次，而不是把数据库里存的东西原样打包出去。
    if (isAppFile(name) && typeof content === 'string') files[name] = content;
  }
  files['README.md'] = [
    `# ${p.name}`,
    '',
    `由 TruenoWork 生成 · 版本 v${v.n}${v.summary ? ` · ${v.summary}` : ''}`,
    '',
    '## 怎么用',
    '',
    '- `index.html`：应用入口，引用同目录的 `styles.css` / `app.js` / `assets/`。用任意静态服务器打开即可，',
    '  例如 `npx serve .` 或 `python -m http.server`；也可以把整个文件夹拖进 VS Code 直接改。',
    '- `app.html`：同一应用的单文件版（css/js/素材全部内联），不依赖任何外部文件，双击即开，适合直接发给别人。',
    '',
    '纯静态、无构建步骤、无第三方依赖。',
    '',
  ].join('\n');
  files['app.html'] = renderApp(v.files, { projectId: p.id, mode: 'export' });
  const zip = zipFiles(files, { prefix: folder });
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${folder}.zip"`);
  res.send(zip);
});

// ---------- HTML rendering ----------
/** 素材文件（assets/*.svg）→ data URI。产物是单文档（srcdoc / 公开页），相对路径引用在 srcdoc 里必然 404，
 *  所以素材不能"放着让浏览器去取"，只能在渲染时内联。只支持 SVG：它是文本，能进 files 这个 JSON 字段，也是 agent
 *  用 write 工具唯一画得出来的图（位图要走外部生图服务，见 README 扩展项）。 */
function inlineAssets(files) {
  const map = new Map();
  for (const [name, content] of Object.entries(files)) {
    if (!/^assets\/[\w.-]+\.svg$/i.test(name) || typeof content !== 'string') continue;
    // SVG 作 data URI 不用 base64：URL 编码后更小，且中文/特殊字符安全。# 必须编码（否则被当成 fragment 截断）。
    const uri = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(content.trim());
    map.set(name, uri);
    map.set('./' + name, uri);
  }
  return map;
}
// 右边界 (?![\w.]) ："assets/notes.svg.txt" 不是 svg 引用。左边界由前缀（引号/属性等号/url(）天然提供。
const ASSET_ATTR = /(\b(?:src|href|poster)\s*=\s*["'])(\.\/)?(assets\/[\w.-]+\.svg)(?![\w.])(["'])/gi;
const ASSET_CSS = /url\(\s*(['"]?)(\.\/)?(assets\/[\w.-]+\.svg)(?![\w.])\1\s*\)/gi;
const ASSET_JS = /(['"`])(\.\/)?(assets\/[\w.-]+\.svg)(?![\w.])\1/g;

export function renderApp(files, { projectId, mode, kv }) {
  const assets = inlineAssets(files);
  const resolve = (ref) => assets.get(ref) ?? assets.get('./' + ref) ?? null;
  const rewriteRefs = (text) => text.replace(ASSET_ATTR, (m, pre, _dot, name, post) => { const u = resolve(name); return u ? `${pre}${u}${post}` : m; });
  const rewriteCssUrls = (css) => css.replace(ASSET_CSS, (m, _q, _dot, name) => { const u = resolve(name); return u ? `url("${u}")` : m; });
  let html = rewriteRefs(files['index.html'] || '');
  // 把 styles.css / app.js 内联进去：公开页和预览都只有一个 HTML 文档，iframe srcdoc 直接用。
  if (files['styles.css']) {
    const css = rewriteCssUrls(files['styles.css']);
    html = html.replace('</head>', `<style>\n${css}\n</style>\n</head>`) || html;
    if (!/<\/head>/i.test(files['index.html'] || '')) html = `<style>${css}</style>` + html;
  }
  if (files['app.js']) {
    // JS 里拼路径（img.src = 'assets/logo.svg'）的引用也换成 data URI；只换引号包住的字面量，避免误伤代码。
    const js = files['app.js'].replace(ASSET_JS, (m, q, _dot, name) => { const u = resolve(name); return u ? q + u + q : m; });
    html = html.replace('</body>', `<script>\n${js}\n</script>\n</body>`) || html;
    if (!/<\/body>/i.test(files['index.html'] || '')) html += `<script>${js}</script>`;
  }
  // 去掉生成的 app 自己引用外链 css/js（已内联），避免 404
  html = html
    .replace(/<link[^>]+href=["'](?:\.\/)?styles\.css["'][^>]*>/gi, '')
    .replace(/<script[^>]+src=["'](?:\.\/)?app\.js["'][^>]*><\/script>/gi, '');
  // export：用户下载走的产物，一个文件在任何地方双击就能开（file://、任意静态托管）。
  // 不注入 bootstrap：垫片是为工作台 iframe（opaque origin）和公开页服务的，离线文件用浏览器自己的 localStorage。
  if (mode === 'export') return html;
  // bootstrap 注入到 <head> 最前面：必须在 app 代码之前拿到 localStorage 垫片。
  // KV 以 JSON 内联：是用户数据，要防 </script> 逃逸——序列化后把 < 转义，JSON.parse 侧不受影响。
  const kvJson = JSON.stringify(kv || {}).replace(/</g, '\\u003c');
  const bootstrap = `<script>${BOOTSTRAP.replace(/__MODE__/g, mode).replace(/__KV__/g, kvJson)}</script>`;
  if (/<head[^>]*>/i.test(html)) html = html.replace(/<head[^>]*>/i, (m) => `${m}\n${bootstrap}`);
  else html = bootstrap + html;
  return html;
}

/** localStorage 垫片。
 *  preview 模式（工作台 iframe，opaque origin 没有自己的 localStorage）：内存镜像 + postMessage 落到服务端 KV。
 *  KV 在渲染时内联（__KV__），app 启动就是正确状态——postMessage hydrate 永远晚于同步初始化脚本，会有竞态。
 *  其他模式（public /view 顶层页、thumb 缩略图）：不碰 localStorage——访客用的是浏览器自己的存储，各访客互不干扰，
 *  也绝不写回作者的 KV（否则任何人打开链接都能篡改作者数据）。
 *
 *  选取层（visual edit）：父页发 atoms:pick:start 后进入"点选"态，点击元素 → 回 atoms:pick（元素路径 + 文本片段），
 *  父页把它作为上下文交给 agent。只能放在这里：iframe 是 opaque origin，父页拿不到它的 DOM；也收不到 CDP 的 execution context。 */
function renderBootstrap() {
  return `(function(){
  var MODE = '__MODE__';
  if (MODE !== 'preview') return;
  var mem = __KV__ || {};
  var pending = [];
  function flush(){ while(pending.length){ var m = pending.shift(); try{ parent.postMessage(m, '*'); }catch(e){} } }
  var LS = {
    getItem: function(k){ k = String(k); return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : null; },
    setItem: function(k, v){ k = String(k); v = String(v); mem[k] = v; pending.push({ type:'atoms:kv', key:k, value:v }); flush(); },
    removeItem: function(k){ k = String(k); delete mem[k]; pending.push({ type:'atoms:kv', key:k, value:null, remove:true }); flush(); },
    clear: function(){ mem = {}; pending.push({ type:'atoms:kv', key:null, value:null, clear:true }); flush(); },
    key: function(i){ return Object.keys(mem)[i] || null; },
    get length(){ return Object.keys(mem).length; }
  };
  try { Object.defineProperty(window, 'localStorage', { value: LS, configurable: true }); } catch(e) { window.localStorage = LS; }

  // ---- 可视化选取 ----
  var picking = false, hl = null;
  function cssPath(el){
    if (!(el instanceof Element)) return '';
    var parts = [];
    while (el && el.nodeType === 1 && el !== document.body && parts.length < 6) {
      var sel = el.tagName.toLowerCase();
      if (el.id) { sel = '#' + el.id; parts.unshift(sel); break; }
      if (el.className && typeof el.className === 'string') {
        var cls = el.className.trim().split(/\\s+/).filter(function(c){ return c && c.indexOf('atoms-pick') !== 0; }).slice(0, 2);
        if (cls.length) sel += '.' + cls.join('.');
      }
      var parent = el.parentElement;
      if (parent) {
        var sib = parent.children, same = 0, idx = 0;
        for (var i = 0; i < sib.length; i++) { if (sib[i].tagName === el.tagName) { same++; if (sib[i] === el) idx = same; } }
        if (same > 1) sel += ':nth-of-type(' + idx + ')';
      }
      parts.unshift(sel);
      el = parent;
    }
    return 'body' + (parts.length ? ' > ' + parts.join(' > ') : '');
  }
  function describe(el){
    var text = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 60);
    var attrs = [];
    if (el.placeholder) attrs.push('placeholder="' + el.placeholder + '"');
    if (el.getAttribute('aria-label')) attrs.push('aria-label="' + el.getAttribute('aria-label') + '"');
    return { type: 'atoms:pick', path: cssPath(el), tag: el.tagName.toLowerCase(), text: text, attrs: attrs.join(' ') };
  }
  function ensureHl(){
    if (hl) return hl;
    hl = document.createElement('div'); hl.className = 'atoms-pick-hl';
    hl.style.cssText = 'position:fixed;pointer-events:none;border:2px solid #6c8cff;background:rgba(108,140,255,.15);border-radius:4px;z-index:2147483647;transition:all .06s;display:none';
    (document.body || document.documentElement).appendChild(hl);
    return hl;
  }
  function move(e){
    var el = e.target; if (!el || el === hl || !el.getBoundingClientRect) return;
    var r = el.getBoundingClientRect(), h = ensureHl();
    h.style.display = 'block'; h.style.left = r.left + 'px'; h.style.top = r.top + 'px'; h.style.width = r.width + 'px'; h.style.height = r.height + 'px';
  }
  function click(e){
    e.preventDefault(); e.stopPropagation();
    var el = e.target; if (!el || el === hl) return;
    try{ parent.postMessage(describe(el), '*'); }catch(_){}
    stop();
  }
  function key(e){ if (e.key === 'Escape') stop(); }
  function start(){ if (picking) return; picking = true; document.addEventListener('mousemove', move, true); document.addEventListener('click', click, true); document.addEventListener('keydown', key, true); document.documentElement.style.cursor = 'crosshair'; }
  function stop(){ if (!picking) return; picking = false; document.removeEventListener('mousemove', move, true); document.removeEventListener('click', click, true); document.removeEventListener('keydown', key, true); if (hl) hl.style.display = 'none'; document.documentElement.style.cursor = ''; }
  window.addEventListener('message', function(e){
    var d = e.data; if (!d) return;
    if (d.type === 'atoms:pick:start') start();
    else if (d.type === 'atoms:pick:stop') stop();
  });
})();`;
}
