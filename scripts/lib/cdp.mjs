// scripts/lib/cdp.mjs — 浏览器 e2e 共用的 CDP 传输层。e2e-locate / e2e-race-ui 都用它，别再各抄一份。
//
// 这里踩过的坑都固化成了代码，不是注释里的"注意事项"：
//   1. **先装 onmessage，再发任何请求**。第一版把 getFrameTree 发在装监听器之前，响应到了没人处理，
//      Promise 永远不 resolve，脚本一个字不输出挂死 3 分钟。
//   2. **回调里的异常会杀掉整个进程**，finally 里的清理（删临时项目、关 Chrome）就跑不到了。
//      第一版删变量时漏了一处引用，留下一个 __e2e_locate__ 项目。所以 onmessage 整体兜住、打到 stderr。
//   3. **预览 iframe 是 sandbox="allow-scripts" 的 srcDoc 文档（不透明源），Chrome 把它放进独立的 OOPIF target**。
//      主 target 上 Runtime.enable 只能看到它最初的 about:blank 上下文（在那里求值恒为 null），
//      真实文档的上下文事件属于子 target 的 session。所以必须 Target.setAutoAttach（flatten）+
//      在每个子 session 里再 Runtime.enable，命令/事件靠 sessionId 区分。
//   4. **上下文只增不删会撞死 context**：预览每次重新挂载都销毁旧 context、建新 context。
//      不处理 executionContextDestroyed / contextsCleared / detachedFromTarget，inFrame 的时间预算
//      全花在 "Cannot find context" 上。所以维护一张"活上下文"表，求值报 stale 时再兜底剔除一次。
//
// 用法：
//   const b = await launch({ port: 9340, tag: 'e2e-locate' });
//   try { await b.navigate(`${BASE}/#/p/${id}`); await b.waitFor(`...`); await b.clickText('预览'); await b.inFrame(`...`); }
//   finally { b.close(); }
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'].find((p) => fs.existsSync(p));
if (!CHROME) { console.error('chrome not found'); process.exit(1); }

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 最小 REST 客户端：{ status, body }。 */
export const api = (base) => async (method, u, body) => {
  const r = await fetch(base + u, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};

export async function launch({ port, tag, base }) {
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), `atoms-${tag}-profile-`));
  const chrome = spawn(CHROME, [`--remote-debugging-port=${port}`, `--user-data-dir=${userDir}`, '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--window-size=1400,900', 'about:blank'], { stdio: 'ignore' });

  let targets;
  for (let i = 0; i < 40; i++) { try { targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); break; } catch { await sleep(250); } }
  if (!targets) { chrome.kill(); throw new Error('CDP not reachable'); }
  const page = targets.find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, rej) => { ws.onopen = r; ws.onerror = () => rej(new Error('ws error')); });

  let seq = 0; const pending = new Map();
  let mainFrameId = null;
  const live = new Map();   // `${sessionId}|${ctxId}` → { ctxId, sessionId, fid, order }
  const childSessions = new Set();
  let order = 0;
  const keyOf = (sessionId, ctxId) => `${sessionId || ''}|${ctxId}`;
  const dropSession = (sessionId) => { for (const [k, v] of live) if ((v.sessionId || '') === (sessionId || '')) live.delete(k); };
  const onCtx = (c2, sessionId) => {
    const fid = c2.auxData?.frameId;
    live.set(keyOf(sessionId, c2.id), { ctxId: c2.id, sessionId, fid, order: order++ });
  };
  ws.onmessage = (m) => {
    let d;
    try { d = JSON.parse(m.data); } catch (e) { console.error(`${tag}: bad cdp message`, e?.message); return; }
    try {
      if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); return; }
      switch (d.method) {
        case 'Target.attachedToTarget':
          childSessions.add(d.params.sessionId);
          ws.send(JSON.stringify({ id: ++seq, method: 'Runtime.enable', params: {}, sessionId: d.params.sessionId }));
          return;
        case 'Target.detachedFromTarget': dropSession(d.params.sessionId); return;
        case 'Runtime.executionContextCreated': onCtx(d.params.context, d.sessionId); return;
        case 'Runtime.executionContextDestroyed': live.delete(keyOf(d.sessionId, d.params.executionContextId)); return;
        case 'Runtime.executionContextsCleared': dropSession(d.sessionId); return;
      }
    } catch (e) { console.error(`${tag}: cdp handler error for`, d.method, e?.stack || e); }
  };
  const send = (method, params = {}, sessionId) => new Promise((r) => { const id = ++seq; pending.set(id, r); ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); });
  const evaluate = async (expression, ctx) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, ...(ctx?.ctxId ? { contextId: ctx.ctxId } : {}) }, ctx?.sessionId);
    if (r.result?.exceptionDetails) throw new Error('eval: ' + (r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text));
    if (r.error) { const e = new Error('cdp: ' + r.error.message); e.stale = /Cannot find context/i.test(r.error.message); throw e; }
    return r.result?.result?.value;
  };

  await send('Runtime.enable'); await send('Page.enable');
  await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  const tree = await send('Page.getFrameTree');
  mainFrameId = tree.result?.frameTree?.frame?.id ?? null;
  // getFrameTree 回来之前就已报到的主 context 被记成了"无 frameId"：认回来，免得 inFrame 把主页面当成 iframe 候选。
  for (const [, v] of live) if (!v.fid) v.fid = mainFrameId;

  /** 在主页面上求值（抛异常即失败）。 */
  const waitFor = async (expr, timeout = 15000) => { const s = Date.now(); while (Date.now() - s < timeout) { try { if (await evaluate(expr)) return true; } catch {} await sleep(200); } return false; };
  const clickText = (t) => evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(t)}); if (!b) return false; b.click(); return true; })()`);
  /** 在预览 iframe 的文档里求值。轮询所有子 frame 的活上下文，哪个有 body 就在哪个里跑；最近的优先。 */
  const inFrame = async (expression, timeout = 8000) => {
    const s = Date.now();
    let lastErr = '';
    let cands = [];
    while (Date.now() - s < timeout) {
      cands = [...live.entries()].filter(([, v]) => v.fid && v.fid !== mainFrameId).sort((a, b) => b[1].order - a[1].order);
      for (const [k, c] of cands) {
        try {
          if (await evaluate(`!!(document.body && document.getElementById)`, c)) return await evaluate(expression, c);
        } catch (e) { lastErr = e.message; if (e.stale) live.delete(k); }
      }
      await sleep(150);
    }
    throw new Error(`iframe context not found (candidates: ${JSON.stringify(cands.map(([, c]) => c))}, child sessions: ${childSessions.size}, last error: ${lastErr || 'no body'}; live: ${JSON.stringify([...live.values()])}`);
  };
  /** 当前能求值的 iframe 文档上下文数（= 真正加载完的预览个数）。 */
  const frameCount = async () => {
    const out = [];
    for (const [k, c] of [...live.entries()].filter(([, v]) => v.fid && v.fid !== mainFrameId)) {
      try { if (await evaluate(`!!(document.body && document.getElementById)`, c)) out.push(k); } catch (e) { if (e.stale) live.delete(k); }
    }
    return out.length;
  };
  const navigate = (url) => send('Page.navigate', { url });
  const close = () => { try { ws.close(); } catch {} chrome.kill(); try { fs.rmSync(userDir, { recursive: true, force: true }); } catch {} };
  return { base: base, j: api(base), evaluate, waitFor, clickText, inFrame, frameCount, navigate, send, get childSessions() { return childSessions; }, close };
}
