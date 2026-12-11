// scripts/mutate-gate-chat.mjs — 反向验证 probe-gate-chat：把「聊天边界」判据逐个改坏，对应断言必须变红。
// 做法：临时改 server/intent.mjs（磁盘上），跑 probe，finally 里恢复并逐字节比对。和 mutate-gate-stop 同一套路。
//
// 为什么要它：probe-gate-chat 全绿只能说明"这次判对了"，证明不了"测试抓得住缺陷"。
// docs/issue-gate-blocks-chat-app.md 的缺陷是稳定误拦——把 prompt 退回旧版，那 3 句「做一个AI聊天工具」类必须重新变红。
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const file = path.join(ROOT, 'server', 'intent.mjs');
const original = readFileSync(file, 'utf8');

// M1 = 缺陷本身：off_scope 里那句「用户要平台陪聊」退回旧的「通用聊天/机器人/角色扮演」写法，并删掉判别段。
//     预期：聊天类 build 句至少红 3 条（报告里的 3 句），block 句一条都不能红（旧 prompt 拦聊天是对的）。
const OLD_CHAT = 'general chat/chatbot/roleplay';
const NEW_CHAT = 'the user asking the platform ITSELF to chat with them, roleplay with them, or be their assistant';
const IMPORTANT_START = 'IMPORTANT — judge by what the user wants to GET';

/** 从探针输出里数红项：按 build / block 分开——"把 build 放开"和"把 block 拦错"是两种不同的坏法。 */
function redCounts(out) {
  const lines = (out.match(/^\s*FAIL\s+.*$/gm) || []).map((l) => l.trim());
  return {
    build: lines.filter((l) => /^FAIL\s+build\s/.test(l)).length,
    block: lines.filter((l) => /^FAIL\s+block\s/.test(l)).length,
    all: lines.map((l) => l.replace(/^FAIL\s+/, '').split('  ←')[0].slice(0, 70)),
  };
}

const MUTATIONS = [
  {
    // 这条 = 缺陷本身。判据为什么是"≥1 条稳定误判"而不是"≥3 条"：
    // 实测旧 prompt 在这组句子上**不是确定性误拦，而是边界抖动**——同一句话在不同时刻 3/3 拦、3/3 放都出现过
    // （缺陷报告写的是 3/3 稳定，那次采样为真，但不能外推）。抖动同样是缺陷：用户有实实在在的概率被拒。
    // 要求的是「至少有一条 ×3 全错」——证明测试能抓到旧 prompt 的误拦，而不是要求它每次都错满 N 条。
    name: 'M1 退回旧写法「general chat/chatbot/roleplay」并删掉判别段（= docs/issue-gate-blocks-chat-app.md 的缺陷）',
    apply: (s) => {
      const a = s.indexOf(IMPORTANT_START);
      const b = s.indexOf('\n\nRules:', a);
      if (a < 0 || b < 0) return null;
      return (s.slice(0, a) + s.slice(b + 2)).replace(NEW_CHAT, OLD_CHAT);
    },
    // probe 的 FAIL 行：稳定误判印作 "×3 → off_scope"，不稳印作 "×3 → build/off_scope (不稳)"；两者都算缺陷的体现
    expect: (c) => c.build >= 1 && c.block === 0,
    why: 'build 红 ≥1（误拦或不稳都算）且 block 红 =0',
    repeat: 3,
  },
  {
    // 实测（2026-12-11）：修复有两处——off_scope 那句的措辞 + 判别段——**任一处单独都足够**让全部用例判对。
    // 所以"只拆一半"不该红。这两条钉住的是冗余这个事实本身：将来有人删掉其中一半，探针仍绿，
    // 但若连另一半也动了，这里就会变红——提醒"安全网已经没了"。
    name: 'M2 只把「ITSELF」措辞退回旧词、保留判别段（冗余检验：单独拆一半不该红）',
    apply: (s) => s.replace(NEW_CHAT, OLD_CHAT),
    expect: (c) => c.build === 0 && c.block === 0,
    why: 'build 红 =0 且 block 红 =0（判别段能单独扛住）',
  },
  {
    name: 'M3 只删判别段、保留「ITSELF」措辞（冗余检验：单独拆一半不该红）',
    apply: (s) => {
      const a = s.indexOf(IMPORTANT_START);
      const b = s.indexOf('\n\nRules:', a);
      if (a < 0 || b < 0) return null;
      return s.slice(0, a) + s.slice(b + 2);
    },
    expect: (c) => c.build === 0 && c.block === 0,
    why: 'build 红 =0 且 block 红 =0（措辞能单独扛住）',
  },
];

let met = 0;
try {
  for (const m of MUTATIONS) {
    const mutated = m.apply(original);
    if (mutated === null || mutated === original) { console.log(`SKIP ${m.name} — anchor not found`); continue; }
    writeFileSync(file, mutated);
    let out = '';
    try {
      const r = spawnSync(process.execPath, ['--env-file=.env', '--no-warnings=ExperimentalWarning', path.join(ROOT, 'scripts', 'probe-gate-chat.mjs'), String(m.repeat || 1)], { cwd: ROOT, encoding: 'utf8', timeout: 300000 });
      out = (r.stdout || '') + (r.stderr || '');
      const c = redCounts(out);
      // 判据只看红项计数（expect 自己写明该红几条），exit 只是旁证：M2/M3 预期 exit=0，不能拿 exit!==0 当前提。
      const ok = m.expect(c);
      console.log(`${ok ? 'as-expected' : 'UNEXPECTED '}  ${m.name}   [判据：${m.why}]`);
      console.log(`             exit=${r.status}  红了 ${c.all.length} 条：build=${c.build} block=${c.block}${c.all.length ? '  ' + c.all.join(' | ') : ''}`);
      if (ok) met++;
    } finally {
      writeFileSync(file, original);
    }
  }
} finally {
  writeFileSync(file, original);
}
const restored = readFileSync(file, 'utf8') === original;
console.log(`\nrestored=${restored} bytes=${Buffer.byteLength(original)}  判据符合 ${met}/${MUTATIONS.length}`);
process.exit(restored && met === MUTATIONS.length ? 0 : 1);
