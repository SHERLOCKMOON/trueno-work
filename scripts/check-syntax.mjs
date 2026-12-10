// scripts/check-syntax.mjs — 提交前的机械闸门：
// 1) server/*.mjs 能被 Node 解析；2) 代码区（非注释、非字符串/模板串）不出现非 ASCII——
//    这是本会话几次写坏文件的共同特征（'前'、'-.'、'Set.prototype;' 混进代码）。
// 3) 前端 tsc --noEmit。
// 用法：node scripts/check-syntax.mjs
import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const files = readdirSync(path.join(root, 'server')).filter((f) => f.endsWith('.mjs')).map((f) => path.join('server', f));
  files.push('scripts/check-syntax.mjs');

  let failed = 0;

  for (const rel of files) {
    const abs = path.join(root, rel);
    try {
      execFileSync(process.execPath, ['--check', abs], { stdio: ['ignore', 'pipe', 'pipe'] });
      console.log(`ok    ${rel}`);
    } catch (e) {
      failed += 1;
      console.log(`FAIL  ${rel}`);
      console.log(String(e.stderr || e.message).split('\n').slice(0, 12).join('\n'));
      continue;
    }
    const src = readFileSync(abs, 'utf8');
    const codeOnly = stripStringsAndComments(src);
    codeOnly.split('\n').forEach((line, i) => {
      if (/[^\x00-\x7F]/.test(line)) {
        failed += 1;
        console.log(`FAIL  ${rel}:${i + 1} non-ASCII in code: ${line.trim().slice(0, 100)}`);
      }
    });
  }

  try {
    execFileSync(process.execPath, [path.join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', path.join(root, 'tsconfig.json'), '--noEmit'], { stdio: 'inherit', cwd: root });
    console.log('ok    tsc --noEmit');
  } catch {
    failed += 1;
  }

  console.log(failed ? `\n${failed} problem(s)` : '\nall checks passed');
  process.exit(failed ? 1 : 0);
}

/**
 * 一次扫描，把注释和字符串/模板串的内容抹掉，保留换行（行号不变）。
 * 状态机：normal | line | block | single | double | template | regex。
 * 正则字面量必须识别：`/<a href=["']x["']>/` 里的引号不是字符串起点，不识别会让状态漂移到后面几百行，
 * 把合法注释里的中文当成"代码里的非 ASCII"误报（2026-12-09 在 routes.mjs 上踩过）。
 * 判定 `/` 是正则起点：前一个非空白字符允许正则开头（`(` `,` `=` `:` `[` `!` `&` `|` `?` `{` `}` `;` 或行首/return）。
 * 这是启发式，但对"不含除法的本项目代码"足够；误判除法为正则会吞掉一截代码 → 表现为漏报而非误报，可接受。
 */
export function stripStringsAndComments(src) {
  let out = '';
  let state = 'normal';
  // 模板串里 ${ 表达式的嵌套栈，见 case 'normal' / case 'template'。
  const tplStack = [];
  const lastSig = () => {
    for (let j = out.length - 1; j >= 0; j--) {
      const ch = out[j];
      if (ch === '\n' || ch === ' ' || ch === '\t') continue;
      return ch;
    }
    return '';
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    const n = src[i + 1];
    if (c === '\n') { out += '\n'; if (state === 'line') state = 'normal'; continue; }
    switch (state) {
      case 'normal':
        if (c === '/' && n === '/') { state = 'line'; i++; continue; }
        if (c === '/' && n === '*') { state = 'block'; i++; continue; }
        if (c === "'") { state = 'single'; out += "''"; continue; }
        if (c === '"') { state = 'double'; out += '""'; continue; }
        if (c === '`') { state = 'template'; out += '``'; continue; }
        // 模板串 ${…} 里的表达式可以再嵌模板串：`…${x ? `（${y}）` : ''}…`。只靠"遇反引号就结束模板"的话，
        // 内层模板的结束反引号会把外层一并结束，后面的中文正文就被当成代码误报（intent.mjs guardReply）。
        // 用栈记账：tplStack[i] = 第 i 层 ${ 表达式里尚未闭合的 { 数。遇到 } 先抵表达式自己的块，抵完了才回到模板。
        if (tplStack.length > 0) {
          if (c === '{') { tplStack[tplStack.length - 1] += 1; out += c; continue; }
          if (c === '}') {
            if (tplStack[tplStack.length - 1] > 0) { tplStack[tplStack.length - 1] -= 1; out += c; continue; }
            tplStack.pop(); state = 'template'; continue;
          }
        }
        if (c === '/') {
          // 正则起点（前面是运算符/括号/行首/return）。out 的末尾可能带换行或空白，要看最后一个有意义的字符。
          // "return" 的判定同样要忽略尾随空白：原写成 /\breturn$/，而 out 以 "return " 结尾（尾空格）时 $ 不匹配，
          // `return /^\[选中元素 /.test(x)` 被当成除法，正则里的中文就成了"代码里的非 ASCII"误报（intent.mjs turnMode）。
          const ls = lastSig();
          if (ls === '' || '[(,=:[!&|?{};'.includes(ls) || /\breturn\s*$/.test(out)) { state = 'regex'; out += '//'; continue; }
        }
        out += c;
        break;
      case 'line':
        break;
      case 'block':
        if (c === '*' && n === '/') { state = 'normal'; i++; }
        break;
      case 'single':
        if (c === '\\') i++;
        else if (c === "'") state = 'normal';
        break;
      case 'double':
        if (c === '\\') i++;
        else if (c === '"') state = 'normal';
        break;
      case 'template':
        if (c === '\\') i++;
        else if (c === '`') state = 'normal';
        else if (c === '$' && n === '{') { tplStack.push(0); state = 'normal'; i++; }
        break;
      case 'regex':
        if (c === '\\') i++;
        else if (c === '/') state = 'normal';
        else if (c === '\n') state = 'normal'; // 正则不能跨行，遇到换行说明判错了，退回
        break;
    }
  }
  return out;
}
