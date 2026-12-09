// 主题四组合的浏览器实测：不看图片（glm 收不了图），直接读计算样式 + 属性。
// 断言的是"皮肤/外观真的换掉了底色和字色"，而不是"按钮能点"。
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASE = process.env.BASE || 'http://localhost:8787';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9336;
const profile = mkdtempSync(join(tmpdir(), 'theme-e2e-'));
const chrome = spawn(CHROME, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--headless=new', '--no-first-run', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws, id = 0;
const send = (method, params = {}) => new Promise((res, rej) => {
  const my = ++id;
  const t = setInterval(() => { if (ws.__map?.has(my)) { clearInterval(t); const r = ws.__map.get(my); ws.__map.delete(my); r.error ? rej(new Error(JSON.stringify(r.error))) : res(r.result); } }, 10);
  ws.send(JSON.stringify({ id: my, method, params }));
});
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + JSON.stringify(r.exceptionDetails.exception?.description || ''));
  return r.result.value;
}
async function open(url) { await send('Page.navigate', { url }); await sleep(700); }
const results = [];
const check = (name, cond, detail = '') => { results.push([name, !!cond]); console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${detail ? '  ' + detail : ''}`); };

try {
  for (let i = 0; i < 40 && !ws; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      const page = list.find((t) => t.type === 'page');
      if (page) {
        const sock = new WebSocket(page.webSocketDebuggerUrl);
        sock.__map = new Map();
        sock.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id) sock.__map.set(m.id, m); };
        // 必须等 open 再发第一帧：没 open 就 send 会 "Sent before connected"。
        await new Promise((res, rej) => { sock.onopen = res; sock.onerror = () => rej(new Error('ws error')); });
        ws = sock;
      }
    } catch { await sleep(250); }
  }
  if (!ws) throw new Error('chrome did not start');
  await send('Page.enable'); await send('Runtime.enable');

  // 期望值 = styles.css 令牌表（方案一明/暗，方案二明/暗）。这里允许重复一份期望值：它是"验收标准"，不是运行时数据源。
  const EXPECT = [
    { skin: 'one', theme: 'light', bg: 'rgb(245, 243, 239)', ink: 'rgb(28, 25, 23)', panel: 'rgb(255, 255, 255)' },
    { skin: 'one', theme: 'dark', bg: 'rgb(20, 19, 17)', ink: 'rgb(243, 240, 234)', panel: 'rgb(28, 26, 23)' },
    { skin: 'two', theme: 'light', bg: 'rgb(243, 245, 248)', ink: 'rgb(15, 27, 45)', panel: 'rgb(255, 255, 255)' },
    { skin: 'two', theme: 'dark', bg: 'rgb(15, 19, 24)', ink: 'rgb(240, 244, 248)', panel: 'rgb(22, 27, 34)' },
  ];

  // 1) 首屏：无存储 → 默认方案一浅色；首屏脚本在 React 之前就把属性写好
  await open(BASE + '/');
  await evaluate('localStorage.clear()');
  await open(BASE + '/');
  const first = await evaluate('({skin: document.documentElement.getAttribute("data-skin"), theme: document.documentElement.getAttribute("data-theme"), title: document.title})');
  check('默认皮肤/外观 = one/light', first.skin === 'one' && first.theme === 'dark' ? false : first.skin === 'one' && first.theme === 'light', JSON.stringify(first));
  check('title 以 TruenoWork 开头', String(first.title).startsWith('TruenoWork'), first.title);
  check('首屏脚本存在于 index.html', /atoms:skin/.test(await (await fetch(BASE + '/')).text()));

  // 2) 四组合：点切换按钮 → html 属性 + 计算样式与令牌表一致
  const segSel = (group, text) => `(() => { const g = [...document.querySelectorAll('.theme-switch .seg')].find(s => s.getAttribute('aria-label') === '${group}'); const b = [...g.querySelectorAll('button')].find(b => b.textContent === '${text}'); b.click(); return true; })()`;
  for (const e of EXPECT) {
    await evaluate(segSel('皮肤', e.skin === 'one' ? '方案一' : '方案二'));
    await evaluate(segSel('外观', e.theme === 'light' ? '浅色' : '深色'));
    await sleep(80);
    const got = await evaluate(`(() => { const cs = getComputedStyle(document.body); const seg = document.querySelector('.theme-switch .seg'); const on = seg.querySelector('button.on'); return { skin: document.documentElement.getAttribute('data-skin'), theme: document.documentElement.getAttribute('data-theme'), bg: cs.backgroundColor, ink: cs.color, panel: getComputedStyle(seg).backgroundColor, ariaOn: [...document.querySelectorAll('.theme-switch .seg button[role=radio]')].filter(b => b.getAttribute('aria-checked') === 'true').map(b => b.textContent), ls: [localStorage.getItem('atoms:skin'), localStorage.getItem('atoms:theme')] }; })()`);
    const ok = got.skin === e.skin && got.theme === e.theme && got.bg === e.bg && got.ink === e.ink && got.panel === e.panel && got.ls[0] === e.skin && got.ls[1] === e.theme;
    check(`组合 ${e.skin}/${e.theme} 属性+计算样式+localStorage`, ok, ok ? got.bg : JSON.stringify({ ...got, want: e }));
  }
  // 3) 选中态按钮上的字色必须与底色成对（--ink 底 + --fg-inverse 字）
  const onColors = await evaluate(`(() => { const b = document.querySelector('.theme-switch .seg button.on'); const cs = getComputedStyle(b); return { bg: cs.backgroundColor, color: cs.color }; })()`);
  check('选中态 = --ink 底 + --fg-inverse 字', onColors.bg === 'rgb(240, 244, 248)' && onColors.color === 'rgb(15, 19, 24)', JSON.stringify(onColors));

  // 4) 刷新后保持（localStorage → 首屏脚本）
  await open(BASE + '/');
  const after = await evaluate('({skin: document.documentElement.getAttribute("data-skin"), theme: document.documentElement.getAttribute("data-theme"), bg: getComputedStyle(document.body).backgroundColor})');
  check('刷新后保持 two/dark', after.skin === 'two' && after.theme === 'dark' && after.bg === EXPECT[3].bg, JSON.stringify(after));

  // 5) 非白名单脏值回默认（不抛）
  await evaluate('localStorage.setItem("atoms:skin","purple"); localStorage.setItem("atoms:theme","neon"); true');
  await open(BASE + '/');
  const dirty = await evaluate('({skin: document.documentElement.getAttribute("data-skin"), theme: document.documentElement.getAttribute("data-theme")})');
  check('脏值回默认 one/light', dirty.skin === 'one' && dirty.theme === 'light', JSON.stringify(dirty));

  // 6) 工作台顶栏也有紧凑切换（需要一个已有项目）
  const projects = await (await fetch(BASE + '/api/projects')).json();
  const list = projects.projects || projects;
  const p = list[0];
  if (p) {
    await evaluate('localStorage.setItem("atoms:skin","one"); localStorage.setItem("atoms:theme","dark"); true');
    await open(BASE + '/#/p/' + p.id);
    await sleep(900);
    const wb = await evaluate(`(() => { const t = document.querySelector('.topbar .theme-switch.compact'); if (!t) return { found: false }; const segs = [...t.querySelectorAll('.seg')]; const b = segs[1].querySelectorAll('button')[0]; b.click(); return { found: true, groups: segs.length, labels: segs.every(s => !s.querySelector('.seg-label')), themeAfter: document.documentElement.getAttribute('data-theme'), bodyBg: getComputedStyle(document.body).backgroundColor, scrollW: document.documentElement.scrollWidth, innerW: innerWidth }; })()`);
    check('工作台顶栏紧凑切换存在且无文字标签', wb.found && wb.groups === 2 && wb.labels === true, JSON.stringify(wb));
    check('工作台切换后外观变为 light', wb.themeAfter === 'light' && wb.bodyBg === EXPECT[0].bg, JSON.stringify(wb));
    check('顶栏无横向溢出', wb.scrollW <= wb.innerW, `${wb.scrollW} vs ${wb.innerW}`);
  } else console.log('skip 工作台检查（无项目）');

  await evaluate('localStorage.clear()');
} catch (e) {
  console.log('ERROR ' + e.message);
  results.push(['exception', false]);
} finally {
  try { ws?.close(); } catch {}
  chrome.kill();
  await sleep(300);
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
  const failed = results.filter((r) => !r[1]).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
}
