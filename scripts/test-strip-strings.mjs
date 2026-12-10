// scripts/test-strip-strings.mjs — check-syntax.mjs 里 stripStringsAndComments 状态机的回归用例。
// 为什么要有它：这台机器上这个闸门红过一夜（两条误报：`return` 后正则、嵌套模板串），
// 红色闸门等于没有闸门——修好之后必须有东西钉住它，否则下次改状态机又回归。
// 用例分两类：不该报的（串/注释/正则/模板里的中文）与必须报的（代码里的非 ASCII 标识符），
// 后者防止"把状态机改得太宽松 → 误报消失但真错误也漏了"。
// 用法：node scripts/test-strip-strings.mjs
import { stripStringsAndComments } from './check-syntax.mjs';

const bad = (s) => /[^\x00-\x7F]/.test(stripStringsAndComments(s));
const cases = [
  // [源码, 期望是否报非ASCII, 说明]
  ['return /^\\[选中元素 /.test(x) ? \'design\' : undefined;', false, 'return 后正则（曾经的误报）'],
  ['return `这个我帮不上。${r ? `（${r}）` : \'\'}\n\n如果你是想改。`;', false, '嵌套模板串（曾经的误报）'],
  ['return `外${ {k: `（内）`}.k }尾`;', false, '表达式里对象字面量 + 嵌套模板'],
  ['const a = \'中文\'; // 注释中文\n', false, '普通串与注释'],
  ['const x = 1 / 2; const 前 = 3;', true, '真·代码里的非 ASCII 变量名'],
  ['const y = `模板`; 后 = 1;', true, '模板之后的中文标识符'],
  ['let s = \'a\'; let b = s / 前置 /;', true, '除法后的中文标识符'],
  ['const r = {k: 1}; const c = r?.k ?? 前;', true, '可选链后的中文标识符'],
  ['const t = `a${b}}`;\nconst 后 = 1;', true, '模板内多余 } 不应吃掉后面的中文标识符'],
  ['const u = `${x ? `${y}` : ""}`;\nconst 好 = 1;', true, '两层嵌套模板结束后回到普通代码'],
];
let ok = 0;
for (const [src, expect, name] of cases) {
  const got = bad(src);
  const pass = got === expect;
  if (pass) ok += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'}  [${name}] expect=${expect} got=${got}`);
}
console.log(`=== ${ok}/${cases.length} state-machine cases passed ===`);
process.exit(ok === cases.length ? 0 : 1);
