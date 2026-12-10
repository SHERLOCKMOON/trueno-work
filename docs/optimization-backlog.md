# 线上体验优化建议清单（实测数据驱动）

> 来源：2026-12-10 对线上实例 `http://47.243.179.110:8787` 的实测（阿里云轻量 · 香港 · 2核2G）。
> 本文档是**给实施 agent 的任务说明**：每项都写明了现状、改哪里、验收标准。
> 优先级依据是「对交付物评分的影响 ÷ 实施成本」，不是技术炫技。

---

## 实测基线（改动前的对照值）

| 指标 | 实测值 | 采集方式 |
|---|---|---|
| 首屏 HTML | 32-119ms | `Invoke-WebRequest` 3 次采样 |
| **JS 资源** | **432KB，`Content-Encoding` 为空** | 请求带 `Accept-Encoding: gzip, br`，响应头无压缩 |
| CSS 资源 | 32KB | 同上 |
| 首屏 JS 耗时 | 254-311ms | 本机到香港机房 |
| 单次生成端到端 | **20.9s**（164 thinking_delta + 162 text_delta） | POST `/api/projects/:id/run` 计时 |
| 并发 30 请求 | 30/30 成功，墙钟 121ms | 服务器本机 curl 并发 |
| 容器内存 | 143MB / 1.8GB（7.6%） | `docker stats` |
| 公开页 `/view/:slug` | 73ms | — |
| 404 处理 | 正确返回 404 | `/api/projects/nonexistent` |
| 移动端 viewport | ✅ 已配置 | `width=device-width, initial-scale=1.0` |
| **鉴权** | ❌ **无** | 匿名可列出全部项目、可调用生成 |
| **限流** | ❌ **无** | 无 `X-RateLimit` 等响应头 |
| HTTPS | ❌ 不可用（裸 IP + HTTP） | — |

---

## P0-1 · 开启 gzip 压缩

### 现状（实测证据）

```
请求头: Accept-Encoding: gzip, br
响应头: Content-Encoding: []        ← 空，没有压缩
响应体: Content-Length: 442137 (432KB)
```

服务器端确认：`grep compression server/index.mjs package.json` → **未使用 compression 中间件**。

构建产物本身已经算好了压缩后的体积（vite 日志：`gzip: 132.70 kB`），只是**传输层没用上**。

### 预期收益

432KB → 约 **132KB（压缩 70%）**，首屏 JS 耗时 311ms → 预计 ~100ms。
弱网（4G/热点）下收益更明显，这直接决定面试官点开链接的"第一眼速度"。

### 改哪里

`server/index.mjs`，在 `app.use(express.json(...))` 附近加入：

```js
import compression from 'compression';

// SSE 不能被压缩，否则流式事件会被攒在缓冲区里，用户看不到实时推进
app.use(compression({
  filter: (req, res) => {
    if (res.getHeader('Content-Type')?.includes('text/event-stream')) return false;
    return compression.filter(req, res);
  },
}));
```

`package.json` 增加依赖：`"compression": "^1.7.4"`（及其类型包如使用 TS）。

### ⚠️ 必须验证的点

**SSE 路由 `/api/projects/:id/run` 不能被压缩。** 如果压缩把它纳入了，表现是：

- 前端"思考流"不实时推进，而是**最后一次性全部出现**
- 或者卡住不动直到结束

**验收标准**：
1. `curl -H 'Accept-Encoding: gzip' -I http://<host>/assets/<hash>.js` 返回 `Content-Encoding: gzip`
2. `curl -H 'Accept-Encoding: gzip' -N http://<host>/api/projects/<id>/run -X POST ...` 仍能**逐条**收到 `data:` 行，不是攒完才吐
3. 前端实测一次生成，思考流卡片要**边生成边推进**

### 风险

低。主要风险就是上面这条 SSE 被误伤，按验收标准测一遍即可。

---

## P0-2 · 按 IP 限流（防 API 额度被刷）

### 现状（实测证据）

- `GET /api/projects` **匿名返回全部项目**，无任何鉴权
- `POST /api/projects/:id/run` **匿名可调用**，直接触发模型计费
- 响应头无任何 `X-RateLimit-*` / `Retry-After`
- 容器日志无访问控制相关输出

