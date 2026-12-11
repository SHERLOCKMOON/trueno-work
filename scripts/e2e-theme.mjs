// 主题菜单的浏览器实测：不看图片（glm 收不了图），直接读计算样式 + 属性 + 焦点。
// 断言的是"选了菜单里的一项，皮肤/外观真的换掉了底色和字色"，而不是"按钮能点"。
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASE = process.env.BASE || 'http://localhost:8787';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9336;
const profile = mkdtempSync(join(tmpdir(), 'theme-e2e-'));
const chrome = spawn(CHROME, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--headless=new', '--no-first-run', '--window-size=1400,900', 'about:blank'], { stdio: 'ignore' });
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
// 合成按键要带 text：不带的话 Chrome 只派发 keydown/keyup，<button> 的默认行为（Enter/空格 = click）不会触发，
// 测出来的就是"键盘打不开菜单"的假阴性。
const key = async (k, code, vk, text) => {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, ...(text ? { text, unmodifiedText: text } : {}) });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk });
  await sleep(80);
};
const results = [];
const check = (name, cond, detail = '') => { results.push([name, !!cond]); console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${detail ? '  ' + detail : ''}`); };

// 页面里的公共片段：打开菜单、点第 i 项、读当前状态。
const openMenu = () => evaluate(`document.querySelector('.home-hero .theme-btn').click(); true`);
const stateOf = (scope) => `(() => { const b = document.querySelector('${scope} .theme-btn'); return { skin: document.documentElement.getAttribute('data-skin'), theme: document.documentElement.getAttribute('data-theme'), menu: !!document.querySelector('.theme-menu'), expanded: b.getAttribute('aria-expanded'), focusBack: document.activeElement === b, ls: [localStorage.getItem('atoms:skin'), localStorage.getItem('atoms:theme')] }; })()`;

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
    { skin: 'one', theme: 'light', bg: 'rgb(245, 243, 239)', ink: 'rgb(28, 25, 23)', name: '方案一 · 浅色' },
    { skin: 'one', theme: 'dark', bg: 'rgb(20, 19, 17)', ink: 'rgb(243, 240, 234)', name: '方案一 · 深色' },
    { skin: 'two', theme: 'light', bg: 'rgb(243, 245, 248)', ink: 'rgb(15, 27, 45)', name: '方案二 · 浅色' },
    { skin: 'two', theme: 'dark', bg: 'rgb(15, 19, 24)', ink: 'rgb(240, 244, 248)', name: '方案二 · 深色' },
  ];

  // 1) 默认 one/light，首页只有一个「主题」按钮，旧的两组分段控件已不在
  await open(BASE + '/');
  await sleep(600);
  const init = await evaluate(`(() => ({ skin: document.documentElement.getAttribute('data-skin'), theme: document.documentElement.getAttribute('data-theme'), btns: [...document.querySelectorAll('.theme-switch .theme-btn')].map(b => b.textContent), expanded: document.querySelector('.theme-btn').getAttribute('aria-expanded'), menu: !!document.querySelector('.theme-menu'), oldSegs: document.querySelectorAll('.theme-switch .seg').length, hasPopup: document.querySelector('.theme-btn').getAttribute('aria-haspopup') }))()`);
  check('默认 one/light + 一个「主题」按钮 + 菜单默认收起', init.skin === 'one' && init.theme === 'light' && init.btns.length === 1 && init.btns[0] === '主题▾' && init.expanded === 'false' && init.menu === false && init.hasPopup === 'menu', JSON.stringify(init));
  check('旧的皮肤/外观分段控件已移除', init.oldSegs === 0 && !(await evaluate(`!!document.querySelector('[aria-label="皮肤"], [aria-label="外观"]')`)));

  // 2) 打开：menu + 4 个 menuitemradio，顺序即表格顺序，当前项 checked；焦点落到当前项
  await openMenu();
  await sleep(120);
  const menu = await evaluate(`(() => { const m = document.querySelector('.theme-menu'); const b = document.querySelector('.home-hero .theme-btn'); if (!m) return { found: false };
    const items = [...m.querySelectorAll('[role=menuitemradio]')]; const cs = getComputedStyle(m);
    return { found: true, role: m.getAttribute('role'), label: m.getAttribute('aria-label'), controlled: b.getAttribute('aria-controls') === m.id, expanded: b.getAttribute('aria-expanded'),
      names: items.map(i => i.querySelector('.theme-option-name').textContent), checked: items.map(i => i.getAttribute('aria-checked')), focused: document.activeElement === items[0],
      border: cs.borderTopWidth, shadow: cs.boxShadow !== 'none', z: cs.zIndex, overflow: document.documentElement.scrollWidth > innerWidth }; })()`);
  check('菜单 = role=menu + 4 个 menuitemradio，按钮 aria-expanded/aria-controls 指向它', menu.found && menu.role === 'menu' && menu.label === '主题' && menu.controlled && menu.expanded === 'true' && menu.names.join() === EXPECT.map((e) => e.name).join(), JSON.stringify(menu));
  check('打开时当前项 checked 且焦点在当前项上', menu.found && menu.checked.join() === 'true,false,false,false' && menu.focused, JSON.stringify(menu));
  check('菜单是浮层（有边、有投影、z-index 高于内容）', menu.found && menu.border !== '0px' && menu.shadow && Number(menu.z) >= 10 && !menu.overflow, JSON.stringify(menu));

  // 3) 四个色样互不相同（预览才有意义），且各等于对应组合令牌块里的 --bg/--ink/--accent
  const sw = await evaluate(`(() => {
    const probe = document.createElement('span'); document.body.appendChild(probe); const want = {};
    for (const [s, t] of [['one','light'],['one','dark'],['two','light'],['two','dark']]) { probe.dataset.skin = s; if (t === 'dark') probe.dataset.theme = 'dark'; else probe.removeAttribute('data-theme'); const cs = getComputedStyle(probe); want[s + '/' + t] = ['--bg','--ink','--accent'].map(k => cs.getPropertyValue(k).trim()).join('|'); }
    probe.remove();
    return [...document.querySelectorAll('.theme-menu .theme-option')].map(i => { const s = i.querySelector('.theme-swatch'); const cs = getComputedStyle(s); const k = s.dataset.skin + '/' + (s.dataset.theme || 'light');
      return { k, got: [cs.getPropertyValue('--bg').trim(), cs.getPropertyValue('--ink').trim(), cs.getPropertyValue('--accent').trim()].join('|'), want: want[k], img: cs.backgroundImage }; });
  })()`);
  check('四个色样取值各等于对应组合的令牌（--bg/--ink/--accent）', sw.length === 4 && sw.every((s) => s.got === s.want && s.got !== '||'), JSON.stringify(sw));
  check('四个色样互不相同', new Set(sw.map((s) => s.img)).size === 4);

  // 4) 四组合：逐项点选 → html 属性 + localStorage + 计算样式与令牌表一致，选完菜单收起、焦点回按钮
  for (const [i, e] of EXPECT.entries()) {
    if (i !== 0) { await openMenu(); await sleep(80); }
    await evaluate(`document.querySelectorAll('.theme-menu [role=menuitemradio]')[${i}].click(); true`);
    await sleep(120);
    const got = await evaluate(`(() => { const cs = getComputedStyle(document.body); return { bg: cs.backgroundColor, ink: cs.color, ...${stateOf('.home-hero')} }; })()`);
    const ok = got.skin === e.skin && got.theme === e.theme && got.bg === e.bg && got.ink === e.ink && got.ls[0] === e.skin && got.ls[1] === e.theme && got.menu === false && got.expanded === 'false' && got.focusBack;
    check(`选「${e.name}」→ 属性 + 计算样式 + localStorage 一致，菜单收起、焦点回按钮`, ok, ok ? got.bg : JSON.stringify({ ...got, want: e }));
  }

  // 5) 刷新后保持（localStorage → 首屏脚本）。此刻停在 two/dark。
  await open(BASE + '/');
  const after = await evaluate('({skin: document.documentElement.getAttribute("data-skin"), theme: document.documentElement.getAttribute("data-theme"), bg: getComputedStyle(document.body).backgroundColor, label: document.querySelector(".home-hero .theme-btn").getAttribute("aria-label"), menu: !!document.querySelector(".theme-menu")})');
  check('刷新后保持 two/dark，按钮读出当前主题，菜单不自动展开', after.skin === 'two' && after.theme === 'dark' && after.bg === EXPECT[3].bg && after.label === '主题：方案二 · 深色' && after.menu === false, JSON.stringify(after));

  // 6) 非白名单脏值回默认（不抛）
  await evaluate('localStorage.setItem("atoms:skin","purple"); localStorage.setItem("atoms:theme","neon"); true');
  await open(BASE + '/');
  const dirty = await evaluate('({skin: document.documentElement.getAttribute("data-skin"), theme: document.documentElement.getAttribute("data-theme")})');
  check('脏值回默认 one/light', dirty.skin === 'one' && dirty.theme === 'light', JSON.stringify(dirty));

  // 7) 关闭方式：Esc（焦点回按钮）、点外面、Tab 离开
  await openMenu(); await sleep(80);
  await key('Escape', 'Escape', 27);
  let st = await evaluate(stateOf('.home-hero'));
  check('Esc 关闭菜单并把焦点还给按钮', !st.menu && st.focusBack && st.skin === 'one', JSON.stringify(st));

  await openMenu(); await sleep(80);
  await evaluate(`document.querySelector('.tagline').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); true`); await sleep(80);
  st = await evaluate(stateOf('.home-hero'));
  check('点菜单外面关闭', !st.menu, JSON.stringify(st));

  await openMenu(); await sleep(80);
  await evaluate(`document.activeElement.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: document.body })); true`); await sleep(80);
  st = await evaluate(stateOf('.home-hero'));
  check('焦点离开控件（Tab 走了）菜单收起', !st.menu, JSON.stringify(st));

  // 8) 纯键盘：聚焦按钮 → Enter 开（焦点在当前项）→ ↓ → Enter 选下一项
  await evaluate(`document.activeElement.blur(); document.querySelector('.home-hero .theme-btn').focus(); true`);
  await key('Enter', 'Enter', 13, '\r');
  const kb0 = await evaluate(`({ open: !!document.querySelector('.theme-menu'), focused: document.activeElement.querySelector('.theme-option-name')?.textContent, isCurrent: document.activeElement.classList.contains('on') })`);
  await key('ArrowDown', 'ArrowDown', 40);
  const kb1 = await evaluate(`({ focused: document.activeElement.querySelector('.theme-option-name')?.textContent, isCurrent: document.activeElement.classList.contains('on') })`);
  await key('Enter', 'Enter', 13, '\r');
  st = await evaluate(stateOf('.home-hero'));
  check('键盘：Enter 开菜单，焦点落在当前项', kb0.open && kb0.focused === EXPECT[0].name && kb0.isCurrent, JSON.stringify(kb0));
  check('键盘：↓ 移到下一项，Enter 选中（方案一 · 深色）', kb1.focused === EXPECT[1].name && st.skin === 'one' && st.theme === 'dark' && !st.menu && st.focusBack, JSON.stringify({ kb1, st }));

  // 9) 工作台顶栏：紧凑版同一个组件，菜单右对齐不伸出视口，切换后无横向溢出（需要一个已有项目）
  const projects = await (await fetch(BASE + '/api/projects')).json();
  const list = projects.projects || projects;
  const p = list[0];
  if (p) {
    // 先到工作台页再写 storage 再 reload：/#/p/x 是同文档 hash 导航，不重载页面，首屏脚本不会再跑一遍。
    await open(BASE + '/#/p/' + p.id);
    await evaluate('localStorage.setItem("atoms:skin","two"); localStorage.setItem("atoms:theme","dark"); true');
    await send('Page.reload');
    await sleep(1100);
    const wb = await evaluate(`(() => { const b = document.querySelector('.topbar .theme-switch.compact .theme-btn'); if (!b) return { found: false }; const r = b.getBoundingClientRect(); const pub = document.querySelector('.topbar .btn-primary').getBoundingClientRect();
      return { found: true, text: b.textContent, title: b.getAttribute('title'), h: Math.round(r.height), top: Math.round(r.top), pubH: Math.round(pub.height), pubTop: Math.round(pub.top), overflow: document.documentElement.scrollWidth > innerWidth, oldSegs: document.querySelectorAll('.topbar .theme-switch .seg').length }; })()`);
    check('顶栏有紧凑版「主题」按钮（悬停提示 = 当前主题），旧分段控件已不在', wb.found && wb.text === '主题▾' && wb.title === '方案二 · 深色' && wb.oldSegs === 0, JSON.stringify(wb));
    check('顶栏按钮与「发布」同高同基线，无横向溢出', wb.found && wb.h > 0 && wb.h === wb.pubH && wb.top === wb.pubTop && !wb.overflow, JSON.stringify(wb));
    await evaluate(`document.querySelector('.topbar .theme-switch.compact .theme-btn').click(); true`); await sleep(120);
    const tm = await evaluate(`(() => { const m = document.querySelector('.theme-menu'); const mb = m.getBoundingClientRect(); const bb = document.querySelector('.topbar .theme-btn').getBoundingClientRect(); const items = [...m.querySelectorAll('[role=menuitemradio]')]; items[0].click();
      return { items: items.length, rightAligned: Math.abs(mb.right - bb.right) <= 1, withinViewport: mb.left >= 0 && mb.right <= innerWidth && mb.top >= 0 && mb.bottom <= innerHeight }; })()`);
    await sleep(120);
    const tp = await evaluate(`({ skin: document.documentElement.getAttribute('data-skin'), theme: document.documentElement.getAttribute('data-theme'), menu: !!document.querySelector('.theme-menu'), bg: getComputedStyle(document.body).backgroundColor, overflow: document.documentElement.scrollWidth > innerWidth })`);
    check('顶栏菜单：4 项、右对齐按钮、在视口内', tm.items === 4 && tm.rightAligned && tm.withinViewport, JSON.stringify(tm));
    check('顶栏选「方案一 · 浅色」后外观切换、菜单收起、无溢出', tp.skin === 'one' && tp.theme === 'light' && !tp.menu && tp.bg === EXPECT[0].bg && !tp.overflow, JSON.stringify(tp));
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
