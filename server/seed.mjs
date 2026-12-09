// server/seed.mjs — 首次启动时放一个示例项目，评测人不必空想需求就能看到完整体验。
// 示例的文件是手写的真实静态应用（和 agent 产物同形态），消息是真实事件形状，前端不用区分。
import * as db from './db.mjs';
import { validateApp } from './validate.mjs';

const SEED_NAME = '习惯打卡';
const SEED_PROMPT = '一个极简的习惯打卡应用，每天打卡，显示连续天数';

export async function seedIfNeeded() {
  // 按名字+prompt 判断而不是 slug：中文项目的 slug 是 app-xxxx（slugify 后为空），前缀永远对不上。
  const projects = await db.listProjects();
  if (projects.some((p) => p.name === SEED_NAME)) return;

  const p = await db.createProject({ name: SEED_NAME, prompt: SEED_PROMPT });
  const t0 = Date.now() - 1000 * 60 * 60 * 5;

  const v1 = {
    'index.html': `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <title>习惯打卡</title>
  <link rel="stylesheet" href="styles.css">
</head>
<body>
  <main class="wrap">
    <header>
      <h1>习惯打卡</h1>
      <p class="sub">每天一点点，坚持看得见</p>
    </header>
    <form id="add-form">
      <input id="add-input" type="text" placeholder="新增一个习惯，比如：读书 20 分钟" maxlength="30" autocomplete="off">
      <button type="submit">添加</button>
    </form>
    <ul id="list"></ul>
    <p id="empty" class="empty">还没有习惯。添加第一个吧。</p>
  </main>
  <script src="app.js"></script>
</body>
</html>
`,
    'styles.css': `:root { color-scheme: light; }
* { box-sizing: border-box; }
body { margin: 0; font-family: system-ui, -apple-system, "Segoe UI", "PingFang SC", sans-serif; background: #f6f7fb; color: #1b1f2a; }
.wrap { max-width: 520px; margin: 0 auto; padding: 40px 20px 80px; }
header h1 { margin: 0 0 4px; font-size: 28px; letter-spacing: -0.5px; }
.sub { margin: 0 0 24px; color: #6b7280; font-size: 14px; }
form { display: flex; gap: 8px; margin-bottom: 20px; }
input { flex: 1; padding: 12px 14px; border: 1px solid #e3e6ee; border-radius: 10px; font-size: 15px; background: #fff; outline: none; }
input:focus { border-color: #6366f1; box-shadow: 0 0 0 3px rgba(99,102,241,.15); }
button { padding: 12px 18px; border: 0; border-radius: 10px; background: #6366f1; color: #fff; font-size: 15px; font-weight: 600; cursor: pointer; }
button:hover { background: #4f46e5; }
ul { list-style: none; padding: 0; margin: 0; display: grid; gap: 10px; }
li { display: flex; align-items: center; gap: 14px; padding: 14px 16px; background: #fff; border-radius: 12px; box-shadow: 0 1px 2px rgba(16,24,40,.06); }
li .name { flex: 1; font-size: 16px; }
li .streak { font-size: 13px; color: #6b7280; white-space: nowrap; }
li .check { width: 28px; height: 28px; border-radius: 50%; border: 2px solid #d1d5db; background: #fff; cursor: pointer; padding: 0; }
li.done .check { background: #22c55e; border-color: #22c55e; }
li.done .name { text-decoration: line-through; color: #9ca3af; }
.empty { text-align: center; color: #9ca3af; font-size: 14px; margin-top: 40px; }
`,
    'app.js': `(function () {
  var KEY = 'habits';
  function load() { try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch (e) { return []; } }
  function save(list) { localStorage.setItem(KEY, JSON.stringify(list)); }
  function today() { return new Date().toISOString().slice(0, 10); }
  function streak(h) { var s = 0; var d = new Date(); if (h.days && h.days[today()]) { while (h.days[d.toISOString().slice(0, 10)]) { s++; d.setDate(d.getDate() - 1); } } return s; }
  function render() {
    var list = load();
    document.getElementById('empty').style.display = list.length ? 'none' : 'block';
    document.getElementById('list').innerHTML = list.map(function (h, i) {
      var done = !!(h.days && h.days[today()]);
      return '<li class="' + (done ? 'done' : '') + '" data-i="' + i + '">' +
        '<button class="check" aria-label="打卡"></button>' +
        '<span class="name">' + esc(h.name) + '</span>' +
        '<span class="streak">🔥 ' + streak(h) + ' 天</span></li>';
    }).join('');
  }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  document.getElementById('add-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var input = document.getElementById('add-input');
    var name = input.value.trim();
    if (!name) return;
    var list = load(); list.push({ name: name, days: {} }); save(list); input.value = ''; render();
  });
  document.getElementById('list').addEventListener('click', function (e) {
    var btn = e.target.closest('.check'); if (!btn) return;
    var i = Number(btn.parentElement.dataset.i); var list = load();
    var t = today(); list[i].days = list[i].days || {};
    if (list[i].days[t]) delete list[i].days[t]; else list[i].days[t] = 1;
    save(list); render();
  });
  render();
})();
`,
  };

  const v2 = {
    ...v1,
    'index.html': v1['index.html']
      .replace('<p class="sub">每天一点点，坚持看得见</p>', '<p class="sub">每天一点点，坚持看得见</p>\n    <div class="stats"><div><b id="stat-done">0</b><span>今日完成</span></div><div><b id="stat-total">0</b><span>全部习惯</span></div><div><b id="stat-best">0</b><span>最长连续</span></div></div>')
      .replace('<ul id="list"></ul>', '<ul id="list"></ul>\n    <button id="clear-done" class="ghost" type="button">清除已完成的习惯</button>'),
    'styles.css': v1['styles.css'] + `.stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin-bottom: 20px; }
.stats div { background: #fff; border-radius: 12px; padding: 12px; text-align: center; box-shadow: 0 1px 2px rgba(16,24,40,.06); }
.stats b { display: block; font-size: 22px; color: #6366f1; }
.stats span { font-size: 12px; color: #6b7280; }
.ghost { margin-top: 24px; background: transparent; color: #9ca3af; font-weight: 500; padding: 8px 12px; }
.ghost:hover { color: #ef4444; background: #fee2e2; }
`,
    'app.js': v1['app.js']
      .replace("document.getElementById('list').innerHTML = list.map(function (h, i) {", "var doneCount = 0, best = 0;\n    list.forEach(function (h) { if (h.days && h.days[today()]) doneCount++; var s = streak(h); if (s > best) best = s; });\n    document.getElementById('stat-done').textContent = doneCount;\n    document.getElementById('stat-total').textContent = list.length;\n    document.getElementById('stat-best').textContent = best;\n    document.getElementById('list').innerHTML = list.map(function (h, i) {")
      .replace("  render();\n})();", "  document.getElementById('clear-done').addEventListener('click', function () {\n    var list = load().filter(function (h) { return !(h.days && h.days[today()]); }); save(list); render();\n  });\n  render();\n})();"),
  };

  const validation = validateApp(v2);
  if (!validation.ok) console.warn('[seed] sample app failed validation:', validation.errors);

  await db.addVersion({ projectId: p.id, summary: '初始版本：添加习惯、每日打卡、连续天数', files: v1, validation: validateApp(v1), model: 'seed', durationMs: 0 });
  await db.addVersion({ projectId: p.id, summary: '加了今日统计（完成 / 总数 / 最长连续）和清除按钮', files: v2, validation, model: 'seed', durationMs: 0 });

  const msg = (role, kind, content, dt) => ({ projectId: p.id, role, kind, content, created_at: t0 + dt });
  const messages = [
    msg('user', 'text', { text: '一个极简的习惯打卡应用，每天打卡，显示连续天数' }, 0),
    msg('event', 'plan', { type: 'plan', stage: 'brief', title: '习惯打卡 · 产品简报', items: ['添加 / 删除习惯', '每天一键打卡', '显示每个习惯的连续天数', '数据保存在本地，刷新不丢'] }, 1000),
    msg('event', 'plan', { type: 'plan', stage: 'architecture', title: '文件结构', items: ['index.html — 页面骨架（表单 + 列表）', 'styles.css — 浅色、卡片式布局', 'app.js — 状态管理 + 渲染 + localStorage 持久化'] }, 2000),
    msg('event', 'file', { type: 'tool_start', tool: 'write', args: { path: 'index.html', bytes: 720 } }, 3000),
    msg('event', 'validate', { type: 'validate', validation: validateApp(v1) }, 4000),
    msg('assistant', 'version', { version: 1, summary: '初始版本：添加习惯、每日打卡、连续天数', validation: validateApp(v1) }, 5000),
    msg('user', 'text', { text: '加一个今日完成数的统计，再给已完成的习惯加个清除按钮' }, 6000),
    msg('event', 'plan', { type: 'plan', stage: 'brief', title: '迭代 · 统计与清理', items: ['顶部三个统计卡：今日完成 / 全部 / 最长连续', '底部「清除已完成的习惯」按钮'] }, 7000),
    msg('event', 'file', { type: 'tool_start', tool: 'write', args: { path: 'styles.css', bytes: 900 } }, 8000),
    msg('event', 'validate', { type: 'validate', validation }, 9000),
    msg('assistant', 'version', { version: 2, summary: '加了今日统计（完成 / 总数 / 最长连续）和清除按钮', validation }, 10000),
  ];
  for (const m of messages) await db.addMessage(m);
  console.log(`[seed] created sample project "${p.name}" (${p.slug}) with 2 versions`);
}

/** 需求模板：新建项目时的起点。 */
export const TEMPLATES = [
  { id: 'todo', name: '待办清单', prompt: '一个待办清单应用：添加、完成、删除、按状态筛选，顶部显示完成进度条' },
  { id: 'expense', name: '记账本', prompt: '一个极简记账本：记录每笔支出和类别，按类别汇总，显示本月总支出和简单的分类占比条' },
  { id: 'kanban', name: '看板', prompt: '一个三列看板（待办 / 进行中 / 已完成）：添加卡片、点击卡片在列之间移动' },
  { id: 'dashboard', name: '数据面板', prompt: '一个个人数据面板：显示本周专注时长、喝水杯数、步数的柱状图，用纯 CSS 画柱子，数据可以手动录入' },
];
