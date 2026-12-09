// 浏览器验收：用 Chrome CDP 驱动真实页面，验证 API 测不到的部分：
//  SPA 渲染、创建项目→自动首轮生成、SSE 活动卡、预览 iframe 的 KV 桥（postMessage 写回）、文件树、版本列表、发布、刷新回放。
// 用法：node scripts/e2e-browser.mjs  （需要 Chrome；server 跑在 :8787）
import { spawn } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';

const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'].find((p) => fs.existsSync(p));
if (!CHROME) { console.error('chrome not found'); process.exit(1); }
const PORT = 9333;
const BASE = 'http://127.0.0.1:8787';
const userDir = path.join(os.tmpdir(), 'atoms-e2e-profile');
const t0 = Date.now();
const ts = () => `[${((Date.now() - t0) / 1000).toFixed(1)}s]`;
const log = (...a) => console.log(ts(), ...a);
const results = [];
const check = (ok, label, extra = '') => { results.push({ ok, label }); log(ok ? '✓' : '✗', label, extra); if (!ok) process.exitCode = 1; };
const created = []; // e2e 建的项目 id，finally 兜底删

const chrome = spawn(CHROME, [
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${userDir}`, '--headless=new', '--no-first-run',
  '--no-default-browser-check', '--disable-gpu', '--window-size=1400,900', 'about:blank',
], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = async (u) => (await fetch(u)).json();

let targets;
for (let i = 0; i < 40; i++) { try { targets = await getJson(`http://127.0.0.1:${PORT}/json`); break; } catch { await sleep(250); } }
if (!targets) { chrome.kill(); console.error('CDP not reachable'); process.exit(1); }
const page = targets.find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let seq = 0; const pending = new Map(); const consoleErrors = []; const executionContexts = new Map();
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); }
  if (d.method === 'Runtime.executionContextCreated') executionContexts.set(d.params.context.id, { origin: d.params.context.origin, frameId: d.params.context.auxData?.frameId });
  if (d.method === 'Runtime.executionContextDestroyed') executionContexts.delete(d.params.executionContextId);
  if (d.method === 'Runtime.exceptionThrown') consoleErrors.push(d.params.exceptionDetails.text + ' ' + (d.params.exceptionDetails.exception?.description ?? ''));
  if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') consoleErrors.push(d.params.args.map((a) => a.value ?? a.description).join(' '));
};
const send = (method, params = {}) => new Promise((r) => { const id = ++seq; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
const evaluate = async (expression, contextId) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, ...(contextId ? { contextId } : {}) });
  if (r.result?.exceptionDetails) throw new Error('eval: ' + (r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text));
  return r.result?.result?.value;
};
await send('Runtime.enable'); await send('Page.enable');
const waitFor = async (expr, label, timeout = 15000) => {
  const s = Date.now();
  while (Date.now() - s < timeout) { try { if (await evaluate(expr)) return true; } catch {} await sleep(200); }
  log(`timeout waiting: ${label}`); return false;
};
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const f = path.join('data', 'e2e', `${name}.png`); fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, Buffer.from(r.result.data, 'base64')); log('📸', f);
};
// React 受控输入：直接赋 value 不会触发 onChange，要走 native setter + input 事件
const typeInto = (sel, text) => evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(text)}); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
const click = (pred) => evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(b => ${pred}); if (!b) return false; b.click(); return true; })()`);

// 探针 app：和 agent 产物同形态（走 db.addVersion），只做 localStorage 读写——直接验证桥
const makeProbeProject = async () => {
  const db = await import('../server/db.mjs');
  const p = await db.createProject({ name: 'e2e 桥探针', prompt: 'x' });
  created.push(p.id);
  await db.addVersion({ projectId: p.id, summary: 'probe', model: 'probe', durationMs: 1, validation: { ok: true, errors: [] }, files: {
    'index.html': `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;font:16px sans-serif}h1{margin:0;padding:8px 12px;font-size:14px}#pick-me{display:block;margin:0;width:100%;height:140px;border:0;background:#eee;font-size:16px;cursor:pointer}</style></head><body><h1>probe</h1>
