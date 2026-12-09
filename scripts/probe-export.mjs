// scripts/probe-export.mjs — 「下载 HTML」契约探针（纯 REST，不调模型）。
// 证：导出的是一个**自包含**单文档（css/js/素材内联、不引用外链、不带工作台垫片），
//     文件名由服务端定、未知项目/无版本 404、?n= 钉旧版、导出不改变 current_version。
// 用法：node scripts/probe-export.mjs [baseUrl]   （默认 http://localhost:8787）
const BASE = process.argv[2] || 'http://localhost:8787';
const results = [];
const check = (ok, label, extra = '') => { results.push({ ok, label }); console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${extra ? '  ' + extra : ''}`); };
const j = async (method, u, body) => { const r = await fetch(BASE + u, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
let projId = null;

const HTML = '<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>便签</title><link rel="stylesheet" href="styles.css"></head><body><main><h1>我的便签</h1><img src="assets/logo.svg" alt=""><ul id="list"></ul></main><script src="app.js"></script></body></html>';
const CSS = 'body{background:url(./assets/bg.svg) no-repeat;color:#111}';
const JS = 'document.body.insertAdjacentHTML("beforeend","<p id=\\"ok\\">ok</p>");';

try {
  const c = await j('POST', '/api/projects', { name: '__probe_export__', prompt: 'probe' });
  projId = c.body.project.id;
  const slug = c.body.project.slug;
  const v1 = await j('POST', `/api/projects/${projId}/versions`, { files: { 'index.html': HTML, 'styles.css': CSS, 'app.js': JS, 'assets/logo.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>', 'assets/bg.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>' }, summary: 'v1' });
  check(v1.status === 200 || v1.status === 201, 'seed v1', String(v1.status));

  // ---- 下载当前版 ----
  const r = await fetch(`${BASE}/api/projects/${projId}/export`);
  check(r.status === 200, 'export 200', String(r.status));
  const cd = r.headers.get('content-disposition') || '';
  check(/^attachment; filename="[\w-]+-v1\.html"$/.test(cd), 'Content-Disposition attachment + slug-v1.html', cd);
  check((r.headers.get('content-type') || '').startsWith('text/html'), 'Content-Type text/html', r.headers.get('content-type'));
  const html = await r.text();
  check(!/<link[^>]+styles\.css/i.test(html), '外链 styles.css 已去掉');
  check(!(/<script[^>]+src=["'](?:\.\/)?app\.js/i.test(html)), '外链 app.js 已去掉');
  check(/<style>[\s\S]*body\{background:url\("data:image\/svg\+xml/.test(html), 'CSS 内联且素材转 data URI');
  check(/<script>\n[\s\S]*insertAdjacentHTML/.test(html), 'JS 内联');
  check(/src="data:image\/svg\+xml/.test(html), '<img src=assets/logo.svg> 改写为 data URI');
  check(!/var MODE = /.test(html), '不带工作台垫片（export 模式不注入 bootstrap）');
  check(!/__tw_credit/.test(html), '不带署名条（署名只在公开页）');
  check(!/assets\/(logo|bg)\.svg/.test(html), '没有残留相对路径素材引用');

  // ---- ?n= 钉旧版 + 不改 current_version ----
  // v2 不带 assets/：CSS 里就不能再引用它（校验器会拦悬空素材——这正是它该做的），所以 v2 换成不引用素材的 CSS。
  const v2 = await j('POST', `/api/projects/${projId}/versions`, { files: { 'index.html': HTML.replace('我的便签', '第二版').replace(/<img[^>]*>/, ''), 'styles.css': 'body{color:#111}', 'app.js': JS }, summary: 'v2' });
  check(v2.status === 200 || v2.status === 201, 'seed v2', String(v2.status));
  const old = await fetch(`${BASE}/api/projects/${projId}/export?n=1`);
  const oldHtml = await old.text();
  check(old.status === 200 && /我的便签/.test(oldHtml) && !/第二版/.test(oldHtml), '?n=1 导出旧版内容', String(old.status));
  check(/-v1\.html/.test(old.headers.get('content-disposition') || ''), '文件名跟版本走', old.headers.get('content-disposition'));
  const after = (await j('GET', `/api/projects/${projId}`)).body.project.current_version;
  check(after === 2, '导出不改 current_version', String(after));

  // ---- 边界 ----
  const none = await fetch(`${BASE}/api/projects/nope__xyz/export`);
  check(none.status === 404, '未知项目 404', String(none.status));
  const fresh = await j('POST', '/api/projects', { name: '__probe_export_empty__', prompt: 'probe' });
  const emptyId = fresh.body.project.id;
  const zero = await fetch(`${BASE}/api/projects/${emptyId}/export`);
  check(zero.status === 404, '无版本 404', String(zero.status));
  await fetch(`${BASE}/api/projects/${emptyId}`, { method: 'DELETE' });
} catch (e) {
  console.log('ERROR ' + e.message);
  results.push({ ok: false, label: 'exception' });
} finally {
  if (projId) await fetch(`${BASE}/api/projects/${projId}`, { method: 'DELETE' }).catch(() => {});
}
const pass = results.filter((r) => r.ok).length;
console.log(`\n${pass}/${results.length} passed`);
process.exit(pass === results.length ? 0 : 1);
