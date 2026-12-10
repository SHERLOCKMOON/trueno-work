// 代码视图布局探针：文件树在代码左侧、缩进按层级、顺序只由 sortFiles 决定、下载 ZIP 入口在工具栏。
// 为什么单独有一个探针：e2e-browser 里的同类检查依赖模型恰好生成 assets/，不是确定性的；开发库里现有项目的当前版本
// 也都没有 assets/——二级缩进在真实数据上从未被执行过。所以这里自己造夹具（__verify_tree__）：直接 POST 一个带 assets/、
// 入参顺序故意打乱的版本（不跑模型），验完在 finally 里删掉。id 只从 API 响应里取。
// 第二个夹具：一个**没有任何版本**的新项目（current_version=0）——代码页签照样能进，但「下载 ZIP」必须不渲染。
// 变异验证（改一处产品代码 → 恰好红对应断言）记在 ARCHITECTURE §11.17。
// helper 契约（scripts/lib/cdp.mjs）：独立导出只有 sleep / api / launch；其余都是 launch() 返回对象上的方法。
import { launch, sleep, api } from './lib/cdp.mjs';

const BASE = process.env.BASE || 'http://127.0.0.1:8787';
const rest = api(BASE);
const NAME = '__verify_tree__';
const NAME0 = '__verify_tree_v0__';
let checks = 0; let failed = 0;
const check = (ok, label, extra = '') => { checks++; if (!ok) { failed++; process.exitCode = 1; } console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ' — ' + extra : ''}`); };

let b = null; let id = null; let id0 = null;
try {
  const made = await rest('POST', '/api/projects', { name: NAME, prompt: '布局核对用，可删除' });
  if (made.status !== 201 || !made.body?.project?.id) throw new Error(`create failed: ${made.status} ${JSON.stringify(made.body)}`);
  id = made.body.project.id;
  // 两层：根级 3 个入口文件 + assets/ 里 2 个。顺序故意打乱，验证显示顺序由 sortFiles 决定而不是入参顺序。
  const files = {
    'app.js': 'console.log(1);\n',
    'assets/logo.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
    'index.html': '<!doctype html><html><body>hi</body></html>',
    'assets/empty.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
    'styles.css': 'body{margin:0}',
  };
  const ver = await rest('POST', `/api/projects/${id}/versions`, { files, summary: 'layout probe' });
  if (ver.status !== 201) throw new Error(`version failed: ${ver.status} ${JSON.stringify(ver.body)}`);

  b = await launch({ port: 9346, tag: 'probe-tree', base: BASE });
  await b.navigate(`${BASE}/#/p/${id}`);
  // 先等版本号变成 1：current_version 从 0 变 1 会触发"自动切回预览"，抢在它前面切代码页签会被切回去。
  check(await b.waitFor(`document.querySelectorAll('.stage-tab').length >= 3`, 15000), 'workbench loaded (stage tabs present)');
  check(await b.waitFor(`!!document.querySelector('.composer .btn-send')`, 15000), 'composer is idle (no auto first turn: version was seeded)');
  const clicked = await b.evaluate(`(() => { const b = [...document.querySelectorAll('button.stage-tab')].find(b => b.textContent.includes('代码')); if (!b) return false; b.click(); return true; })()`);
  // 点不到就直接停：后面全是读代码视图里的元素，页签没切过去的话每一条都会抛异常，只是把一个失败放大成三个。
  if (!clicked) throw new Error('代码 tab not found — stage tabs: ' + JSON.stringify(await b.evaluate(`[...document.querySelectorAll('button.stage-tab')].map(b => b.textContent.trim())`)));
  check(await b.waitFor(`document.querySelectorAll('.file-tree button.file-tab').length === 5`, 15000), 'code view shows all 5 files');
  await sleep(400);
  const box = await b.evaluate(`(() => {
    const s = document.querySelector('.stage-code'); const t = document.querySelector('.file-tree'); const pre = document.querySelector('pre.code.full');
    const tabs = [...document.querySelectorAll('.file-tree button.file-tab')];
    const rows = [...document.querySelectorAll('.file-tree button')];
    const r = (e) => { const b = e.getBoundingClientRect(); return { l: Math.round(b.left), r: Math.round(b.right), t: Math.round(b.top), h: Math.round(b.height), w: Math.round(b.width) }; };
    const pad = (e) => parseFloat(getComputedStyle(e).paddingLeft);
    return {
      flexDirection: getComputedStyle(s).flexDirection,
      treeBox: r(t), preBox: r(pre),
      inlineStyleLeft: rows.map(x => x.style.paddingLeft),
      rows: rows.map(x => ({ depth: x.getAttribute('data-depth'), pad: pad(x), top: Math.round(x.getBoundingClientRect().top), cls: x.className.replace('file-tab', 'file').replace('tree-dir', 'dir').trim(), title: x.title })),
      treeRole: t.getAttribute('role'), ariaLabel: t.getAttribute('aria-label'),
    };
  })()`);
  console.log(JSON.stringify(box));
  check(box.flexDirection === 'row', 'computed flex-direction of .stage-code is row', box.flexDirection);
  check(box.treeBox.r <= box.preBox.l + 1 && box.treeBox.l < box.preBox.l, 'file tree sits entirely left of the code', JSON.stringify({ tree: box.treeBox, code: box.preBox.l }));
  check(box.treeBox.h > 60, 'file tree is a vertical rail (height > 60)', String(box.treeBox.h));
  check(box.inlineStyleLeft.every((v) => v === ''), 'no inline paddingLeft left on tree rows', JSON.stringify(box.inlineStyleLeft));
  const byTitle = Object.fromEntries(box.rows.map((x) => [x.title, x]));
  const assetsDir = box.rows.find((x) => x.cls.includes('dir'));
  check(!!assetsDir && assetsDir.depth === '0' && assetsDir.pad === 8, 'assets/ directory row at depth 0, padding 8px', JSON.stringify(assetsDir));
  check(['index.html', 'styles.css', 'app.js'].every((n) => byTitle[n]?.depth === '0' && byTitle[n].pad === 24), 'root files at depth 0, padding 24px', JSON.stringify([byTitle['index.html'], byTitle['styles.css'], byTitle['app.js']]));
  check(['assets/logo.svg', 'assets/empty.svg'].every((n) => byTitle[n]?.depth === '1' && byTitle[n].pad === 38), 'assets/ files at depth 1, padding 38px (24 + 14)', JSON.stringify([byTitle['assets/logo.svg'], byTitle['assets/empty.svg']]));
  const top = box.rows.filter((x) => x.cls.includes('file')).map((x) => x.title);
  check(JSON.stringify(top.filter((n) => !n.startsWith('assets/'))) === JSON.stringify(['index.html', 'styles.css', 'app.js']), 'root files listed in sortFiles order regardless of input order', JSON.stringify(top));
  // 目录行的位置 = sortFiles 放第一个 assets/ 文件的位置：根级三件套之后、素材之前。
  // 曾经的比较器让"目录一律置顶"，assets/ 跑到第一行、index.html 被挤到第 4 行。
  const orderAll = box.rows.map((x) => x.title);
  check(JSON.stringify(orderAll) === JSON.stringify(['index.html', 'styles.css', 'app.js', 'assets', 'assets/empty.svg', 'assets/logo.svg']), 'full tree order == index, styles, app, then assets/ block (alphabetical inside)', JSON.stringify(orderAll));
  check(assetsDir && assetsDir.top > byTitle['app.js'].top && assetsDir.top < byTitle['assets/empty.svg'].top, 'directory row sits after root files and directly above its own files', JSON.stringify({ dirTop: assetsDir?.top, appTop: byTitle['app.js']?.top, firstAssetTop: byTitle['assets/empty.svg']?.top }));
  check(box.treeRole === 'tree' && box.ariaLabel === '工程文件', 'tree has role=tree and Chinese aria-label', `${box.treeRole}/${box.ariaLabel}`);

  // 折叠：目录行 aria-expanded 翻转，子文件从 DOM 消失，根文件不动。
  await b.evaluate(`[...document.querySelectorAll('.file-tree button.tree-dir')].find(x => x.title === 'assets').click()`);
  await sleep(250);
  const collapsed = await b.evaluate(`(() => { const d = document.querySelector('.file-tree button.tree-dir'); return { expanded: d.getAttribute('aria-expanded'), files: document.querySelectorAll('.file-tree button.file-tab').length }; })()`);
  check(collapsed.expanded === 'false' && collapsed.files === 3, 'collapsing assets/ hides its 2 files, keeps the 3 root files', JSON.stringify(collapsed));
  await b.evaluate(`document.querySelector('.file-tree button.tree-dir').click()`);
  await sleep(250);
  check((await b.evaluate(`document.querySelectorAll('.file-tree button.file-tab').length`)) === 5, 're-expanding assets/ brings its files back');

  // ---- 无版本项目：代码页签进得去，「下载 ZIP」必须不存在 ----
  // 曾经无条件渲染：新项目点代码页签就会请求 export.zip?n=0 → 404 的 JSON 被浏览器存成 "<slug>-v0.zip"。
  const made0 = await rest('POST', '/api/projects', { name: NAME0, prompt: '无版本夹具，可删除' });
  if (made0.status !== 201 || !made0.body?.project?.id) throw new Error(`create v0 failed: ${made0.status} ${JSON.stringify(made0.body)}`);
  id0 = made0.body.project.id;
  const n0 = (await rest('GET', `/api/projects/${id0}`)).body?.project?.current_version;
  check(n0 === 0, 'v0 fixture really has no version (precondition)', `current_version=${n0}`);
  await b.navigate(`${BASE}/#/p/${id0}`);
  // 这个项目 current_version=0，一进工作台就会自动发出第一轮——会调模型。抢在它之前读 DOM 不可靠，所以先确认自动首轮的行为：
  // 自动首轮只在 prompt 非空时触发，而夹具的 prompt 只是占位；这里不等待 composer，直接看代码页签。
  const t0 = await b.waitFor(`!![...document.querySelectorAll('button.stage-tab')].find(x => x.textContent.includes('代码'))`, 15000);
  if (!t0) throw new Error('v0 workbench never showed stage tabs');
  await b.evaluate(`[...document.querySelectorAll('button.stage-tab')].find(x => x.textContent.includes('代码')).click()`);
  const noZip = await b.waitFor(`!!document.querySelector('.stage-code') && !document.querySelector('.stage-code a[href*="export.zip"]')`, 8000);
  check(noZip, 'a project with no version does not render the 下载 ZIP link');
  const z0 = await b.evaluate(`(() => { const a = document.querySelector('.stage-code a[href*="export.zip"]'); return a ? a.getAttribute('href') : 'absent'; })()`);
  check(z0 === 'absent', 'no export.zip href in the v0 code view', z0);
} catch (e) {
  console.log('CRASH ' + (e && e.stack ? e.stack : e));
  process.exitCode = 1;
} finally {
  // close() 先包一层：它抛异常不能吞掉后面的 DELETE，否则夹具项目会留在库里。
  try { if (b) await b.close(); } catch (e) { console.log('close() threw (ignored): ' + (e && e.message)); }
  const purge = async (pid, label) => {
    if (!pid) return;
    for (let i = 0; i < 5; i++) {
      const d = await rest('DELETE', `/api/projects/${id}`.replace(String(id), String(pid)));
      if (d.status === 200) { console.log(`cleanup: deleted ${label} ${pid}`); return; }
      if (d.status === 409) { await sleep(500); continue; }
      console.log(`cleanup FAILED: ${d.status} ${JSON.stringify(d.body)}`); process.exitCode = 1; return;
    }
    console.log(`cleanup FAILED: ${label} still busy after 5 tries`); process.exitCode = 1;
  };
  await purge(id, 'v1');
  await purge(id0, 'v0');
  const names = (await (await fetch(`${BASE}/api/projects`)).json()).projects.map((x) => x.name);
  const left = names.filter((n) => n === NAME || n === NAME0).length;
  check(left === 0, 'no temp project left behind', `left=${left}`);
  console.log(`verify-tree: ${checks - failed} passed, ${failed} failed`);
}
