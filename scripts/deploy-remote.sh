#!/usr/bin/env bash
# 远端部署脚本（在阿里云服务器上执行；由 scripts/deploy.mjs 通过 ssh 调起，也可手动跑）。
# 幂等：重复执行 = 更新代码 + 重启。每步失败即停（set -euo pipefail）。
#
# 用法：sudo bash deploy-remote.sh <tar.gz 路径> [--no-docker]
#   --no-docker  跳过 docker compose，直接用 node 跑（服务器没装 docker / 镜像构建失败时的兜底）
#
# 前置：/opt/atoms/trueno_work/.env 已由 deploy.mjs 单独 scp 上去（含 DEEPSEEK_API_KEY），本脚本不碰 key。
set -euo pipefail

TAR="${1:?usage: deploy-remote.sh <tar.gz> [--no-docker]}"
MODE=docker
[[ "${2:-}" == "--no-docker" ]] && MODE=node

APP=/opt/atoms/trueno_work
DATA=/opt/atoms/data

log() { printf '\n[deploy] %s\n' "$*"; }

# ---------- 0. 环境探针 ----------
log "host: $(hostname) | $(uname -m) | $(. /etc/os-release 2>/dev/null && echo "$PRETTY_NAME")"
command -v node >/dev/null 2>&1 && log "node: $(node -v)" || log "node: NOT FOUND (docker 模式不需要宿主机 node)"
if command -v docker >/dev/null 2>&1; then
  log "docker: $(docker -v)"
  docker compose version >/dev/null 2>&1 && log "docker compose: $(docker compose version --short)" || { log "docker compose 插件缺失 → 退回 node 模式"; MODE=node; }
else
  log "docker: NOT FOUND → node 模式"; MODE=node
fi
if [[ "$MODE" == node ]] && ! command -v node >/dev/null 2>&1; then
  log "ERROR: node 模式但宿主机没有 node。装 Node 22：curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && apt-get install -y nodejs"; exit 1
fi

# ---------- 1. 解压代码（原子替换：先解到新目录，再换名） ----------
log "unpack $TAR → $APP"
mkdir -p "$DATA"
rm -rf "$APP.new" && mkdir -p "$APP.new"
tar -xzf "$TAR" -C "$APP.new" --strip-components=1
# 校验解出来的是应用根
[[ -f "$APP.new/package.json" && -f "$APP.new/server/index.mjs" ]] || { log "ERROR: tar 内容不像应用根（缺 package.json / server/index.mjs）"; exit 1; }
# .env 不在 tar 里（dockerignore/打包时排除），从旧目录保留
if [[ -f "$APP/.env" ]]; then cp "$APP/.env" "$APP.new/.env"; log "kept existing .env"; else log "WARN: $APP/.env 不存在——先 scp .env 再跑本脚本，否则 health 会显示 provider=newapi 且生成全失败"; fi

# ---------- 2. 构建 ----------
if [[ "$MODE" == docker ]]; then
  log "docker compose build（首次 3–8 分钟：拉 node:22 镜像 + npm ci + vite build）"
  (cd "$APP.new" && docker compose build --pull 2>&1 | tail -n 40)
else
  log "npm ci + build（宿主机）"
  (cd "$APP.new" && npm ci --no-audit --no-fund 2>&1 | tail -n 5 && npm run build 2>&1 | tail -n 5)
  # 运行只需要生产依赖；vite/esbuild 等构建期依赖不必留在服务器上
  (cd "$APP.new" && npm prune --omit=dev --no-audit --no-fund 2>&1 | tail -n 3)
fi

# ---------- 3. 切换 + 启动 ----------
if [[ "$MODE" == docker ]]; then
  # 旧容器先停再换目录，避免 compose 以旧 build 上下文重启
  if [[ -d "$APP" ]] && (cd "$APP" && docker compose ps -q 2>/dev/null | grep -q .); then (cd "$APP" && docker compose down 2>&1 | tail -n 3); fi
fi
if [[ -d "$APP" ]]; then rm -rf "$APP.old"; mv "$APP" "$APP.old"; log "old → $APP.old（回滚：mv 回来再 compose up）"; fi
mv "$APP.new" "$APP"
cd "$APP"

if [[ "$MODE" == docker ]]; then
  log "docker compose up -d"
  docker compose up -d 2>&1 | tail -n 5
  # bind mount 目录由 docker 以 root 建，容器内是 node(1000) → 首次写 SQLite 可能 EACCES；预先 chown
  chown -R 1000:1000 "$DATA" 2>/dev/null || true
else
  log "node 模式：先杀旧进程，再 nohup 起"
  pkill -f 'node .*server/index.mjs' 2>/dev/null || true
  sleep 1
  nohup node --no-warnings=ExperimentalWarning server/index.mjs >> "$DATA/server.log" 2>&1 &
  log "pid $! → 日志 $DATA/server.log"
fi

# ---------- 4. 本机自检（最多等 60s：容器 start-period 20s + vite 产物首屏） ----------
for i in $(seq 1 30); do
  if curl -sf localhost:8787/api/health >/dev/null 2>&1; then break; fi
  sleep 2
  [[ $i == 30 ]] && { log "ERROR: 60s 内 health 不通"; [[ "$MODE" == docker ]] && docker compose logs --tail 40; [[ "$MODE" == node ]] && tail -n 40 "$DATA/server.log"; exit 1; }
done
log "health: $(curl -s localhost:8787/api/health)"
log "GET /: HTTP $(curl -s -o /dev/null -w '%{http_code}' localhost:8787/)"
rm -f "$TAR" "$APP.old" 2>/dev/null || true
log "DONE (mode=$MODE). 对外：http://<公网IP>:8787 —— 防火墙必须放行 TCP 8787。"
