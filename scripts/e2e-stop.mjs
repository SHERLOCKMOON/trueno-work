// scripts/e2e-stop.mjs — 「点停止之后到底发生了什么」（核心链路顺滑度；ARCHITECTURE §12 #18 的验收）。
// 修之前的症状：停止只是前端断开连接，服务端照跑、照落版本——用户以为没改，实际改了，要刷新才看得见。
// 要证的是（真实模型轮次，中途点停止），**两个阶段各停一次**：
//   阶段 A · 门卫阶段（分类器还在判断"该不该做"，agent 尚未开跑）：
//     A1 落的凭据是「已停止」，不是门卫的"没听明白要做什么"；
//     A2 没有 intent 事件（证明确实停在分类完成之前，而不是碰巧停在后面）。
//     背景：真实分类耗时 1.1–1.8s（实测 12 次，中位 1.4s），而项目在分类**之前**就置 running、停止按钮就已出现，
//     用户在这个窗口点停止并不罕见。修之前这条路径把取消当成分类器故障、fail-closed 成 unclear——
//     用户点了停止，对话里却留下"没动手 · 没听明白要做什么"（本测试 12-11 的全量回归抓到）。
//   阶段 B · agent 阶段（首个工具已开始，文件正在被改）：
//     B1 点下去之后按钮变成禁用的「正在停止…」（服务端收尾是异步的，不能让用户以为还能再点）；
//     B2 服务端真的停了：项目回到 idle、版本数不变（半成品没落版本）；
//     B3 落了一条「已停止」气泡（刷新后还在——这是"确实停了"的可核对凭据，不是只存在于实时流里的提示）；
//     B4 收尾后实时区撤掉（否则半截活动卡与"已停止"气泡并排画两份，没收到 tool_end 的工具永远转圈）；
//     B5 输入框解锁、停止按钮消失、没有残留转圈。
// 为什么用真模型而不是垫片：垫片证不到"服务端取消"这一半（e2e-no-version 已覆盖垫片能证的那一半）。
// 为什么不靠 sleep 定停止时刻：模型耗时不稳定，固定等待会让"停在哪个阶段"变成掷骰子（上一版 sleep(1200) 即是）。
//   现在每个阶段都等到该阶段**独有的页面信号**再点，并用服务端事实证明确实停在了那里；
//   若点停止时服务端其实已经空闲（轮次已结束），测试无效，直接判 FAIL 而不是放行。
// 用法：node scripts/e2e-stop.mjs  （需要 Chrome；server 跑在 :8787；**调两次真实模型，都提前掐断**）
import { launch, api, sleep } from './lib/cdp.mjs';
import { ABORTED_REPLY } from '../server/intent.mjs';

