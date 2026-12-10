// scripts/probe-export.mjs — 「下载 HTML / 下载 ZIP」两个导出端点的契约探针（纯 REST，不调模型）。
// 证：HTML 导出的是一个**自包含**单文档（css/js/素材内联、不引用外链、不带工作台垫片）；
//     ZIP 端点返回 application/zip、附件文件名、按 EOCD 走一遍是合法的 zip（zip 容器本身的逐字段校验在 probe-zip）；
//     文件名由服务端定、未知项目/无版本 404、?n= 钉旧版、两种导出都不改变 current_version。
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

  // ================= ZIP 导出 =================
  // 这里故意不 import server/zip.mjs 来解析：直接按 EOCD → 中央目录读，是独立于被测代码的第二份实现。
  // zipEntries 返回 { name → Buffer }（跳过目录条目）。
  function zipEntries(buf) {
    const eocd = buf.length - 22;
    if (buf.readUInt32LE(eocd) !== 0x06054b50) throw new Error('no EOCD');
    const count = buf.readUInt16LE(eocd + 10), csize = buf.readUInt32LE(eocd + 12), coff = buf.readUInt32LE(eocd + 16);
    if (coff + csize !== eocd) throw new Error(`central dir does not end at EOCD: ${coff}+${csize} != ${eocd}`);
    const out = {};
    let o = coff;
    for (let i = 0; i < count; i++) {
      if (buf.readUInt32LE(o) !== 0x02014b50) throw new Error(`bad central sig @${o}`);
      const crc = buf.readUInt32LE(o + 16), size = buf.readUInt32LE(o + 24);
      const flags = buf.readUInt16LE(o + 8), n = buf.readUInt16LE(o + 28), x = buf.readUInt16LE(o + 30), c = buf.readUInt16LE(o + 32);
      const loff = buf.readUInt32LE(o + 42);
      const name = buf.subarray(o + 46, o + 46 + n).toString('utf8');
      o += 46 + n + x + c;
      if (name.endsWith('/')) continue;
      // 数据段在本地头之后；本地头的名字长度要以本地头自己为准（规范允许与中央目录不同）。
      const ln = buf.readUInt16LE(loff + 26), lx = buf.readUInt16LE(loff + 28);
      const data = buf.subarray(loff + 30 + ln + lx, loff + 30 + ln + lx + size);
      if (buf.readUInt32LE(loff) !== 0x04034b50) throw new Error(`bad local sig for ${name}`);
      if (!(flags & 0x0800)) throw new Error(`missing UTF-8 flag on ${name}`);
      let h = ~0;
      for (const b of data) { h ^= b; for (let k = 0; k < 8; k++) h = (h >>> 1) ^ (0xedb88320 & -(h & 1)); }
      if ((~h >>> 0) !== crc) throw new Error(`crc mismatch on ${name}`);
      out[name] = data;
    }
    if (o !== eocd) throw new Error(`central dir walk ended @${o} != ${eocd}`);
    return out;
  }

  const z = await fetch(`${BASE}/api/projects/${projId}/export.zip?n=1`);
  check(z.status === 200, 'export.zip 200', String(z.status));
  const zbuf = Buffer.from(await z.arrayBuffer());
  const zcd = z.headers.get('content-disposition') || '';
  check(/^attachment; filename="[\w-]+-v1\.zip"$/.test(zcd), 'Content-Disposition attachment + slug-v1.zip', zcd);
  check((z.headers.get('content-type') || '').startsWith('application/zip'), 'Content-Type application/zip', z.headers.get('content-type'));
  let zres = null;
  try { zres = zipEntries(zbuf); } catch (e) { check(false, 'zip 结构可解析（EOCD/中央目录/本地头/CRC）', e.message); }
  if (zres) {
    const names = Object.keys(zres);
    check(names.length === 7, 'v1 包内 7 个文件：3 源码 + 2 素材 + README.md + app.html', names.join(', '));
    check(names.every((n) => n.startsWith(`${slug}-v1/`)), '所有条目在 <slug>-v1/ 顶层目录下', names[0]);
    check(names.filter((n) => n.includes('/assets/')).length === 2, 'assets/ 子目录结构保留', '');
    check(zres[`${slug}-v1/index.html`]?.toString() === HTML, 'index.html 原样（未被内联改写）');
    check(zres[`${slug}-v1/styles.css`]?.toString() === CSS, 'styles.css 原样');
    check(zres[`${slug}-v1/app.js`]?.toString() === JS, 'app.js 原样');
    check(zres[`${slug}-v1/assets/logo.svg`]?.toString().includes('<svg'), 'assets/logo.svg 原样');
    const readme = zres[`${slug}-v1/README.md`]?.toString('utf8') || '';
    check(/TruenoWork/.test(readme) && /index\.html/.test(readme) && /app\.html/.test(readme), 'README.md 说明了怎么用');
    const single = zres[`${slug}-v1/app.html`]?.toString('utf8') || '';
    check(/data:image\/svg\+xml/.test(single) && !/<link[^>]+styles\.css/i.test(single), 'app.html 是自包含单文件版');
    check(zipEntries(zbuf) && Object.keys(zipEntries(zbuf)).every((n) => !/(^|\/)\.\.(\/|$)/.test(n)), '没有路径穿越条目', '');
    // 与单文件导出路由同一份渲染：app.html 应与 /export 逐字节相同（一个渲染规则，两个出口）
    const singleRoute = await (await fetch(`${BASE}/api/projects/${projId}/export?n=1`)).text();
    check(single === singleRoute, 'app.html 与 /export 单文件导出逐字节相同', `${single.length} vs ${singleRoute.length}`);
  }
  const zcur = await fetch(`${BASE}/api/projects/${projId}/export.zip`);
  const zcurNames = Object.keys(zipEntries(Buffer.from(await zcur.arrayBuffer())));
  check(zcur.status === 200 && zcurNames.every((n) => n.startsWith(`${slug}-v2/`)) && zcurNames.length === 5, '不带 ?n= 导出当前版（v2：3 源码 + README + app.html）', `${zcur.status} ${zcurNames.length}`);
  check(/-v2\.zip/.test(zcur.headers.get('content-disposition') || ''), 'ZIP 文件名跟版本走', zcur.headers.get('content-disposition'));
  const z404 = await fetch(`${BASE}/api/projects/${projId}/export.zip?n=99`);
  check(z404.status === 404, 'ZIP ?n=不存在的版本 404', String(z404.status));
  const zNone = await fetch(`${BASE}/api/projects/nope__xyz/export.zip`);
  check(zNone.status === 404, 'ZIP 未知项目 404', String(zNone.status));
  const afterZip = (await j('GET', `/api/projects/${projId}`)).body.project.current_version;
  check(afterZip === 2, 'ZIP 导出不改 current_version', String(afterZip));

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
