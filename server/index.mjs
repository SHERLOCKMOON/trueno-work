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
app.use(express.json({ limit: '256kb' }));

// API 在 /api；公开页 /view/:slug 在根下（routes.mjs 的 publicRouter）
app.use('/api', router);
app.use('/', publicRouter);
if (existsSync(WEB_DIST)) {
  app.use(express.static(WEB_DIST, { index: 'index.html', maxAge: '1h' }));
  app.get(/^(?!\/api\/|\/view\/).*/, (_req, res) => res.sendFile(path.join(WEB_DIST, 'index.html')));
} else {
  app.get('/', (_req, res) => res.type('text').send('Atoms Demo API is running. Build the web app with `npm run build` (or run `npm run dev:web` for the Vite dev server on :5173).'));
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
