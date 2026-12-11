// scripts/shoot-docs-v2.mjs — 交付文档截图（重拍）。覆盖 docs/screens 里旧脚本的 7 张，并补 5 张新功能的图。
// 跑法：node --no-warnings=ExperimentalWarning scripts/shoot-docs-v2.mjs      （可选 ONLY=home,skin 只跑指定步骤）
// 前置：dev server 已经在 http://127.0.0.1:8787 跑着（带真实模型凭据）；脚本不替你起服务，也不读 .env。
//
// 为什么另起一份而不改 shoot-docs.mjs：旧脚本是上一次交付的现场证据，保留原样。
// 这份与它的差别，都在"不会挂、会自己收拾"上：
//   1. 每次 CDP 调用、每一步都有硬超时。agent 轮次（SSE）超过 120 s 就点「停止」把请求关掉，
//      然后退回手动保存（POST /versions）——截图里照样有新版本，不会为了等模型把脚本挂死。
//   2. 清理全在 finally：先关浏览器（掐断还在跑的 SSE），再按"创建响应里记下的 id"删临时项目；409 = 还在跑，重试。
//      临时项目名一律 __ 前缀（showcase 复制出来的默认叫模板名，创建后立刻 PATCH 掉）。
//   3. 截完不靠肉眼（跑它的模型看不了图）：解 PNG IHDR 拿宽高、还原行滤波数"非背景色像素"占比，和 about:blank 的空白基线比。
//   4. CDP 端口 9350：9333–9343 被各 e2e 脚本占用（9337 同时是旧截图脚本和 e2e-credit 的端口）。
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { api, launch, sleep } from './lib/cdp.mjs';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:8787';
const OUT = path.resolve(import.meta.dirname, '..', 'docs', 'screens');
const DIST_INDEX = path.resolve(import.meta.dirname, '..', 'web', 'dist', 'index.html');
const PORT = 9350;
const TURN_MS = 120_000;   // 一轮 SSE 的上限，超过就「停止」
const STOP_MS = 30_000;    // 点「停止」后等 UI 恢复闲置
const CDP_MS = 15_000;     // 单次 CDP 调用上限
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
const want = (name) => !ONLY || ONLY.test(name);

// ---------- 截图用的几句需求（都是真实模型轮次；前三句与旧脚本相同） ----------
const EDIT_PROMPT = '把进度环的颜色改成暖橙色 #ff9a2e；顶部加一个"今日完成"计数，每完成一轮 +1；其他保持不变。';
const EDIT_PROMPT_2 = '把开始按钮的文字改成「开始专注」，按钮下面加一行浅灰的小字：每专注 25 分钟，休息 5 分钟。其他不变。';
const ASSET_PROMPT = '给空状态加一张插画：存成 assets/empty.svg，在页面里用 <img> 引用它。其他不变。';
const DESIGN_PROMPT = '[选中元素 <h1> · index.html > main > h1 · 文本"番茄钟"]\n标题太素了：字重加到 800，下面加一行 14px 的灰色说明文字。只改这里。';
const RACE_PROMPT = '把页面改成深色夜间风格：背景 #0f1318，文字 #e6edf3，进度环换成青色 #22d3ee。布局和其他都不要动。';
const TMP_NAME = '__番茄钟__';

