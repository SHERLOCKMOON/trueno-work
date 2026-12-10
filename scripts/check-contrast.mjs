// scripts/check-contrast.mjs — 主题令牌的对比度闸门（WCAG 2.1 相对亮度公式）。
// 为什么要有这个：皮肤 ×4 套、令牌 30 个，"看起来能看清"不可判定；把阈值写死成断言才算验收。
// 用法：node scripts/check-contrast.mjs   （任何一格不达标 → exit 1）
import { readdirSync, readFileSync } from 'node:fs';
const hex = (h) => { h = h.replace('#', ''); if (h.length === 3) h = h.split('').map((c) => c + c).join(''); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255); };
const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const lum = (h) => { const [r, g, b] = hex(h).map(lin); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const cr = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const f = (n) => n.toFixed(2);

// 四套组合的取值直接从 web/styles.css 解析（CSS 是唯一事实源，这里不另抄一份表——抄一份就会漂移）。
// 映射：检查用的短名 → CSS 变量名。
const TOKEN = { bg: 'bg', panel: 'panel', panel2: 'panel-2', panel3: 'panel-3', ink: 'ink', ink2: 'ink-2', ink3: 'ink-3', inv: 'fg-inverse', inv2: 'fg-inverse-2', hoverInk: 'ink-hover', lineStrong: 'line-strong', accent: 'accent', accentInk: 'accent-ink', pm: 'pm', arch: 'arch', eng: 'eng', qa: 'qa', bad: 'bad', warn: 'warn', pick: 'pick' };
// 选择器 → 组合名。皮肤一（暖）= 默认 :root，皮肤二（冷）= [data-skin="two"]。
const BLOCKS = [['one-light', ':root, [data-skin="one"]'], ['one-dark', '[data-theme="dark"], [data-skin="one"][data-theme="dark"]'], ['two-light', '[data-skin="two"]'], ['two-dark', '[data-skin="two"][data-theme="dark"]']];
const css = readFileSync(new URL('../web/styles.css', import.meta.url), 'utf8');
const blockVars = (selector) => {
  const at = css.indexOf(selector + ' {');
  if (at < 0) throw new Error(`styles.css 里找不到块 "${selector}"`);
  const body = css.slice(at, css.indexOf('}', at));
  return Object.fromEntries([...body.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
};
const T = {};
for (const [name, selector] of BLOCKS) {
  const vars = blockVars(selector);
  T[name] = {};
  for (const [k, v] of Object.entries(TOKEN)) {
    const val = vars[v];
    if (!/^#[0-9a-f]{6}$/i.test(val || '')) throw new Error(`组合 ${name}（${selector}）缺少可解析的六位十六进制令牌 --${v}（实际：${val}）`);
    T[name][k] = val;
  }
}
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

// 第二道闸：规则里不许出现字面颜色。只有令牌块（四个组合 + 派生）里可以有十六进制/rgb 字面量。
// 为什么：对比度检查只看令牌；谁在规则里写一个 color:#000，四套皮肤里深色那两套就悄悄坏掉而上面全绿。
// 例外：规则上一行的注释里写「白底保留项」（理由要跟着规则走，所以标记就放在规则上方）；语言标签登记在白名单。
// 做法：逐行扫描、按花括号深度分块。令牌块的判定是结构性的——块体里只有 --自定义属性声明，不看选择器长什么样
//（选择器可能是 :root、[data-skin="one"][data-theme="dark"] 等多种写法，按选择器字符串匹配会漏）。
// 注释（含行内）先剥掉再匹配——注释里提到 "#fff" 是在解释为什么不用它，不算违规。
// 扫哪些文件：令牌块只在 styles.css，但规则可以拆到 web/css/ 下（竞速面板、代码编辑器各一个文件）。
// 只扫 styles.css 的话，在 race.css 里写 color:#888，四套皮肤照样全绿——闸门对拆出去的文件是盲的。按目录收集，新增文件自动纳入，不维护名单。
const scan = (fileName, cssText) => {
const LITERAL = /#[0-9a-f]{3,8}\b|rgba?\(/i;
const ALLOW = [/\.lang-html \{/, /\.lang-css \{/, /\.lang-js \{/, /\.asset-lightbox-meta \{/];
const lines = cssText.split('\n');
let inComment = false, keepWhite = false;
// 先把每个顶层块（深度 0→1→0）的起止行算出来，并判定它是不是令牌块。
// 令牌块 = 去掉选择器和最外层花括号后，块体只剩 --自定义属性声明。
const tokenLines = new Set();
{
  let d = 0, start = -1;
  lines.forEach((raw, i) => {
    const line = raw.replace(/\/\*.*?\*\//g, '');
    if (d === 0 && line.includes('{')) start = i;
    d += (line.match(/\{/g) || []).length - (line.match(/\}/g) || []).length;
    if (start >= 0 && d === 0) {
      const body = lines.slice(start, i + 1).join('\n').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[^{]*\{/, '').replace(/\}\s*$/, '');
      const decls = body.split(';').map((s) => s.trim()).filter(Boolean);
      // 令牌块里唯一的普通属性是 color-scheme（让原生滚动条/输入框跟着主题走），它和令牌同生共死，所以算令牌块的一部分。
      const isToken = decls.length && decls.every((s) => /^--[a-z0-9-]+\s*:/.test(s) || /^color-scheme\s*:\s*(light|dark)$/.test(s));
      if (isToken) for (let k = start; k <= i; k++) tokenLines.add(k);
      start = -1;
    }
  });
}
lines.forEach((raw, i) => {
  if (inComment) { if (raw.includes('*/')) inComment = false; return; }
  if (raw.trim().startsWith('/*')) { if (!raw.includes('*/')) inComment = true; keepWhite = raw.includes('白底保留项'); return; }
  const line = raw.replace(/\/\*.*?\*\//g, '');
  const isWhite = keepWhite || line.includes('白底保留项');
  // 白底保留项覆盖到下一个空行为止：一个"白底画布"通常是一条规则 + 它的子元素（.asset-thumb / .asset-thumb img），理由只写一次。
  if (line.trim() === '') keepWhite = false; else if (!line.trim().startsWith('/*')) keepWhite = isWhite;
  if (!tokenLines.has(i) && LITERAL.test(line) && !isWhite && !ALLOW.some((re) => re.test(line))) {
    fail++; console.log(`  FAIL 字面颜色（应改用令牌）: ${fileName}:L${i + 1} ${raw.trim().slice(0, 120)}`);
  }
});
};
// 拆出去的样式文件走同一套判定：令牌块的结构性判定对它们同样生效，普通规则里出现字面量就报。
scan('web/styles.css', css);
const cssDir = new URL('../web/css/', import.meta.url);
for (const name of readdirSync(cssDir).filter((f) => f.endsWith('.css')).sort()) scan(`web/css/${name}`, readFileSync(new URL(name, cssDir), 'utf8'));
process.exit(fail ? 1 : 0);
