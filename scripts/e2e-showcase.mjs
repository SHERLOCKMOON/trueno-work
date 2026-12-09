// 端到端：成品模板 → 秒开 v1 → 对话迭代一轮（验设计规范 + 历史回放）→ DELETE 清磁盘
// 跑法：node scripts/e2e-showcase.mjs   （需要 :8787 上有带 DEEPSEEK_API_KEY 的服务；会建一个项目再删掉）
// BASE / 工作目录跟着 server 的环境变量走，部署机上也能跑同一份。
import { existsSync } from 'node:fs';
import path from 'node:path';
const BASE = process.env.BASE_URL || 'http://127.0.0.1:8787';
const WORK_DIR = process.env.ATOMS_WORK_DIR || path.resolve(import.meta.dirname, '..', 'data', 'work');
const j = async (u, o) => { const r = await fetch(BASE + u, o); const t = await r.text(); return { status: r.status, body: t ? JSON.parse(t) : null }; };
const fails = [];
const ok = (c, m) => { console.log(`  ${c ? '✓' : '✗'} ${m}`); if (!c) fails.push(m); };
let pid = null;

const list = (await j('/api/showcase')).body.showcase;
const pomodoro = list.find((s) => s.id === 'pomodoro');
console.log('1. 从成品开项目');
const t0 = Date.now();
const created = await j('/api/showcase/pomodoro', { method: 'POST' });
ok(created.status === 201, `POST /showcase/pomodoro → 201`);
pid = created.body.project.id;
const ms = Date.now() - t0;
ok(ms < 1500, `秒开（${ms}ms）`);
ok(created.body.project.name === '番茄钟', `name=「${created.body.project.name}」`);
ok(created.body.project.current_version === 1, `current_version=1`);
ok(created.body.project.status === 'idle', 'status=idle（没在跑）');

console.log('2. v1 是成品');
const v1 = (await j(`/api/projects/${pid}/versions/1`)).body.version;
ok(v1.model === 'showcase', `model=${v1.model}`);
ok(Object.keys(v1.files).sort().join() === 'app.js,index.html,styles.css', `files=${Object.keys(v1.files).join('/')}`);
ok(v1.validation.ok === true, 'validation ok');
ok(v1.summary.includes('番茄钟'), `summary=「${v1.summary}」`);
const work = existsSync(path.join(WORK_DIR, pid));
ok(work, `data/work/${pid.slice(0, 8)} 已 seed`);

console.log('3. 消息流只有一条 version，没伪造事件');
const msgs = (await j(`/api/projects/${pid}`)).body.messages;
ok(msgs.length === 1, `messages=${msgs.length}`);
ok(msgs[0].role === 'assistant' && msgs[0].kind === 'version', `role/kind=${msgs[0].role}/${msgs[0].kind}`);

console.log('4. 缩略图 / 预览 同一渲染管线');
const thumb = await fetch(`${BASE}/api/showcase/pomodoro/thumb`).then((r) => r.text());
ok(!/<link[^>]+href="styles\.css"/.test(thumb) && /font-family/.test(thumb), 'thumb: CSS 内联、无外链');
const prev = await fetch(`${BASE}/api/projects/${pid}/preview`).then((r) => r.text());
ok(/font-family/.test(prev), 'preview: CSS 内联');

