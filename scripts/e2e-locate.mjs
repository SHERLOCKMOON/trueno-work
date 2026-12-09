// scripts/e2e-locate.mjs — 「选中预览元素 → 定位到源码行」在真浏览器里的样子（Atoms 式编辑体验）。
// 要证的是四件事：
//   1. 点中一个源码里有的元素 → chip 上出现可点的 "index.html:N"，点它 → 切到代码视图、那一行高亮且在视口内；
//   2. 点中一个脚本生成的元素（<li> 是 app.js 建的）→ chip 说清"源码在 app.js"，**不给行号**；
//   3. 两个同 class 同结构的兄弟 → path 里的 :nth-of-type(k) 只做平局裁决，仍给出行号（不装傻说"多处"）；
//   4. 事后这些 chip 都能清掉，输入框恢复正常。
// 为什么走 CDP 的子 frame 上下文：预览是 sandbox="allow-scripts" 的 srcDoc iframe（不透明源），
// 主页 Runtime.evaluate 拿不到它的 contentDocument；真实用户的点击落在那个文档里，所以要进同一个执行上下文去点。
// 用法：node scripts/e2e-locate.mjs  （需要 Chrome；server 跑在 :8787；**不调模型**）
// 传输层（CDP 连接、子 target 附加、iframe 上下文生命周期）在 scripts/lib/cdp.mjs，坑都记在那边。
import { launch, api, sleep } from './lib/cdp.mjs';

