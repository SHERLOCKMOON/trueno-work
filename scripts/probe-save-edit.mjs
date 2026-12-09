// scripts/probe-save-edit.mjs — 验证「在线编辑存版本」的服务端契约（不跑 agent，秒级，不花 token）。
// 为什么单独一个探针而不是塞进 e2e：e2e 要起浏览器、跑真实生成（分钟级）；这条路由是纯 REST，
// 它的边界（体积上限 / 409 / 400 / 422）用 fetch 就能逐条钉死，改一次路由几秒内回归完。
// 用法：node scripts/probe-save-edit.mjs [baseUrl]   默认 http://localhost:8787
// 会在目标实例上建一个临时项目并在结束时删除；全程不调用模型。
import { writeFileSync, mkdirSync } from 'node:fs';

const BASE = process.argv[2] || 'http://localhost:8787';
const j = (r) => r.json().then((b) => ({ status: r.status, body: b }));
const post = (url, body) => fetch(BASE + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(j);

let pass = 0, fail = 0;
const results = [];
function check(name, ok, detail = '') {
  results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  ok ? pass++ : fail++;
}

const HTML = '<!doctype html><html><head><title>t</title></head><body><h1>hi</h1></body></html>';
const CSS = 'h1{color:red}';
const JS = 'console.log(1)';
const okSet = { 'index.html': HTML, 'styles.css': CSS, 'app.js': JS };

// 建临时项目
const created = await post('/api/projects', { name: '__probe_save_edit__', prompt: 'probe' });
check('create temp project', created.status === 201, `status ${created.status}`);
const id = created.body.project.id;

try {
  // 1. 正常保存 → 201，model=manual，current_version 推进
  const r1 = await post(`/api/projects/${id}/versions`, { files: okSet });
  check('save valid set → 201', r1.status === 201, `status ${r1.status}`);
  check('version.n === 1', r1.body?.version?.n === 1, `n=${r1.body?.version?.n}`);
  check('model === "manual"', r1.body?.version?.model === 'manual', `model=${r1.body?.version?.model}`);
  check('project.current_version === 1', r1.body?.project?.current_version === 1, `cv=${r1.body?.project?.current_version}`);
  check('project.status === "idle"', r1.body?.project?.status === 'idle', `status=${r1.body?.project?.status}`);

  // 2. 再存一次带 summary → n=2，summary 被保留
  const r2 = await post(`/api/projects/${id}/versions`, { files: okSet, summary: '  把标题改红  ' });
  check('second save → 201 n=2', r2.status === 201 && r2.body?.version?.n === 2, `status ${r2.status} n=${r2.body?.version?.n}`);
  check('summary trimmed & kept', r2.body?.version?.summary === '把标题改红', JSON.stringify(r2.body?.version?.summary));

  // 3. files 必须是对象
  for (const [label, body] of [['missing files', {}], ['array', { files: [1] }], ['string', { files: 'x' }], ['non-string value', { files: { 'app.js': 5 } }]]) {
    const r = await post(`/api/projects/${id}/versions`, body);
    check(`400 on ${label}`, r.status === 400, `status ${r.status}`);
  }

  // 4. 白名单外的 key → 400（而不是静默丢弃）
  const r4 = await post(`/api/projects/${id}/versions`, { files: { ...okSet, 'evil.txt': 'x' } });
  check('400 on foreign key', r4.status === 400 && /evil\.txt/.test(r4.body?.error || ''), `status ${r4.status} ${r4.body?.error}`);

  // 5. 校验错误 → 422 + validation
  const r5 = await post(`/api/projects/${id}/versions`, { files: { ...okSet, 'index.html': '<html><head></head></html>' } });
  check('422 on missing <body>', r5.status === 422 && r5.body?.validation?.errors?.length > 0, `status ${r5.status}`);
  const r5b = await post(`/api/projects/${id}/versions`, { files: { ...okSet, 'app.js': 'function (' } });
  check('422 on JS syntax error', r5b.status === 422, `status ${r5b.status}`);
  const r5c = await post(`/api/projects/${id}/versions`, { files: { 'index.html': HTML } });
  check('201 on minimal set (only index.html)', r5c.status === 201, `status ${r5c.status}`);

  // 6. 404
  const r6 = await post(`/api/projects/nope-nope/versions`, { files: okSet });
  check('404 on unknown project', r6.status === 404, `status ${r6.status}`);

  // 7. 体积：原先 256kb 解析上限会 413。校验器允许 12×400KB，所以 3×130KB（390KB JSON）必须能存。
  const big = (ch) => ch.repeat(130 * 1024);
  const r7 = await post(`/api/projects/${id}/versions`, { files: { 'index.html': HTML.replace('</body>', `<script>${big(' ')}</script></body>`), 'styles.css': '/*' + big('x') + '*/', 'app.js': '//' + big('y') } });
  check('201 on ~390KB body (was 413 under 256kb)', r7.status === 201, `status ${r7.status} ${r7.body?.error || ''}`);
  // 但超单文件 400KB 的仍被校验器拦（422，而不是 413）——两道墙各管各的
  const r7b = await post(`/api/projects/${id}/versions`, { files: { 'app.js': '//' + 'z'.repeat(401 * 1024) } });
  check('422 on file > 400KB (validator, not parser)', r7b.status === 422, `status ${r7b.status} ${r7b.body?.error || ''}`);

  // 8. 文件确实回到了工作区 & 预览能渲染（存版本的意义：下一轮 agent 以它为基线）。
  // 先存回一份小而确定的文件集：此刻"当前版本"是上面那份 390KB 的填充货，拿它断言等于断言错对象。
  const r8 = await post(`/api/projects/${id}/versions`, { files: { 'index.html': HTML, 'styles.css': CSS } });
  check('restore small set before preview check', r8.status === 201, `status ${r8.status}`);
  const fl = await fetch(`${BASE}/api/projects/${id}/files`).then(j);
  check('files endpoint returns latest keys', fl.status === 200 && Object.keys(fl.body.files).sort().join(',') === 'index.html,styles.css', `keys=${fl.status === 200 ? Object.keys(fl.body.files).join(',') : fl.status}`);
  const pv = await fetch(`${BASE}/api/projects/${id}/preview`).then((r) => r.text());
  check('preview renders inlined content', pv.includes('h1{color:red}') && pv.includes('<h1>hi</h1>'), `len=${pv.length}`);

  // 9. 版本列表能数出手改版本；消息流里有 assistant/version（刷新后回放得出）
  const vs = await fetch(`${BASE}/api/projects/${id}/versions`).then(j);
  check('versions list has manual entries', vs.body?.versions?.filter((v) => v.model === 'manual').length >= 3, `manual=${vs.body?.versions?.filter((v) => v.model === 'manual').length}`);
  const pr = await fetch(`${BASE}/api/projects/${id}`).then(j);
  const vm = (pr.body?.messages || []).filter((m) => m.role === 'assistant' && m.kind === 'version');
  check('assistant/version messages recorded', vm.length >= 3, `count=${vm.length}`);
} finally {
  const del = await fetch(`${BASE}/api/projects/${id}`, { method: 'DELETE' }).then((r) => r.status);
  check('temp project deleted', del === 200, `status ${del}`);
}

// 报告（写到文件再打印：PS 管道对中文不可靠）
const out = [...results, '', `probe-save-edit: ${pass} passed, ${fail} failed`].join('\n');
mkdirSync('.tmp-reports', { recursive: true });
writeFileSync('.tmp-reports/probe-save-edit.txt', out, 'utf8');
console.log(out);
process.exit(fail ? 1 : 0);