### 风险性质

**这不是体验问题，是真金白银的风险。**
线上链接一旦被转发、被爬虫扫到、或被安全扫描器命中，别人可以无限次触发 `DEEPSEEK_API_KEY` 计费。一夜之间烧光额度是完全现实的。

同时，多个并发请求会互相抢占模型配额，**面试官本人反而可能被限流**。

### 需求：按 IP 限流，控制生成频率

**目标不是"锁死访问"**（那会误伤面试官），而是**限制滥用节奏**：

| 接口 | 建议限额 | 理由 |
|---|---|---|
| `POST /api/projects/:id/run`（生成） | **每 IP 每分钟 3 次**，每小时 20 次 | 生成是最贵的操作，正常用户不会连点 |
| `POST /api/projects`（建项目） | 每 IP 每分钟 10 次 | 建项目本身不花钱，但防刷 |
| 其余读接口（GET） | 每 IP 每分钟 120 次 | 正常浏览不会到这个量 |

### 改哪里

建议**新建 `server/ratelimit.mjs`**，与现有模块职责对齐：

- 沿用 `server/validate.mjs` 的做法：**规则只在一个文件里实现**，routes 只调用
- 内存实现即可（单实例部署，不需要 Redis）
- 用 `Map` 存 `{ ip, count, windowStart }`，配一个定时清理（避免内存泄漏）

在 `server/routes.mjs` 的 `/run` 路由前挂中间件。

**IP 取值注意**：如果将来套了 nginx，要读 `X-Forwarded-For` 第一跳；当前是直连，用 `req.ip` 即可。**别直接信任 `X-Forwarded-For`**（可伪造），除非确认前面有可信代理。

### 超限时的响应约定

```json
HTTP 429
{ "error": "请求太频繁，请稍后再试", "retryAfter": 37 }
```
同时带 `Retry-After: 37` 响应头。

**文案要是给人看的**（公网上 HR 会看到），不要抛 `Too Many Requests` 这种机器话。

### 验收标准

1. 连续 5 次调用 `/run`（同一 IP），第 4 次开始返回 **429**，带 `Retry-After`
2. 等待窗口过去后，**恢复正常**（不是永久封禁）
3. 换一个 IP（或用 `X-Forwarded-For` 前缀模拟，仅在可信代理下）能正常访问
4. 前端对 429 有友好提示（确认 `web/api.ts` 是否处理了非 2xx，没有就补）
5. **正常用户路径不受影响**：新建项目 → 生成 → 预览 → 发布，全程无感

### 不做的事

- **不加登录/注册**（需求明确说不做）
- **不加访问口令**（会提高面试官的使用成本；本项只做频率控制）

---

## P1-1 · favicon

### 现状

`web/index.html` 的 `<head>` 里没有 `<link rel="icon">`，浏览器标签页显示默认空白图标。

### 为什么值得做

面试官通常同时开十几个标签页。没有图标 = 找不到你的 demo。
改动量几乎为零，观感收益明确。

### 改哪里

`web/index.html` 加一行 + 放一个 `web/public/favicon.svg`（或用 `brand.ts` 里的品牌色生成一个简单的几何标记）。

**验收**：浏览器标签页能看到图标（不是默认文件图标）。

---

## P1-2 · 首屏骨架屏（消除白屏）

### 现状

`index.html` 的 `<body>` 只有一个 `<div id="root"></div>`。
432KB JS 加载 + 执行完成前，用户看到的是**纯白屏**。

服务器 311ms 时问题不明显；但**面试官如果在弱网打开，白屏 2-3 秒会让用户以为"打不开"然后关掉**。

### 改哪里

在 `web/index.html` 的 `<div id="root">` **内部**放纯 HTML/CSS 的占位骨架（不要依赖 JS）：

```html
<div id="root">
  <!-- React 挂载后会整体替换，这里只负责"别让用户看见白屏" -->
  <div class="boot-skeleton">…</div>
</div>
```

骨架**内联样式**写在 `<head>` 的 `<style>` 里（避免再多一个阻塞请求）。