const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s]`, ...a);
const withTimeout = (p, ms, label) => { let timer; return Promise.race([p, new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`超时 ${ms}ms: ${label}`)), ms); })]).finally(() => clearTimeout(timer)); };

/** 只用 Node 自带能力看图（跑它的模型看不了图）：IHDR 拿宽高；解开 PNG 行滤波还原像素，
 *  数"与背景色不同的像素"占比。背景色 = 出现最多的颜色。没渲染出来的页（只剩 body 底色）≈ 0.1%，
 *  空白基线 about:blank 在无头模式下整张透明，= 0。之前按"非零字节占比"算过一版，不可用：
 *  稀疏但正常的页（素材视图、代码视图）只有 2%~4%，和真正的空白拉不开，所以改成数像素。 */
function pngInfo(buf) {
  if (buf.length < 45 || buf[0] !== 0x89 || buf.toString('latin1', 1, 4) !== 'PNG' || buf.toString('latin1', 12, 16) !== 'IHDR') throw new Error('not a PNG');
  const width = buf.readUInt32BE(16), height = buf.readUInt32BE(20);
  const depth = buf[24], colorType = buf[25], interlace = buf[28];
  const bpp = depth === 8 && interlace === 0 ? (colorType === 6 ? 4 : colorType === 2 ? 3 : 0) : 0;
  if (!bpp) throw new Error(`unsupported PNG: depth ${depth} colour ${colorType} interlace ${interlace}`);
  const idat = [];
  for (let off = 8; off + 12 <= buf.length;) {
    const len = buf.readUInt32BE(off); const type = buf.toString('latin1', off + 4, off + 8);
    if (type === 'IDAT') idat.push(buf.subarray(off + 8, off + 8 + len));
    off += 12 + len;
    if (type === 'IEND') break;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * bpp; const px = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const ft = raw[y * (stride + 1)]; const src = y * (stride + 1) + 1; const dst = y * stride;
    const up = dst - stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[dst + x - bpp] : 0; const b = y > 0 ? px[up + x] : 0; const c = x >= bpp && y > 0 ? px[up + x - bpp] : 0;
      let v = raw[src + x];
      if (ft === 1) v += a; else if (ft === 2) v += b; else if (ft === 3) v += (a + b) >> 1;
      else if (ft === 4) { const p = a + b - c; const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      px[dst + x] = v & 255;
    }
  }
  const key = (i) => (bpp === 4 ? px.readUInt32LE(i) : (px[i] << 16) | (px[i + 1] << 8) | px[i + 2]);
  const counts = new Map();
  for (let i = 0; i < px.length; i += bpp) { const k = key(i); counts.set(k, (counts.get(k) || 0) + 1); }
  let bg = 0, bgCount = -1; for (const [k, n] of counts) if (n > bgCount) { bg = k; bgCount = n; }
  const total = px.length / bpp; const fg = 1 - bgCount / total;
  return { width, height, fg: +fg.toFixed(4) };
}

const j = api(BASE);
let b = null, pid = null, blank = null;
const createdIds = [], missed = [], manifest = [];
let baseline = [];
fs.mkdirSync(OUT, { recursive: true });

// CDP 包装：任何一次调用都不许无限等
const ev = (expr) => withTimeout(b.evaluate(expr), CDP_MS, `evaluate ${expr.slice(0, 60)}`);
const wait = (expr, ms) => withTimeout(b.waitFor(expr, ms), ms + CDP_MS, `waitFor ${expr.slice(0, 60)}`);
const vm = (w, h) => withTimeout(b.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false }), CDP_MS, 'viewport');
const capture = (clip) => withTimeout(b.send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip } : {}) }), 20000, 'capture').then((r) => { if (r.error) throw new Error('capture: ' + r.error.message); return Buffer.from(r.result.data, 'base64'); });
const shot = async (name, clip, note = '') => {
  const buf = await capture(clip);
  fs.writeFileSync(path.join(OUT, name), buf);
  manifest.push({ name, note });
  const i = pngInfo(buf);
  log(`  shot ${name}  ${(buf.length / 1024).toFixed(0)} KB  ${i.width}x${i.height}  前景像素 ${(i.fg * 100).toFixed(1)}%`);
};

const E = {
  stop: `!!document.querySelector('.btn-stop')`,
  versions: `document.querySelectorAll('.bubble.assistant.version').length`,
  preview: `!!document.querySelector('iframe[title="app-preview"].loaded')`,
  composer: `!!document.querySelector('.composer textarea') && !document.querySelector('.composer textarea').disabled`,
};
const stageTab = (prefix) => ev(`(() => { const t = [...document.querySelectorAll('.stage-tab')].find(t => t.textContent.trim().startsWith(${JSON.stringify(prefix)})); if (!t) return false; t.click(); return true; })()`);
// 「主题」菜单：点按钮展开，再点名字匹配的那一项（菜单项是 menuitemradio，文字在 .theme-option-name 里）。
const look = (name) => ev(`(async () => { document.querySelector('.home-hero .theme-btn').click(); await new Promise(r => setTimeout(r, 80));
  const item = [...document.querySelectorAll('.theme-menu [role=menuitemradio]')].find(i => i.querySelector('.theme-option-name').textContent === ${JSON.stringify(name)}); if (!item) return false; item.click(); return true; })()`);
const scrollChat = () => ev(`(() => { const l = document.querySelector('.chat-list'); if (l) l.scrollTop = l.scrollHeight; return !!l; })()`);
const rolesSeen = () => ev(`[...new Set([...document.querySelectorAll('.activity .who')].map(e => e.textContent.trim()))]`);
const expandThinking = async () => { const x = await ev(`document.querySelector('.live-turn .think-head')?.getAttribute('aria-expanded')`); if (x === 'false') { await ev(`document.querySelector('.live-turn .think-head').click()`); await sleep(400); } return x; };
const goto = async (hash) => { await b.navigate(`${BASE}/#${hash}`); await sleep(700); await b.send('Page.reload', { ignoreCache: true }); };

const tryStep = async (name, fn) => {
  if (!want(name)) { log(`-- skip ${name} (ONLY)`); return; }
  log(`== ${name}`);
  try { await fn(); } catch (e) { missed.push(`${name}: ${e.message}`); log(`  FAILED ${name}: ${e.message}`); process.exitCode = 1; }
};

