// scripts/e2e-race-ui.mjs — 竞速对比在真浏览器里的样子（左栏开关 → 中栏 A|B 并排 → 采用）。
// scripts/e2e-race.mjs 证的是 REST/SSE 契约（事件顺序、并发、落库、pick 语义），这里只证 UI：
//   1. 发送前：「竞速」开关 → 发送键变「竞速发送」；
//   2. 进行中：自动切到竞速 tab，两列都在跑；
//   3. 完成后：两列各自有版本号、耗时、可点的「采用」，**两个预览文档都真的加载了**（iframe 元素存在 ≠ 文档可用）；
//   4. 采用 B：按钮变「已采用」并禁用，项目 current_version 指向 B；
//   5. 左栏出现竞速结果卡 + 版本列表标出两条竞速候选。
// **会调模型**（两条 lane 并行，实测每条约 10–12s）。用法：node scripts/e2e-race-ui.mjs （需要 Chrome；server 跑在 :8787）
import { launch, api, sleep } from './lib/cdp.mjs';

const BASE = process.env.BASE || 'http://127.0.0.1:8787';
const j = api(BASE);
const results = [];
const check = (ok, label, extra = '') => { results.push({ ok, label }); console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${extra ? '  ' + extra : ''}`); };
let projId = null;
let b = null;

// 两列的实时快照：字母 / 是否在跑 / 状态文案 / 版本 tag / 采用键文案与可用性。
const lanes = () => b.evaluate(`[...document.querySelectorAll('.race-lane')].map(l => ({ letter: l.querySelector('.race-letter')?.textContent, running: l.classList.contains('is-running'), error: l.classList.contains('is-error'), status: l.querySelector('.race-status')?.textContent.trim(), tag: l.querySelector('.race-head .tag')?.textContent ?? null, pick: l.querySelector('.race-pick') ? { text: l.querySelector('.race-pick').textContent.trim(), disabled: l.querySelector('.race-pick').disabled } : null, snippet: !!l.querySelector('.race-snippet'), iframes: l.querySelectorAll('.race-preview iframe').length }))`);

// 先 seed 一个版本再打开页面：current_version === 0 时工作台会自动发首轮（auto-first-turn），
// 首轮进行中 composer 渲染的是「停止」而不是发送键/竞速开关——那是普通生成的行为，不是这里要测的东西。
// 竞速对"已有页面上的一句修改"也更有代表性：两条 lane 是对同一基线的两种改法。
const SEED = '<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>番茄钟</title><style>body{font-family:system-ui;display:grid;place-items:center;min-height:100vh;margin:0;background:#fff7ed;color:#1c1917}main{text-align:center}.num{font-size:96px;font-weight:700;margin:0}button{font-size:18px;padding:10px 22px;margin:6px;border:0;border-radius:10px;background:#ea580c;color:#fff}</style></head><body><main><p class="num" id="num">25:00</p><button id="start">开始</button><button id="reset">重置</button></main></body></html>';
const PROMPT = '给这个番茄钟加一个"专注中"的状态文字：点开始后显示正在专注，点重置后消失。其它都不要动。';

try {
  const c = await j('POST', '/api/projects', { name: '__e2e_race_ui__', prompt: PROMPT });
  projId = c.body.project.id;
  const seed = await j('POST', `/api/projects/${projId}/versions`, { files: { 'index.html': SEED }, summary: 'seed' });
  if (seed.status >= 300) throw new Error('seed version failed ' + seed.status + ' ' + JSON.stringify(seed.body));

  b = await launch({ port: 9341, tag: 'race-ui', base: BASE });
  const { evaluate, waitFor, clickText } = b;
  const activeTab = () => evaluate(`document.querySelector('.stage-tab.active')?.textContent.trim() ?? null`);

  await b.navigate(`${BASE}/#/p/${projId}`);
  check(await waitFor(`document.querySelector('.btn-race-toggle') !== null`, 15000), '工作台打开，有「竞速」开关');
  check((await evaluate(`document.querySelector('.btn-race-toggle').getAttribute('aria-pressed')`)) === 'false', '竞速开关默认关（普通发送不受影响）');
  check(await evaluate(`document.querySelector('.stage-tab.active')?.textContent.trim()`) === '预览', '默认在预览 tab');
  check((await evaluate(`[...document.querySelectorAll('.stage-tab')].some(t => t.textContent.includes('竞速'))`)) === false, '没竞速过时不出现竞速 tab');

  // ---- 1. 开关 ----
  check(await clickText('竞速'), '点「竞速」开关');
  check(await waitFor(`document.querySelector('.btn-race-toggle')?.getAttribute('aria-pressed') === 'true'`, 3000), '开关变为 on');
  check(await evaluate(`document.querySelector('.btn-send').textContent.trim()`) === '竞速发送', '发送键变「竞速发送」');
  check(/竞速/.test(await evaluate(`document.querySelector('textarea')?.placeholder ?? ''`)), '输入框提示语说明竞速');

  // ---- 2. 发送 → 进行中 ----
  await evaluate(`(() => { const t = document.querySelector('textarea'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(t, ${JSON.stringify(PROMPT)}); t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  check(await clickText('竞速发送'), '点「竞速发送」');
  check(await waitFor(`document.querySelector('.stage-tab.active')?.textContent.includes('竞速')`, 8000), '自动切到竞速 tab', `tab=${await activeTab()}`);
  check(await waitFor(`document.querySelectorAll('.race-lane').length === 2`, 8000), '出现 A / B 两列');
  const mid = await lanes();
  check(mid.length === 2 && mid[0]?.letter === 'A' && mid[1]?.letter === 'B', '左 A 右 B', JSON.stringify(mid.map((l) => l?.letter)));
  check(mid.every((l) => l?.running && l?.status?.includes('进行中')), '进行中：两列都是「进行中」', JSON.stringify(mid.map((l) => l?.status)));
  check(mid.every((l) => l?.pick?.disabled === true), '进行中：「采用」不可点（等两条都完成）', JSON.stringify(mid.map((l) => l?.pick)));
  check(/竞速中/.test(await evaluate(`document.querySelector('textarea')?.placeholder ?? ''`)), '输入框进入「竞速中」占位');
  check(await evaluate(`document.querySelector('.btn-send') === null && document.querySelector('.btn-stop') !== null`), '发送键换成「停止」');
  // 两条 lane 的实时进度：每列底部一行"最近动态"（工具 / 文本尾巴 / 已执行步数，见 RacePanel 的 snippet）。
  // 只认真实存在的 class（`.race-progress` 以前写在这条断言里，但面板里根本没有它——那一半是恒假条件）。
  check(await waitFor(`document.querySelector('.race-snippet') !== null`, 8000), '进行中有实时进度片段（工具调用 / 文本 / 已执行步数）');

  // ---- 3. 完成 ----
  check(await waitFor(`[...document.querySelectorAll('.race-lane')].every(l => !l.classList.contains('is-running'))`, 90000), '两列都结束（≤90s）');
  const done = await lanes();
  check(done.every((l) => !l?.error && /^完成 · \d+\.\ds$/.test(l?.status ?? '')), '两列都是「完成 · N.Ns」', JSON.stringify(done.map((l) => l?.status)));
  check(done.every((l) => /^v\d+$/.test(l?.tag ?? '')), '两列各带版本号 tag', JSON.stringify(done.map((l) => l?.tag)));
  check(done.every((l) => l?.iframes === 1), '每列一个预览 iframe', JSON.stringify(done.map((l) => l?.iframes)));
  check(done.every((l) => l?.pick?.text === '采用' && l?.pick?.disabled === false), '完成后两列「采用」都可点', JSON.stringify(done.map((l) => l?.pick)));
  // 这才是"预览真的加载了"：iframe 元素在 srcDoc 文档的上下文报到之前就存在。
  let frames = 0;
  for (let i = 0; i < 40 && frames < 2; i++) { frames = await b.frameCount(); if (frames < 2) await sleep(250); }
  check(frames >= 2, '两个预览文档都真正加载（可求值的 iframe 上下文 ≥ 2）', `frames=${frames} childSessions=${b.childSessions.size}`);
  // 并排：两列左边缘不同（A 在左、B 在右），且互不遮挡。
  const boxes = await evaluate(`[...document.querySelectorAll('.race-lane')].map(l => { const r = l.getBoundingClientRect(); return { x: Math.round(r.x), w: Math.round(r.width), h: Math.round(r.height) }; })`);
  check(boxes.length === 2 && boxes[1].x > boxes[0].x + boxes[0].w - 1, 'A|B 左右并排不重叠', JSON.stringify(boxes));
  check(boxes.every((r) => r.h > 100), '两列都有可见高度', JSON.stringify(boxes));
  check(await waitFor(`document.querySelector('.race-card') !== null`, 10000), '左栏出现竞速结果卡');
  check(await evaluate(`document.querySelector('.race-card-title')?.textContent.trim()`) === '竞速结果', '结果卡标题「竞速结果」');
  check(await evaluate(`document.querySelector('.race-card')?.textContent.includes('A') && document.querySelector('.race-card')?.textContent.includes('B')`), '结果卡列出 A 和 B');
  check(await evaluate(`document.querySelector('.btn-race-toggle')?.getAttribute('aria-pressed')`) === 'false', '发完自动关竞速开关（下次是普通发送）');
  check(await evaluate(`document.querySelector('.btn-send')?.textContent.trim()`) === '发送', '发送键恢复「发送」');

  // ---- 4. 采用 B ----
  const before = (await j('GET', `/api/projects/${projId}`)).body.project;
  check(before.current_version === 1, '采用前 current_version 仍是 seed（竞速不替用户做决定）', `cv=${before.current_version}`);
  const vA = Number((done[0]?.tag ?? '').replace(/\D/g, ''));
  const vB = Number((done[1]?.tag ?? '').replace(/\D/g, ''));
  await evaluate(`document.querySelectorAll('.race-lane')[1].querySelector('.race-pick').click()`);
  check(await waitFor(`document.querySelectorAll('.race-lane')[1].querySelector('.race-pick')?.textContent.trim() === '已采用'`, 8000), '点 B「采用」→ 按钮变「已采用」');
  const after = await lanes();
  check(after[1]?.pick?.disabled === true, '已采用后 B 的按钮禁用（再点没有意义）');
  check(after[0]?.pick?.text === '采用' && after[0]?.pick?.disabled === false, 'A 仍然可以改选', JSON.stringify(after.map((l) => l?.pick)));
  const proj = (await j('GET', `/api/projects/${projId}`)).body.project;
  check(proj.current_version === vB && vB > 0, '项目 current_version 指向 B 的版本', `cv=${proj.current_version} vB=${vB}`);
  // 采用后主预览应展示 B 的产物：切回预览 tab，iframe 文档里有"开始"按钮。
  await clickText('预览');
  check(await waitFor(`document.querySelector('.stage-body iframe') !== null`, 5000), '切回预览 tab');
  let bodyText = '';
  for (let i = 0; i < 30 && !bodyText; i++) { try { bodyText = await b.inFrame(`document.body.innerText`, 3000); } catch { await sleep(200); } }
  check(bodyText.length > 0, '采用后的主预览加载了 B 的产物', `len=${bodyText.length}`);
  // 采用后主预览展示 B：文档里有 seed 的开始按钮，主工作区的文件 = B 的版本（而不是 seed 或 A）。
  // 用 /files?n= 与 /files（当前）对比：同一个端点、同一口径，不依赖版本端点的内部结构。
  const cur = (await j('GET', `/api/projects/${projId}/files`)).body.files ?? {};
  const ofB = (await j('GET', `/api/projects/${projId}/files?n=${vB}`)).body.files ?? {};
  const ofA = (await j('GET', `/api/projects/${projId}/files?n=${vA}`)).body.files ?? {};
  check(/开始/.test(bodyText) && /25:00/.test(bodyText), '主预览显示的是 B 的页面（保留 seed 的按钮和数字）', JSON.stringify(bodyText.slice(0, 60)));
  check(cur['index.html'] && cur['index.html'] === ofB['index.html'], '主工作区文件 = B 的版本', `cur=${(cur['index.html'] ?? '').length} B=${(ofB['index.html'] ?? '').length}`);
  check(/专注/.test(ofB['index.html'] ?? ''), 'B 的版本体现了 prompt 的改动（"专注中"）', `len=${(ofB['index.html'] ?? '').length}`);
  check((ofA['index.html'] ?? '') !== (ofB['index.html'] ?? ''), 'A 与 B 是两个不同的产物（并行生成，不是同一份）');
  check(await waitFor(`document.querySelector('.race-card') !== null && /已采用竞速方案 B/.test(document.body.textContent)`, 5000), '左栏记录「已采用竞速方案 B」');

  // ---- 5. 版本列表 ----
  const tags = await evaluate(`[...document.querySelectorAll('.tag')].map(t => t.textContent.trim())`);
  check(tags.some((t) => t === '竞速 A') && tags.some((t) => t === '竞速 B'), '版本列表标出两条竞速候选', JSON.stringify(tags));
  // 刷新后：竞速 tab 仍在（数据来自落库的 kind:'race' 消息，不靠内存），且能重新打开对比。
  await b.navigate(`${BASE}/#/p/${projId}`);
  check(await waitFor(`[...document.querySelectorAll('.stage-tab')].some(t => t.textContent.includes('竞速'))`, 10000), '刷新后竞速 tab 仍在');
  await evaluate(`[...document.querySelectorAll('.stage-tab')].find(t => t.textContent.includes('竞速')).click()`);
  check(await waitFor(`document.querySelectorAll('.race-lane').length === 2`, 8000), '刷新后能重新打开 A|B 对比');
  const replay = await lanes();
  check(replay[1]?.pick?.text === '已采用' && replay[0]?.pick?.text === '采用', '刷新后采用状态正确（B 已采用）', JSON.stringify(replay.map((l) => l?.pick)));
} catch (e) {
  check(false, 'unexpected error', e?.message || String(e));
} finally {
  b?.close();
  if (projId) { const d = await j('DELETE', `/api/projects/${projId}`); check(d.status === 200, 'temp project deleted', 'status ' + d.status); }
  const passed = results.filter((r) => r.ok).length;
  console.log(`\ne2e-race-ui: ${passed} passed, ${results.length - passed} failed`);
  process.exit(results.every((r) => r.ok) ? 0 : 1);
}