console.log('5. 在成品上对话迭代一轮（SSE，历史回放喂 v1 给模型）');
const evs = [];
const ctl = new AbortController();
const t1 = Date.now();
const run = await fetch(`${BASE}/api/projects/${pid}/run`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: '把进度环的颜色改成橙色的' }), signal: ctl.signal });
ok(run.headers.get('content-type')?.includes('text/event-stream'), 'run → SSE');
const reader = run.body.getReader();
const dec = new TextDecoder();
let buf = '';
while (true) {
  const { value, done } = await reader.read();
  if (done) break;
  buf += dec.decode(value, { stream: true });
  let i;
  while ((i = buf.indexOf('\n\n')) >= 0) {
    const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
    const line = chunk.split('\n').find((l) => l.startsWith('data:'));
    if (line) { try { evs.push(JSON.parse(line.slice(5))); } catch {} }
  }
}
const types = [...new Set(evs.map((e) => e.type))];
const secs = ((Date.now() - t1) / 1000).toFixed(1);
console.log(`  events=${evs.length} types=${types.join(',')} ${secs}s`);
ok(evs.some((e) => e.type === 'done'), 'done 事件');
ok(!evs.some((e) => e.type === 'error'), '无 error 事件');
const done = evs.find((e) => e.type === 'done');
// done 不带 version/files（它们在 version 事件和 DB 里），状态以 DB 为准
ok(evs.some((e) => e.type === 'version' && e.version === 2), 'version 事件 n=2');
ok(evs.some((e) => e.type === 'tool_end'), '有工具调用（不是空转）');

console.log('6. 迭代后状态');
const after = (await j(`/api/projects/${pid}`)).body;
ok(after.project.current_version === 2, `current_version=${after.project.current_version}`);
// messages 含 run 期间的 plan/tool_end/validate 事件（回放用；tool_start 不存，见 routes.mjs 的写库过滤），只断言首尾和用户消息存在
ok(after.messages[0].kind === 'version', '第一条是 v1 version 消息');
const lastUser = after.messages.map((m) => m.role).lastIndexOf('user');
ok(lastUser > 0 && after.messages.slice(lastUser + 1).some((m) => m.kind === 'version'), 'U 后面跟着 v2 version');
console.log(`  messages=${after.messages.length}`);
const v2 = (await j(`/api/projects/${pid}/versions/2`)).body.version;
const css2 = v2.files['styles.css'] + v2.files['index.html'];
ok(Object.keys(v2.files).sort().join() === 'app.js,index.html,styles.css', `v2 三件套齐全（${Object.keys(v2.files).length} 文件）`);
ok(/#[0-9a-f]{6}|rgb|hsl/.test(css2), 'v2 有颜色');
ok(v2.summary.length > 4, `v2 summary=「${v2.summary.slice(0, 40)}」`);
// 设计规范管首轮生成；迭代轮的规则是"只改要求的"——番茄钟成品是暖棕深色主题，
// 只改进度环颜色时底色本就不该动，所以这里不断言 #f6f7fb，只断言字体栈和禁 alert 没被破坏
ok(/system-ui|-apple-system|"Segoe UI"/.test(css2), 'v2 守字体栈');
ok(!/\balert\(|\bconfirm\(/.test(v2.files['app.js'] + v2.files['index.html']), 'v2 无 alert/confirm');
// 不硬编码色值（模型每次选的橙不一样）：从 summary 提取它声称的色值，到代码里核实——
// 防"只改了 summary 没改代码"
const claimed = v2.summary.match(/#([0-9a-f]{6}|[0-9a-f]{3})\b/i);
if (claimed) ok(css2.toLowerCase().includes(claimed[0].toLowerCase()), `v2 代码含 summary 声称的 ${claimed[0]}`);
else console.log(`  （summary 没写色值，跳过核实：「${v2.summary.slice(0, 50)}」)`);

console.log('7. DELETE 清磁盘');
const del = await j(`/api/projects/${pid}`, { method: 'DELETE' });
ok(del.status === 200, `DELETE → ${del.status}`);
await new Promise((r) => setTimeout(r, 300));
ok(!existsSync(path.join(WORK_DIR, pid)), `data/work/${pid.slice(0, 8)} 已删`);
ok((await j(`/api/projects/${pid}`)).status === 404, 'DB 行已删（404）');

console.log(`\n=== ${fails.length === 0 ? 'ALL PASS' : fails.length + ' FAILED'} ===`);
for (const f of fails) console.log('  ✗ ' + f);
process.exit(fails.length ? 1 : 0);
