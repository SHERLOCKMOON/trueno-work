// scripts/build.mjs — 安全构建：失败不破坏正在被托管的 dist。
//
// 为什么不直接 `vite build`：Vite 的 emptyOutDir 在 transform 之前就清空 dist，
// 一旦 esbuild 阶段失败（Windows 上 DSH 托管的 Temp 目录偶发 `remove esbuild-*: Access is denied`），
// server 托管的就是空目录 → 首页 500。把「清空」挪到「构建成功之后」，失败时旧产物原地不动。
//
// 做法：emptyOutDir=false 让 Vite 只写入新文件（文件名带 content hash，不会覆盖旧 bundle），
// 成功后再删掉 index.html 不再引用的旧 hash 文件。
//
// 用法：node scripts/build.mjs   （等价 npm run build）
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'web', 'dist');
const tmp = path.join(root, '.tmp-esbuild');
// esbuild 的 writeFile 不建父目录：目录不存在时它静默退回 stdin 模式，绕行就失效了
fs.mkdirSync(tmp, { recursive: true });

const r = spawnSync(process.execPath, [path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--config', 'web/vite.config.ts'], {
  cwd: root,
  stdio: 'inherit',
  // esbuild 临时文件放到项目内：绕开 DSH 托管 Temp 目录的句柄竞争（见文件头）
  env: { ...process.env, TEMP: tmp, TMP: tmp },
});
if (r.status !== 0) {
  console.error('\n✗ build failed — dist untouched, server keeps serving the previous bundle');
  process.exit(r.status ?? 1);
}

// 构建成功：清掉 index.html 不再引用的旧 hash 产物
if (fs.existsSync(dist)) {
  const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
  const keep = new Set([...html.matchAll(/assets\/([\w.-]+\.(?:js|css))/g)].map((m) => m[1]));
  const assets = path.join(dist, 'assets');
  let removed = 0;
  for (const f of fs.readdirSync(assets)) {
    if (!keep.has(f)) { fs.rmSync(path.join(assets, f), { force: true }); removed += 1; }
  }
  console.log(`✓ dist current: ${[...keep].join(', ')}${removed ? ` (removed ${removed} stale)` : ''}`);
}
