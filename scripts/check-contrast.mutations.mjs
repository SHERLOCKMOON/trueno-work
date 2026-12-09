// scripts/check-contrast.mutations.mjs — 对比度闸门的变异测试：逐个注入已知缺陷，断言闸门必须变红。
// 为什么要有：闸门本身没被测过就等于没有闸门（第一版扫描器就是"全绿但根本没扫到令牌块"）。
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const file = new URL('../web/styles.css', import.meta.url);
const orig = readFileSync(file, 'utf8');
const run = () => { const r = spawnSync(process.execPath, ['scripts/check-contrast.mjs'], { encoding: 'utf8' }); return { code: r.status, out: (r.stdout || '') + (r.stderr || '') }; };
const cases = [
  ['baseline: clean CSS must pass', null, 0],
  ['rule literal #000 in .brand', ['.brand { font-weight: 700; color: var(--ink);', '.brand { font-weight: 700; color: #000;'], 1],
  ['literal inside a multi-line rule', ['.asset-card:hover { border-color: var(--ink-3);', '.asset-card:hover { border-color: #abc;'], 1],
  ['literal inside an exempted white-canvas rule is ALLOWED', ['.asset-thumb img { max-width: 100%;', '.asset-thumb img { max-width: 100%; background: #fedcba;'], 0],
  ['token made identical to panel (accent)', ['--accent: #b94008;', '--accent: #ffffff;'], 1],
  ['new rule with rgba() in dark-unsafe way', ['.brand { font-weight: 700;', '.x { background: rgba(0,0,0,.5); }\n.brand { font-weight: 700;'], 1],
];
let bad = 0;
for (const [name, patch, expectFail] of cases) {
  if (patch) writeFileSync(file, orig.replace(patch[0], patch[1]));
  const { code, out } = run();
  const fails = (out.match(/FAIL/g) || []).length;
  const ok = expectFail ? code !== 0 && fails > 0 : code === 0;
  if (!ok) bad++;
  console.log(`${ok ? 'ok  ' : 'BAD '} ${name}  → exit=${code} FAIL×${fails}${/passed/.test(out) ? ' ' + out.match(/\d+ passed, \d+ failed/)[0] : ''}`);
}
writeFileSync(file, orig);
const last = run();
console.log(`${last.code === 0 ? 'restored ok' : 'RESTORE FAILED'} ${last.out.match(/\d+ passed, \d+ failed/)?.[0] || ''}`);
process.exit(bad ? 1 : 0);
