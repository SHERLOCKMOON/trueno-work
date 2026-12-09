// scripts/e2e-edit-turn.mjs — "改一个小地方"这一轮在真浏览器里的样子（核心链路顺滑度）。
// 要证的是：edit 轮**不弹**产品经理 / 架构师两张计划卡（那是首轮才该有的），工程师卡会出现，版本 +1，
// 刷新后回放一致（还是两张都没有）。计划卡是 build 轮的仪式感；对"改个按钮颜色"弹两张卡是噪音。
// 用法：node scripts/e2e-edit-turn.mjs  （需要 Chrome；server 跑在 :8787；会调一次模型 ≈10s）
import { spawn } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';

const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'].find((p) => fs.existsSync(p));
if (!CHROME) { console.error('chrome not found'); process.exit(1); }
const PORT = 9338;
const BASE = process.env.BASE || 'http://127.0.0.1:8787';
const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atoms-edit-profile-'));
const results = [];
const check = (ok, label, extra = '') => { results.push({ ok, label }); console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${extra ? '  ' + extra : ''}`); };
let projId = null;

const chrome = spawn(CHROME, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${userDir}`, '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--window-size=1400,900', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const j = async (method, u, body) => { const r = await fetch(BASE + u, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => ({})) }; };

const HTML = '<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>便签</title><link rel="stylesheet" href="styles.css"></head><body><main><h1>我的便签</h1><button id="add">新建便签</button><ul id="list"></ul></main><script src="app.js"></script></body></html>';
const CSS = 'body{font-family:system-ui;margin:0;background:#f6f7fb;color:#1c1917}main{max-width:520px;margin:40px auto;padding:24px;background:#fff;border-radius:12px}button{background:#2563eb;color:#fff;border:0;border-radius:8px;padding:8px 14px}ul{list-style:none;padding:0}li{padding:8px 0;border-bottom:1px solid #eee}';
const JS = 'const list=document.getElementById("list");document.getElementById("add").onclick=()=>{const li=document.createElement("li");li.textContent="新便签";list.appendChild(li)};';

try {
  // 种一个"已有一版"的项目：edit 轮的前提是 current_version > 0。手动存版，不调模型。
  const c = await j('POST', '/api/projects', { name: '__e2e_edit_turn__', prompt: 'probe' });
  projId = c.body.project.id;
  const v = await j('POST', `/api/projects/${projId}/versions`, { files: { 'index.html': HTML, 'styles.css': CSS, 'app.js': JS }, summary: 'seed' });
  if (v.status >= 300) throw new Error('seed version failed ' + v.status + ' ' + JSON.stringify(v.body));
  const before = (await j('GET', `/api/projects/${projId}`)).body.project.current_version;

  let targets;
  for (let i = 0; i < 40; i++) { try { targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); break; } catch { await sleep(250); } }
  if (!targets) throw new Error('CDP not reachable');
  const page = targets.find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, rej) => { ws.onopen = r; ws.onerror = () => rej(new Error('ws error')); });
  let seq = 0; const pending = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); } };
  const send = (method, params = {}) => new Promise((r) => { const id = ++seq; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error('eval: ' + (r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text));
    return r.result?.result?.value;
  };
  await send('Runtime.enable'); await send('Page.enable');
  const waitFor = async (expr, timeout = 15000) => { const s = Date.now(); while (Date.now() - s < timeout) { try { if (await evaluate(expr)) return true; } catch {} await sleep(200); } return false; };
  const typeInto = (sel, text) => evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(text)}); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const clickText = (t) => evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(t)}); if (!b) return false; b.click(); return true; })()`);

  await send('Page.navigate', { url: `${BASE}/#/p/${projId}` });
  await sleep(1500);
  const hasTextarea = await waitFor(`document.querySelector('textarea') !== null`, 10000);
  check(hasTextarea, '工作台打开，输入框存在');
  const cardsBefore = await evaluate(`[...document.querySelectorAll('.activity')].map(e => e.className)`);
  check(cardsBefore.length === 0, '种子版本没有历史活动卡', JSON.stringify(cardsBefore));

  // 不自动首轮（已有版本不会自动跑），直接说一句小改动
  const typed = await typeInto('textarea', '把「新建便签」按钮的背景色改成橙色');
  check(typed, '输入 edit 提示');
  await clickText('发送');
  const t0 = Date.now();
  const sawEng = await waitFor(`document.querySelector('.activity.stage-eng') !== null`, 90000);
  const done = await waitFor(`document.querySelector('.activity.stage-eng') !== null && !document.querySelector('button[disabled][title*="运行"], .composer .running')`, 90000);
  // 等版本 +1 落库
  let after = before;
  for (let i = 0; i < 150; i++) { after = (await j('GET', `/api/projects/${projId}`)).body.project.current_version; if (after > before) break; await sleep(400); }
  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
  check(sawEng, 'edit 轮出现工程师卡');
  check(after === before + 1, '版本 +1', `${before} → ${after}  用时 ${elapsed}s`);
  const cards = await evaluate(`[...document.querySelectorAll('.activity')].map(e => e.className)`);
  const stageOf = (cls) => (cls.match(/stage-(\w+)/) || [])[1];
  const stages = cards.map(stageOf).filter(Boolean);
  check(!stages.includes('pm'), 'edit 轮没有产品经理计划卡', JSON.stringify(stages));
  check(!stages.includes('arch'), 'edit 轮没有架构师计划卡', JSON.stringify(stages));
  check(stages.includes('eng') && stages.includes('qa'), 'edit 轮有工程师卡和质检卡', JSON.stringify(stages));

  // 改动真的落到了产物里：橙色 / orange 出现在 styles.css
  const files = (await j('GET', `/api/projects/${projId}/files`)).body;
  const css = (files.files || files)['styles.css'] || '';
  check(/orange|#f97316|#ff8c00|#ffa500|橙|251, 146, 60|255, 165, 0/i.test(css), '按钮背景色真的改成橙色', css.match(/background[^;\n]*/g)?.slice(0, 3).join(' | '));

  // 刷新回放：仍然没有计划卡，工程师卡在
  await send('Page.navigate', { url: `${BASE}/#/p/${projId}` });
  await sleep(200);
  await send('Page.reload');
  const replayed = await waitFor(`document.querySelector('.activity.stage-eng') !== null`, 15000);
  const cards2 = await evaluate(`[...document.querySelectorAll('.activity')].map(e => e.className)`);
  const stages2 = cards2.map(stageOf).filter(Boolean);
  check(replayed && !stages2.includes('pm') && !stages2.includes('arch'), '刷新后回放一致：有工程师卡、无计划卡', JSON.stringify(stages2));

  const shot = await send('Page.captureScreenshot', { format: 'png' });
  const f = path.join('data', 'e2e', 'edit-turn.png'); fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, Buffer.from(shot.result.data, 'base64'));
} catch (e) {
  console.log('ERROR ' + e.message);
  results.push({ ok: false, label: 'exception' });
} finally {
  try { ws?.close(); } catch {}
  chrome.kill();
  if (projId) await fetch(`${BASE}/api/projects/${projId}`, { method: 'DELETE' }).catch(() => {});
  await sleep(300);
  try { fs.rmSync(userDir, { recursive: true, force: true }); } catch {}
}
const pass = results.filter((r) => r.ok).length;
console.log(`\n${pass}/${results.length} passed`);
process.exit(pass === results.length ? 0 : 1);