**注意**：现有 `index.html` 已有一段内联脚本做 `data-theme`/`data-skin` 的闪屏保护，骨架屏要**跟随它设置的皮肤/主题**，否则深色用户会看到一帧白色骨架——那比白屏更刺眼。

### 验收标准

1. 浏览器 DevTools 把网络调成 **Slow 3G**，刷新首页
2. **全程看不到纯白屏**，能看到骨架/加载态
3. JS 加载完成后骨架**无闪烁地**被真实界面替换
4. 深色主题用户**不出现白底闪烁**

---

## P2 · HTTPS（可选，有外部成本）

### 现状

裸 IP + HTTP。浏览器地址栏显示"不安全"。

### 为什么排 P2

需要买域名（~10 元/年）+ 配证书，涉及外部成本和 DNS 生效时间。
**在笔试场景下，IP + HTTP 能接受**，只是观感打折。

### 若要做

1. 买域名，A 记录指向 `47.243.179.110`（香港节点免备案，解析即生效）
2. 宿主机装 nginx + certbot，反代到 `127.0.0.1:8787`
3. **SSE 必须关缓冲**：

```nginx
location / {
    proxy_pass http://127.0.0.1:8787;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 3600s;
    add_header X-Accel-Buffering no;
}
```

---

## P3 · 生成耗时（建议保持现状）

### 实测拆解（20.9s 总耗时）

| 阶段 | 预估 |
|---|---|
| 意图分类（门卫） | ~1s |
| agent 规划（PM + 架构） | ~5s |
| 写文件 | ~10s |
| QA 校验 | ~5s |

### 可选手段

`ATOMS_THINKING` 从默认 `medium` 降到 `low` 能显著缩短耗时（见 `server/kernel.mjs:resolveThinkingLevel`）。

### 建议不做

**思考流（thinking_delta，实测 164-8738 条）是这个 demo 的核心卖点。**
为了快 5 秒牺牲"能看见 AI 在想什么"，是拿卖点换秒表——面试官评价的是产品，不是跑分。

**如果真要动**，建议做成用户可见的开关（"快速模式"），而不是全局降低。

---

## 实施顺序与估算

```
P0-1 gzip        约 30 分钟（含 SSE 回归验证）
P0-2 IP 限流      约 1 小时（含前后端联调）
P1-1 favicon     约 10 分钟
P1-2 骨架屏      约 30 分钟（含深色主题验证）
—— 到这里就足够交付 ——
P2   HTTPS       约 1 小时 + 域名成本（可选）
```

**P0 两项合计约 1.5 小时，是性价比最高的部分。**

---

## 回归验收清单（改完必须跑）

改动前后都要能过，防止优化引入退化：

- [ ] 首页能打开，显示真实界面（不是白屏、不是纯文本）
- [ ] `/api/health` 返回 `{"ok":true,"provider":"deepseek","toolsOk":true}`
- [ ] 新建项目 → 输入 prompt → **看到思考流实时推进**（不是最后一次性出现）
- [ ] 生成完成后有 `version` 事件，预览可交互
- [ ] `/view/<slug>` 公开页能打开
- [ ] 刷新页面历史消息还在（SQLite 持久化正常）
- [ ] 手机浏览器打开无需横向滚动
- [ ] 连点生成时，第 4 次开始返回 429 且有中文提示
- [ ] 等 1 分钟后恢复正常（不是永久封禁）

---

## 已知的部署环境约束（实施时别踩）

这些是 Linux 服务器专属、本地 Windows 复现不了的坑（本次部署实测踩过）：

1. **`.env` 不随 git 下来**——被 `.gitignore` 排除，clone 后必须手动创建，否则 `docker compose` 直接报 `env file /opt/atoms/.env not found` 并拒绝启动。
2. **数据目录属主**——`docker-compose.yml` 把 `../data` 挂到 `/app/data`，该目录由 root 创建，而容器以 `node`（uid 1000）运行，**写不进去**，表现为 SQLite 报 `unable to open database file` 后容器崩溃。必须 `chown -R 1000:1000 /opt/data`。
3. **`restart: unless-stopped` 未实测**——服务器重启后是否自动拉起还没有验证过。
