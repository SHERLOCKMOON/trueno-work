// server/zip.mjs — 零依赖的 zip 写入器（只给「下载 ZIP」用）。
//
// 为什么手写而不是装 archiver / jszip / fflate：产物是几个 KB 级的文本文件（html/css/js/svg），
// 压缩率收益很小，而 STORE（只打包不压缩）的 zip 只有「本地头 / 中央目录 / EOCD」三段结构，能在这里写完且可被任何解压工具读取。
// 为了这点收益给**运行时**加一个供应链依赖，不划算——这是部署到服务器上要长期带着的东西。
//
// 为什么只做 STORE 不做 DEFLATE：DEFLATE 的 zip 要自己拼 zlib 流 + 分块 + CRC，出错面大一个量级；
// 而产物是几百 KB 以内的文本，压缩省下的是下载时的几十 KB，换来的是一个更容易写坏、更难交叉验证的格式。
// 真需要压缩时再加（method=8，数据段换成 deflateRawSync 的输出，本地头和中央目录的压缩大小字段随之变化），
// 但那要连同 probe-zip 的独立实现交叉验证一起补，不是改一个数字的事。
//
// 格式依据：PKWARE APPNOTE.txt。一个 zip = [每个文件: 本地头 + 数据] + [每个文件: 中央目录项] + EOCD。
// 关键的两个坑：
//   1. 中文文件名：必须置 general purpose bit 11（0x0800，UTF-8 标志位）。不置的话 Windows 资源管理器按本地代码页（GBK）
//      解码，文件名会乱码；macOS 的归档实用工具则默认按 UTF-8 猜。置了位两边都正确。
//   2. 大小/偏移字段是 32 位：单个文件或整个包超过 4GB 要走 zip64。我们的产物不可能到（受 8mb 请求体上限约束），
//      所以不实现 zip64，但在超限时抛错而不是静默写出一个损坏的包。

import { crc32 } from 'node:zlib';

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const METHOD_STORE = 0;
const FLAG_UTF8 = 0x0800;
const VERSION_NEEDED = 20; // 2.0：文件夹条目需要（1.0 只认文件）
// DOS 时间字段能表示的上限是 2107 年；固定用一个确定的时间而不是 Date.now()，
// 是为了让「同样的文件集 → 字节级相同的 zip」，方便测试断言和缓存。
const DOS_TIME = 0; // 00:00:00
const DOS_DATE = 0x21; // 1980-01-01（date 字段最小合法值）

const MAX32 = 0xffffffff;

/** path.join 会把反斜杠归一，这里只要正斜杠：zip 规范要求用 / 分隔，Windows 上也一致。 */
function normalize(name) {
  const parts = String(name).split(/[\\/]+/).filter((p) => p && p !== '.');
  for (const p of parts) {
    if (p === '..' || p.includes(':') || p.includes('\0')) throw new Error(`unsafe zip entry name: ${name}`);
  }
  return parts.join('/');
}

function u16(n) {
  const b = Buffer.allocUnsafe(2);
  b.writeUInt16LE(n >>> 0 & 0xffff, 0);
  return b;
}
function u32(n) {
  const b = Buffer.allocUnsafe(4);
  b.writeUInt32LE(n >>> 0, 0);
  return b;
}

function dosDateTime(d) {
  const time = ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | ((d.getSeconds() >> 1) & 0x1f);
  const date = (((d.getFullYear() - 1980) & 0x7f) << 9) | (((d.getMonth() + 1) & 0x0f) << 5) | (d.getDate() & 0x1f);
  return { time, date };
}

/**
 * 打包一组文本文件为一个 zip。
 * @param {Record<string, string>} files  路径 → 文本内容（UTF-8）
 * @param {{ prefix?: string, mtime?: Date }} [opts]
 *   prefix: 每个条目前再加一层目录（如 "pomodoro-1a2b3c"），让解压后是一个文件夹而不是一摊散文件。
 *   mtime: 写进条目的修改时间；默认固定为 1980-01-01（确定性输出）。
 * @returns {Buffer}
 */
export function zipFiles(files, { prefix = '', mtime } = {}) {
  const entries = [];
  const dirs = new Set();
  for (const [raw, content] of Object.entries(files)) {
    const name = normalize(raw);
    if (!name) continue;
    if (typeof content !== 'string') throw new Error(`zip: not a text file: ${raw}`);
    // 先规范化再判断：prefix 为 "." / "/" 这类"规范化后为空"的值时，不能拼出以 "/" 开头的条目名。
    const pfx = normalize(prefix);
    const full = pfx ? `${pfx}/${name}` : name;
    const data = Buffer.from(content, 'utf8');
    if (data.length > MAX32) throw new Error(`zip: file too large for non-zip64: ${raw}`);
    entries.push({ name: full, data, crc: crc32(data) });
    // 隐式目录也显式写条目：Windows 自带解压对"只有文件、没有目录条目"的包能建目录，
    // 但部分旧工具（以及某些 Android 文件管理器）不会。显式写出对所有工具都稳。
    const parts = full.split('/');
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'));
  }
  const { time, date } = dosDateTime(mtime ?? new Date(1980, 0, 1));

  const local = [];
  const central = [];
  let offset = 0;
  const put = (name, data, crc, isDir) => {
    const nameBuf = Buffer.from(name, 'utf8');
    const size = data.length;
    const flags = FLAG_UTF8;
    const method = METHOD_STORE;
    // 外部属性：高 16 位是 Unix mode（made-by 宿主=3 时才被采信），低字节是 MS-DOS 属性。
    // 目录 0o40755 / 文件 0o100644：不写的话 mac/Linux 解出来可能不带可读权限位；DOS 目录位 0x10 给 Windows 看。
    const extAttr = isDir ? ((0o40755 << 16) | 0x10) >>> 0 : ((0o100644 << 16) | 0) >>> 0;
    local.push(
      u32(SIG_LOCAL), u16(VERSION_NEEDED), u16(flags), u16(method), u16(time), u16(date),
      u32(crc), u32(size), u32(size), u16(nameBuf.length), u16(0), nameBuf, data,
    );
    // 中央目录头比本地头多两个 16 位字段：version made by（高字节=宿主 OS，3=Unix；低字节=规范版本）和 version needed。
    // 少写任何一个，后面所有字段都会错位，libarchive 报 Invalid central directory signature——而只走本地头的自测发现不了。
    central.push(
      u32(SIG_CENTRAL), u16((3 << 8) | VERSION_NEEDED), u16(VERSION_NEEDED), u16(flags), u16(method), u16(time), u16(date),
      u32(crc), u32(size), u32(size), u16(nameBuf.length), u16(0), u16(0), u16(0), u16(0),
      u32(extAttr), u32(offset), nameBuf,
    );
    offset += 30 + nameBuf.length + size;
  };
  for (const d of [...dirs].sort()) put(d + '/', Buffer.alloc(0), 0, true);
  for (const e of entries) put(e.name, e.data, e.crc, false);

  const centralBuf = Buffer.concat(central);
  if (offset + centralBuf.length > MAX32) throw new Error('zip: archive too large for non-zip64');
  const total = dirs.size + entries.length;
  if (total > 0xffff) throw new Error('zip: too many entries for non-zip64');
  const eocd = Buffer.concat([
    u32(SIG_EOCD), u16(0), u16(0), u16(total), u16(total),
    u32(centralBuf.length), u32(offset), u16(0),
  ]);
  return Buffer.concat([...local, centralBuf, eocd]);
}
