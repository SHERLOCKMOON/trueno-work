import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 前端构建产物交给 Express 托管（server/index.mjs）。不做 SSR：key 只存在服务端，
// 前端是纯静态 SPA，部署时只需一个 Node 进程。
export default defineConfig({
  root: __dirname,
  // 相对路径：部署在 IP:端口 / 子路径下都能用
  base: './',
  plugins: [react()],
  build: {
    outDir: `${__dirname}/dist`,
    // 不让 Vite 在 transform 之前清空 dist：失败时线上产物要原地不动。
    // 旧 hash 产物的清理由 scripts/build.mjs 在构建成功后做。
    emptyOutDir: false,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:8787',
    },
  },
});
