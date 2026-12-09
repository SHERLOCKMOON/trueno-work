// server/publish.mjs — 公开页的壳。失败时用纯静态 HTML，不依赖任何前端资源。
export function renderPublicPage(title, message) {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Atoms Demo</title>
<style>body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;background:#0f1115;color:#e6e8ee}
.box{max-width:420px;text-align:center;padding:40px}h1{font-size:20px;margin:0 0 8px}p{color:#9aa1b4;font-size:14px;margin:0}</style></head>
<body><div class="box"><h1>${esc(title)}</h1><p>${esc(message)}</p></div></body></html>`;
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
