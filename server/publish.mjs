// server/publish.mjs — 公开页的平台层：署名条 + 失败页。
// 这里的字符串是服务端唯一一处品牌文案（前端那份在 web/brand.ts，是 TS，服务端不引）。两份都只有名字和一句话，
// 改品牌时要一起改——刻意不做成读前端构建产物的 JSON：那会让 server 启动依赖 web/dist 存在。
export const BRAND = 'TruenoWork';
export const TAGLINE = '说一句，应用就出来了';

/** 公开页底部的署名条。
 *  两层隔离，缺一不可：
 *  1. 宿主元素的每一条样式都写成内联 !important —— 宿主自己是 body 的直接子元素，应用里的
 *     `body>*:not(h1){display:none!important}` 这种规则照样能命中它，普通内联样式打不过带 !important 的样式表规则。
 *     浏览器实测抓到过：宿主 display 变 none、尺寸 0×0。内联 !important 是作者样式里优先级最高的一级，一定赢。
 *  2. 内容放进 shadow DOM —— 挡住 `* { color:transparent }` 这类通配规则；宿主 all:initial 切断继承。
 *  位置固定在右下：不抢应用的视觉中心，也不像 Lovable 那样贴底整条（会把应用自己的底栏盖住）。 */
export function renderCreditBar({ homeHref = '/' } = {}) {
  // HOST_STYLE 单独一行：e2e-credit.mjs 和 probe-publish.mjs 都按这个串的前缀断言，改样式先改测试期望。
  const HOST_STYLE = 'all:initial!important;position:fixed!important;right:14px!important;bottom:14px!important;z-index:2147483647!important;display:block!important;visibility:visible!important;opacity:1!important;width:auto!important;height:auto!important;margin:0!important;padding:0!important;border:0!important;background:none!important;transform:none!important;pointer-events:auto!important';
  return `<!-- ${BRAND} 署名条：宿主内联 !important + shadow DOM，应用样式影响不到 -->
<div id="__tw_credit" style="${HOST_STYLE}"></div>
<script>(function(){var h=document.getElementById('__tw_credit');if(!h)return;var s=h.attachShadow({mode:'open'});
s.innerHTML='<style>:host{all:initial}@media print{:host{display:none}}a{all:unset;box-sizing:border-box;display:inline-flex;align-items:center;gap:7px;padding:6px 12px 6px 10px;border-radius:999px;background:rgba(255,255,255,.92);color:#1c1917;font:500 12px/1 system-ui,-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;letter-spacing:.01em;box-shadow:0 1px 2px rgba(0,0,0,.08),0 4px 14px rgba(0,0,0,.10);border:1px solid rgba(0,0,0,.06);cursor:pointer;text-decoration:none;transition:box-shadow .15s ease,transform .15s ease;-webkit-tap-highlight-color:transparent}a:hover{box-shadow:0 2px 4px rgba(0,0,0,.08),0 8px 24px rgba(0,0,0,.14);transform:translateY(-1px)}a:focus-visible{outline:2px solid #b94008;outline-offset:2px}svg{width:14px;height:14px;flex:none}b{font-weight:600}i{font-style:normal;opacity:.55;margin:0 1px}</style><a href="${esc(homeHref)}" target="_blank" rel="noopener" title="用 ${esc(TAGLINE)} —— 在 ${esc(BRAND)} 里做自己的应用"><svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M9.5 1.5 3 9h4l-.5 5.5L13 7H9l.5-5.5Z" fill="#b94008"/></svg><span><b>${esc(BRAND)}</b><i>·</i>${esc(TAGLINE)}</span></a>';
})();</script>`;
}

/** 公开页完整文档：应用的 HTML + 署名条。署名条插在 </body> 前；应用没有 </body> 就追加在末尾。 */
export function renderPublicApp(appHtml, opts) {
  const credit = renderCreditBar(opts);
  if (/<\/body>/i.test(appHtml)) return appHtml.replace(/<\/body>/i, `${credit}\n</body>`);
  return appHtml + credit;
}

/** 失败态外壳（404 等）。纯静态、不依赖前端资源、不读主题：公开页的访客没选过皮肤，给中性深色即可。 */
export function renderPublicPage(title, message) {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · ${esc(BRAND)}</title>
<style>body{font-family:system-ui,-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;background:#0f1318;color:#f0f4f8}
.box{max-width:420px;text-align:center;padding:40px}h1{font-size:20px;margin:0 0 8px}p{color:#a9b4c2;font-size:14px;margin:0}a{color:#fb923c;font-size:13px;text-decoration:none;display:inline-block;margin-top:16px}a:hover{text-decoration:underline}</style></head>
<body><div class="box"><h1>${esc(title)}</h1><p>${esc(message)}</p><a href="/">用 ${esc(TAGLINE)} —— ${esc(BRAND)}</a></div></body></html>`;
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
