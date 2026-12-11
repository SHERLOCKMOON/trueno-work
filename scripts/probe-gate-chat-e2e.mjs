// scripts/probe-gate-chat-e2e.mjs — 「做一个AI聊天工具」端到端验收：门卫放行 → agent 真的生成出应用。
// 和 probe-gate-chat.mjs 的分工：那个只测分类器（不出网到服务）；这个走完整链路——建项目 → /run SSE →
// intent=build → 有工具调用 → 落版本 → 文件在磁盘上 → 项目回 idle → running 锁释放。临时项目最后 DELETE。
// 用法：node scripts/probe-gate-chat-e2e.mjs [BASE] [prompt]   （默认 http://127.0.0.1:8787、「做一个AI聊天工具」）
//
// 为什么需要它：docs/issue-gate-blocks-chat-app.md §5 的第一条验收是「→ build **并且真的生成出应用**」。
// 分类器判对只是上半场——工具白名单、agent 的系统提示词、落版本任何一处再拦一次，用户看到的仍然是"没生成"。
const BASE = process.argv[2] || process.env.ATOMS_URL || 'http://127.0.0.1:8787';
const PROMPT = process.argv[3] || '做一个AI聊天工具';

const j = (r) => r.json();
async function sse(url, body) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, events: text.split('\n\n').filter(Boolean).map((l) => JSON.parse(l.replace(/^data: /, ''))) };
}

let pass = 0, fail = 0;
const check = (ok, label, info) => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok || info === undefined ? '' : '  ← ' + JSON.stringify(info)}`); };

const before = (await j(await fetch(`${BASE}/api/projects`))).projects.length;
const created = await j(await fetch(`${BASE}/api/projects`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '__probe_chat_app', prompt: '占位，不运行' }) }));
const id = created.project.id;
check(/^\w{8}-/.test(id || ''), 'temp project created', created);

const t0 = Date.now();
try {
  // 首页的真实流程：建项目后第一轮 /run 带的就是用户那句话
  const r = await sse(`${BASE}/api/projects/${id}/run`, { prompt: PROMPT });
  const types = r.events.map((e) => e.type);
  const intent = r.events.find((e) => e.type === 'intent');
  check(r.status === 200 && r.events[0]?.type === 'start', 'run: SSE opens with start', { status: r.status, types });
  check(intent?.intent === 'build', `run: intent=build（门卫放行）`, intent);
  check(!r.events.some((e) => e.type === 'guarded'), 'run: no guarded reply (was the visible symptom of the defect)', r.events.find((e) => e.type === 'guarded'));
  check(r.events.some((e) => e.type === 'tool_start'), 'run: agent actually called tools', types);
  check(r.events.some((e) => e.type === 'version'), 'run: a version was produced', types);
  check(r.events.at(-1)?.type === 'done', 'run: stream closed with done', types.at(-1));

  const detail = await j(await fetch(`${BASE}/api/projects/${id}`));
  const p = detail.project;
  check(p.current_version >= 1 && p.status === 'idle', 'project has ≥1 version and is idle', { v: p.current_version, status: p.status });

  const files = await j(await fetch(`${BASE}/api/projects/${id}/files`));
  const names = Object.keys(files.files || files || {});
  const html = (files.files || files)['index.html'] || '';
  check(names.includes('index.html') && html.length > 400, 'index.html exists on disk with real content', { names, bytes: html.length });
  // 它得真的像个聊天应用：有输入框、有发送、有消息列表
  check(/<textarea|<input/i.test(html) && /发送|send/i.test(html) && /消息|message|气泡|bubble|chat/i.test(html), 'generated app looks like a chat UI (input + send + message list)', { hasInput: /<textarea|<input/i.test(html), hasSend: /发送|send/i.test(html), hasMsg: /消息|message|气泡|bubble|chat/i.test(html) });

  // ---- 诚实性检查（docs/issue-gate-blocks-chat-app.md §4.4 的决定落点，见 README「意图门卫」条目）----
  // 平台不给生成的应用提供模型 API：生成出来的"AI"在前端没有真实对话后端。这里只检查 agent 的回复里有没有如实说明，
  // 不规定措辞——措辞由模型自己组织，钉死字句会让这条断言变成"改个同义词就红"的脆测试。
  const said = (detail.messages || []).filter((m) => m.role === 'assistant').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');
  // 判据不枚举整句措辞（补同义词 = 脆测试），而是看两个必要成分是否同时在场：
  //   (a) 明确否认是真的：不是/没有/无法 + 真实/真的/真正/实际；  (b) 点名所指：模型/AI/后端/API/联网。
  // 实测两种说法都真实出现过：「不是真实的大模型」「内置规则，没有 API」——只认其中一种会把另一个误判成没说明。
  // 两种诚实的说法都真实出现过，都要认：
  //   「…不是真实的大模型」 → 否认词 + 真实类词；   「内置规则，没有 API / 不能联网」 → 否认词直接接所指名词
  const DENY_RE = /(不是|并非|没有|无法|不能|不带|不支持)[^。；\n]{0,12}(真实|真的|真正|实际|大模型|真模型)|(没有|不带|不支持|无法|不能)(调用|使用|连接|访问)?(真实的?)?(大模型|模型|后端|API|联网|接口)/i;
  const namesIt = /(模型|大模型|AI|后端|API|联网|接口)/i.test(said);
  const honest = DENY_RE.test(said) && namesIt;
  const summaryOnly = (detail.messages || []).filter((m) => m.role === 'assistant' && m.kind === 'version').map((m) => String(m.content?.summary || '')).join('\n');
  check(honest && said.length > 0, 'agent reply discloses that the conversation is not backed by a real model/API', honest ? said.slice(0, 200) : { honest, said: said.slice(0, 400) });
  // 单独一条：说明必须出现在 finish_turn 的 summary 里（用户读的那句话），而不是只藏在活动卡的字段里
  check(DENY_RE.test(summaryOnly), '…and the disclosure is in the finish_turn summary itself (what the user reads), not only in an activity line', summaryOnly.slice(0, 220));

  // ---- running 锁释放：再发一轮能立刻拿到 start ----
  const r2 = await sse(`${BASE}/api/projects/${id}/run`, { prompt: '把发送按钮改成蓝色' });
  check(r2.status === 200 && r2.events[0]?.type === 'start', 'running lock released (2nd turn accepted, not 409)', { status: r2.status });
  console.log(`\n(首轮耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s)`);
} finally {
  const del = await fetch(`${BASE}/api/projects/${id}`, { method: 'DELETE' });
  const after = (await j(await fetch(`${BASE}/api/projects`))).projects.length;
  check(del.ok && after === before, 'temp project deleted, project count restored', { before, after, del: del.status });
}
console.log(`\n${pass} pass / ${fail} fail`);
process.exit(fail ? 1 : 0);