const BASE = process.env.BASE || 'http://127.0.0.1:8787';
const j = api(BASE);
const results = [];
const check = (ok, label, extra = '') => { results.push({ ok, label }); console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${extra ? '  ' + extra : ''}`); };
let projId = null;
let b = null;

// 点击停止到断言之间的硬上限：服务端 abort → waitForIdle → 落库 → idle，正常 1–3s；超过 30s 就是卡住了，别让脚本挂着。
const SETTLE_MS = 30000;
const PROMPT = '把页面标题改成「停止探针改」，并把按钮文字改成「确认」，再加三段介绍文字';
const type = async (text) => b.evaluate(`(() => { const t = document.querySelector('.composer textarea'); if (!t) return false; const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(t, ${JSON.stringify(text)}); t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
const send = () => b.evaluate(`document.querySelector('.btn-send').click(); true`);
const stopBtn = () => b.evaluate(`(() => { const b = document.querySelector('.btn-stop'); return b && b.textContent.trim(); })()`);

/**
 * 点停止并收集收尾后的事实。返回 { ok, … }；每条断言都已记录。
 * @param {object} o
 * @param {'gate'|'agent'} o.phase
 * @param {number} o.versionsBefore 种版本后的版本数
 * @param {number} o.stoppedBefore 之前已有的 stopped 气泡数
 */
async function stopOnce({ phase, versionsBefore, stoppedBefore }) {
  const { evaluate, waitFor } = b;
  const tag = `[${phase === 'gate' ? 'A 门卫' : 'B agent'}]`;

  check(await type(PROMPT), `${tag} 输入一句会动文件的修改`);
  check(await send(), `${tag} 点发送`);
  check(await waitFor(`(() => { const b = document.querySelector('.btn-stop'); return b !== null && b.textContent.trim() === '停止'; })()`, 8000), `${tag} 轮次开始：出现「停止」按钮`);
  check(await waitFor(`document.querySelector('.live-turn') !== null`, 10000), `${tag} 实时区出现（流在走）`);

  if (phase === 'agent') {
    // agent 阶段的独有信号：工具卡只在 tool_start 之后渲染（LiveView → ActivityCard，class "card activity compact"）。
    // 注意不是 .activity-group——那是历史回放的分组容器（ChatPanel），实时区里没有它。
    const toolUp = await waitFor(`document.querySelector('.live-turn .card.activity') !== null`, 60000);
    check(toolUp, `${tag} 首个工具已开始（活动卡出现）——现在停的才是 agent 轮`);
  }
  // 门卫阶段：拿到 .live-turn 后**立刻**点，不等。此时分类刚开始（1.1–1.8s），落在门卫窗口内；
  // 是否真的停在门卫之前，由下面的"没有 intent 事件"用服务端事实证明，不靠时间假设。

  // 点停止。记下点击前服务端的状态：如果这时已经 idle，说明轮次在我们点之前就跑完了，这次测试不作数。
  const before = await j('GET', `/api/projects/${projId}`);
  const serverWasBusy = before.body.project?.status === 'running';
  check(serverWasBusy, `${tag} 前置条件：点停止时服务端仍在跑（否则本次测试无效）`, `status=${before.body.project?.status}`);
  const versionMsgsBefore = (before.body.messages || []).filter((m) => m.role === 'assistant' && m.kind === 'version').length;
  check(await evaluate(`document.querySelector('.btn-stop').click(); true`), `${tag} 点「停止」`);
  check(await waitFor(`(() => { const b = document.querySelector('.btn-stop'); return b && b.disabled && b.textContent.trim() === '正在停止…'; })()`, 4000), `${tag} 按钮立刻变成禁用的「正在停止…」（服务端收尾期间不能再点）`);

  // 服务端收尾：abort → waitForIdle → 落"已停止" → idle。前端 waitUntilIdle 轮询到 idle 后 load()。
  check(await waitFor(`document.querySelector('.btn-stop') === null && document.querySelector('.btn-send') !== null`, SETTLE_MS), `${tag} 收尾完成：停止按钮消失、发送按钮回来`);
  check(await waitFor(`document.querySelector('.composer textarea') !== null && !document.querySelector('.composer textarea').disabled`, 4000), `${tag} 输入框解锁`);
  check(await waitFor(`document.querySelector('.live-turn') === null && document.querySelector('.thinking') === null`, 8000), `${tag} 实时区撤掉、没有残留转圈（半截活动卡不与"已停止"并排画两份）`);

  // 服务端事实：idle、版本数不变、落了一条新的 stopped 气泡。
  const after = await j('GET', `/api/projects/${projId}`);
  check(after.body.project.status === 'idle', `${tag} 服务端项目回到 idle`, `status=${after.body.project.status}`);
  check(after.body.project.current_version === versionsBefore && after.body.project.versions.length === versionsBefore, `${tag} 版本数不变：写到一半的产出没有落版本`, `cv=${after.body.project.current_version} n=${after.body.project.versions.length}`);
  const msgs = after.body.messages || [];
  const stoppedMsgs = msgs.filter((m) => m.role === 'assistant' && m.kind === 'text' && m.content?.stopped === true);
  check(stoppedMsgs.length === stoppedBefore + 1, `${tag} 服务端新落恰好一条 stopped 气泡（刷新后仍可见的"确实停了"凭据）`, `count=${stoppedMsgs.length} before=${stoppedBefore}`);
  check(stoppedMsgs.at(-1)?.content?.text === ABORTED_REPLY, `${tag} 气泡正文就是 intent.mjs 的 ABORTED_REPLY（文案单点来源）`);
  // 这一轮新增的 assistant 文本里**不能有**门卫气泡：门卫拦截（unclear / off_scope）也会 guarded，但它的标签不是"已停止"。
  const newAssistant = msgs.slice((before.body.messages || []).length).filter((m) => m.role === 'assistant');
  const guardNonStop = newAssistant.filter((m) => m.kind === 'text' && m.content?.guarded === true && m.content?.stopped !== true);
  check(guardNonStop.length === 0, `${tag} 这一轮没有落任何"门卫拦截"气泡（用户点的停止不该被说成"没听明白"）`, JSON.stringify(guardNonStop.map((m) => m.content?.intent)));
  const versionMsgsAfter = msgs.filter((m) => m.role === 'assistant' && m.kind === 'version').length;
  check(versionMsgsAfter === versionMsgsBefore, `${tag} 这一轮没有新增 version 消息（不是"跑完了"）`, `before=${versionMsgsBefore} after=${versionMsgsAfter}`);

  // 页面上此刻就有「已停止」气泡（load() 拉回来的回放），标签文字正确。
  const tags = await evaluate(`[...document.querySelectorAll('.guard-tag')].map((e) => e.textContent.trim())`);
  check(tags.filter((t) => t === '已停止').length === stoppedBefore + 1, `${tag} 页面上有 N+1 个「已停止」标签的气泡`, JSON.stringify(tags));
  const bubbles = await evaluate(`[...document.querySelectorAll('.bubble.guarded')].filter((b) => b.textContent.includes('已停止')).length`);
  check(bubbles === stoppedBefore + 1, `${tag}「已停止」气泡每个只画一份`, `count=${bubbles}`);
  return { stoppedBefore: stoppedMsgs.length };
}

try {
  // 先种一个版本：否则工作台一打开就自动发首轮（auto-first-turn），输入框还没等我们点就已在跑。
  const c = await j('POST', '/api/projects', { name: '__e2e_stop__', prompt: 'probe' });
  projId = c.body.project.id;
  const HTML = '<!doctype html><html lang="zh"><head><title>停止探针</title></head><body><h1 id="t">已有应用</h1><button id="b">点我</button></body></html>';
  const v = await j('POST', `/api/projects/${projId}/versions`, { files: { 'index.html': HTML }, summary: 'seed' });
  if (v.status >= 300) throw new Error('seed version failed ' + v.status + ' ' + JSON.stringify(v.body));
  const versionsBefore = v.body.version?.n ?? 1;

  b = await launch({ port: 9343, tag: 'e2e-stop', base: BASE });
  const { evaluate, waitFor } = b;
  await b.navigate(`${BASE}/#/p/${projId}`);
  check(await waitFor(`document.querySelector('.stage-body iframe') !== null && document.querySelector('.composer textarea') !== null`, 15000), '工作台打开（已种版本，不触发自动首轮）');
  await waitFor(`document.querySelector('.composer .btn-send') !== null`, 5000);

  // ── 阶段 A：门卫阶段停止 ──────────────────────────────────────────────
  const a = await stopOnce({ phase: 'gate', versionsBefore, stoppedBefore: 0 });
  // A 阶段的身份证明：这一轮没有 intent 事件 = 分类没跑完就被取消。intent 事件只在分类**返回之后**才发（runGate 的 onIntent）。
  // （不能用"没有 tool_start"来证明：tool_start 只发不落库——routes 的 emit 明确 return——那条断言恒真，什么都证明不了。）
  const afterA = await j('GET', `/api/projects/${projId}`);
  const msgsA = afterA.body.messages || [];
  const intentEventsA = msgsA.filter((m) => m.role === 'event' && m.kind === 'intent').length;
  const closedToolsA = msgsA.filter((m) => m.role === 'event' && m.kind === 'tool_end').length;
  check(intentEventsA === 0, '[A 门卫] 确实停在分类完成之前：没有 intent 事件（而不是碰巧停在后面）', `intent=${intentEventsA}`);
  check(closedToolsA === 0, '[A 门卫] agent 没有跑完任何工具', `tool_end=${closedToolsA}`);

  // ── 阶段 B：agent 阶段停止 ────────────────────────────────────────────
  const d = await stopOnce({ phase: 'agent', versionsBefore, stoppedBefore: a.stoppedBefore });
  const afterB = await j('GET', `/api/projects/${projId}`);
  const msgsB = afterB.body.messages || [];
  // B 阶段两条身份证明互相独立：页面上的活动卡只在收到 tool_start 之后渲染（stopOnce 里已断言）；
  // 这里再用落库的事实——这一轮过了门卫（有 intent 事件）。
  const newSinceA = msgsB.slice(msgsA.length);
  const intentEventsB = newSinceA.filter((m) => m.role === 'event' && m.kind === 'intent').length;
  check(intentEventsB >= 1, '[B agent] 身份证明：这一轮过了门卫（有 intent 事件）', `intent=${intentEventsB}`);
  console.log(`info 工具事件 end=${newSinceA.filter((m) => m.role === 'event' && m.kind === 'tool_end').length}（tool_start 只发不落库；被打断的最后一个工具没有 end，属预期）`);

  // 刷新后仍在（证明是落库的，不是实时流里的）。hash 路由：先去别的 hash 再回来，确保工作台重新挂载。
  await evaluate(`location.hash = '#/'`);
  await waitFor(`document.querySelector('.composer textarea') === null`, 5000);
  await b.navigate(`${BASE}/#/p/${projId}`);
  check(await waitFor(`[...document.querySelectorAll('.guard-tag')].filter((e) => e.textContent.trim() === '已停止').length === ${d.stoppedBefore}`, 15000), `刷新后 ${d.stoppedBefore} 条「已停止」气泡仍在`);
  check((await evaluate(`document.querySelectorAll('.live-turn').length`)) === 0, '刷新后没有实时区');
  // 应用没变：预览仍是种下去的内容（标题文字没被改）。
  const f = await j('GET', `/api/projects/${projId}/files`);
  check(String(f.body.files?.['index.html'] ?? '').includes('已有应用') && !String(f.body.files?.['index.html'] ?? '').includes('停止探针改'), '两次停止之后，当前应用的文件仍是停止前的版本', `cv=${afterB.body.project.current_version}`);
} catch (e) {
  check(false, 'unexpected error', e?.message || String(e));
} finally {
  b?.close();
  if (projId) {
    // 删除可能撞 409（项目仍在 running 的极短窗口）：最多等 10 × 2s，别把临时项目留在用户列表里。
    let d = { status: 0 };
    for (let i = 0; i < 10 && d.status !== 200; i++) { d = await j('DELETE', `/api/projects/${projId}`); if (d.status !== 200) await sleep(2000); }
    check(d.status === 200, '临时项目已删除', 'status ' + d.status);
  }
  const passed = results.filter((r) => r.ok).length;
  console.log(`\ne2e-stop: ${passed} passed, ${results.length - passed} failed`);
  process.exit(results.every((r) => r.ok) ? 0 : 1);
}
