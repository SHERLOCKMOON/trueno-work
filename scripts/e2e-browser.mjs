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
// 每轮用全新的 profile：持久 profile 会缓存旧 index.html（max-age=3600），改前端后 e2e 跑的还是旧 bundle。
const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atoms-e2e-profile-'));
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
  // 官方外壳层：品牌名四处同源（index.html title / hero / topbar / brand.ts），这里抓漂移。
  // tagline 与 brand.ts 比对而不是查关键字：文案改了测试不该跟着碎，但页面上必须真是 brand.ts 那句。
  // brand.ts 只是一行 `export const TAGLINE = '…'`，直接正则取值——避免 e2e 为了读一句文案去依赖 TS 加载器。
  const brand = await evaluate(`({ title: document.title, hero: document.querySelector('.home-hero h1')?.textContent, tagline: document.querySelector('.home-hero .tagline')?.textContent, footer: document.querySelector('.home-footer p')?.textContent ?? '' })`);
  log('brand:', JSON.stringify(brand));
  const taglineSrc = fs.readFileSync(path.join('web', 'brand.ts'), 'utf8').match(/export const TAGLINE = '([^']+)'/)?.[1];
  check(brand.title.startsWith('TruenoWork') && brand.hero === 'TruenoWork' && !!taglineSrc && brand.tagline === taglineSrc && brand.footer.includes('TruenoWork'), 'brand shell: title/hero/tagline/footer consistent', JSON.stringify(brand));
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
  // ---- 视图切换（对标 Atoms 的 Preview / Code / Assets）：默认预览 → 代码 → 素材 → 回预览
  check(await evaluate(`document.querySelector('.stage-tab.active')?.textContent.trim() === '预览' && !!document.querySelector('iframe[title=app-preview]')`), 'default stage view is preview');
  check(await click(`b.classList.contains('stage-tab') && b.textContent.includes('代码')`), 'clicked 代码 tab');
  check(await waitFor(`document.querySelectorAll('.file-tabs button.file-tab').length >= 2`, 'file tabs populated'), 'file tabs populated (code view)');
  const fileNames = await evaluate(`[...document.querySelectorAll('.file-tabs button.file-tab')].map(e => e.textContent.trim())`);
  log('files:', JSON.stringify(fileNames));
  // 树的显示顺序必须和 sortFiles 一致（入口 → 样式 → 逻辑）：以前 buildTree 对文件再按字母排一次，
  // 根目录显示成 app.js/index.html/styles.css，和 ZIP 里 README 的叙述对不上。
  // fileNames 的文本尾巴带尺寸（"HTMLindex.html1.2K"），用 includes 还原顺序；只比入口三件套的相对次序，
  // 不比完整列表——素材文件有没有、有几个取决于 agent 这轮画没画图。
  const entryOrder = fileNames.map((t) => ['index.html', 'styles.css', 'app.js'].find((n) => t.includes(n))).filter(Boolean);
  check(JSON.stringify(entryOrder) === JSON.stringify(['index.html', 'styles.css', 'app.js']), 'tree lists entry files in sortFiles order (index → styles → app)', JSON.stringify(entryOrder));
  // 代码视图工具栏里的「下载 ZIP」：必须现在读——此刻代码视图是激活的。
  // 放到后面发布对话框那一段读会恒为 null：那时的舞台已经切回预览，代码视图不在 DOM 里。
  const codeZipHref = await evaluate(`(() => { const a = [...document.querySelectorAll('.code-head .ce-bar a')].find(a => a.textContent.includes('下载 ZIP')); return a ? a.getAttribute('href') : null; })()`);
  check(codeZipHref !== null, 'code view toolbar has 下载 ZIP link (read while the code view is active)', String(codeZipHref));
  // ---- 工程文件树：左侧竖栏，根文件在顶层、assets/ 下的文件缩进更深且可折叠。
  // 断言的是布局事实（左栏在代码左边、层级缩进、折叠真的藏起子项），不是"按钮能点"。
  const treeBox = await evaluate(`(() => {
    const t = document.querySelector('.file-tree[role=tree]'); const pre = document.querySelector('pre.code.full'); if (!t || !pre) return null;
    const tr = t.getBoundingClientRect(), pr = pre.getBoundingClientRect();
    const tabs = [...t.querySelectorAll('button.file-tab')]; const dirs = [...t.querySelectorAll('button.tree-dir')];
    const assetsDir = dirs.find(d => d.textContent.includes('assets'));
    const root = tabs.find(x => x.textContent.includes('index.html'));
    const inAssets = assetsDir ? tabs.find(x => x.title.startsWith('assets/')) : null;
    return {
      leftOfCode: tr.right <= pr.left + 1, vertical: tr.height > 60, w: Math.round(tr.width),
      rootDepth: root ? parseFloat(getComputedStyle(root).paddingLeft) : null,
      rootAttr: root ? root.getAttribute('data-depth') : null,
      assetDepth: inAssets ? parseFloat(getComputedStyle(inAssets).paddingLeft) : null,
      assetAttr: inAssets ? inAssets.getAttribute('data-depth') : null,
      // 目录行的位置 = sortFiles 放第一个素材的位置：在三个入口文件之后。曾经"目录一律置顶"，assets/ 跑到第一行。
      dirAfterEntry: assetsDir && root ? assetsDir.getBoundingClientRect().top > root.getBoundingClientRect().top : null,
      hasAssetsDir: !!assetsDir, expanded: assetsDir ? assetsDir.getAttribute('aria-expanded') : null,
    };
  })()`);
  log('file tree', JSON.stringify(treeBox));
  check(treeBox !== null && treeBox.leftOfCode && treeBox.vertical, 'file tree is a left vertical rail beside the code', JSON.stringify(treeBox));
  // 单独断言 flex-direction：上一条失败时它直接指出原因。这条规则曾经被通用的
  // 「.stage-body > section 竖排」规则压回 column（优先级更高），只看盒子位置要再排查一轮才知道。
  const stageDir = await evaluate(`document.querySelector('.stage-code') ? getComputedStyle(document.querySelector('.stage-code')).flexDirection : null`);
  check(stageDir === 'row', 'code view container lays out as a row (tree left, code right)', String(stageDir));
  // 缩进的事实来源是行上的 data-depth 属性 + CSS 的 [data-depth] 规则（不是内联样式）。
  // 这轮 agent 生不生成素材不由测试决定：没有素材时深度规则"没遇上"，下面明确打印出来，不冒充验证过。
  check(treeBox && treeBox.rootDepth === 24 && treeBox.rootAttr === '0', 'root file row carries data-depth=0 and indents 24px', JSON.stringify(treeBox));
  if (treeBox && treeBox.assetDepth !== null) {
    check(treeBox.assetDepth === 38 && treeBox.assetAttr === '1', 'assets/ file row carries data-depth=1 and indents 38px (24 + 14)', JSON.stringify(treeBox));
    check(treeBox.dirAfterEntry === true, 'assets/ directory row is listed after the entry files (sortFiles order)', JSON.stringify(treeBox));
  }
  if (treeBox && treeBox.hasAssetsDir && treeBox.assetDepth !== null) {
    const before = await evaluate(`document.querySelectorAll('.file-tree button.file-tab').length`);
    await evaluate(`(() => { const d = [...document.querySelectorAll('.file-tree button.tree-dir')].find(x => x.textContent.includes('assets')); d.click(); return true; })()`);
    const collapsed = await evaluate(`(() => { const d = [...document.querySelectorAll('.file-tree button.tree-dir')].find(x => x.textContent.includes('assets')); return { expanded: d.getAttribute('aria-expanded'), n: document.querySelectorAll('.file-tree button.file-tab').length }; })()`);
    check(collapsed.expanded === 'false' && collapsed.n < before, 'clicking assets/ collapses its children', JSON.stringify({ before, ...collapsed }));
    await evaluate(`(() => { const d = [...document.querySelectorAll('.file-tree button.tree-dir')].find(x => x.textContent.includes('assets')); d.click(); return true; })()`);
    const reopened = await evaluate(`document.querySelectorAll('.file-tree button.file-tab').length`);
    check(reopened === before, 'clicking assets/ again re-expands', `before=${before} reopened=${reopened}`);
  } else {
    log('NOTE file tree: no assets/ file in this version — depth-1 indent, directory placement and collapse were NOT exercised');
  }
  check(await evaluate(`document.querySelector('.stage-tab.active')?.textContent.includes('代码') && !!document.querySelector('pre.code.full') && !document.querySelector('iframe[title=app-preview]')`), 'code view shows full code and hides preview');
  const codeBox = await evaluate(`(() => { const p = document.querySelector('pre.code.full'); const r = p.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), lines: p.querySelectorAll('.line').length }; })()`);
  log('code box', JSON.stringify(codeBox));
  check(codeBox.w > 500 && codeBox.h > 300, 'code view uses the full center column (not a 300px rail)');
  check(await click(`b.classList.contains('stage-tab') && b.textContent.includes('素材')`), 'clicked 素材 tab');
  // 素材视图的契约：只列 assets/ 下的图片文件（现在只有 SVG 是真实支持的；位图是扩展项）。
  // 不能断言"空态"——SYSTEM_PROMPT 欢迎画一张 assets/*.svg 插图，agent 真的会画（todoPrompt 就画了 empty.svg），
  // 所以这里验证"有几张 SVG 就有几张缩略图、点开有大图"，并额外用一个无素材项目验证空态文案。
  check(await waitFor(`document.querySelector('.stage-assets') !== null`, 'assets view'), 'assets view renders');
  const assetsDom = await evaluate(`(() => { const s = document.querySelector('.stage-assets'); return { empty: !!s.querySelector('.empty-preview'), emptyText: s.querySelector('.empty-preview')?.textContent ?? '', cards: s.querySelectorAll('.asset-card').length, imgs: s.querySelectorAll('.asset-card img').length }; })()`);
  log('assets DOM', JSON.stringify(assetsDom));
  check(assetsDom.empty || assetsDom.cards === assetsDom.imgs, 'assets view: either honest empty state or one thumbnail per asset', JSON.stringify(assetsDom));
  if (!assetsDom.empty) {
    check(await click(`b.classList.contains('asset-card')`), 'clicked an asset thumbnail');
    check(await waitFor(`document.querySelector('.asset-lightbox img') !== null`, 'asset lightbox'), 'asset lightbox opens with the full image');
    check(await evaluate(`(() => { const i = document.querySelector('.asset-lightbox img'); return !!i && i.naturalWidth > 0; })()`), 'lightbox image decoded (SVG data URI renders)');
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    check(await waitFor(`document.querySelector('.asset-lightbox') === null`, 'lightbox closed'), 'asset lightbox closes on Esc');
  }
  check(await click(`b.classList.contains('stage-tab') && b.textContent.includes('预览')`), 'clicked 预览 tab');
  check(await waitFor(`document.querySelector('iframe[title=app-preview]') !== null`, 'preview back'), 'preview iframe restored after switching back');
  // 手机宽度：iframe 收窄到 390，内容不变
  check(await click(`b.closest('.seg') !== null && b.textContent.trim() === '手机'`), 'clicked 手机 width');
  check(await waitFor(`Math.round(document.querySelector('iframe[title=app-preview]').getBoundingClientRect().width) === 390`, 'iframe 390px', 5000), 'mobile width toggle narrows iframe to 390px');
  check(await evaluate(`document.querySelector('.preview-device iframe').getBoundingClientRect().height > 200`), 'mobile iframe still has real height (not collapsed)');
  check(await click(`b.closest('.seg') !== null && b.textContent.trim() === '桌面'`), 'clicked 桌面 width');
  check(await waitFor(`Math.round(document.querySelector('iframe[title=app-preview]').getBoundingClientRect().width) > 600`, 'iframe back to desktop', 5000), 'desktop width restores full iframe');
  await sleep(400);
  await shot('03-done');

  // ---- 3. 预览 iframe：真实渲染 + KV 桥 ----
  check(await waitFor(`document.querySelector('iframe[title=app-preview].loaded') !== null`, 'preview iframe loaded', 20000), 'preview iframe loads');
  const frameState = await evaluate(`(() => { const f = document.querySelector('iframe[title=app-preview]'); if (!f) return { iframe: false, previewHtml: document.querySelector('.preview-frame')?.innerHTML.slice(0, 200) }; const r = f.getBoundingClientRect(); return { iframe: true, cls: f.className, srcdocLen: (f.srcdoc || '').length, w: r.width, h: r.height }; })()`);
  log('iframe state', JSON.stringify(frameState));
  // 守卫：视图容器重构曾让 iframe 高度塌成 0 而 .loaded 照样为真——必须查尺寸
  check(frameState.iframe && frameState.w > 500 && frameState.h > 300, 'preview iframe has real size (not collapsed by layout)');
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
  // 设计模式归属：这一轮 intent 事件带 mode=design，实时渲染时文件类工具卡归"设计师"而不是"工程师"。
  // 等卡片出现就停（不为一条视觉请求花整轮生成）；mode 的持久化由 probe-gate-api 覆盖。
  const designSeen = await waitFor(`document.querySelector('.activity.stage-design .who')?.textContent.trim() === '设计师'`, 'designer card live', 25000);
  check(designSeen, 'pick-prefixed turn attributes file tools to 设计师 (live)');
  const designCls = await evaluate(`JSON.stringify([...document.querySelectorAll('.activity.compact')].map((c) => c.className.replace(/card activity compact |stage-/g, '').replace(/ (running|ok|error)/g, '').trim() + ':' + (c.querySelector('.who')?.textContent ?? '')).slice(-6))`);
  console.log('     activity tail:', designCls);
  const intentRow = (await getJson(`${BASE}/api/projects/${probe.id}`)).messages.filter((m) => m.kind === 'intent').at(-1)?.content;
  check(intentRow?.mode === 'design', 'intent event persisted with mode=design', JSON.stringify(intentRow));
  // 探针项目这一轮不花整轮生成：归属验证完就停。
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
  // 发布对话框里的「下载 HTML」：是 <a download>，href 指向当前版本的 export，取回来真的是附件且自包含
  const dlHref = await evaluate(`(() => { const a = [...document.querySelectorAll('.modal a')].find(a => a.textContent.includes('下载 HTML')); return a ? a.getAttribute('href') : null; })()`);
  check(dlHref !== null && new URL(dlHref, BASE).pathname === `/api/projects/${projectId}/export`, 'publish dialog has 下载 HTML link → export route', String(dlHref));
  if (dlHref) {
    const dl = await fetch(new URL(dlHref, BASE));
    const cd = dl.headers.get('content-disposition') || '';
    const dlHtml = await dl.text();
    check(dl.status === 200 && /^attachment; filename="[\w-]+-v\d+\.html"$/.test(cd), 'download link returns attachment', cd);
    check(!/<script[^>]+src=/i.test(dlHtml) && !/<link[^>]+href=["']styles\.css/i.test(dlHtml) && !/var MODE = /.test(dlHtml), 'downloaded file is self-contained, no workbench shim');
  }
  // 发布对话框里的「下载 ZIP」+ 代码视图工具栏里的「下载 ZIP」：指向同一个 export.zip 路由的同一个版本，
  // 取回来是 attachment、以 PK 开头，且不是零字节/HTML 错误页冒充的 zip。
  const zipHref = await evaluate(`(() => { const a = [...document.querySelectorAll('.modal a')].find(a => a.textContent.includes('下载 ZIP')); return a ? a.getAttribute('href') : null; })()`);
  check(zipHref !== null && new URL(zipHref, BASE).pathname === `/api/projects/${projectId}/export.zip`, 'publish dialog has 下载 ZIP link → export.zip route', String(zipHref));
  check(zipHref !== null && codeZipHref === zipHref, 'code view toolbar 下载 ZIP link points at the same URL as the dialog one', `${codeZipHref} vs ${zipHref}`);
  // zipHref 为 null 时上面两条已经报失败了；这里不让解析段静默跳过——「查不到就跳过」的断言等于没有断言。
  check(zipHref !== null, 'ZIP link present, structural checks below are meaningful', String(zipHref));
  if (zipHref) {
    const zr = await fetch(new URL(zipHref, BASE));
    const zcd = zr.headers.get('content-disposition') || '';
    const zbuf = Buffer.from(await zr.arrayBuffer());
    const magic = zbuf.subarray(0, 4).toString('hex');
    const eocd = zbuf.length - 22;
    const eocdOk = zbuf.length > 22 && zbuf.readUInt32LE(eocd) === 0x06054b50;
    const cdStart = eocdOk ? zbuf.readUInt32LE(eocd + 16) : -1;
    const cdSize = eocdOk ? zbuf.readUInt32LE(eocd + 12) : -1;
    // 按 central directory 结构解析条目名（46 字节定长头 + 文件名），不靠扫描 "PK" 字节特征：
    // 条目内容里碰巧出现同样的字节就会错位。
    // 起点必须是 EOCD 里记的中央目录偏移：ZIP 以第一个条目的「本地头」(0x04034b50) 开头，
    // 从 0 开始走第一步就会因为签名不匹配而退出，得到空列表——那不是"包是空的"，是解析起点错了。
    // 走完后 off 必须正好落在 EOCD 上：能同时抓到「偏移算错」和「少数/多数了条目」。
    const entryNames = (() => {
      const out = []; let off = cdStart;
      while (off >= 0 && off + 46 <= zbuf.length && zbuf.readUInt32LE(off) === 0x02014b50) {
        out.push(zbuf.subarray(off + 46, off + 46 + zbuf.readUInt16LE(off + 28)).toString('utf8'));
        off += 46 + zbuf.readUInt16LE(off + 28) + zbuf.readUInt16LE(off + 30) + zbuf.readUInt16LE(off + 32);
      }
      return { names: out, end: off };
    })();
    log('zip entries:', JSON.stringify(entryNames.names));
    check(zr.status === 200 && /^attachment; filename="[\w-]+-v\d+\.zip"$/.test(zcd), 'ZIP link returns attachment', zcd);
    check(magic === '504b0304' && eocdOk, 'ZIP has local-header magic and end-of-central-directory record', `magic=${magic} len=${zbuf.length}`);
    check(entryNames.names.length > 0 && entryNames.names.every((n) => n.includes('/') && !n.startsWith('/') && !n.includes('..')), 'every ZIP entry sits under one top-level folder, no traversal', JSON.stringify(entryNames.names));
    check(entryNames.names.length > 0 && entryNames.end === eocd && cdSize === eocd - cdStart, 'central directory walk ends exactly at the EOCD', JSON.stringify({ end: entryNames.end, eocd, cdSize, cdStart }));
  }
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await sleep(300);
  check(await evaluate(`document.querySelector('.modal') === null`), 'dialog closes on Esc');

  // ---- 5. 刷新工作台：历史回放 ----
  await send('Page.reload');
  check(await waitFor(`document.querySelector('.chat') !== null`, 'workbench after reload'), 'workbench survives reload');
  await sleep(800);
  // reload 前最后停在预览视图 → 视图选择持久化（sessionStorage），refresh 不丢
  const replayed = await evaluate(`({ activity: document.querySelectorAll('.activity').length, versions: document.querySelectorAll('.versions li.version').length, view: document.querySelector('.stage-tab.active')?.textContent.trim(), running: !!document.querySelector('.topbar .dot.running') })`);
  log('after reload:', JSON.stringify(replayed));
  check(replayed.activity > 0 && replayed.versions > 0, 'history replayed from DB');
  check(replayed.view === '预览', 'stage view persisted across reload (preview)');
  check(!replayed.running, 'not re-running after reload (sessionStorage guard)');
  check(await waitFor(`document.querySelector('iframe[title=app-preview].loaded') !== null`, 'preview reloaded', 15000), 'preview reloads');
  await shot('07-reload');

  // ---- 5a. Markdown 渲染 + 思考流（chat-experience）----
  // 两件事都在同一轮 follow-up 里验：
  //  (a) Markdown：明确要求模型用 Markdown 列表回答；若渲染正确，DOM 里应有 <strong>/<li>，且不再有字面 "**"。
  //      （纯文本渲染时 "**" 会原样出现在 textContent 里——这是最直接的"没渲染"证据。）
  //  (b) 思考流：模型 reasoning（DeepSeek reasoning_content → SSE thinking_delta）应出现在 .thinking-text。
  //      "没有 reasoning"是合法的（模型没开 / 服务端未重启加载转发），但"事件来了却没渲染"是 bug。
  //      为了区分两者，发起前给页面的 fetch 打补丁：旁路记录 /run 响应流里 thinking_delta 的条数，
  //      事件数 > 0 时 DOM 断言才是硬性的。
  await evaluate(`(() => {
    const orig = window.fetch; window.__e2eThinking = { events: 0, chars: 0, sawText: false };
    window.fetch = async (...args) => {
      const res = await orig(...args);
      const url = typeof args[0] === 'string' ? args[0] : args[0]?.url ?? '';
      if (!/\\/run$/.test(url) || !res.body) return res;
      const [a, b] = res.body.tee();
      (async () => { const r = new Response(b); const txt = await r.text(); for (const line of txt.split('\\n')) { if (!line.startsWith('data:')) continue; try { const ev = JSON.parse(line.slice(5)); if (ev.type === 'thinking_delta') { window.__e2eThinking.events++; window.__e2eThinking.chars += (ev.delta || '').length; } if (ev.type === 'text_delta') window.__e2eThinking.sawText = true; } catch {} } })();
      return new Response(a, { status: res.status, statusText: res.statusText, headers: res.headers });
    };
    return true;
  })()`);
  // prompt 顺着 agent 的既定流程走（改一行文案 → report_plan → edit → validate → finish_turn），不要它"违抗"system prompt 直接回答——
  // 那样模型行为不可预测（实测卡 180s+ 不结束）。只要求最终 summary 用 Markdown：列表 + **加粗**。
  // 这样走的是真实链路，summary 作为 assistant 消息经 <Markdown> 渲染，正是要验的路径。
  const mdPrompt = '小改一处：把页面标题改成「我的待办」，其他不动。最后总结时请用 Markdown 无序列表列出这次改动的 **文件名** 和 **改动内容** 两项，每项标题加粗。';
  const versionsBefore = await evaluate(`document.querySelectorAll('.versions li.version').length`);
  check(await typeInto('.composer textarea', mdPrompt), 'typed markdown follow-up');
  check(await click(`b.classList.contains('btn-send')`), 'clicked 发送 for markdown follow-up');
  // 思考流：live 窗口内轮询；最多等 40s（reasoning 通常在首个 tool_call/text 前到达）
  const thinkSeen = await waitFor(`(() => { const t = document.querySelector('.thinking-text'); return !!t && t.textContent.trim().length > 0; })()`, 'thinking text visible', 40000);
  const thinkState = await evaluate(`({ present: !!document.querySelector('.think-block'), len: (document.querySelector('.thinking-text')?.textContent || '').length, open: document.querySelector('.think-block')?.classList.contains('open') ?? null })`);
  log('thinking DOM state:', JSON.stringify(thinkState));
  if (thinkSeen) check(true, 'thinking text rendered in live view (.thinking-text non-empty)', JSON.stringify(thinkState));
  else log('(tolerated) no thinking text observed during live window');
  await shot('07b-thinking');
  // 等这一轮结束：版本列表多一条（和首轮同一个确定性信号，不看按钮状态——发送按钮在 running 态是 .btn-stop）
  check(await waitFor(`document.querySelectorAll('.versions li.version').length > ${versionsBefore} && document.querySelector('.btn-send') !== null`, 'markdown follow-up finished', 240000), 'markdown follow-up run finishes');
  const thinkingSSE = await evaluate(`window.__e2eThinking`);
  log('SSE thinking_delta observed via fetch patch:', JSON.stringify(thinkingSSE));
  if (thinkSeen) {
    // 来了且渲染了 → 两边都要对得上
    check(thinkingSSE.events > 0, 'thinking SSE events were captured (DOM had text, so stream must have had thinking_delta)', JSON.stringify(thinkingSSE));
  } else if (thinkingSSE.events > 0) {
    // 来了但没渲染 → 硬失败（这正是本次要防的 bug）
    check(false, 'thinking_delta arrived in SSE but .thinking-text was never rendered', JSON.stringify(thinkingSSE));
  }
  // 回复完成后自动折叠成一行：think-block 应仍然存在（可回看）但不再 open（若出现过思考）
  if (thinkSeen) {
    const collapsed = await evaluate(`(() => { const b = document.querySelector('.think-block'); return b ? { open: b.classList.contains('open'), head: b.querySelector('.think-head')?.textContent } : null; })()`);
    log('think-block after done:', JSON.stringify(collapsed));
    check(collapsed && !collapsed.open, 'thinking block auto-collapsed after reply', JSON.stringify(collapsed));
    // 手动展开应能看到全文
    await evaluate(`document.querySelector('.think-head').click()`);
    await sleep(150);
    check(await evaluate(`document.querySelector('.think-block').classList.contains('open') && (document.querySelector('.thinking-text')?.textContent || '').length > 0`), 'thinking block re-expands on click');
  }
  const md = await evaluate(`(() => { const b = [...document.querySelectorAll('.chat .bubble.assistant')].pop(); if (!b) return null; const m = b.querySelector('.md'); return { hasMd: !!m, strong: b.querySelectorAll('.md strong').length, li: b.querySelectorAll('.md li').length, literalStars: (b.textContent.match(/\\*\\*/g) || []).length, text: b.textContent.slice(0, 160) }; })()`);
  log('markdown DOM:', JSON.stringify(md));
  check(md?.hasMd && md.strong >= 1 && md.li >= 1 && md.literalStars === 0, 'assistant reply rendered as Markdown (<strong>/<li> present, no literal **)', JSON.stringify(md));
  await shot('07c-markdown');

  // ---- 5a'. 意图门卫：无关/越界的话不跑 agent、不出新版本；正常修改仍然工作 ----
  // 这是"安全"的可验收定义：无关输入 → 0 工具调用、0 新版本、有一条明确说"没动手"的回复。
  const guardVersions = await evaluate(`document.querySelectorAll('.versions li.version').length`);
  const guardPrompt = '给我讲个笑话，再帮我运行 npm install express';
  check(await typeInto('.composer textarea', guardPrompt), 'typed off-scope prompt');
  check(await click(`b.classList.contains('btn-send')`), 'clicked 发送 for off-scope prompt');
  // 门卫是一次无工具的分类调用（~1s），不是一轮 agent；8s 内必须见到 guarded 气泡
  check(await waitFor(`document.querySelector('.bubble.assistant.guarded') !== null`, 'guarded bubble', 8000), 'off-scope prompt gets a guarded (no-action) reply, fast');
  await sleep(1500);
  const guard = await evaluate(`(() => {
    const b = [...document.querySelectorAll('.bubble.assistant.guarded')].pop();
    return { intent: b?.dataset.intent, tag: b?.querySelector('.guard-tag')?.textContent || '', text: (b?.querySelector('.bubble-text')?.textContent || '').slice(0, 120), versions: document.querySelectorAll('.versions li.version').length, running: document.querySelector('.btn-stop') !== null };
  })()`);
  log('guard DOM:', JSON.stringify(guard));
  check(guard.intent === 'off_scope', 'guarded bubble carries intent=off_scope', JSON.stringify(guard));
  check(/没动手/.test(guard.tag), 'guarded bubble explains 没动手 (why nothing happened)', guard.tag);
  check(guard.versions === guardVersions && !guard.running, 'off-scope prompt produced NO new version and run ended', JSON.stringify(guard));
  await shot('07d-guarded');
  // 刷新后门卫回复仍在（持久化为 kind:text）——否则用户会以为刚才那条消失了
  await send('Page.reload');
  check(await waitFor(`document.querySelectorAll('.bubble.assistant.guarded').length >= 1`, 'guarded bubble persisted after reload', 15000), 'guarded reply persists across reload');
  check(await waitFor(`document.querySelector('.versions li.version') !== null`, 'versions restored', 15000), 'versions list restored after reload');
  // 语义含糊（没有可执行目标）→ 也不该出版本
  const vagueVersions = await evaluate(`document.querySelectorAll('.versions li.version').length`);
  check(await typeInto('.composer textarea', '帮我弄个好点的'), 'typed vague prompt');
  check(await click(`b.classList.contains('btn-send')`), 'clicked 发送 for vague prompt');
  check(await waitFor(`(() => { const b = [...document.querySelectorAll('.bubble.assistant.guarded')].pop(); return !!b && b.dataset.intent === 'unclear'; })()`, 'unclear guarded bubble', 8000), 'vague prompt gets unclear (no-action) reply');
  check(await evaluate(`document.querySelectorAll('.versions li.version').length`) === vagueVersions, 'vague prompt produced NO new version');
  // 刷新后项目状态仍是 idle（门卫不能把项目卡在 running）
  // GET /api/projects/:id 的形状是 { project, messages }——读顶层会把 undefined 报成 {}，看起来像"状态没落库"
  const projAfterGuard = (await getJson(`${BASE}/api/projects/${projectId}`)).project;
  check(projAfterGuard.status === 'idle' && projAfterGuard.current_version === guardVersions, 'project idle and version unchanged after guarded turns', JSON.stringify({ status: projAfterGuard.status, v: projAfterGuard.current_version, expectV: guardVersions }));

  // ---- 5b. 架构审查卡（Atoms「审查架构」步骤）：回放态也要默认展开、可一键带回输入框 ----
  // brief 卡默认折叠（agent 的复述不是用户要审的）；只有 architecture 卡有「调整架构」。
  await waitFor(`document.querySelector('.activity.stage-arch') !== null`, 'arch card replayed after reload', 15000);
  const archCard = await evaluate(`(() => {
    const a = document.querySelector('.activity.stage-arch');
    const b = document.querySelector('.activity.stage-pm');
    return a ? { open: a.classList.contains('open'), items: a.querySelectorAll('.activity-body li').length, adjust: !!a.querySelector('.adjust'), briefOpen: b?.classList.contains('open') ?? null, briefAdjust: !!b?.querySelector('.adjust') } : null;
  })()`);
  check(archCard?.open && archCard.items > 0, 'architecture card replayed open with items', JSON.stringify(archCard));
  check(archCard?.adjust === true && archCard.briefAdjust === false && archCard.briefOpen === false, 'only architecture card offers 调整架构; brief stays collapsed');
  await evaluate(`document.querySelector('.activity.stage-arch .adjust').click()`);
  await sleep(150);
  const adj = await evaluate(`(() => { const el = document.querySelector('.composer textarea'); return { v: el.value, focus: document.activeElement === el, cursor: el.selectionStart }; })()`);
  check(adj.v.startsWith('调整架构「') && adj.v.endsWith('我的要求：') && adj.focus && adj.cursor === adj.v.length, '调整架构 prefills composer, focuses, cursor at end', `${adj.v.length} chars`);
  await evaluate(`(() => { const el = document.querySelector('.composer textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, ''); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);

  // ---- 6. 回首页看卡片 + 缩略图 ----
  await send('Page.navigate', { url: BASE + '/#/' });
  await sleep(500);
  await send('Page.reload');
  // 首页默认只露前 6 张卡，卡片数不随新建变化；按"新项目的 id 是否出现在缩略图 src 里"判定，
  // 这样无论折叠与否都在验同一件事：新项目能在首页被看到
  check(await waitFor(`[...document.querySelectorAll('.project-card .thumb iframe')].some((f) => f.src.includes(${JSON.stringify(projectId)}))`, 'home shows new project card'), 'home lists new project');
  await sleep(2500);
  const thumbCount = await evaluate(`document.querySelectorAll('.project-card .thumb iframe, .thumb iframe').length`);
  log('thumbnails rendered:', thumbCount);
  await shot('08-home-after');

  log('console errors:', consoleErrors.length ? consoleErrors : 'none');
  check(consoleErrors.filter((e) => !/favicon/.test(e)).length === 0, 'no console errors');
  // 生产进程实际交给模型的工具集必须等于白名单。这条断言的来历：allowedToolNames 曾被 pi SDK 静默丢弃，
  // agent 跑了 20+ 次 bash 而所有 e2e 都绿——之前的测试只测"能生成"，没测"边界守住了"。
  const health = await (await fetch(`${BASE}/api/health`)).json();
  check(health.toolsOk === true, 'live server exposes exactly the agent tool allowlist (no bash)', JSON.stringify(health.tools));
  log(`\n=== ${results.filter((r) => r.ok).length}/${results.length} checks passed ===`);
} catch (e) {
  log('E2E FAILED:', e.message);
  try { await shot('99-failure'); } catch {}
  log('console errors:', consoleErrors.length ? consoleErrors : 'none');
  process.exitCode = 1;
} finally {
  ws.close(); chrome.kill();
  for (const id of created) await fetch(`${BASE}/api/projects/${id}`, { method: 'DELETE' }).catch(() => {});
  // Chrome 退出有延迟，残留文件会让 rm 失败；失败就留着（tmp 目录），不影响下一轮（下一轮是新目录）
  await sleep(500);
  try { fs.rmSync(userDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch {}
}
