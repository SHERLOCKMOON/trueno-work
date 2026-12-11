// mutate-gate-stop.mjs — 反向验证 probe-gate-stop：逐个撤掉修复，对应断言必须变红。
// 做法：临时改 server/intent.mjs（磁盘上），跑 probe，finally 里恢复并逐字节比对。
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const file = path.join(ROOT, 'server', 'intent.mjs');
const original = readFileSync(file, 'utf8');

const MUTATIONS = [
  {
    name: 'M1 textOf 不再识别 aborted（回到旧行为：取消的空消息被当成空输出）',
    from: `  if (msg.stopReason === 'aborted') {
    const e = new Error('intent call aborted');
    e.aborted = true;
    throw e;
  }`,
    to: '',
    mustFail: /用户在分类期间取消/,
  },
  {
    name: 'M2 classifyIntent 不看取消来源（超时也被当成用户停止）',
    from: 'if (e?.aborted && reqSignal?.aborted) throw e;',
    to: 'if (e?.aborted) throw e;',
    mustFail: /自己的 8s 超时/,
  },
  {
    name: 'M3 classifyIntent 的 catch 把 aborted 也吞掉（回到旧的 fail-closed-for-everything）',
    from: 'if (e?.aborted && reqSignal?.aborted) throw e;',
    to: '',
    mustFail: /用户在分类期间取消/,
  },
  {
    name: 'M4 answerQuestion 不区分超时与用户取消',
    from: "if (e?.aborted && !reqSignal?.aborted) throw new Error('answer timed out');",
    to: '',
    mustFail: /自己的超时 → 抛普通错误/,
  },
];

let killed = 0;
try {
  for (const m of MUTATIONS) {
    if (!original.includes(m.from)) { console.log(`SKIP ${m.name} — anchor not found`); continue; }
    writeFileSync(file, original.replace(m.from, m.to));
    let out = '';
    try {
      const r = spawnSync(process.execPath, ['--no-warnings=ExperimentalWarning', path.join(ROOT, 'scripts', 'probe-gate-stop.mjs')], { cwd: ROOT, encoding: 'utf8', timeout: 240000 });
      out = (r.stdout || '') + (r.stderr || '');
      const hit = r.status !== 0 && m.mustFail.test(out);
      const fails = (out.match(/^\s*FAIL .*$/gm) || []).map((l) => l.trim().replace(/^FAIL\s+/, '').slice(0, 60));
      console.log(`${hit ? 'killed ' : 'SURVIVED'}  ${m.name}`);
      console.log(`         exit=${r.status}  红了的断言：${fails.length ? fails.join(' | ') : '（无）'}`);
      if (hit) killed++;
    } finally {
      writeFileSync(file, original);
    }
  }
} finally {
  writeFileSync(file, original);
}
const restored = readFileSync(file, 'utf8') === original;
console.log(`\nrestored=${restored} bytes=${Buffer.byteLength(original)}  killed ${killed}/${MUTATIONS.length}`);
process.exit(restored && killed === MUTATIONS.length ? 0 : 1);
