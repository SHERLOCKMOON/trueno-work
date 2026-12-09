// scripts/check-contrast.mjs — 主题令牌的对比度闸门（WCAG 2.1 相对亮度公式）。
// 为什么要有这个：皮肤 ×4 套、令牌 30 个，"看起来能看清"不可判定；把阈值写死成断言才算验收。
// 用法：node scripts/check-contrast.mjs   （任何一格不达标 → exit 1）
const hex = (h) => { h = h.replace('#', ''); if (h.length === 3) h = h.split('').map((c) => c + c).join(''); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255); };
const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const lum = (h) => { const [r, g, b] = hex(h).map(lin); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const cr = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const f = (n) => n.toFixed(2);

// 四套组合。值必须与 web/styles.css 的四个令牌块一致——改皮肤时两边一起改。
const T = {
  'one-light':   { bg: '#f5f3ef', panel: '#ffffff', panel2: '#faf9f6', panel3: '#ffffff', ink: '#1c1917', ink2: '#57534e', ink3: '#6f6a63', inv: '#ffffff', inv2: '#b5afa5', hoverInk: '#353130', lineStrong: '#8f867a', accent: '#b94008', accentInk: '#ffffff', pm: '#6d28d9', arch: '#1a66b3', eng: '#176b2c', qa: '#be185d', bad: '#b42318', warn: '#94470a', pick: '#3b5bdb' },
  'one-dark':    { bg: '#141311', panel: '#1c1a17', panel2: '#232019', panel3: '#2a2622', ink: '#f3f0ea', ink2: '#b5afa5', ink3: '#9a9387', inv: '#141311', inv2: '#5a554d', hoverInk: '#dedad2', lineStrong: '#72685a', accent: '#f5a524', accentInk: '#1c1917', pm: '#b197fc', arch: '#74c0fc', eng: '#69db7c', qa: '#f783ac', bad: '#ff8787', warn: '#ffa94d', pick: '#a5b4fc' },
  'two-light':   { bg: '#f3f5f8', panel: '#ffffff', panel2: '#f8fafc', panel3: '#ffffff', ink: '#0f1b2d', ink2: '#3f4d63', ink3: '#5f6d83', inv: '#ffffff', inv2: '#c5ced9', hoverInk: '#2b3749', lineStrong: '#76828f', accent: '#b93c0a', accentInk: '#ffffff', pm: '#6d28d9', arch: '#0369a1', eng: '#136f36', qa: '#be185d', bad: '#b42318', warn: '#9a4a00', pick: '#3b5bdb' },
  'two-dark':    { bg: '#0f1318', panel: '#161b22', panel2: '#1c232c', panel3: '#232b35', ink: '#f0f4f8', ink2: '#a9b4c2', ink3: '#8b99aa', inv: '#0f1318', inv2: '#4a5563', hoverInk: '#dfe5ec', lineStrong: '#64717f', accent: '#fb923c', accentInk: '#1a1208', pm: '#b197fc', arch: '#74c0fc', eng: '#69db7c', qa: '#f783ac', bad: '#ff8787', warn: '#ffa94d', pick: '#a5b4fc' },
};
const SURFACES = ['bg', 'panel', 'panel2', 'panel3'];
const TEXT45 = ['ink', 'ink2', 'ink3'];
const ROLES = ['pm', 'arch', 'eng', 'qa', 'pick'];
const STATUS = ['ok', 'bad', 'warn'];
// color-mix(in srgb, X 12%, panel) 的结果：按 sRGB 分量线性插值（浏览器 color-mix 就是这么算的）
const mix = (a, b, pct) => { const A = hex(a), B = hex(b); return '#' + A.map((c, i) => Math.round((c * pct + B[i] * (1 - pct)) * 255).toString(16).padStart(2, '0')).join(''); };

let fail = 0, pass = 0;
const check = (name, fg, bg, min) => {
  const v = cr(fg, bg); const ok = v >= min; ok ? pass++ : fail++;
  if (!ok) console.log(`  FAIL ${name}: ${f(v)} < ${min}  (${fg} on ${bg})`);
  return v;
};
for (const [theme, t] of Object.entries(T)) {
  console.log(`[${theme}]`);
  for (const s of SURFACES) for (const k of TEXT45) check(`${k} on ${s}`, t[k], t[s], 4.5);
  for (const s of ['panel', 'bg']) {
    for (const k of [...ROLES, 'accent']) check(`${k} text on ${s}`, t[k], t[s], 4.5);
    for (const k of STATUS) check(`${k} text on ${s}`, t[k === 'ok' ? 'eng' : k], t[s], 4.5);
  }
  for (const k of [...ROLES, 'accent', ...STATUS]) check(`${k} dot on panel`, t[k === 'ok' ? 'eng' : k], t.panel, 3);
  check('accent-ink on accent (btn-send)', t.accentInk, t.accent, 4.5);
  check('fg-inverse on ink (primary/user bubble/toast)', t.inv, t.ink, 4.5);
  check('fg-inverse on ink-hover', t.inv, t.hoverInk, 4.5);
  check('fg-inverse-2 on ink (timestamp)', t.inv2, t.ink, 4.5);
  check('line-strong on panel (UI boundary)', t.lineStrong, t.panel, 3);
  // 角色色落在自己的 12% tint 上（活动卡：同色标题落在同色淡底上）
  for (const k of [...ROLES, 'accent']) check(`${k} on ${k}-tint(panel)`, t[k], mix(t[k], t.panel, 0.12), 4.5);
  // 角色底 + 反色文字（.who 标签）
  for (const k of [...ROLES, 'accent']) check(`fg-inverse on ${k} (.who)`, t.inv, t[k], 4.5);
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
