// 推送前闸门：扫描 git 全历史 + 工作区 + dist bundle，确认 API key 没有进任何会被推送的字节。
// 用法：node data/key-leak-scan.mjs   （读 .env 取真实 key；.env 本身被 git-ignore）
import { execSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';

const env = readFileSync('.env', 'utf8');
const key = env.match(/DEEPSEEK_API_KEY=(\S+)/)?.[1];
if (!key) { console.log('no DEEPSEEK_API_KEY in .env'); process.exit(0); }
console.log('key fingerprint:', key.slice(0, 5) + '…' + key.slice(-4), `(${key.length} chars)`);

const sh = (cmd, opts = {}) => execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 256 * 1024 * 1024, ...opts });

// 1. 全部历史对象（commit/tree/blob 都扫）
const objs = sh('git rev-list --objects --all').trim().split('\n').map((l) => { const i = l.indexOf(' '); return i < 0 ? [l, ''] : [l.slice(0, i), l.slice(i + 1)]; });
let histHits = [];
for (const [sha, path] of objs) {
  try { if (sh(`git cat-file -p ${sha}`, { encoding: 'buffer' }).includes(key)) histHits.push(path || sha); } catch { /* unreachable object */ }
}
console.log(`git history: ${objs.length} objects scanned | key hits: ${histHits.length}`, histHits);

// 2. 工作区（含 dist bundle、.env 之外的任何文件）
const walk = (d, out = []) => { for (const e of readdirSync(d, { withFileTypes: true })) { if (['node_modules', '.git', '.tmp-esbuild'].includes(e.name)) continue; const p = d + '/' + e.name; if (e.isDirectory()) walk(p, out); else out.push(p); } return out; };
const files = walk('.');
const wtHits = files.filter((f) => { try { return readFileSync(f).includes(key); } catch { return false; } }).filter((f) => f !== './.env');
console.log(`worktree: ${files.length} files scanned | key hits outside .env: ${wtHits.length}`, wtHits);

// 3. 其他 sk-* 形态（防别的 key、防部分前缀）
const skPat = /sk-[A-Za-z0-9]{20,}/g;
const skHits = [];
for (const f of files) { if (f === './.env' || f.includes('/.env')) continue; try { const m = readFileSync(f, 'utf8').match(skPat); if (m) skHits.push(`${f}: ${m.length} match(es), e.g. ${m[0].slice(0, 7)}…`); } catch { /* binary */ } }
console.log(`sk-* pattern outside .env: ${skHits.length}`, skHits);

// 4. ignore 规则真的生效
console.log('.env ignored:', sh('git check-ignore .env').trim() === '.env', '| data/ ignored:', sh('git check-ignore data/atoms.db').trim() === 'data/atoms.db', '| .tmp-esbuild ignored:', sh('git check-ignore .tmp-esbuild/x').trim() === '.tmp-esbuild/x');

const clean = histHits.length === 0 && wtHits.length === 0 && skHits.length === 0;
console.log(clean ? '\nCLEAN — safe to push' : '\nDIRTY — do NOT push');
process.exit(clean ? 0 : 1);
