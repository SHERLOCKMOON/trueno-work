// probe-gate-stop.mjs — 门卫阶段被用户停止（确定性，不打真模型）。
// 证：classifyIntent / answerQuestion 的取消结果**按来源**分流——
//   用户取消（请求信号 abort）→ 抛带 aborted 标记的错误（路由据此落「已停止」）；
//   自己超时（函数内 timer）          → 不抛 aborted：classifyIntent fail-closed 成 unclear，answerQuestion 抛普通错误。
// 背景：pi-ai 对 abort 不抛异常，而是 resolve 一条 stopReason:'aborted'、content 为空的消息；此前它被当成
// "unparseable classifier output" → fail-closed 成 unclear，用户在门卫阶段点停止看到的是"没听明白要做什么"。
//
// 不打真模型的办法：把 pi-ai 的 completeSimple 换成可控行为的替身。两个被测函数都从同一个模块绑定调用它，
// 用 Node 的 module.register / mock 机制不稳定（且 --experimental-test-module-mocks 是另一套 runner），
// 所以这里用最朴素、也最可审计的做法：**在子进程里把 pi-ai 包替换成替身后 import 被测模块**，
// 通过环境变量告诉替身"这次 resolve 什么"。
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

let pass = 0;
let fail = 0;
function check(ok, name, extra) {
  if (ok) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${extra !== undefined ? '  ' + JSON.stringify(extra) : ''}`); }
}

const ROOT = path.resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const realModules = path.join(ROOT, 'node_modules');

// 在临时目录搭一个最小 node_modules：只有 @mariozechner/pi-ai 是替身，其余（express 等）不需要——
// 被测模块 intent.mjs 只 import 'pi-ai' 与 ./kernel.mjs；kernel.mjs import 'pi-coding-agent' / 'pi-ai' / node 内置。
// 为了不加载真 kernel（它会初始化 pi-coding-agent），把 kernel 也换成只导出 makeChatModel 的替身。
const dir = mkdtempSync(path.join(tmpdir(), 'gate-stop-'));
try {
  const pkgDir = path.join(dir, 'node_modules', '@mariozechner', 'pi-ai');
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name: '@mariozechner/pi-ai', type: 'module', exports: './index.mjs' }));
  writeFileSync(path.join(pkgDir, 'index.mjs'), `
// 替身：按 STUB_MODE 决定这次调用 resolve 什么。FAKE=[startMs] 时先等 startMs 再返回，用来配合真 signal 取消。
export async function completeSimple(_model, _req, opts = {}) {
  const mode = process.env.STUB_MODE || 'ok';
  const fakeMs = Number(process.env.STUB_FAKE_MS || 0);
  if (fakeMs) {
    await new Promise((resolve) => {
      const t = setTimeout(resolve, fakeMs);
      opts.signal?.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
    });
  }
  if (opts.signal?.aborted || mode === 'aborted') {
    return { role: 'assistant', content: [], stopReason: 'aborted', errorMessage: 'Request was aborted.' };
  }
  if (mode === 'empty') return { role: 'assistant', content: [{ type: 'text', text: '' }], stopReason: 'stop' };
  const text = mode === 'answer' ? '这是回答。' : '{"intent":"edit","reason":"改标题"}';
  return { role: 'assistant', content: [{ type: 'text', text }], stopReason: 'stop' };
};
`);
  // 被测的 intent.mjs 原样复制（只改它对 ./kernel.mjs 的依赖 → 指向替身 kernel）。
  const here = path.join(dir, 'server');
  mkdirSync(here);
  writeFileSync(path.join(here, 'kernel.mjs'), `export function makeChatModel() { return { model: { id: 'stub' }, apiKey: 'stub' }; }\n`);
  const intentSrc = (await import('node:fs')).readFileSync(path.join(ROOT, 'server', 'intent.mjs'), 'utf8');
  writeFileSync(path.join(here, 'intent.mjs'), intentSrc);
  // intent.mjs 是被测文件的原样拷贝，但它 import './kernel.mjs' → 上面写的替身。pi-ai 从 dir/node_modules 解析（intent 在 dir/server 下，向上找到 dir/node_modules）。
  const runner = path.join(dir, 'run.mjs');
  writeFileSync(runner, `
import { classifyIntent, answerQuestion } from './server/intent.mjs';
const mode = process.argv[2];
const out = (o) => console.log('__OUT__' + JSON.stringify(o));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (mode === 'classify-cancel') {
  // 请求信号在调用期间被取消（= 用户点了停止）。
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 20);
  try { const v = await classifyIntent('把标题改成 A', { hasApp: true, signal: ac.signal }); out({ resolved: v }); }
  catch (e) { out({ thrown: { aborted: e?.aborted === true, message: String(e?.message) } }); }
}
if (mode === 'classify-timeout') {
  // 请求信号**没有**被取消，是函数自己的 8s 超时掐的。把 STUB_FAKE_MS 设得远大于超时即可触发。
  const never = new AbortController().signal;
  try { const v = await classifyIntent('把标题改成 A', { hasApp: true, signal: never }); out({ resolved: v }); }
  catch (e) { out({ thrown: { aborted: e?.aborted === true, message: String(e?.message) } }); }
}
if (mode === 'classify-empty') {
  try { const v = await classifyIntent('把标题改成 A', { hasApp: true }); out({ resolved: v }); }
  catch (e) { out({ thrown: { aborted: e?.aborted === true, message: String(e?.message) } }); }
}
if (mode === 'classify-ok') {
  const v = await classifyIntent('把标题改成 A', { hasApp: true }); out({ resolved: v });
}
if (mode === 'answer-cancel') {
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 20);
  try { const v = await answerQuestion('这个按钮是哪段代码', { 'index.html': '<b>x</b>' }, [], { signal: ac.signal }); out({ resolved: v }); }
  catch (e) { out({ thrown: { aborted: e?.aborted === true, message: String(e?.message) } }); }
}
if (mode === 'answer-timeout') {
  const never = new AbortController().signal;
  try { const v = await answerQuestion('这个按钮是哪段代码', { 'index.html': '<b>x</b>' }, [], { signal: never }); out({ resolved: v }); }
  catch (e) { out({ thrown: { aborted: e?.aborted === true, message: String(e?.message) } }); }
}
if (mode === 'answer-nosignal') {
  // 老调用形态（不传 signal）：取消/超时都不可能来自用户。
  try { const v = await answerQuestion('q', {}, []); out({ resolved: v }); }
  catch (e) { out({ thrown: { aborted: e?.aborted === true, message: String(e?.message) } }); }
}
`);
  // Windows 上没有 symlink 权限时用 junction：把真 node_modules 里除 @mariozechner 外的全部链接进来不必需——
  // kernel 替身不 import 任何包，intent 只 import pi-ai（替身）与 node:fs。无需真实依赖。

  function run(mode, env = {}) {
    const r = spawnSync(process.execPath, ['--no-warnings=ExperimentalWarning', runner, mode], {
      cwd: dir,
      env: { ...process.env, ...env },
      encoding: 'utf8',
      timeout: 60000,
    });
    const line = (r.stdout || '').split('\n').find((l) => l.startsWith('__OUT__'));
    if (!line) return { __error: r.stderr?.slice(0, 400) || r.stdout?.slice(0, 400) };
    return JSON.parse(line.slice('__OUT__'.length));
  }

  console.log('classifyIntent');
  {
    const r = run('classify-cancel', { STUB_MODE: 'ok', STUB_FAKE_MS: 5000 });
    check(r.thrown?.aborted === true, '用户在分类期间取消 → 抛 aborted 错误（不再伪装成 unclear）', r);
    const r2 = run('classify-timeout', { STUB_MODE: 'ok', STUB_FAKE_MS: 60000 });
    check(r2.resolved?.intent === 'unclear' && r2.resolved?.source === 'fallback', '自己的 8s 超时 → 仍 fail-closed 成 unclear（不是"已停止"）', r2);
    const r3 = run('classify-empty', { STUB_MODE: 'empty' });
    check(r3.resolved?.intent === 'unclear' && r3.resolved?.source === 'fallback', '模型返回空串（没取消）→ fail-closed 成 unclear', r3);
    const r4 = run('classify-ok', { STUB_MODE: 'ok' });
    check(r4.resolved?.intent === 'edit' && r4.resolved?.source === 'model', '正常返回 → 照常分类', r4);
  }
  console.log('answerQuestion');
  {
    const r = run('answer-cancel', { STUB_MODE: 'answer', STUB_FAKE_MS: 5000 });
    check(r.thrown?.aborted === true, '用户在回答期间取消 → 抛 aborted 错误', r);
    const r2 = run('answer-timeout', { STUB_MODE: 'answer', STUB_FAKE_MS: 60000 });
    check(r2.thrown && r2.thrown.aborted !== true, '自己的超时 → 抛普通错误（不带 aborted 标记）', r2);
    const r3 = run('answer-nosignal', { STUB_MODE: 'answer' });
    check(r3.resolved === '这是回答。', '正常回答 → 返回文本', r3);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