const BASE = process.env.BASE || 'http://127.0.0.1:8787';
const j = api(BASE);
const results = [];
const check = (ok, label, extra = '') => { results.push({ ok, label }); console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${extra ? '  ' + extra : ''}`); };
let projId = null;
let b = null;

// 行号是这份 fixture 的契约：测试按行号断言，改这里要同步改期望值。
// L1 doctype / L2 html / L3 head / L4 title / L5 link / L6 /head / L7 body / L8 main / L9 h1 / L10 button#add / L11 p.hint
// L12 div.card#first / L13 div.card / L14 ul#list / L15 /main / L16 script / L17 /body / L18 /html
const HTML = [
  '<!doctype html>',
  '<html lang="zh">',
  '<head>',
  '  <title>定位探针</title>',
  '  <link rel="stylesheet" href="styles.css">',
  '</head>',
  '<body>',
  '  <main>',
  '    <h1>我的便签</h1>',
  '    <button id="add">新建便签</button>',
  '    <p class="hint">点上面的按钮加一条</p>',
  '    <div id="first" class="card">第一张</div>',
  '    <div class="card">第二张</div>',
  '    <ul id="list"></ul>',
  '  </main>',
  '  <script src="app.js"></script>',
  '</body>',
  '</html>',
].join('\n');
const CSS = 'body{font-family:system-ui;margin:0;background:#f6f7fb;color:#1c1917}main{max-width:520px;margin:40px auto;padding:24px;background:#fff;border-radius:12px}button{background:#2563eb;color:#fff;border:0;border-radius:8px;padding:8px 14px;margin:4px}ul{list-style:none;padding:0}li{padding:8px 0;border-bottom:1px solid #eee}.card{padding:8px;margin:4px}';
const JS = 'const list=document.getElementById("list");document.getElementById("add").onclick=()=>{const li=document.createElement("li");li.textContent="新便签";list.appendChild(li)};';

try {
  const c = await j('POST', '/api/projects', { name: '__e2e_locate__', prompt: 'probe' });
  projId = c.body.project.id;
  const v = await j('POST', `/api/projects/${projId}/versions`, { files: { 'index.html': HTML, 'styles.css': CSS, 'app.js': JS }, summary: 'seed' });
  if (v.status >= 300) throw new Error('seed version failed ' + v.status + ' ' + JSON.stringify(v.body));

  b = await launch({ port: 9340, tag: 'e2e-locate', base: BASE });
  const { evaluate, waitFor, clickText, inFrame } = b;
  const chip = () => evaluate(`(() => { const c = document.querySelector('.pick-chip'); if (!c) return null; const l = c.querySelector('.pick-chip-loc'); const n = c.querySelector('.pick-chip-noloc'); return { text: c.textContent, loc: l ? l.textContent : null, noloc: n ? n.textContent : null }; })()`);
  const flash = () => evaluate(`(() => { const el = document.querySelector('.code .line.ce-flash'); if (!el) return null; const r = el.getBoundingClientRect(); const p = el.closest('pre').getBoundingClientRect(); return { line: el.dataset.line, text: el.textContent, inView: r.top >= p.top - 1 && r.bottom <= p.bottom + 1 }; })()`);
  const view = () => evaluate(`document.querySelector('.stage-body pre.code') ? 'code' : (document.querySelector('.stage-body iframe') ? 'preview' : 'other')`);

  await b.navigate(`${BASE}/#/p/${projId}`);
  await sleep(1500);
  check(await waitFor(`document.querySelector('.stage-body iframe') !== null`, 15000), '工作台打开，预览 iframe 存在');
  check(await waitFor(`document.querySelector('.pick-chip') === null && typeof document.body !== 'undefined'`, 100) && (await view()) === 'preview', '初始在预览视图、没有 chip');

  // ---- 1. id 命中 ----
  check(await clickText('✦ 选取'), '进入选取模式');
  await sleep(300);
  const clicked = await inFrame(`(() => { const el = document.getElementById('add'); if (!el) return false; el.click(); return true; })()`);
  check(clicked, '在 iframe 里点中 <button id="add">');
  check(await waitFor(`document.querySelector('.pick-chip') !== null`, 5000), 'chip 出现');
  let s = await chip();
  check(s?.loc === 'index.html:10 ↘', 'chip 给出行号 index.html:10（按 id 命中）', JSON.stringify(s));
  check(await evaluate(`document.querySelector('.pick-toggle.active') === null`), '点中后自动退出选取模式');
  check(await clickText('index.html:10 ↘'), '点 chip 上的定位');
  check(await waitFor(`document.querySelector('.code .line.ce-flash') !== null`, 5000), '切到代码视图且目标行高亮');
  let f = await flash();
  check(f?.line === '10' && /新建便签/.test(f?.text ?? '') && f?.inView === true, '高亮的是第 10 行、内容是那个按钮、在视口内', JSON.stringify(f));
  check((await view()) === 'code', '当前是代码视图');
  await clickText('×');
  check(await waitFor(`document.querySelector('.pick-chip') === null`, 3000), 'chip 可清除');

  // ---- 2. 脚本生成的元素 ----
  await evaluate(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === '预览')?.click()`);
  await waitFor(`document.querySelector('.stage-body iframe') !== null`, 5000);
  await sleep(500);
  await inFrame(`document.getElementById('add').click()`);
  const liCount = await inFrame(`document.querySelectorAll('#list li').length`);
  check(liCount === 1, '应用自己建了一个 <li>（脚本生成的 DOM）');
  await clickText('✦ 选取'); await sleep(300);
  await inFrame(`document.querySelector('#list li').click()`);
  check(await waitFor(`document.querySelector('.pick-chip') !== null`, 5000), 'chip 出现（脚本生成元素）');
  s = await chip();
  check(s?.loc === null && s?.noloc === '脚本生成的元素 · 源码在 app.js', '不给行号，说清源码在 app.js', JSON.stringify(s));

  // ---- 3. 同 class 同结构的第二个 .card → 靠 path 里的 :nth-of-type(2) 做平局裁决，给行号 ----
  //    真实 pick 里 cssPath 对同类兄弟 >1 总会写 nth-of-type，所以"同结构但无序号"的 ambiguous 分支
  //    只在单元测试里能构造（scripts/test-locate.mjs）；这里验证的是用户实际会遇到的那条路。
  await clickText('×');
  await clickText('✦ 选取'); await sleep(300);
  await inFrame(`document.querySelectorAll('.card')[1].click()`);
  check(await waitFor(`document.querySelector('.pick-chip') !== null`, 5000), 'chip 出现（第二个 .card）');
  s = await chip();
  check(s?.loc === 'index.html:13 ↘' && s?.noloc === null, '第二个同结构 .card → index.html:13（nth-of-type 平局裁决）', JSON.stringify(s));
  await evaluate(`document.querySelector('.pick-chip-loc').click()`);
  check(await waitFor(`document.querySelector('.code .line.ce-flash') !== null`, 5000), '点 chip 上的定位（第二个 .card）');
  f = await flash();
  check(f?.line === '13' && f?.text.includes('第二张'), '高亮第 13 行、内容是第二张卡片', JSON.stringify(f));

  // ---- 4. 有 id 的那个 .card 仍然能定位 ----
  //    上一节点 chip 跳到了代码视图，预览 iframe 已卸载；先切回「预览」，等新文档的上下文报到。
  await clickText('预览');
  check(await waitFor(`document.querySelector('.stage-body iframe') !== null`, 5000), '切回预览，iframe 重新挂载');
  await clickText('✦ 选取'); await sleep(300);
  await inFrame(`document.getElementById('first').click()`);
  await waitFor(`document.querySelector('.pick-chip') !== null`, 5000);
  s = await chip();
  check(s?.loc === 'index.html:12 ↘', '带 id 的 .card → index.html:12', JSON.stringify(s));
  await clickText('×');
  check(await waitFor(`document.querySelector('.pick-chip') === null`, 3000) && (await clickText('✦ 选取')) === true, '清理后一切照旧（还能再进选取模式）');

  // chip 定位按钮的对比度由 check:contrast 的静态扫描覆盖（styles.css 里是 token 组合），这里只验它真的可见。
  const vis = await clickText('✦ 选取') === true;
  check(vis, '选取按钮仍可用');
} catch (e) {
  check(false, 'unexpected error', e?.message || String(e));
} finally {
  b?.close();
  if (projId) { const d = await j('DELETE', `/api/projects/${projId}`); check(d.status === 200, '临时项目已删除', 'status ' + d.status); }
  const passed = results.filter((r) => r.ok).length;
  console.log(`\ne2e-locate: ${passed} passed, ${results.length - passed} failed`);
  process.exit(results.every((r) => r.ok) ? 0 : 1);
}