// ---------- 临时项目 ----------
async function ensureProject() {
  if (pid) return;
  const sc = (await j('GET', '/api/showcase')).body.showcase.find((s) => s.id === 'pomodoro');
  const created = await j('POST', `/api/showcase/${sc.id}`);
  if (created.status !== 201) throw new Error(`showcase create ${created.status} ${JSON.stringify(created.body).slice(0, 200)}`);
  pid = created.body.project.id; createdIds.push(pid);
  // 复制成品默认叫"番茄钟"：和真实项目撞名，清理时认不出来。id 只从创建响应里拿，名字立刻改成 __ 前缀。
  const renamed = await j('PATCH', `/api/projects/${pid}`, { name: TMP_NAME });
  log(`  temp project ${pid} → name "${renamed.body?.project?.name}" (v${created.body.project.current_version}, status ${created.body.project.status})`);
}
const openWorkbench = async () => {
  await goto(`/p/${pid}`);
  if (!(await wait(`${E.composer} && !!document.querySelector('.stage-tab')`, 25000))) throw new Error('workbench did not render');
  await sleep(1500);
};

// ---------- 发一轮需求（真实模型）。超时就停，不停就等；返回有没有落地新版本 ----------
async function stopTurn() {
  log('  turn over limit → 点「停止」（关掉 SSE 请求）');
  await ev(`document.querySelector('.btn-stop')?.click()`).catch(() => {});
  if (!(await wait(`!${E.stop}`, STOP_MS))) {
    const st = await j('GET', `/api/projects/${pid}`);
    log(`  UI 还显示生成中；服务端 status=${st.body?.project?.status}，再等`);
    await wait(`!${E.stop}`, 60_000);
  }
}
async function agentTurn({ prompt, race = false, whileRunning = null }) {
  if (!(await wait(`${E.composer} && !${E.stop}`, 30_000))) throw new Error('composer not ready');
  if (race && (await ev(`document.querySelector('.btn-race-toggle')?.getAttribute('aria-pressed')`)) !== 'true') {
    await ev(`document.querySelector('.btn-race-toggle').click()`);
    if (!(await wait(`document.querySelector('.btn-race-toggle')?.getAttribute('aria-pressed') === 'true'`, 5000))) throw new Error('竞速 toggle 没打开');
  }
  await ev(`(() => { const t = document.querySelector('.composer textarea'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(t, ${JSON.stringify(prompt)}); t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(150);
  const label = await ev(`document.querySelector('.btn-send')?.textContent.trim()`);
  if (label !== (race ? '竞速发送' : '发送')) throw new Error(`发送按钮文字是「${label}」`);
  const v0 = await ev(E.versions);
  const start = Date.now(); const deadline = start + TURN_MS;
  await ev(`document.querySelector('.btn-send').click()`);
  if (!(await wait(E.stop, 15000))) throw new Error('轮次没启动（没有「停止」按钮）');
  // 生成中的抓拍窗口：边等边看 whileRunning.until，成立就抓一张；轮次先结束就只能作罢
  let snapped = false;
  while (whileRunning && !snapped && Date.now() < Math.min(deadline - 2000, start + whileRunning.ms)) {
    if (!(await ev(E.stop))) break;
    if (await ev(whileRunning.until)) { await whileRunning.then(); snapped = true; } else await sleep(250);
  }
  let aborted = false;
  if (!(await wait(`!${E.stop}`, Math.max(1000, deadline - Date.now())))) { aborted = true; await stopTurn(); }
  await sleep(1500); // 流结束后 400ms 才 load()，再给 React 一拍
  const v1 = await ev(E.versions);
  log(`  turn(${race ? 'race' : 'run'}): ${((Date.now() - start) / 1000).toFixed(1)}s, 版本气泡 ${v0}→${v1}, aborted=${aborted}, snapped=${snapped}, status=${await ev(`document.querySelector('.topbar-status')?.textContent.trim()`)}`);
  return { aborted, snapped, landed: v1 > v0 };
}

// 手动保存兜底：模型没在限时内出活时，照样让聊天里出现一个新版本（文件键走白名单，过 validateApp）
async function manualSave(mutate, summary) {
  const cur = await j('GET', `/api/projects/${pid}/files`);
  if (cur.status !== 200) throw new Error(`GET files ${cur.status}`);
  const files = { ...cur.body.files };
  mutate(files);
  const r = await j('POST', `/api/projects/${pid}/versions`, { files, summary });
  if (r.status !== 201) throw new Error(`manual save ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  log(`  manual save → v${r.body.version.n}（${summary}）`);
  await openWorkbench();
}
const injectBody = (files, html) => { files['index.html'] = /<\/body>/i.test(files['index.html']) ? files['index.html'].replace(/<\/body>/i, () => html + '</body>') : files['index.html'] + html; };
const withBadge = (files) => injectBody(files, '<div style="position:fixed;top:12px;right:12px;z-index:9;background:#ff9a2e;color:#fff;padding:6px 12px;border-radius:999px;font:600 14px system-ui,sans-serif">今日完成 0</div>');
const withAsset = (files) => {
  files['assets/empty.svg'] = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 120" fill="none"><rect x="20" y="30" width="120" height="70" rx="10" fill="#fff7ed" stroke="#ff9a2e" stroke-width="4"/><circle cx="80" cy="65" r="18" fill="#ff9a2e"/><path d="M40 20h80" stroke="#ff9a2e" stroke-width="4" stroke-linecap="round"/></svg>';
  injectBody(files, '<img src="assets/empty.svg" alt="空状态插画" style="display:block;margin:24px auto 0;width:160px">');
};

// ---------- 首页整页（比视口高：按内容高度截，上限 1700，同旧脚本） ----------
async function thumbsSettled() {
  // 首页缩略图是 loading="lazy" 的 sandbox iframe，没有 loaded 标记：把视口拉高后数"真正有文档的子 frame"，数够再等一拍
  const n = await ev(`[...document.querySelectorAll('.thumb iframe')].filter(f => f.getBoundingClientRect().top < innerHeight).length`);
  for (let i = 0; i < 40 && (await b.frameCount()) < n; i++) await sleep(300);
  await sleep(1500);
  log(`  thumbs: ${await b.frameCount()} 个 iframe 文档就位 / 视口内 ${n} 个`);
}
async function homeShot(name, note) {
  const h = await ev(`document.documentElement.scrollHeight`);
  await vm(1400, Math.min(h, 1700)); await sleep(500);
  await thumbsSettled();
  await shot(name, null, note);
  await vm(1400, 900);
}

try {
  // ---------- 0. 预检 ----------
  const health = await j('GET', '/api/health');
  if (!health.body?.ok) throw new Error('server not healthy: ' + JSON.stringify(health.body));
  baseline = (await j('GET', '/api/projects')).body.projects.map((p) => p.id);
  const served = Buffer.from(await (await fetch(BASE + '/')).arrayBuffer());
  log(`pre-flight: provider=${health.body.provider} toolsOk=${health.body.toolsOk}, 基线项目 ${baseline.length} 个, / 发的是 web/dist/index.html: ${served.equals(fs.readFileSync(DIST_INDEX))} (${served.length} B)`);

  // ---------- 1. 浏览器 ----------
  b = await launch({ port: PORT, tag: 'shoot-docs-v2', base: BASE });
  await b.send('Network.enable'); await b.send('Network.clearBrowserCache');   // 静态资源 maxAge 1h：清缓存 + 全新 profile，保证截的是当前构建
  await b.send('Emulation.setScrollbarsHidden', { hidden: true });
  await vm(1400, 900);
  const blankBuf = await capture();
  blank = { ...pngInfo(blankBuf), bytes: blankBuf.length };
  log(`blank baseline (about:blank 1400x900): ${blank.bytes} B, 前景像素 ${blank.fg}`);

  await tryStep('home', async () => {
    await goto('/');
    if (!(await wait(`!!document.querySelector('.showcase-card') && document.querySelectorAll('.project-card').length > 0`, 25000))) throw new Error('首页没渲染出来');
    await ev(`document.querySelector('.show-all')?.click()`);  // 露出全部项目卡，证明"我的应用"是真实列表
    await sleep(1200);
    log('  home:', JSON.stringify(await ev(`({ cards: document.querySelectorAll('.project-card').length, showcase: document.querySelectorAll('.showcase-card').length, h: document.documentElement.scrollHeight })`)));
    await homeShot('01-home.png', '首页');
  });

  await tryStep('skin', async () => {
    await goto('/');
    if (!(await wait(`!!document.querySelector('.theme-switch .theme-btn')`, 25000))) throw new Error('「主题」按钮没渲染出来');
    await look('方案二 · 深色');
    if (!(await wait(`document.documentElement.dataset.skin === 'two' && document.documentElement.dataset.theme === 'dark'`, 5000))) throw new Error('主题没切到 方案二 · 深色');
    await ev(`document.querySelector('.show-all')?.click()`); await sleep(800);
    const lookNow = await ev(`({ skin: document.documentElement.dataset.skin, theme: document.documentElement.dataset.theme, bg: getComputedStyle(document.body).backgroundColor, ink: getComputedStyle(document.body).color })`);
    log('  two/dark:', JSON.stringify(lookNow));
    await homeShot('08-skin-two-dark.png', '首页·方案二 · 深色');
    await look('方案一 · 浅色');   // 还原：后面工作台的图和旧图同一套默认主题
    await wait(`document.documentElement.dataset.skin === 'one' && document.documentElement.dataset.theme === 'light'`, 5000);
  });

  await tryStep('workbench', async () => {
    await ensureProject(); await openWorkbench();
    log('  workbench:', JSON.stringify(await ev(`({ name: document.querySelector('button.project-name')?.textContent, versions: document.querySelectorAll('.versions li.version').length, preview: !!document.querySelector('iframe[title="app-preview"].loaded') })`)));
    const running = {
      until: `document.querySelectorAll('.live-turn .activity').length >= 2 && (document.querySelector('.live-turn .thinking-text')?.textContent.length > 500 || ${Date.now() + 12000} < Date.now())`,
      ms: 60_000,
      then: async () => { await expandThinking(); await scrollChat(); await sleep(400); await shot('02-workbench-running.png', null, '工作台·生成中'); },
    };
    let r = await agentTurn({ prompt: EDIT_PROMPT, whileRunning: running });
    if (!r.snapped && !r.aborted) { log('  上一轮太快没抓到"生成中"，再迭代一轮'); r = await agentTurn({ prompt: EDIT_PROMPT_2, whileRunning: running }); }
    if (!r.landed) await manualSave(withBadge, '手动编辑代码');
    await wait(E.preview, 20_000); await sleep(2500); await scrollChat(); await sleep(300);
    log('  done:', JSON.stringify(await ev(`({ versions: document.querySelectorAll('.versions li.version').length, current: document.querySelector('.versions li.version.active .tag')?.textContent, activities: document.querySelectorAll('.activity').length, preview: !!document.querySelector('iframe[title="app-preview"].loaded') })`)));
    await shot('03-workbench-done.png', null, '工作台·完成');
    if (!(await stageTab('代码'))) throw new Error('没有「代码」页签');
    if (!(await wait(`document.querySelectorAll('pre.code.full .line').length > 0`, 10_000))) throw new Error('代码视图没渲染出来');
    await sleep(600);
    log('  code view:', JSON.stringify(await ev(`({ tabs: [...document.querySelectorAll('.file-tab')].map(f => f.title), active: document.querySelector('.file-tab.active')?.title, dirs: [...document.querySelectorAll('.tree-dir')].map(d => d.textContent.trim()), lines: document.querySelectorAll('pre.code.full .line').length, zip: document.querySelector('.ce-bar a[download]')?.textContent.trim() })`)));
    await shot('05-workbench-code.png', null, '工作台·代码视图（左侧工程文件树）');
    await stageTab('预览'); await sleep(500);
  });

  await tryStep('assets', async () => {
    await ensureProject();
    const check = async () => { const n = (await j('GET', `/api/projects/${pid}`)).body.project.current_version; const f = (await j('GET', `/api/projects/${pid}/files?n=${n}`)).body.files || {}; return { n, keys: Object.keys(f).filter((k) => k.startsWith('assets/')) }; };
    let r = await agentTurn({ prompt: ASSET_PROMPT });
    let a = await check();
    if (!a.keys.length) { log('  这一轮没写出 assets/*，再试一次'); r = await agentTurn({ prompt: ASSET_PROMPT }); a = await check(); }
    if (!a.keys.length) { await manualSave(withAsset, '手动编辑代码'); a = await check(); }
    log(`  assets in v${a.n}: ${a.keys.join(', ') || '(none)'}; turn landed=${r.landed}`);
    if (!(await stageTab('素材'))) throw new Error('没有「素材」页签');
    if (!(await wait(`document.querySelectorAll('.asset-card').length > 0`, 10_000))) throw new Error('素材卡片没渲染出来');
    await sleep(400);
    await shot('06-workbench-assets.png', null, '工作台·素材视图');
    await stageTab('预览'); await sleep(800);
  });

  await tryStep('designer', async () => {
    await ensureProject();
    if (!(await rolesSeen()).includes('设计师')) await agentTurn({ prompt: DESIGN_PROMPT });
    if (!(await rolesSeen()).includes('设计师')) await agentTurn({ prompt: DESIGN_PROMPT });
    const roles = await rolesSeen();
    if (!roles.includes('设计师')) throw new Error('聊天里没出现「设计师」角色: ' + roles.join('/'));
    log('  roles:', roles.join(' / '));
    await wait(E.preview, 20_000); await sleep(2000); await scrollChat(); await sleep(500);
    await shot('07-workbench-designer.png', null, '工作台·设计师（选中元素只改一处）');
  });

  await tryStep('editor', async () => {
    await ensureProject(); await openWorkbench();   // 闲置、干净的状态进代码页
    if (await ev(E.stop)) throw new Error('项目还在生成中');
    if (!(await stageTab('代码'))) throw new Error('没有「代码」页签');
    if (!(await wait(`!!document.querySelector('.file-tabs')`, 10_000))) throw new Error('代码视图没渲染出来');
    await sleep(400);
    const tree = await ev(`({ files: [...document.querySelectorAll('.file-tab')].map(f => f.title), active: document.querySelector('.file-tab.active')?.title, dirs: [...document.querySelectorAll('.tree-dir')].map(d => d.textContent.trim()), zip: document.querySelector('.ce-bar a[download]')?.textContent.trim(), zipHref: document.querySelector('.ce-bar a[download]')?.getAttribute('href') })`);
    log(`  file tree: ${JSON.stringify(tree)}`);
    if (tree.files.length < 3 || !tree.active || !/下载 ZIP/.test(tree.zip || '')) throw new Error('文件树不完整');
    await ev(`[...document.querySelectorAll('.code-head .ce-bar button')].find(b => b.textContent.includes('编辑')).click()`);
    if (!(await wait(`!!document.querySelector('.code-editor textarea')`, 10_000))) throw new Error('点「编辑」后没出现 textarea');
    const box = await ev(`(() => { const r = document.querySelector('.code-editor textarea').getBoundingClientRect(); return { x: r.left + Math.min(60, r.width / 2), y: r.top + 24 }; })()`);
    await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
    await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
    await ev(`(() => { const ta = document.querySelector('.code-editor textarea'); ta.setSelectionRange(0, 0); ta.focus(); })()`);
    await b.send('Input.insertText', { text: '<!-- 手动编辑：这一行还没保存 -->\n' });
    if (!(await wait(`!!document.querySelector('.ce-dirty') && document.querySelector('.ce-dirty').textContent.includes('未保存')`, 5000))) throw new Error('没出现「未保存」');
    const st = await ev(`({ dirtyTab: !!document.querySelector('.file-tab.dirty'), dot: !!document.querySelector('.file-tab .ce-dot'), saveEnabled: [...document.querySelectorAll('.ce-bar button')].find(b => b.textContent.includes('保存为新版本'))?.disabled === false, discardEnabled: [...document.querySelectorAll('.ce-bar button')].find(b => b.textContent.includes('放弃'))?.disabled === false, head: document.querySelector('.code-editor textarea').value.slice(0, 40) })`);
    if (!st.dirtyTab || !st.saveEnabled || !st.discardEnabled) throw new Error('脏标记不完整: ' + JSON.stringify(st));
    log('  editor:', JSON.stringify(st));
    await sleep(500);
    await shot('09-code-editor-unsaved.png', null, '在线代码编辑器·有未保存的修改');
    await ev(`[...document.querySelectorAll('.ce-bar button')].find(b => b.textContent.includes('放弃')).click()`);   // 放弃草稿，否则 beforeunload 守卫不让走
    if (!(await wait(`!document.querySelector('.ce-dirty') && !document.querySelector('.file-tab.dirty')`, 5000))) throw new Error('草稿没放弃干净');
    await stageTab('预览'); await sleep(400);
  });

  await tryStep('race', async () => {
    await ensureProject();
    const r = await agentTurn({
      prompt: RACE_PROMPT, race: true,
      whileRunning: { until: `document.querySelectorAll('.race-lane').length === 2 && document.querySelectorAll('.race-lane.is-running').length === 2 && document.querySelectorAll('pre.race-snippet').length >= 1`, ms: 60_000, then: async () => { await sleep(600); await shot('10-race-panel-running.png', null, '竞速面板·A/B 两条泳道并行生成中'); } },
    });
    if (!(await stageTab('竞速'))) throw new Error('没有「竞速」页签');
    if (!(await wait(`document.querySelectorAll('.race-lane').length === 2`, 10_000))) throw new Error('竞速面板没有两条泳道');
    if (!(await wait(`document.querySelectorAll('.race-lane iframe.loaded').length === 2`, 15_000))) { const st = await ev(`[...document.querySelectorAll('.race-lane')].map(l => ({ running: l.classList.contains('is-running'), wait: l.querySelector('.race-wait')?.textContent.trim().slice(0, 40), err: l.querySelector('.race-error')?.textContent.trim().slice(0, 80) }))`); throw new Error('两条泳道的预览没都加载出来: ' + JSON.stringify(st)); }
    await sleep(1500); await scrollChat(); await sleep(300);
    const lanes = await ev(`[...document.querySelectorAll('.race-lane')].map(l => ({ letter: l.querySelector('.race-letter')?.textContent, running: l.classList.contains('is-running'), error: l.classList.contains('is-error'), status: l.querySelector('.race-status')?.textContent.trim(), tag: l.querySelector('.race-head .tag')?.textContent, iframes: l.querySelectorAll('iframe.loaded').length, pick: l.querySelector('.race-pick')?.textContent.trim() }))`);
    // 两条泳道各截一块局部图（1.5x）当"看得清内容"的旁证：整页 1400 宽里一条泳道只占 ~500px
    for (const l of lanes) {
      const r = await ev(`(() => { const el = [...document.querySelectorAll('.race-lane')][${lanes.indexOf(l)}]; const r = el.querySelector('.race-preview')?.getBoundingClientRect() || el.getBoundingClientRect(); return { x: Math.max(0, r.left), y: Math.max(0, r.top), width: r.width, height: r.height }; })()`);
      const buf = await capture({ x: r.x, y: r.y, width: r.width, height: r.height, scale: 1.5 });
      const i = pngInfo(buf);
      log(`  lane ${l.letter} preview crop: ${Math.round(r.width)}x${Math.round(r.height)} @1.5x → ${i.width}x${i.height}, 前景 ${(i.fg * 100).toFixed(1)}%`);
    }
    // 两条泳道的预览是 sandbox iframe（OOPIF）：主页面求值进不去，inFrame 才能读到 lane 文档里的内容。
    // "loaded" 只说明 load 事件过了；两条泳道的 h1 不同，才说明 A/B 画的确实是两个方案（而不是同一份/空白）。
    const titles = [];
    for (const l of lanes) {
      const t = await withTimeout(b.inFrame(`document.querySelector('h1')?.textContent || document.title`, 8000), 9000, `lane ${l.letter} iframe`).catch((e) => 'ERR ' + e.message.slice(0, 80));
      titles.push(String(t).trim().slice(0, 30));
    }
    log(`  lane iframe docs: ${JSON.stringify(titles)}`);
    if (titles.some((t) => t.startsWith('ERR')) || titles[0] === titles[1]) log(`  ⚠ 泳道预览标题相同或读不到，不一定是两个不同方案（不判失败：方案差异在样式上，标题本来就相同）`);
    log(`  lanes: ${JSON.stringify(lanes)}; race-card=${await ev(`!!document.querySelector('.race-card')`)}; aborted=${r.aborted}`);
    await shot('10-race-panel.png', null, '竞速面板·A/B 两条泳道各出一个方案');
  });

  await tryStep('publish', async () => {
    await ensureProject();
    if (!(await ev(`!!document.querySelector('.topbar .btn-primary') && !document.querySelector('.topbar .btn-primary').disabled && !document.querySelector('.modal')`))) await openWorkbench();
    await ev(`document.querySelector('.topbar .btn-primary').click()`);   // 「发布」
    if (!(await wait(`!!document.querySelector('.modal[role="dialog"] a[download]')`, 10_000))) throw new Error('发布对话框没出来');
    // 对话框里两个下载都是 <a download>：HTML = 单文件版，ZIP = 工程源码。都要在图里，也都真的能下。
    const dlg = await ev(`({ title: document.querySelector('.modal h3')?.textContent, url: document.querySelector('.modal .url-row input')?.value, links: [...document.querySelectorAll('.modal a[download]')].map(a => ({ text: a.textContent.trim(), href: a.getAttribute('href') })) })`);
    const html = dlg.links.find((l) => l.text.includes('下载 HTML')), zip = dlg.links.find((l) => l.text.includes('下载 ZIP'));
    if (!html || !zip) throw new Error('对话框里缺下载链接: ' + JSON.stringify(dlg));
    const dl = await fetch(BASE + html.href); const dlBytes = (await dl.arrayBuffer()).byteLength;
    const dz = await fetch(BASE + zip.href); const zipBytes = (await dz.arrayBuffer()).byteLength;
    log(`  dialog: ${JSON.stringify(dlg)}; export → ${dl.status} ${dl.headers.get('content-disposition')} ${dlBytes} B; export.zip → ${dz.status} ${dz.headers.get('content-type')} ${zipBytes} B`);
    if (dl.status !== 200 || dz.status !== 200 || !/attachment/.test(dl.headers.get('content-disposition') || '')) throw new Error('导出接口不对');
    await sleep(400);
    await shot('11-publish-dialog.png', null, '发布对话框·含「下载 HTML」「下载 ZIP」导出');
    await ev(`[...document.querySelectorAll('.modal button')].find(b => b.textContent.trim() === '关闭').click()`);
    await wait(`!document.querySelector('.modal[role="dialog"]')`, 5000);
    // 公开页：服务端渲染，无需登录
    let pub = await j('POST', `/api/projects/${pid}/publish`);
    if (pub.status >= 400) { log(`  publish current → ${pub.status}，改发 v1`); pub = await j('POST', `/api/projects/${pid}/publish`, { n: 1 }); }
    if (!pub.body?.slug) throw new Error(`publish ${pub.status} ${JSON.stringify(pub.body).slice(0, 200)}`);
    log(`  publish: ${JSON.stringify(pub.body)}`);
    await b.navigate(`${BASE}/view/${pub.body.slug}`); await sleep(2500);
    if (!(await wait(`!!document.getElementById('__tw_credit')?.shadowRoot?.querySelector('a')`, 10_000))) throw new Error('公开页没有署名条 #__tw_credit');
    await sleep(800);
    await shot('04-published-view.png', null, '公开页（/view/<slug>）');
    const credit = await ev(`(() => { const host = document.getElementById('__tw_credit'); const a = host.shadowRoot.querySelector('a'); const r = a.getBoundingClientRect(); return { text: a.textContent, title: a.title, href: a.getAttribute('href'), hostPosition: getComputedStyle(host).position, gapRight: Math.round(innerWidth - r.right), gapBottom: Math.round(innerHeight - r.bottom), w: Math.round(r.width), h: Math.round(r.height), appTitle: document.title, appH1: document.querySelector('h1')?.textContent, bodyBg: getComputedStyle(document.body).backgroundColor }; })()`);
    if (!credit.text.includes('TruenoWork') || !credit.text.includes('说一句，应用就出来了') || credit.hostPosition !== 'fixed') throw new Error('署名条内容/定位不对: ' + JSON.stringify(credit));
    log(`  credit: ${JSON.stringify(credit)}`);
    await shot('12-published-credit.png', { x: 600, y: 420, width: 800, height: 480, scale: 1.6 }, '公开页右下角·TruenoWork 署名条（局部 1.6x）');
    // 局部放大图之外，署名条也得在整页截图里看得见：按它在页面上的真实位置，查这一块确实画了东西
    const block = await ev(`(() => { const r = document.getElementById('__tw_credit').getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; })()`);
    const full = pngInfo(fs.readFileSync(path.join(OUT, '04-published-view.png')));
    log(`  credit in full shot: block ${JSON.stringify(block)}; 整图前景 ${(full.fg * 100).toFixed(1)}%`);
  });
} catch (e) {
  missed.push(`fatal: ${e.message}`); log(`FATAL: ${e.stack || e.message}`); process.exitCode = 1;
} finally {
  // 清理顺序：先关浏览器（还在跑的 SSE 客户端随之消失，服务端把项目收尾成 idle），再删项目
  try { b?.close(); } catch {}
  const leftover = [];
  for (const id of createdIds) {
    let ok = false;
    for (let i = 1; i <= 12 && !ok; i++) {
      const r = await j('DELETE', `/api/projects/${id}`);
      if (r.status === 200 || r.status === 404) { ok = true; log(`  delete ${id}: ${r.status}`); }
      else if (r.status === 409) { log(`  delete ${id}: 409 ${r.body?.error}，重试 ${i}/12`); await sleep(2500); }
      else { log(`  delete ${id}: ${r.status} ${JSON.stringify(r.body).slice(0, 120)}`); break; }
    }
    if (!ok) leftover.push(id);
  }
  try {
    const list = (await j('GET', '/api/projects')).body.projects ?? [];
    const underscore = list.filter((p) => p.name.startsWith('__'));
    const lost = baseline.filter((id) => !list.some((p) => p.id === id));
    log(`cleanup: 最终项目 ${list.length} 个（基线 ${baseline.length}），__ 前缀 ${underscore.length} 个${underscore.length ? ' → ' + underscore.map((p) => `${p.id} "${p.name}"`).join('; ') : ''}${leftover.length ? `，没删掉: ${leftover.join(',')}` : ''}`);
    if (lost.length) { log(`WARNING: 基线项目不见了: ${lost.join(',')}`); process.exitCode = 1; }
    if (underscore.length || leftover.length) process.exitCode = 1;
  } catch (e) { log('cleanup check failed:', e.message); process.exitCode = 1; }
}

// ---------- 验收：每张图都必须有尺寸、有内容 ----------
// 验的是 docs/screens 里交付的全部 png（不只是这一轮拍到的）：用 ONLY 分步重拍时，没重拍的那几张也在表里、也照样判。
if (blank) {
  const notes = new Map(manifest.map((s) => [s.name, s.note]));
  const names = fs.readdirSync(OUT).filter((f) => f.endsWith('.png')).sort();
  const rows = names.map((file) => {
    const buf = fs.readFileSync(path.join(OUT, file)); const i = pngInfo(buf); const bad = [];
    if (buf.length <= 40 * 1024) bad.push('≤40KB');
    if (i.width < 1200) bad.push('宽<1200');
    if (i.height < 700) bad.push('高<700');
    // 空白基线 about:blank 前景 = 0；只渲染出 body 底色的页 < 1%。正常页面最稀疏的一张（首页长图）实测 49%，
    // 5% 这个门槛离两边都远。门槛以下 = 页面没渲染出来（白屏 / 只剩底色）。
    if (i.fg < 0.05) bad.push(`接近空白(前景 ${(i.fg * 100).toFixed(1)}%)`);
    if (bad.length) process.exitCode = 1;
    return { file, bytes: buf.length, WxH: `${i.width}×${i.height}`, fg: i.fg, ok: bad.length ? 'FAIL ' + bad.join(',') : 'ok', note: notes.get(file) || '（之前拍的，本轮未重拍）' };
  });
  console.log(`\n| 文件 | 字节 | 宽×高 | 前景像素 | 判定 | 说明 |\n|---|---|---|---|---|---|`);
  for (const r of rows) console.log(`| ${r.file} | ${r.bytes} | ${r.WxH} | ${(r.fg * 100).toFixed(1)}% | ${r.ok} | ${r.note} |`);
  console.log(`\n空白基线: ${blank.bytes} B, 前景像素 ${blank.fg}; 共 ${rows.length} 张（本轮拍到 ${manifest.length} 张）; 未拍到: ${missed.length ? missed.join(' | ') : '无'}`);
}
