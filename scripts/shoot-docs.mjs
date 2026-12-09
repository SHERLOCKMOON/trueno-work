// 交付文档截图：真实浏览器（CDP）截首页 / 工作台生成中 / 工作台完成态 / 公开页
// 跑法：node scripts/shoot-docs.mjs   → docs/screens/*.png
// 判据不靠肉眼（glm 系不能看图）：截完用 data/png-stats.mjs 算内容密度，明显空白/半截的会暴露。
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:8787';
const OUT = path.resolve(import.meta.dirname, '..', 'docs', 'screens');
const PORT = 9337;
const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'].find((p) => existsSync(p));
if (!CHROME) { console.error('chrome not found'); process.exit(1); }
mkdirSync(OUT, { recursive: true });

const j = async (u, o) => { const r = await fetch(BASE + u, o); const t = await r.text(); return { status: r.status, body: t ? JSON.parse(t) : null }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const udd = process.env.TEMP + '\\cdp-docs-shoot';
rmSync(udd, { recursive: true, force: true });
const proc = spawn(CHROME, ['--headless=new', '--remote-debugging-port=' + PORT, '--user-data-dir=' + udd, '--no-first-run', '--hide-scrollbars', '--force-device-scale-factor=1', '--window-size=1400,900', 'about:blank'], { stdio: 'ignore' });
await sleep(1500);
const page = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0; const pending = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); } };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.value;
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const buf = Buffer.from(r.data, 'base64');
  writeFileSync(path.join(OUT, name), buf);
  console.log(`  saved ${name} ${(buf.length / 1024).toFixed(0)} KB`);
};
const goto = async (hash) => { await send('Page.navigate', { url: `${BASE}/#${hash}` }); await sleep(600); await send('Page.reload', { ignoreCache: true }); await sleep(2500); };
const vm = (w, h) => send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });

await send('Page.enable');
await send('Network.enable');
await send('Network.clearBrowserCache');
await vm(1400, 900);

