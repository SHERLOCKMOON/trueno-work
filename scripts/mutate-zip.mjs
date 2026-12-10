// 一次性变异验证（zip）：逐个把 zip.mjs 改坏，probe-zip 必须变红；每个变异都在 finally 恢复并核对字节。
// 纯内存探针，不需要服务器。用法：node .tmp-reports/mutate-zip.mjs
// 锚点逐字取自 server/zip.mjs（先读源码再写，不凭印象）。
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const file = 'server/zip.mjs';
const origBuf = readFileSync(file);
const text = origBuf.toString('utf8');
if (text.includes('\r\n')) throw new Error('CRLF in zip.mjs — mutation anchors would not match');

const CENTRAL = 'u32(SIG_CENTRAL), u16((3 << 8) | VERSION_NEEDED), u16(VERSION_NEEDED), u16(flags), u16(method), u16(time), u16(date),';
const EOCD = 'u32(SIG_EOCD), u16(0), u16(0), u16(total), u16(total),';

const MUTATIONS = [
  {
    name: 'Z1 central header missing one u16 field (version needed dropped → every later field shifts)',
    from: CENTRAL,
    to: 'u32(SIG_CENTRAL), u16((3 << 8) | VERSION_NEEDED), u16(flags), u16(method), u16(time), u16(date),',
    expect: /central/i,
  },
  {
    name: 'Z2 central "offset of local header" off by one',
    from: 'u32(extAttr), u32(offset), nameBuf,',
    to: 'u32(extAttr), u32(offset + 1), nameBuf,',
    expect: /central|offset|local|中央|本地|偏移/i,
  },
  {
    name: 'Z3 EOCD central-directory size one byte short',
    from: `${EOCD}\n    u32(centralBuf.length), u32(offset), u16(0),`,
    to: `${EOCD}\n    u32(centralBuf.length - 1), u32(offset), u16(0),`,
    expect: /EOCD|central|size|end/i,
  },
  {
    name: 'Z4 EOCD entry count one too few',
    from: EOCD,
    to: 'u32(SIG_EOCD), u16(0), u16(0), u16(total - 1), u16(total - 1),',
    expect: /EOCD|entr|count|条目/i,
  },
  {
    name: 'Z5 EOCD central-directory offset off by one',
    from: `${EOCD}\n    u32(centralBuf.length), u32(offset), u16(0),`,
    to: `${EOCD}\n    u32(centralBuf.length), u32(offset + 1), u16(0),`,
    expect: /EOCD|central|offset/i,
  },
  {
    name: 'Z6 UTF-8 name flag dropped',
    from: 'const flags = FLAG_UTF8;',
    to: 'const flags = 0;',
    expect: /utf|flag|名/i,
  },
  {
    name: 'Z7 CRC-32 replaced by a constant',
    from: 'entries.push({ name: full, data, crc: crc32(data) });',
    to: 'entries.push({ name: full, data, crc: 0 });',
    expect: /crc/i,
  },
];

let bad = 0;
for (const m of MUTATIONS) {
  const n = text.split(m.from).length - 1;
  if (n !== 1) { console.log(`\nSKIP ${m.name} — anchor found ${n} times`); bad++; continue; }
  console.log(`\n===== ${m.name} =====`);
  try {
    writeFileSync(file, text.replace(m.from, () => m.to));
    const r = spawnSync(process.execPath, ['scripts/probe-zip.mjs'], { encoding: 'utf8' });
    const out = (r.stdout || '') + (r.stderr || '');
    const lines = out.split('\n');
    const fails = lines.filter((l) => /^(FAIL|not ok)/.test(l));
    const summary = (lines.find((l) => l.startsWith('probe-zip:')) || '').trim();
    console.log(`exit=${r.status}  ${summary || 'NO SUMMARY (crashed?)'}`);
    for (const l of fails) console.log('  ' + l.slice(0, 220));
    // 不只回显 FAIL：skip / 崩溃 / 异常行（skip python、RangeError、Traceback…）也必须可见，
    // 否则「某个交叉检查没报错」和「它根本没跑」在日志里长得一模一样。
    for (const l of lines.filter((x) => x.trim() && !/^(ok\s|FAIL)/.test(x))) console.log('  · ' + l.trim().slice(0, 220));
    const killed = r.status !== 0 && fails.some((l) => m.expect.test(l));
    console.log(killed ? 'KILLED' : `NOT KILLED — no FAIL matching ${m.expect}`);
    if (!killed) bad++;
  } finally {
    writeFileSync(file, origBuf);
    const back = readFileSync(file);
    const ok = back.equals(origBuf);
    console.log(`restored=${ok} bytes=${back.length}`);
    if (!ok) { console.log('RESTORE FAILED — stopping'); process.exit(2); }
  }
}

console.log(`\nmutate-zip: ${MUTATIONS.length - bad} of ${MUTATIONS.length} mutations killed`);
if (bad) process.exitCode = 1;
