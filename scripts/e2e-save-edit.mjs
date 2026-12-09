// scripts/e2e-save-edit.mjs — 浏览器验收「在线编辑代码并存为新版本」（API 测不到的那一半：UI 状态机）。
// 不跑 agent：先用 REST 建临时项目并存一份 v1，再开真实页面验证 编辑→改→保存→新版本 的 UI 状态。
// 用法：node scripts/e2e-save-edit.mjs  （需要 Chrome；server 跑在 :8787）
import { spawn } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';

const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'].find((p) => fs.existsSync(p));
if (!CHROME) { console.error('chrome not found'); process.exit(1); }
const PORT = 9334; // 不和主 e2e（9333）抢
const BASE = 'http://127.0.0.1:8787';
const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atoms-e2e-save-'));
const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);
let pass = 0, fail = 0;
const check = (ok, label, extra = '') => { ok ? pass++ : fail++; log(ok ? '✓' : '✗', label, extra); if (!ok) process.exitCode = 1; };

const chrome = spawn(CHROME, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${userDir}`, '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--window-size=1400,900', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const post = async (u, b) => { const r = await fetch(BASE + u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, body: await r.json() }; };

let targets;
for (let i = 0; i < 40; i++) { try { targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); break; } catch { await sleep(250); } }
if (!targets) { chrome.kill(); console.error('CDP not reachable'); process.exit(1); }
const page = targets.find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let seq = 0; const pending = new Map(); const consoleErrors = [];
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); }
  if (d.method === 'Runtime.exceptionThrown') consoleErrors.push(d.params.exceptionDetails.text + ' ' + (d.params.exceptionDetails.exception?.description ?? ''));
  if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') consoleErrors.push(d.params.args.map((a) => a.value ?? a.description).join(' '));
};
const send = (method, params = {}) => new Promise((r) => { const id = ++seq; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error('eval: ' + (r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text));
  return r.result?.result?.value;
};
await send('Runtime.enable'); await send('Page.enable');
const waitFor = async (expr, label, timeout = 15000) => {
  const s = Date.now();
  while (Date.now() - s < timeout) { try { if (await evaluate(expr)) return true; } catch {} await sleep(200); }
  log('timeout waiting:', label); return false;
};
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const f = path.join('data', 'e2e', `${name}.png`); fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, Buffer.from(r.result.data, 'base64')); log('📸', f);
};
// 真实键盘事件（受控 textarea 需要走 input 事件，直接改 value 不会触发 React onChange）
const typeInto = async (selector, text) => {
  const rect = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.focus(); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  if (!rect) throw new Error('no element ' + selector);
  await send('Input.insertText', { text });
};

const files = { 'index.html': '<!doctype html><html><head><title>save-edit e2e</title><link rel="stylesheet" href="styles.css"></head><body><h1 id="t"> ORIGINAL </h1><script src="app.js"></script></body></html>', 'styles.css': 'h1 { color: #333; }', 'app.js': 'console.log("v1");' };

// 建临时项目 + v1（不跑模型）
const created = await post('/api/projects', { name: '__e2e_save_edit__', prompt: 'seed by e2e' });
const id = created.body.project.id;
const v1 = await post(`/api/projects/${id}/versions`, { files, summary: 'seed v1' });
check(created.status === 201 && v1.status === 201, 'temp project + v1 seeded via REST', `id=${id}`);

try {
  await send('Page.navigate', { url: `${BASE}/#/p/${id}` });
  check(await waitFor(`!!document.querySelector('.stage-tab')`, 'stage tabs'), 'workbench loaded with stage tabs');
  await sleep(400);
  await shot('save-edit-01-readonly');
  // 产物区默认停在「预览」；代码视图（含 .file-tabs / .ce-bar / .stage-note）要切到「代码」才挂载。
  const openCodeTab = async () => {
    await evaluate(`[...document.querySelectorAll('.stage-tab')].find(t => t.textContent.startsWith('代码')).click()`);
    await waitFor(`!!document.querySelector('.file-tabs')`, 'file tabs');
  };
  await openCodeTab();
  await sleep(200);

  // 1. 初始：只读，有「编辑」按钮，没有 textarea
  check(await evaluate(`!!document.querySelector('.code-head .ce-bar button') && [...document.querySelectorAll('.code-head .ce-bar button')].some(b => b.textContent.includes('编辑'))`), '「编辑」button present in idle state');
  check(await evaluate(`!document.querySelector('.code-editor textarea')`), 'no textarea before clicking 编辑 (read-only first)');
  const note0 = await evaluate(`document.querySelector('.stage-note')?.textContent || ''`);
  check(note0.includes('v1') && !note0.includes('不能'), 'stage note shows v1, not locked', note0);

  // 2. 点「编辑」→ 出现 textarea，内容 = 当前文件
  await evaluate(`[...document.querySelectorAll('.code-head .ce-bar button')].find(b => b.textContent.includes('编辑')).click()`);
  check(await waitFor(`!!document.querySelector('.code-editor textarea')`, 'textarea appears'), 'textarea appears after 编辑');
  const initialCode = await evaluate(`document.querySelector('.code-editor textarea').value`);
  check(initialCode.includes('ORIGINAL'), 'textarea holds current file content', JSON.stringify(initialCode.slice(0, 40)));

  // 3. 改内容 → 出现未保存标记、脏点、保存按钮可用
  await evaluate(`(() => { const ta = document.querySelector('.code-editor textarea'); ta.setSelectionRange(0, 0); ta.focus(); })()`);
  await typeInto('.code-editor textarea', 'EDITED_BY_E2E ');
  await sleep(200);
  const after = await evaluate(`document.querySelector('.code-editor textarea').value`);
  check(after.includes('EDITED_BY_E2E') && after.includes('ORIGINAL'), 'typed text landed in textarea', JSON.stringify(after.slice(0, 50)));
  check(await evaluate(`!!document.querySelector('.ce-dirty') && document.querySelector('.ce-dirty').textContent.includes('未保存')`), '「未保存」indicator shown');
  check(await evaluate(`!!document.querySelector('.file-tab.dirty')`), 'dirty dot on active tab');
  check(await evaluate(`(() => { const b = [...document.querySelectorAll('.ce-bar button')].find(b => b.textContent.includes('保存为新版本')); return !!b && !b.disabled; })()`), '保存为新版本 enabled when dirty');
  check(await evaluate(`(() => { const b = [...document.querySelectorAll('.ce-bar button')].find(b => b.textContent.includes('放弃')); return !!b && !b.disabled; })()`), '放弃 enabled when dirty');
  await shot('save-edit-02-dirty');

  // 4. 切到另一个文件再切回来：草稿不丢（局部状态，不随 tab 切换清空）
  await evaluate(`[...document.querySelectorAll('.file-tab')].find(t => t.textContent.includes('styles.css')).click()`);
  await sleep(150);
  const cssVal = await evaluate(`document.querySelector('.code-editor textarea')?.value || ''`);
  check(cssVal.includes('#333'), 'switched to styles.css shows its content');
  await evaluate(`[...document.querySelectorAll('.file-tab')].find(t => t.textContent.includes('index.html')).click()`);
  await sleep(150);
  check(await evaluate(`document.querySelector('.code-editor textarea').value.includes('EDITED_BY_E2E')`), 'draft survives tab switch');
  check(await evaluate(`!!document.querySelector('.file-tab.dirty')`), 'dirty dot persists on index.html tab');

  // 5. 保存 → toast、新版本 v2、草稿清空、文件 = 改后内容
  await evaluate(`[...document.querySelectorAll('.ce-bar button')].find(b => b.textContent.includes('保存为新版本')).click()`);
  check(await waitFor(`document.body.textContent.includes('已保存为 v2')`, 'toast'), 'toast「已保存为 v2」appears');
  check(await waitFor(`!document.querySelector('.ce-dirty')`, 'dirty cleared'), '未保存 indicator cleared after save');
  check(await evaluate(`!document.querySelector('.file-tab.dirty')`), 'dirty dot cleared');
  // toast 出现 ≠ reload() 已把 current_version 写回 stage-note：onSaved 里先 await reload() 再 toast，
  // 但 React 提交是异步的——必须等，不能在同一拍读。
  check(await waitFor(`(document.querySelector('.stage-note')?.textContent || '').includes('v2')`, 'stage note v2'), 'stage note now v2', await evaluate(`document.querySelector('.stage-note')?.textContent`));
  // 手动保存不该把人弹去预览：agent 生成完"自动回预览"是对的（想看结果），但人正停在代码页连着改，
  // 被弹走是打断。这一条曾是真实 bug（全局 effect 不分版本来源）。
  check(await evaluate(`document.querySelector('.stage-tab.active')?.textContent.startsWith('代码')`), 'manual save keeps user on 代码 tab (no forced jump to preview)');
  const saved = await (await fetch(`${BASE}/api/projects/${id}/files`)).json();
  check(saved.files['index.html'].includes('EDITED_BY_E2E'), 'server has edited content');
  const versions = await (await fetch(`${BASE}/api/projects/${id}/versions`)).json();
  check(versions.versions.length === 2 && versions.versions.some((v) => v.summary === '手动编辑代码'), 'version list has v2 with default manual summary');
  await shot('save-edit-03-saved');

  // 6. 保存后预览应立即反映新内容。预览 iframe 是 sandbox 的 opaque origin，CDP 读不到 contentDocument
  //    （主 e2e 同此结论），所以看父页上的 srcdoc——它就是 iframe 实际渲染的文档。
  await evaluate(`[...document.querySelectorAll('.stage-tab')].find(t => t.textContent.startsWith('预览')).click()`);
  check(await waitFor(`!!document.querySelector('iframe[title=app-preview]')`, 'preview iframe back'), 'preview iframe restored after switching to 预览');
  const previewHasEdit = await evaluate(`(document.querySelector('iframe[title=app-preview]')?.srcdoc || '').includes('EDITED_BY_E2E')`);
  check(previewHasEdit === true, 'preview srcdoc reflects saved edit', String(previewHasEdit));

  // 7. 看历史版本 v1 → 只读 + 有提示，没有编辑按钮
  await evaluate(`[...document.querySelectorAll('.stage-tab')].find(t => t.textContent.startsWith('代码')).click()`);
  await waitFor(`!!document.querySelector('.version-main')`, 'version list');
  // 点版本列表里的 v1（.version-main 按钮内的 .tag 文本是 "v1"；按 tag 精确匹配，别误点 v2）
  const clickedV1 = await evaluate(`(() => { const btn = [...document.querySelectorAll('.version-main')].find(b => b.querySelector('.tag')?.textContent.trim() === 'v1'); if (!btn) return false; btn.click(); return true; })()`);
  await sleep(400);
  if (clickedV1) {
    const note = await evaluate(`document.querySelector('.stage-note')?.textContent || ''`);
    check(/v1/.test(note) && /历史|快照|查看/.test(note), 'viewing v1 → note says historical', note);
    check(await evaluate(`![...document.querySelectorAll('.ce-bar button')].some(b => b.textContent.includes('编辑'))`), 'no 编辑 button on historical version');
    check(await evaluate(`!document.querySelector('.code-editor textarea')`), 'no textarea on historical version');
    await shot('save-edit-04-historical');
  } else {
    check(false, 'could not find v1 in version list to click');
  }

  // 8. 刷新后：回放里有 v2 的版本卡
  await send('Page.navigate', { url: `${BASE}/#/p/${id}` });
  await sleep(600);
  await waitFor(`!!document.querySelector('.file-tabs')`, 'reload');
  const chat = await evaluate(`document.querySelector('.chat, .messages, .timeline')?.textContent || document.body.textContent`);
  check(chat.includes('手动编辑代码') || chat.includes('v2'), 'reload replays v2 version card');
  check(consoleErrors.length === 0, 'no console errors', consoleErrors.slice(0, 3).join(' | '));
} finally {
  const del = await fetch(`${BASE}/api/projects/${id}`, { method: 'DELETE' });
  check(del.status === 200, 'temp project deleted', `status ${del.status}`);
  ws.close(); chrome.kill();
  await sleep(300);
  try { fs.rmSync(userDir, { recursive: true, force: true }); } catch {}
}
log(`\ne2e-save-edit: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