let pid = null;
try {
  // ---------- 1. 首页 ----------
  console.log('1. home');
  await goto('/');
  await ev(`document.querySelector('.show-all')?.click()`);  // 露出全部项目卡，证明"我的应用"是真实列表
  await sleep(1500);
  // 首页比视口高：按内容高度截整页
  const h = await ev(`document.documentElement.scrollHeight`);
  await vm(1400, Math.min(h, 1700));
  await sleep(600);
  await shot('01-home.png');
  await vm(1400, 900);

  // ---------- 2. 开一个成品，迭代一轮，生成中截图 ----------
  console.log('2. open showcase 番茄钟 → iterate');
  const sc = (await j('/api/showcase')).body.showcase.find((s) => s.id === 'pomodoro');
  const created = await j(`/api/showcase/${sc.id}`, { method: 'POST' });
  pid = created.body.project.id;
  await goto(`/p/${pid}`);
  await sleep(1200);
  const prompt = '把进度环的颜色改成暖橙色 #ff9a2e；顶部加一个"今日完成"计数，每完成一轮 +1；其他保持不变。';
  await ev(`(() => { const t = document.querySelector('.composer textarea'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(t, ${JSON.stringify(prompt)}); t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(300);
  await ev(`document.querySelector('.btn-send')?.click()`);
  // 等：≥2 个 activity 条目（架构卡 + 至少一个工具）+ 思考文本 >200 字 + 仍在跑（.btn-stop 在）
  // 2.6s 就到"≥1 activity"太早，画面和完成态没区别；要的是过程最丰富的那一刻
  const t0 = Date.now();
  let mid = false, snap = null;
  while (Date.now() - t0 < 120000) {
    const s = await ev(`({ acts: document.querySelectorAll('.activity').length, think: (document.querySelector('.thinking-text')?.innerText || '').length, vers: document.querySelectorAll('.versions li.version').length, stop: !!document.querySelector('.btn-stop'), lastTool: [...document.querySelectorAll('.activity')].slice(-1)[0]?.innerText?.slice(0, 80) ?? null })`);
    snap = s;
    if (s.acts >= 2 && s.think > 500 && s.stop) { mid = true; break; }
    if (!s.stop && Date.now() - t0 > 5000) break;
    await sleep(200);
  }
  console.log(`  mid-state captured=${mid} after ${((Date.now() - t0) / 1000).toFixed(1)}s`, JSON.stringify(snap));
  // 组件逻辑：busy 且用户没手动点过 → 自动折叠思考块（ChatPanel ThinkBlock）。截图要露出思考流，
  // 模拟用户点一次 .think-head：userToggled=true 后不再自动折叠，且当下就是展开态
  await ev(`(() => { const h = document.querySelector('.think-head'); if (h && h.getAttribute('aria-expanded') !== 'true') h.click(); })()`);
  await sleep(400);
  console.log('  think open:', await ev(`document.querySelector('.think-head')?.getAttribute('aria-expanded')`), 'chars:', await ev(`(document.querySelector('.thinking-text')?.innerText || '').length`));
  await shot('02-workbench-running.png');
  // 流结束后：完成态
  const t1 = Date.now();
  while (Date.now() - t1 < 180000) {
    const stop = await ev(`!!document.querySelector('.btn-stop')`);
    if (!stop) break;
    await sleep(500);
  }
  await sleep(3000);  // 等预览 iframe 换成新版 + loaded
  const fin = await ev(`({ vers: document.querySelectorAll('.versions li.version').length, loaded: !!document.querySelector('iframe[title=app-preview].loaded'), cur: [...document.querySelectorAll('.versions li.version.active .tag')].map((t) => t.innerText).join(','), acts: document.querySelectorAll('.activity').length, md: document.querySelectorAll('.chat p strong, .chat li').length })`);
  console.log('  final:', JSON.stringify(fin));
  await shot('03-workbench-done.png');

  // ---------- 2b. 代码视图 ----------
  // 为什么单独截：预览/代码/素材 三个视图是工作台对标 Atoms 的核心差异点，只在文字里说不够。
  console.log('2b. code view');
  await ev(`(() => { const b = [...document.querySelectorAll('.stage-tab')].find((x) => x.textContent.trim().startsWith('代码')); b && b.click(); })()`);
  await sleep(600);
  console.log('  code view:', await ev(`JSON.stringify({ tabs: document.querySelectorAll('.file-tab').length, lines: document.querySelectorAll('pre.code.full .line').length })`));
  await shot('05-workbench-code.png');

  // ---------- 2c. 让 agent 画一张素材，截素材视图 ----------
  // 同一项目第二轮：真实走一次"agent 写 assets/*.svg → 素材视图能看到"的链路，而不是手工塞数据。
  console.log('2c. ask for an svg asset → assets view');
  await ev(`(() => { const b = [...document.querySelectorAll('.stage-tab')].find((x) => x.textContent.trim().startsWith('预览')); b && b.click(); })()`);
  await ev(`(() => { const t = document.querySelector('.composer textarea'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(t, ${JSON.stringify('给空状态加一张插画：存成 assets/empty.svg，在页面里用 <img> 引用它。其他不变。')}); t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(200);
  await ev(`document.querySelector('.btn-send').click()`);
  const t2 = Date.now();
  while (Date.now() - t2 < 180000) { if (!(await ev(`!!document.querySelector('.btn-stop')`))) break; await sleep(500); }
  await sleep(1500);
  // 数据层先对：这一版必须真有 assets/*.svg，否则素材视图为空是"对的"——截图前先排除这种可能。
  const curPr = await j(`/api/projects/${pid}`);
  const curV = await j(`/api/projects/${pid}/versions/${curPr.body.project.current_version}`);
  const assetKeys = Object.keys(curV.body.version.files || {}).filter((k) => k.startsWith('assets/'));
  console.log('  version', curV.body.version.n, 'assets:', assetKeys.join(',') || '(none)');
  // 先 click 再等 React 渲染再数——click 和 querySelector 写在同一个表达式里会在 render 之前读到 0（假阴性）。
  await ev(`(() => { const b = [...document.querySelectorAll('.stage-tab')].find((x) => x.textContent.trim().startsWith('素材')); b && b.click(); })()`);
  await sleep(600);
  const assetsInfo = await ev(`document.querySelectorAll('.asset-card').length`);
  console.log('  asset cards:', assetsInfo, 'in', ((Date.now() - t2) / 1000).toFixed(1) + 's');
  if (!assetsInfo) throw new Error('assets view shows no cards although the agent turn finished — screenshot would be a false empty state');
  await sleep(300);
  await shot('06-workbench-assets.png');
  await ev(`(() => { const b = [...document.querySelectorAll('.stage-tab')].find((x) => x.textContent.trim().startsWith('预览')); b && b.click(); })()`);
  await sleep(800);

  // ---------- 2d. 设计模式：点选元素后说话 → 这轮的文件工具卡归"设计师" ----------
  // 前缀就是 ChatPanel.pickContext 拼出来的那一行（server 的 turnMode 按它判定 mode=design）。
  // 这里不模拟点 iframe：点选链路已由 e2e 覆盖，截图只需要"这种轮次长什么样"是真的——
  // 它由真实的 server 判定、真实的 pi 会话、真实的落库回放渲染出来，没有一处是手摆的 DOM。
  console.log('2d. designer mode → roles screenshot');
  await ev(`(() => { const t = document.querySelector('.composer textarea'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(t, ${JSON.stringify('[选中元素 <h1> · index.html > main > h1 · 文本"番茄钟"]\n标题太素了：字重加到 800，下面加一行 14px 的灰色说明文字。只改这里。')}); t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(200);
  await ev(`document.querySelector('.btn-send').click()`);
  const t3 = Date.now();
  while (Date.now() - t3 < 180000) { if (!(await ev(`!!document.querySelector('.btn-stop')`))) break; await sleep(500); }
  await sleep(1500);
  // 截图前先验证"设计师"真的出现了，否则这张图名不副实（mode 没生效 / 回放没恢复）。
  const rolesSeen = await ev(`[...new Set([...document.querySelectorAll('.activity .who')].map((e) => e.textContent.trim()))].join(',')`);
  console.log('  roles on screen:', rolesSeen, 'in', ((Date.now() - t3) / 1000).toFixed(1) + 's');
  if (!rolesSeen.includes('设计师')) throw new Error('no 设计师 card after a pick-prefixed turn — mode attribution is not working; screenshot would misrepresent the feature');
  await ev(`document.querySelector('.chat-list')?.scrollTo(0, document.querySelector('.chat-list')?.scrollHeight)`);
  await sleep(500);
  await shot('07-workbench-designer.png');

  // ---------- 3. 发布 → 公开页 ----------
  console.log('3. publish → /view');
  const pub = await j(`/api/projects/${pid}/publish`, { method: 'POST' });
  console.log('  publish:', pub.status, JSON.stringify(pub.body).slice(0, 120));
  const slug = pub.body?.slug;
  await send('Page.navigate', { url: `${BASE}/view/${slug}` });
  await sleep(2500);
  await shot('04-published-view.png');

  // ---------- 4. 清理测试项目（首页那张是清理前截的，不受影响） ----------
  console.log('4. cleanup');
  const d = await j(`/api/projects/${pid}`, { method: 'DELETE' });
  console.log('  delete:', d.status, 'ok=' + d.body?.ok);
} catch (e) {
  console.error('FAILED:', e.message);
  if (pid) { try { await j(`/api/projects/${pid}`, { method: 'DELETE' }); console.error('  (cleaned up test project)'); } catch {} }
  process.exitCode = 1;
} finally {
  ws.close(); proc.kill();
}