<button id="pick-me" type="button">选中我</button>
<script>localStorage.setItem('bridge:boot', 'at-boot-' + Date.now()); var n = 0; setInterval(function () { n++; localStorage.setItem('bridge:tick', String(n)); }, 300);
document.getElementById('pick-me').addEventListener('click', function(){ localStorage.setItem('bridge:clicked', 'yes'); });</script></body></html>`,
  } });
  await db.setProjectStatus(p.id, 'idle');
  await db.kvSet(p.id, 'bridge:pre', 'inline-ok');
  return p;
};

try {
  // ---- 1. 首页 ----
  await send('Page.navigate', { url: BASE + '/' });
  check(await waitFor(`document.querySelector('.home-hero') !== null`, 'home hero rendered'), 'home renders');
  const cards0 = await evaluate(`document.querySelectorAll('.project-card').length`);
  log('project cards on home:', cards0);
  await shot('01-home');

  // ---- 2. 新建项目 → 自动首轮生成 ----
  check(await typeInto('.prompt-input', '一个极简待办清单：输入框添加、点一下划掉、刷新不丢、显示剩余数'), 'typed into home prompt');
  check(await click(`/开始生成|创建中/.test(b.textContent)`), 'clicked 开始生成');
  check(await waitFor(`location.hash.startsWith('#/p/')`, 'navigated to workbench'), 'navigates to workbench');
  const projectId = await evaluate(`location.hash.slice(4)`);
  created.push(projectId);
  log('project id', projectId);
  check(await waitFor(`document.querySelector('.chat') !== null`, 'workbench rendered'), 'workbench renders');
  check(await waitFor(`document.querySelector('.activity') !== null`, 'auto-run started (activity card)', 40000), 'auto first run kicks off without retyping');
  await shot('02-running');
  check(await waitFor(`document.querySelector('.versions li.version') !== null`, 'version listed', 150000), 'version appears after run');
  const versionCount = await evaluate(`document.querySelectorAll('.versions li.version').length`);
  log('versions in list:', versionCount);
  check(await waitFor(`document.querySelectorAll('.file-tabs button.file-tab').length >= 2`, 'file tabs populated'), 'file tabs populated');
  const fileNames = await evaluate(`[...document.querySelectorAll('.file-tabs button.file-tab')].map(e => e.textContent.trim())`);
  log('files:', JSON.stringify(fileNames));
  await sleep(800);
  await shot('03-done');

  // ---- 3. 预览 iframe：真实渲染 + KV 桥 ----
  check(await waitFor(`document.querySelector('iframe[title=app-preview].loaded') !== null`, 'preview iframe loaded', 20000), 'preview iframe loads');
  const frameState = await evaluate(`(() => { const f = document.querySelector('iframe[title=app-preview]'); if (!f) return { iframe: false, previewHtml: document.querySelector('.preview-frame')?.innerHTML.slice(0, 200) }; const r = f.getBoundingClientRect(); return { iframe: true, cls: f.className, srcdocLen: (f.srcdoc || '').length, w: r.width, h: r.height }; })()`);
  log('iframe state', JSON.stringify(frameState));
  const kvBefore = await getJson(`${BASE}/api/projects/${projectId}/kv`);
  log('kv before interaction:', JSON.stringify(kvBefore.kv));
  await shot('04-preview');

  // KV 桥验证：sandboxed opaque iframe 的 execution context 不上报给 CDP，键盘盲打又依赖生成 app 的 DOM 布局，
  // 所以用一个"探针 app"直接验证桥本身（bootstrap → postMessage → PreviewPane → kvSet → DB → 下次渲染内联）。
  // 它和 agent 产物同形态（走 db.addVersion），前端不用区分。
  const tree = await send('Page.getFrameTree');
  log('frame tree children:', tree.result.frameTree.children?.length ?? 0, '| execution contexts:', executionContexts.size);
  const probe = await makeProbeProject();
  // 同 URL 只改 hash 时 Page.navigate 是 same-document，不触发新文档；走 SPA 的 hashchange 路由即可
  await evaluate(`location.hash = '#/p/${probe.id}'`);
  check(await waitFor(`location.hash === '#/p/${probe.id}' && document.querySelector('iframe[title=app-preview].loaded') !== null && document.querySelector('iframe[title=app-preview]').srcdoc.includes('bridge:boot')`, 'probe iframe loaded', 20000), 'probe iframe loads');
  let pkv = { kv: {} };
  const ts = Date.now();
  while (Date.now() - ts < 6000) {
    pkv = await getJson(`${BASE}/api/projects/${probe.id}/kv`);
    if (pkv.kv['bridge:tick']) break; // tick 每 300ms 一条，等到它 = boot 和后续写入都到了
    await sleep(400);
  }
  // PreviewPane 只在 event.source === iframe.contentWindow 时才 kvSet，所以 KV 落库 == source 校验通过的桥在工作
  check(pkv.kv['bridge:boot']?.startsWith('at-boot'), 'KV bridge: iframe write reached server (source verified)', JSON.stringify(pkv.kv).slice(0, 100));
  check(pkv.kv['bridge:tick'] && Number(pkv.kv['bridge:tick']) >= 1, 'KV bridge: repeated writes keep flowing', `tick=${pkv.kv['bridge:tick']}`);
  check(pkv.kv['bridge:pre'] === 'inline-ok', 'pre-seeded KV survived iframe boot (no clobber)');
  const pv = await (await fetch(`${BASE}/api/projects/${probe.id}/preview`)).text();
  check(/var mem = \{[^\n]*"bridge:boot"/.test(pv), 'preview HTML inlines the persisted KV (next load hydrates from it)');
  await shot('05-bridge');

  // ---- 3b. 可视化选取：父页按钮 → postMessage 进 iframe → 鼠标点穿 iframe → atoms:pick 回父页 → chip → 随 prompt 发出 ----
  // iframe 是 opaque origin，CDP 不给它 execution context，所以只能用 Input.dispatchMouseEvent 按顶层坐标点击（事件会穿到 iframe 里）。
  // 不能一次性 click：App 在路由切换时先 setProject(null) 渲染"加载中…"，整个工作台（含 .pick-toggle）要等
  // GET /projects/:id + /files 两个请求回来才重新挂载。L123 的 waitFor 只保证 iframe 已加载，两者之间按钮可能再次短暂不在 DOM
  // （旧 load() 晚到 / 服务端刚收尾时这两个 GET 偶尔变慢）。等它出现且 !disabled 再点。
  const pickToggleReady = `(() => { const b = document.querySelector('.pick-toggle'); return !!b && !b.disabled; })()`;
  const pickToggleState = `(() => { const b = document.querySelector('.pick-toggle'); const f = document.querySelector('iframe[title=app-preview]'); return { hash: location.hash, projectName: document.querySelector('.project-name')?.textContent ?? null, pickToggle: b ? { disabled: b.disabled, cls: b.className } : 'NOT IN DOM', centerMsg: document.querySelector('.center-msg')?.textContent ?? null, previewActionsHtml: document.querySelector('.preview-actions')?.innerHTML.slice(0, 300) ?? 'NO .preview-actions', iframe: f ? { cls: f.className, srcdocLen: (f.srcdoc || '').length, hasProbe: (f.srcdoc || '').includes('bridge:boot') } : 'NO IFRAME' }; })()`;
  const pickToggleOk = await waitFor(pickToggleReady, 'pick-toggle present & enabled', 15000);
  const pickToggleClicked = pickToggleOk && await click(`b.classList.contains('pick-toggle')`);
  // 失败才 dump 完整现场：按钮在不在 DOM、是不是"加载中…/加载失败"把整个工作台卸了、iframe 是不是探针的、hash 是谁
  if (!pickToggleClicked) log('DIAG pick-toggle click failed:', JSON.stringify(await evaluate(pickToggleState), null, 2));
  check(pickToggleClicked, 'clicked 选取 toggle', JSON.stringify(await evaluate(`[...document.querySelectorAll('.preview-actions button')].map(b => b.className + '|' + b.textContent + '|' + b.disabled)`)));
  check(await waitFor(`document.querySelector('.pick-toggle.active') !== null && document.querySelector('.preview-hint').textContent.includes('Esc')`, 'pick mode on', 5000), 'pick mode on (button active + hint)');
  // 先 hover（触发 mousemove → 高亮框出现），再点击。探针按钮占满 iframe 顶部（y≈34..174，见 makeProbeProject 的样式），
  // 坐标落点无歧义；若仍选到 body 说明是事件派发问题而非坐标问题。
  const btnBox = await evaluate(`(() => { const fr = document.querySelector('iframe[title=app-preview]').getBoundingClientRect(); return { x: fr.left + 200, y: fr.top + 100 }; })()`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: btnBox.x, y: btnBox.y });
  await sleep(150);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: btnBox.x, y: btnBox.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: btnBox.x, y: btnBox.y, button: 'left', clickCount: 1 });
  check(await waitFor(`document.querySelector('.pick-chip') !== null`, 'pick chip appears', 5000), 'pick chip appears after clicking element in iframe');
  const chip = await evaluate(`(() => { const c = document.querySelector('.pick-chip'); return c ? { tag: c.querySelector('.pick-chip-tag')?.textContent, path: c.querySelector('code')?.textContent, text: c.querySelector('.pick-chip-text')?.textContent } : null; })()`);
  log('pick chip', JSON.stringify(chip));
  check(chip?.path === 'body > #pick-me' && chip?.tag === '<button>' && chip?.text === '选中我', 'pick chip carries path/tag/text from iframe', JSON.stringify(chip));
  check(await evaluate(`document.querySelector('.pick-toggle.active') === null`), 'pick mode exits after a pick (one-shot)');
  // 选取态下 click 在捕获阶段被截住 → 应用自己的 click handler 不该跑 → KV 里不该有 bridge:clicked
  await sleep(500);
  const pkv2 = await getJson(`${BASE}/api/projects/${probe.id}/kv`);
  check(!pkv2.kv['bridge:clicked'], 'pick click did NOT leak into app handler (preventDefault in capture phase)', JSON.stringify(pkv2.kv));
  // 发送：prompt 应带 [选中元素 …] 前缀。探针项目没有真实模型往返也没关系——我们只验证服务端收到的 user 消息文本。
  check(await typeInto('.composer textarea', '把这个按钮改成蓝色'), 'typed follow-up with chip');
  check(await click(`b.classList.contains('btn-send')`), 'clicked 发送 with chip');
  check(await waitFor(`document.querySelector('.pick-chip') === null`, 'chip cleared after send'), 'chip cleared after send');
  // user 消息在 send 时就入库（见 hooks.ts / routes），等一下再读
  const ts2 = Date.now();
  let pickedMsg = null;
  while (Date.now() - ts2 < 8000) {
    const msgs = await getJson(`${BASE}/api/projects/${probe.id}`).catch(() => null);
    const last = msgs?.messages?.at(-1);
    if (last?.role === 'user') { pickedMsg = last; break; }
    await sleep(300);
  }
  check(pickedMsg?.content?.text?.startsWith('[选中元素 <button> · body > #pick-me · 文本"选中我"]\n把这个按钮改成蓝色'), 'sent prompt carries [选中元素 …] prefix', JSON.stringify(pickedMsg?.content?.text));
  // 探针项目的这一轮会真的去调模型（prompt 是随意文本）；为不浪费一轮生成，立刻停掉。
  await click(`b.classList.contains('btn-stop')`);
  await shot('06-pick');
  // 回到待办项目做发布验证（SPA 内切换项目：验证状态随 id 重置，不残留上一个项目的 iframe/版本）
  await evaluate(`location.hash = '#/p/${projectId}'`);
  check(await waitFor(`document.querySelectorAll('.versions li.version').length === 1 && document.querySelector('iframe[title=app-preview]').srcdoc.includes('bridge:boot') === false`, 'back to todo project'), 'back to todo project');
  await sleep(1000);

  // ---- 4. 发布对话框 ----
  check(await click(`/^发布$/.test(b.textContent.trim())`), 'clicked 发布');
  check(await waitFor(`document.querySelector('.modal') !== null`, 'publish dialog opened'), 'publish dialog opens');
  check(await waitFor(`[...document.querySelectorAll('.modal input')].some(i => (i.value || '').includes('/view/'))`, 'publish url filled', 10000), 'publish url filled');
  const pubUrl = await evaluate(`[...document.querySelectorAll('.modal input')].map(i => i.value).find(v => v.includes('/view/'))`);
  log('publish url:', pubUrl);
  await shot('06-publish');
  const pubResp = await fetch(pubUrl.startsWith('http') ? pubUrl : BASE + pubUrl);
  check(pubResp.status === 200, 'public page reachable', String(pubResp.status));
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await sleep(300);
  check(await evaluate(`document.querySelector('.modal') === null`), 'dialog closes on Esc');

  // ---- 5. 刷新工作台：历史回放 ----
  await send('Page.reload');
  check(await waitFor(`document.querySelector('.chat') !== null`, 'workbench after reload'), 'workbench survives reload');
  await sleep(800);
  const replayed = await evaluate(`({ activity: document.querySelectorAll('.activity').length, versions: document.querySelectorAll('.versions li.version').length, files: document.querySelectorAll('.file-tabs button.file-tab').length, running: !!document.querySelector('.topbar .dot.running') })`);
  log('after reload:', JSON.stringify(replayed));
  check(replayed.activity > 0 && replayed.versions > 0 && replayed.files > 0, 'history replayed from DB');
  check(!replayed.running, 'not re-running after reload (sessionStorage guard)');
  check(await waitFor(`document.querySelector('iframe[title=app-preview].loaded') !== null`, 'preview reloaded', 15000), 'preview reloads');
  await shot('07-reload');

  // ---- 6. 回首页看卡片 + 缩略图 ----
  await send('Page.navigate', { url: BASE + '/#/' });
  await sleep(500);
  await send('Page.reload');
  check(await waitFor(`document.querySelectorAll('.project-card').length >= ${cards0 + 1}`, 'home shows new project card'), 'home lists new project');
  await sleep(2500);
  const thumbCount = await evaluate(`document.querySelectorAll('.project-card .thumb iframe, .thumb iframe').length`);
  log('thumbnails rendered:', thumbCount);
  await shot('08-home-after');

  log('console errors:', consoleErrors.length ? consoleErrors : 'none');
  check(consoleErrors.filter((e) => !/favicon/.test(e)).length === 0, 'no console errors');
  log(`\n=== ${results.filter((r) => r.ok).length}/${results.length} checks passed ===`);
} catch (e) {
  log('E2E FAILED:', e.message);
  try { await shot('99-failure'); } catch {}
  log('console errors:', consoleErrors.length ? consoleErrors : 'none');
  process.exitCode = 1;
} finally {
  ws.close(); chrome.kill();
  for (const id of created) await fetch(`${BASE}/api/projects/${id}`, { method: 'DELETE' }).catch(() => {});
}
