// scripts/e2e-stop.mjs — 「点停止之后到底发生了什么」（核心链路顺滑度；ARCHITECTURE §12 #18 的验收）。
// 修之前的症状：停止只是前端断开连接，服务端照跑、照落版本——用户以为没改，实际改了，要刷新才看得见。
// 要证的是（一次真实模型轮次，中途点停止）：
//   1. 点下去之后按钮变成禁用的「正在停止…」（服务端收尾是异步的，不能让用户以为还能再点）；
//   2. 服务端真的停了：项目回到 idle、版本数不变（半成品没落版本）；
//   3. 落了一条「已停止」气泡（刷新后还在——这是"确实停了"的可核对凭据，不是只存在于实时流里的提示）；
//   4. 收尾后实时区撤掉（否则半截活动卡与"已停止"气泡并排画两份，没收到 tool_end 的工具永远转圈）；
//   5. 输入框解锁、停止按钮消失、没有残留转圈。
// 为什么用真模型而不是垫片：垫片证不到"服务端取消"这一半（e2e-no-version 已覆盖垫片能证的那一半）。
// 模型耗时不稳定 → 停止的时刻选在流开始后 1.2s；若那时服务端其实已经空闲（轮次已结束），测试无效，直接判 FAIL 而不是放行。
// 用法：node scripts/e2e-stop.mjs  （需要 Chrome；server 跑在 :8787；**调一次真实模型，提前掐断**）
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
  // 种下去的内容写进预览标题，之后用来确认"应用没变"。
  await waitFor(`document.querySelector('.composer .btn-send') !== null`, 5000);

  const type = async (text) => evaluate(`(() => { const t = document.querySelector('.composer textarea'); if (!t) return false; const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(t, ${JSON.stringify(text)}); t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  check(await type('把页面标题改成「停止探针改」，并把按钮文字改成「确认」，再加三段介绍文字'), '输入一句会动文件的修改');
  check(await evaluate(`document.querySelector('.btn-send').click(); true`), '点发送');
  check(await waitFor(`document.querySelector('.btn-stop') !== null && document.querySelector('.btn-stop').textContent.trim() === '停止'`, 8000), '轮次开始：出现「停止」按钮');

  // 等流真的在跑（收到第一个事件），再等一小会儿让 agent 开始调工具，然后点停止。
  check(await waitFor(`document.querySelector('.live-turn') !== null`, 10000), '实时区出现（流在走）');
  await sleep(1200);

  // 点停止。记下点击前服务端的状态：如果这时已经 idle，说明轮次在我们点之前就跑完了，这次测试不作数。
  const before = await j('GET', `/api/projects/${projId}`);
  const serverWasBusy = before.body.project?.status === 'running';
  check(serverWasBusy, '前置条件：点停止时服务端仍在跑（否则本次测试无效）', `status=${before.body.project?.status}`);
  check(await evaluate(`document.querySelector('.btn-stop').click(); true`), '点「停止」');
  check(await waitFor(`(() => { const b = document.querySelector('.btn-stop'); return b && b.disabled && b.textContent.trim() === '正在停止…'; })()`, 4000), '按钮立刻变成禁用的「正在停止…」（服务端收尾期间不能再点）');

  // 服务端收尾：abort → waitForIdle → 落"已停止" → idle。前端 waitUntilIdle 轮询到 idle 后 load()。
  check(await waitFor(`document.querySelector('.btn-stop') === null && document.querySelector('.btn-send') !== null`, SETTLE_MS), '收尾完成：停止按钮消失、发送按钮回来');
  check(await waitFor(`document.querySelector('.composer textarea') !== null && !document.querySelector('.composer textarea').disabled`, 4000), '输入框解锁');
  check(await waitFor(`document.querySelector('.live-turn') === null && document.querySelector('.thinking') === null`, 8000), '实时区撤掉、没有残留转圈（半截活动卡不与"已停止"并排画两份）');

  // 服务端事实：idle、版本数不变、落了一条 stopped 气泡。
  const after = await j('GET', `/api/projects/${projId}`);
  check(after.body.project.status === 'idle', '服务端项目回到 idle', `status=${after.body.project.status}`);
  check(after.body.project.current_version === versionsBefore && after.body.project.versions.length === versionsBefore, '版本数不变：写到一半的产出没有落版本', `cv=${after.body.project.current_version} n=${after.body.project.versions.length}`);
  const stoppedMsgs = (after.body.messages || []).filter((m) => m.role === 'assistant' && m.kind === 'text' && m.content?.stopped === true);
  check(stoppedMsgs.length === 1, '服务端落了恰好一条 stopped 气泡（刷新后仍可见的"确实停了"凭据）', `count=${stoppedMsgs.length}`);
  check(stoppedMsgs[0]?.content?.text === ABORTED_REPLY, '气泡正文就是 intent.mjs 的 ABORTED_REPLY（文案单点来源）');
  // 和基线比，不是比 0：种版本那一步（手动保存）自己就落了一条 version 消息。
  const versionMsgsAfter = (after.body.messages || []).filter((m) => m.role === 'assistant' && m.kind === 'version').length;
  const versionMsgsBefore = (before.body.messages || []).filter((m) => m.role === 'assistant' && m.kind === 'version').length;
  check(versionMsgsAfter === versionMsgsBefore, '这一轮没有新增 version 消息（不是"跑完了"）', `before=${versionMsgsBefore} after=${versionMsgsAfter}`);
  // 信息行（不是断言）：tool_start 只发不落库、tool_end 落库（routes 的 emit），所以 start 恒为 0；
  // 被掐断时最后那个工具多半没有 tool_end，回放时 toActivity 不画它——这才是要的（不出现永远转圈的卡）。
  const openTools = (after.body.messages || []).filter((m) => m.role === 'event' && m.kind === 'tool_start').length;
  const closedTools = (after.body.messages || []).filter((m) => m.role === 'event' && m.kind === 'tool_end').length;
  console.log(`info 工具事件 start=${openTools} end=${closedTools}（被打断的最后一个工具没有 end，属预期）`);

  // 页面上此刻就有「已停止」气泡（load() 拉回来的回放），标签文字正确。
  const tags = await evaluate(`[...document.querySelectorAll('.guard-tag')].map((e) => e.textContent.trim())`);
  check(tags.includes('已停止'), '页面上有「已停止」标签的气泡', JSON.stringify(tags));
  const bubbles = await evaluate(`[...document.querySelectorAll('.bubble.guarded')].filter((b) => b.textContent.includes('已停止')).length`);
  check(bubbles === 1, '「已停止」气泡只画一份', `count=${bubbles}`);

  // 刷新后仍在（证明是落库的，不是实时流里的）。hash 路由：先去别的 hash 再回来，确保工作台重新挂载。
  await evaluate(`location.hash = '#/'`);
  await waitFor(`document.querySelector('.composer textarea') === null`, 5000);
  await b.navigate(`${BASE}/#/p/${projId}`);
  check(await waitFor(`[...document.querySelectorAll('.guard-tag')].some((e) => e.textContent.trim() === '已停止')`, 15000), '刷新后「已停止」气泡仍在');
  check((await evaluate(`document.querySelectorAll('.live-turn').length`)) === 0, '刷新后没有实时区');
  // 应用没变：预览仍是种下去的内容（标题文字没被改）。
  const f = await j('GET', `/api/projects/${projId}/files`);
  check(String(f.body.files?.['index.html'] ?? '').includes('已有应用') && !String(f.body.files?.['index.html'] ?? '').includes('停止探针改'), '当前应用的文件仍是停止前的版本', `cv=${after.body.project.current_version}`);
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
