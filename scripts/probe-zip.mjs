// scripts/probe-zip.mjs — zip 写入器的独立交叉验证。
// 判据不是"我自己能读回自己写的包"（那是自己给自己判卷），而是三个与本项目无关的解压实现都能读出一致的内容：
//   1. Windows 自带 tar.exe（libarchive）  2. Python zipfile（若本机有 python）  3. node:zlib 的 crc32 复算
// 用法：node scripts/probe-zip.mjs      （不连服务、不调模型）
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { crc32 } from 'node:zlib';
import { zipFiles } from '../server/zip.mjs';

let pass = 0, fail = 0;
const check = (ok, name, detail = '') => { if (ok) pass++; else fail++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); };

const FILES = {
  'index.html': '<!doctype html><html lang="zh"><body><h1>番茄钟</h1><script src="app.js"></script></body></html>\n',
  'styles.css': 'body{margin:0;background:#f6f3ee}\n',
  'app.js': "const 名字 = '计时';\nconsole.log(名字);\n",
  'assets/empty.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>',
  'assets/icons/读我.txt': '中文名文件 & special "quotes" <tags>\n',
};
const SLUG = 'fan-qie-zhong-1a2b3c';
const buf = zipFiles(FILES, { prefix: SLUG });

check(buf.length > 0, 'zip 非空', `${buf.length} bytes`);
check(buf.readUInt32LE(0) === 0x04034b50, '以本地头签名开头');
check(buf.readUInt32LE(buf.length - 22) === 0x06054b50, '以 EOCD 签名结尾');
// EOCD：条目总数（偏移 10）、中央目录大小（12）、中央目录偏移（16）
const total = buf.readUInt16LE(buf.length - 22 + 10);
// 文件 5 + 隐式目录：SLUG、SLUG/assets、SLUG/assets/icons = 3
check(total === 8, '中央目录条目数 = 5 文件 + 3 目录', `got ${total}`);

