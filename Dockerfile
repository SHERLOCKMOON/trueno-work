# syntax=docker/dockerfile:1
# 单阶段构建：这个应用不需要编译 native 模块，pi 与 vite 都是纯 JS，
# 所以分 build/run 两阶段只会让上传体积更大（node_modules 要拷两次）。直接装好再瘦身。

FROM node:22-bookworm-slim

WORKDIR /app

# 依赖先于源码拷贝：改代码不触发重装依赖
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

# 构建前端只需要 vite（devDependency），单独装一次再删掉，避免把 vite 留在运行镜像里
# npm run build 走 scripts/build.mjs（TEMP 指到项目内 + 成功后才清旧 hash），所以这一个文件要进构建期；
# 它依赖 web/ 和 node_modules/，都在 /app 下，路径按脚本自身位置解析，不受 WORKDIR 影响。
COPY scripts/build.mjs ./scripts/build.mjs
COPY web/ ./web/
RUN npm install --no-save --no-audit --no-fund vite @vitejs/plugin-react typescript \
 && npm run build \
 && rm -rf node_modules/vite node_modules/@vitejs node_modules/esbuild node_modules/rollup node_modules/@rollup node_modules/@rolldown node_modules/@esbuild \
 && rm -rf .tmp-esbuild scripts

COPY server/ ./server/
# 其余 scripts/ 不进镜像：那是本地闸门与 e2e（check-syntax / e2e-browser / smoke-*），server 运行时不引用它们，
# 而且 smoke-* 会直接调内核打模型，不该出现在生产容器里。build.mjs 是唯一例外，构建完随 scripts/ 一起删。

# 数据目录必须落在挂载点上，否则容器重建即丢 SQLite（见 server/db.mjs 的 ATOMS_DATA_DIR）
ENV NODE_ENV=production \
    PORT=8787 \
    ATOMS_DATA_DIR=/app/data
RUN mkdir -p /app/data && chown -R node:node /app

USER node
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server/index.mjs"]
