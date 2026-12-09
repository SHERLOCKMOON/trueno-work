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
 * 状态机：normal | line | block | single | double | template。正则字面量不识别（本项目里没有含中文的正则）。
 */
export function stripStringsAndComments(src) {
  let out = '';
  let state = 'normal';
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
        break;
    }
  }
  return out;
}