const dir = mkdtempSync(path.join(tmpdir(), 'atoms-zip-'));
let zipPath = null;
try {
  // 建目录之后的每一步都在 try 里：中途抛异常也要走 finally 删目录，不在系统临时目录留垃圾。
  zipPath = path.join(dir, 'app.zip');
  writeFileSync(zipPath, buf);
  // ---- 1. Windows tar.exe（libarchive）----
  // tar.exe 不会自己建输出目录（会报 could not chdir），所以先建好。
  const out1 = path.join(dir, 'tar');
  mkdirSync(out1);
  const t = spawnSync('tar.exe', ['-xf', zipPath, '-C', out1], { encoding: 'utf8' });
  check(t.status === 0, 'tar.exe 解压成功', (t.stderr || '').trim());
  const read = (root, rel) => { const p = path.join(root, ...rel.split('/')); return existsSync(p) ? readFileSync(p, 'utf8') : null; };
  let all = true;
  for (const [n, c] of Object.entries(FILES)) if (read(out1, `${SLUG}/${n}`) !== c) { all = false; console.log(`     mismatch: ${n}`); }
  check(all, 'tar.exe：5 个文件内容逐字节一致（含中文文件名 assets/icons/读我.txt）');
  check(existsSync(path.join(out1, SLUG)) && readdirSync(path.join(dir, 'tar')).length === 1, '解压后是单一顶层文件夹（不散落）');

  // ---- 2. Python zipfile（标准库，独立实现）----
  // 解释器不一定在 PATH 上（Windows 的 py 启动器 / conda / 具名目录）：逐个试，都没有才跳过这一节。
  // 每项检查各自 try/except、把异常当结果打印，脚本恒退出 0：坏包会让 zipfile 抛 BadZipFile，
  // 若让异常终止脚本（非零退出）再被当成"本机没有 python"整节跳过，交叉检查就恰好在最该报错的包上沉默。
  const pyCode = [
    'import sys,zipfile',
    'def show(k,f):',
    '    try:',
    '        print(k+"="+str(f()))',
    '    except Exception as e:',
    '        print(k+"=EXCEPTION:"+type(e).__name__+": "+str(e))',
    'Z=lambda: zipfile.ZipFile(sys.argv[1])',
    'show("bad",lambda:Z().testzip())',
    'show("test_crc",lambda:Z().read(sys.argv[2]+"/app.js")==("const 名字 = \'计时\';\\nconsole.log(名字);\\n").encode("utf-8"))',
    'show("flag",lambda:all(i.flag_bits & 0x800 for i in Z().infolist()))',
    'show("names",lambda:"|".join(i.filename for i in Z().infolist()))',
    'sys.exit(0)',
  ].join('\n');
  let py = null; const absent = []; let broken = '';
  for (const exe of ['python', 'py', 'python3']) {
    const args = exe === 'py' ? ['-3', '-X', 'utf8', '-c', pyCode, zipPath, SLUG] : ['-X', 'utf8', '-c', pyCode, zipPath, SLUG];
    const r = spawnSync(exe, args, { encoding: 'utf8' });
    if (/^bad=/m.test(r.stdout || '')) { py = r; break; } // 打出了第一项检查 = 这个解释器真的跑了脚本
    // 没装：spawn 直接失败，或命中 Windows 的"应用执行别名"占位程序（退出码 9009 + Python was not found）
    if (r.error || r.status === 9009 || /Python was not found/.test(r.stderr || '')) { absent.push(exe); continue; }
    // 解释器在、脚本却没跑完：这是探针自身的缺陷，不能记成"没装"
    broken = `${exe} exit ${r.status}: ${(r.stderr || '').trim().split('\n').pop() || ''}`;
  }
  if (py) {
    const line = (k) => (py.stdout.split('\n').find((l) => l.startsWith(k + '=')) || '').slice(k.length + 1).trim();
    check(line('bad') === 'None', 'python zipfile.testzip() 无坏条目（CRC 校验）', line('bad'));
    check(line('test_crc') === 'True', 'python：app.js 内容一致', line('test_crc'));
    check(line('flag') === 'True', 'python：所有条目 UTF-8 标志位已置', line('flag'));
    console.log('     names=' + line('names'));
  } else if (broken) {
    check(false, 'python 交叉检查脚本能跑完（解释器在，脚本却没产出结果）', broken);
  } else {
    console.log(`skip python（本机没有可用解释器：${absent.join('/')}；已由 tar.exe + crc32 覆盖）`);
  }

  // ---- 3. 逐条目 CRC 与 UTF-8 标志位复算 ----
  // 遍历本地头，核对每个文件条目的 crc32 / 大小 / 标志位。
  let off = 0, filesSeen = 0, crcOk = true, flagOk = true;
  while (buf.readUInt32LE(off) === 0x04034b50) {
    const flags = buf.readUInt16LE(off + 6), crc = buf.readUInt32LE(off + 14), size = buf.readUInt32LE(off + 18);
    const n = buf.readUInt16LE(off + 26), name = buf.subarray(off + 30, off + 30 + n).toString('utf8');
    const data = buf.subarray(off + 30 + n, off + 30 + n + size);
    if (!name.endsWith('/')) { filesSeen++; if (crc32(data) !== crc) crcOk = false; }
    if (!(flags & 0x0800)) flagOk = false;
    off += 30 + n + size;
  }
  check(filesSeen === 5 && crcOk, '5 个文件条目，CRC32 逐个复算一致', `filesSeen=${filesSeen}`);
  check(flagOk, '所有条目置了 UTF-8 文件名标志位（bit 11）');

  // ---- 3b. 中央目录逐字段走查 ----
  // 只走本地头是不够的：tar.exe / 资源管理器 / zipfile 都以中央目录为准，而中央目录是另一份独立写的头。
  // 曾经 central 项把「version made by」「version needed」两个字段写成了一个，本地头检查全绿、所有解压工具都读不了。
  // 所以这里按 EOCD 给出的偏移和条目数逐条读 46 字节定长头，核对每个字段，并要求目录正好结束在 EOCD。
  const eocd = buf.length - 22;
  const cdSize = buf.readUInt32LE(eocd + 12), cdOff = buf.readUInt32LE(eocd + 16);
  const cdTotal = buf.readUInt16LE(eocd + 10);
  let cOff = cdOff, cN = 0, cFieldOk = true, cNames = [], cDirs = 0;
  const expect = { madeBy: (3 << 8) | 20, needed: 20, method: 0, flags: 0x0800 };
  while (cOff + 46 <= buf.length && buf.readUInt32LE(cOff) === 0x02014b50) {
    const nLen = buf.readUInt16LE(cOff + 28), eLen = buf.readUInt16LE(cOff + 30), cmLen = buf.readUInt16LE(cOff + 32);
    const name = buf.subarray(cOff + 46, cOff + 46 + nLen).toString('utf8');
    const localOff = buf.readUInt32LE(cOff + 42);
    const isDir = name.endsWith('/');
    // 本地头与中央目录对同一个文件必须说法一致：名字、大小、CRC、方法。
    const lN = buf.readUInt16LE(localOff + 26), lE = buf.readUInt16LE(localOff + 28);
    const lName = buf.subarray(localOff + 30, localOff + 30 + lN).toString('utf8');
    const lSize = buf.readUInt32LE(localOff + 18), lCrc = buf.readUInt32LE(localOff + 14), lMethod = buf.readUInt16LE(localOff + 8);
    const size = buf.readUInt32LE(cOff + 24), crc = buf.readUInt32LE(cOff + 16);
    const storedSize = buf.readUInt32LE(cOff + 20);
    const extAttr = buf.readUInt32LE(cOff + 38);
    const mode = extAttr >>> 16;
    const okOne =
      buf.readUInt16LE(cOff + 4) === expect.madeBy && buf.readUInt16LE(cOff + 6) === expect.needed &&
      buf.readUInt16LE(cOff + 8) === expect.flags && buf.readUInt16LE(cOff + 10) === expect.method &&
      buf.readUInt16LE(cOff + 34) === 0 && // disk number start
      lName === name && lSize === size && lCrc === crc && lMethod === expect.method && storedSize === size && // STORE：压缩前后等长
      (isDir ? size === 0 && crc === 0 && (extAttr & 0x10) !== 0 && (mode & 0o170000) === 0o40000 : (mode & 0o170000) === 0o100000);
    if (!okOne) { cFieldOk = false; console.log(`     central mismatch: ${name}`); }
    if (isDir) cDirs++;
    cNames.push(name);
    cN++;
    cOff += 46 + nLen + eLen + cmLen;
  }
  check(cFieldOk && cN === cdTotal && cN === 8, '中央目录：8 个条目逐字段正确，且与本地头一致', `entries=${cN}/${cdTotal}`);
  check(cOff === eocd && cOff - cdOff === cdSize, '中央目录正好结束在 EOCD，大小与 EOCD 记录一致', `end=${cOff} eocd=${eocd} size=${cOff - cdOff}/${cdSize}`);
  check(buf.readUInt16LE(eocd + 4) === 0 && buf.readUInt16LE(eocd + 6) === 0 && buf.readUInt16LE(eocd + 8) === cdTotal && buf.readUInt16LE(eocd + 20) === 0, 'EOCD：单盘、无注释、本盘条目数 = 总数');
  check(cDirs === 3 && cNames.filter((n) => !n.endsWith('/')).length === 5, '中央目录含 3 个目录项 + 5 个文件项', cNames.join(' '));
  check(cNames[0] === `${SLUG}/` && cNames[1] === `${SLUG}/assets/`, '目录项排在最前（先父后子）', cNames.slice(0, 2).join(' '));

  // ---- 4. 确定性 + 安全 ----
  check(zipFiles(FILES, { prefix: SLUG }).equals(buf), '同样输入 → 字节级相同的 zip（确定性，可缓存）');
  let threw = '';
  try { zipFiles({ '../evil.txt': 'x' }); } catch (e) { threw = e.message; }
  check(threw.includes('unsafe'), '拒绝 .. 路径穿越', threw);
  threw = '';
  try { zipFiles({ 'a/b.txt': 123 }); } catch (e) { threw = e.message; }
  check(threw.includes('not a text'), '拒绝非字符串内容', threw);

  // 空包：只有 EOCD
  const empty = zipFiles({});
  check(empty.length === 22 && empty.readUInt16LE(22 - 12) === 0, '空文件集 → 22 字节 EOCD、0 条目', `${empty.length} bytes`);
} finally {
  rmSync(dir, { recursive: true, force: true });
  console.log(`restored=${!existsSync(dir)}`);
}
// prefix 规范化后为空（"." / "/" / "\\"）时不能拼出以 / 开头的条目名——多数解压工具把这种名字当非法或盘符相对路径。
// 评审发现：这里曾经先按原值判断、再拿规范化后的值去拼，于是 "." 会变成 "/index.html"。
{
  const dot = zipFiles({ 'index.html': 'x' }, { prefix: '.' });
  const eocd = dot.length - 22;
  const count = dot.readUInt16LE(eocd + 10);
  const cd = dot.readUInt32LE(eocd + 16);
  const names = [];
  let o = cd;
  for (let i = 0; i < count; i++) { const n = dot.readUInt16LE(o + 28); names.push(dot.subarray(o + 46, o + 46 + n).toString('utf8')); o += 46 + n + dot.readUInt16LE(o + 30) + dot.readUInt16LE(o + 32); }
  check(names.length === 1 && names[0] === 'index.html', 'prefix 规范化后为空时不产生目录层、条目名不以 / 开头', JSON.stringify(names));
}

console.log(`probe-zip: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
