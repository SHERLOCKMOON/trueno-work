// scripts/e2e-credit.mjs — 公开页署名条的浏览器实测：不看图，读 shadow root 里的计算样式和几何。
// 要证的是两件事：(1) 署名条真的可见（有尺寸、在视口右下）；(2) 应用的"敌意"全局 CSS 穿不进 shadow boundary。
// 敌意 CSS：body>*:not(h1){display:none!important} *{color:transparent!important} —— 普通 <div> 一定被藏掉 / 字变透明。
// 用法：node scripts/e2e-credit.mjs   需要 BASE（默认 http://localhost:8787）上已跑服务；全程不调模型，建临时项目并删除。
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASE = process.env.BASE || 'http://localhost:8787';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9337;
const profile = mkdtempSync(join(tmpdir(), 'credit-e2e-'));
const chrome = spawn(CHROME, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--headless=new', '--no-first-run', '--window-size=1280,900', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws, id = 0;
const send = (method, params = {}) => new Promise((res, rej) => {
  const my = ++id;
  const t = setInterval(() => { if (ws.__map?.has(my)) { clearInterval(t); const r = ws.__map.get(my); ws.__map.delete(my); r.error ? rej(new Error(JSON.stringify(r.error))) : res(r.result); } }, 10);
  ws.send(JSON.stringify({ id: my, method, params }));
});
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + JSON.stringify(r.exceptionDetails.exception?.description || ''));
  return r.result.value;
}
async function open(url) { await send('Page.navigate', { url }); await sleep(900); }
const results = [];
const check = (name, cond, detail = '') => { results.push([name, !!cond]); console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${detail ? '  ' + detail : ''}`); };
const j = (r) => r.json().then((b) => ({ status: r.status, body: b }));
const post = (url, body) => fetch(BASE + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(j);

const HTML = '<!doctype html><html><head><title>credit probe</title></head><body><h1 id="app-title">hello</h1><p id="victim">i should be hidden by hostile css</p></body></html>';
const CSS = 'body>*:not(h1){display:none!important} *{color:transparent!important} body{margin:0;background:#123}';
let projId = null;

try {
  const created = await post('/api/projects', { name: '__e2e_credit__', prompt: 'probe' });
  projId = created.body.project.id;
  const slug = created.body.project.slug;
  await post(`/api/projects/${projId}/versions`, { files: { 'index.html': HTML, 'styles.css': CSS, 'app.js': 'console.log(1)' } });

  for (let i = 0; i < 40 && !ws; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      const page = list.find((t) => t.type === 'page');
      if (page) {
        const sock = new WebSocket(page.webSocketDebuggerUrl);
        sock.__map = new Map();
        sock.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id) sock.__map.set(m.id, m); };
        await new Promise((res, rej) => { sock.onopen = res; sock.onerror = () => rej(new Error('ws error')); });
        ws = sock;
      }
    } catch { await sleep(250); }
  }
  if (!ws) throw new Error('chrome did not start');
  await send('Page.enable'); await send('Runtime.enable');

  // 先确认敌意 CSS 在公开页里真的生效了（否则后面的"署名条没被藏"证明不了隔离）：
  // #victim 是 body 的直接子元素且不是 h1 → 应当 display:none。
  await open(`${BASE}/view/${slug}`);
  const hostile = await evaluate(`(() => { const v = document.getElementById('victim'); return { display: v ? getComputedStyle(v).display : 'missing', titleColor: getComputedStyle(document.getElementById('app-title')).color }; })()`);
  check('敌意 CSS 生效：普通 body 子元素被 display:none', hostile.display === 'none', JSON.stringify(hostile));
  check('敌意 CSS 生效：* 字色被置透明', hostile.titleColor === 'rgba(0, 0, 0, 0)', hostile.titleColor);

  // 署名条：宿主元素可见、位置在右下、shadow 内 <a> 有尺寸、字色不透明
  const credit = await evaluate(`(() => {
    const h = document.getElementById('__tw_credit');
    if (!h) return { missing: true };
    const hr = h.getBoundingClientRect();
    const a = h.shadowRoot && h.shadowRoot.querySelector('a');
    if (!a) return { missing: true, noAnchor: true };
    const ar = a.getBoundingClientRect();
    const cs = getComputedStyle(a);
    const b = a.querySelector('b'); const bcs = b ? getComputedStyle(b) : null;
    return {
      hostDisplay: getComputedStyle(h).display, hostVis: getComputedStyle(h).visibility, hostPos: getComputedStyle(h).position,
      hostZ: getComputedStyle(h).zIndex,
      hostRight: Math.round(innerWidth - hr.right), hostBottom: Math.round(innerHeight - hr.bottom),
      aW: Math.round(ar.width), aH: Math.round(ar.height), aDisplay: cs.display, aOpacity: cs.opacity,
      aBg: cs.backgroundColor, aColor: cs.color, bColor: bcs ? bcs.color : null,
      text: a.textContent, href: a.getAttribute('href'), target: a.getAttribute('target'), rel: a.getAttribute('rel'),
      shadowMode: h.shadowRoot ? h.shadowRoot.mode : null,
      globalRuleLeaks: (() => { const p = document.createElement('p'); h.shadowRoot.appendChild(p); const d = getComputedStyle(p).display; p.remove(); return d; })(),
      innerW: innerWidth, innerH: innerHeight,
    };
  })()`);
  check('署名条宿主存在且有 shadowRoot', !credit.missing && credit.shadowMode === 'open', JSON.stringify(credit));
  check('宿主 display:block / visible / fixed', credit.hostDisplay === 'block' && credit.hostVis === 'visible' && credit.hostPos === 'fixed', `${credit.hostDisplay}/${credit.hostVis}/${credit.hostPos}`);
  check('宿主贴右下角（right/bottom ≈ 14px）', credit.hostRight >= 12 && credit.hostRight <= 16 && credit.hostBottom >= 12 && credit.hostBottom <= 16, `right=${credit.hostRight} bottom=${credit.hostBottom}`);
  check('署名条 <a> 有尺寸（≥ 90×24）', credit.aW >= 90 && credit.aH >= 24, `${credit.aW}×${credit.aH}`);
  check('署名条字色不透明（敌意 * 规则没穿透）', credit.aColor !== 'rgba(0, 0, 0, 0)' && credit.bColor !== 'rgba(0, 0, 0, 0)', `a=${credit.aColor} b=${credit.bColor}`);
  check('署名条底色不透明', credit.aBg !== 'rgba(0, 0, 0, 0)', credit.aBg);
  check('shadow 内新插入的 <p> 不被 body>* 规则命中', credit.globalRuleLeaks === 'block', `p.display=${credit.globalRuleLeaks}`);
  check('文案 = TruenoWork · 说一句，应用就出来了', credit.text === 'TruenoWork·说一句，应用就出来了', credit.text);
  check('链接 / · _blank · noopener', credit.href === '/' && credit.target === '_blank' && credit.rel === 'noopener', `${credit.href} ${credit.target} ${credit.rel}`);

  // 手机视口：仍可见且不溢出
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 780, deviceScaleFactor: 2, mobile: true });
  await sleep(300);
  const mobile = await evaluate(`(() => { const h = document.getElementById('__tw_credit'); const r = h.getBoundingClientRect(); return { right: Math.round(innerWidth - r.right), left: Math.round(r.left), w: Math.round(r.width), scrollW: document.documentElement.scrollWidth, innerW: innerWidth }; })()`);
  check('手机视口：署名条在视口内', mobile.left >= 0 && mobile.right >= 0 && mobile.left + mobile.w <= mobile.innerW, JSON.stringify(mobile));
  check('手机视口：页面无横向溢出', mobile.scrollW <= mobile.innerW, `${mobile.scrollW} vs ${mobile.innerW}`);
  await send('Emulation.clearDeviceMetricsOverride');

  // 404 页：品牌正确、无旧名
  await open(`${BASE}/view/__e2e_no_such_slug__`);
  const nf = await evaluate(`({ title: document.title, h1: document.querySelector('h1') && document.querySelector('h1').textContent, body: document.body.innerText, href: document.querySelector('a') && document.querySelector('a').getAttribute('href') })`);
  check('404 标题带 TruenoWork，无 "Atoms Demo"', /TruenoWork/.test(nf.title) && !/Atoms Demo/.test(nf.title) && !/Atoms Demo/.test(nf.body), nf.title);
  check('404 有回首页链接', nf.href === '/', nf.href);
} catch (e) {
  console.log('ERROR ' + e.message);
  results.push(['exception', false]);
} finally {
  try { ws?.close(); } catch {}
  chrome.kill();
  if (projId) await fetch(`${BASE}/api/projects/${projId}`, { method: 'DELETE' }).catch(() => {});
  await sleep(300);
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
}

const pass = results.filter((r) => r[1]).length;
console.log(`\n${pass}/${results.length} passed`);
process.exit(pass === results.length ? 0 : 1);
