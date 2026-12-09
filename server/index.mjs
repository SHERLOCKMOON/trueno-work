// server/index.mjs — 入口。一个 Node 进程 = API + SSE + 托管前端静态产物 + 公开页。
import './env.mjs';
import express from 'express';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { router, publicRouter } from './routes.mjs';
import { seedIfNeeded } from './seed.mjs';
import { resetStaleRunning } from './db.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8787);
const WEB_DIST = path.join(__dirname, '..', 'web', 'dist');

const app = express();
app.disable('x-powered-by');
// 上限 8mb 而不是 256kb：在线编辑存版本要整份提交文件集，校验器允许的上限是 12 个文件 × 400KB ≈ 4.8MB，
// 256kb 会让"合法但偏大"的保存被解析器以 413 拒掉——而 413 发生在路由之前，用户看不到是哪个文件太大。
// 想只在存版本路由放宽做不到：body-parser 看 req._body，全局解析器先跑过后路由级解析器直接空转，
// 所以只能在这里放宽。其它路由的入参都很小（prompt ≤4000 字），放宽不改变它们的实际内存占用。
app.use(express.json({ limit: '8mb' }));

// API 在 /api；公开页 /view/:slug 在根下（routes.mjs 的 publicRouter）
app.use('/api', router);
app.use('/', publicRouter);
if (existsSync(WEB_DIST)) {
  app.use(express.static(WEB_DIST, { index: 'index.html', maxAge: '1h' }));
  app.get(/^(?!\/api\/|\/view\/).*/, (_req, res) => res.sendFile(path.join(WEB_DIST, 'index.html')));
} else {
  app.get('/', (_req, res) => res.type('text').send('TruenoWork API is running. Build the web app with `npm run build` (or run `npm run dev:web` for the Vite dev server on :5173).'));
}

app.use((err, _req, res, _next) => {
  console.error('[error]', err);
  res.status(err.status || 500).json({ error: err.message || 'internal error' });
});

await seedIfNeeded();
await resetStaleRunning();
app.listen(PORT, () => {
  console.log(`[atoms] listening on http://localhost:${PORT}  (provider: ${process.env.DEEPSEEK_API_KEY ? 'deepseek' : 'gateway'})`);
});
