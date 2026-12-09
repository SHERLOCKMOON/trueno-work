// scripts/probe-publish.mjs — 验证公开页 /view/:slug 的平台层契约（不跑 agent，秒级，不花 token）。
// 钉的是三件事：署名条在公开页上、不在预览/缩略图上、失败页带品牌而不是旧名。
// 署名条为什么必须走 shadow DOM：生成的应用可以有 * { display:none } 这类全局规则，普通元素一定被波及。
// 用法：node scripts/probe-publish.mjs [baseUrl]   默认 http://localhost:8787
// 会在目标实例上建一个临时项目并在结束时删除；全程不调用模型。
const BASE = process.argv[2] || 'http://localhost:8787';
const j = (r) => r.json().then((b) => ({ status: r.status, body: b }));
const post = (url, body) => fetch(BASE + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(j);
const getHtml = async (url) => { const r = await fetch(BASE + url, { redirect: 'manual' }); return { status: r.status, type: r.headers.get('content-type') || '', text: await r.text() }; };

let pass = 0, fail = 0;
const results = [];
function check(name, ok, detail = '') {
  results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  ok ? pass++ : fail++;
}

// 带"敌意"CSS 的产物：全局规则会把任何普通子元素都藏掉——用来证明署名条确实没被应用样式波及。
const HTML = '<!doctype html><html><head><title>t</title></head><body><h1>hi</h1></body></html>';
const CSS = 'body>*:not(h1){display:none!important;visibility:hidden!important;position:static!important;margin:-9999px!important} *{color:transparent!important}';
const files = { 'index.html': HTML, 'styles.css': CSS, 'app.js': 'console.log(1)' };

const created = await post('/api/projects', { name: '__probe_publish__', prompt: 'probe' });
check('create temp project', created.status === 201, `status ${created.status}`);
const id = created.body.project.id;
const slug = created.body.project.slug;

try {
  const saved = await post(`/api/projects/${id}/versions`, { files });
  check('seed version', saved.status === 201, `status ${saved.status}`);

  // ---- 公开页 ----
  const pub = await getHtml(`/view/${slug}`);
  check('/view → 200 html', pub.status === 200 && /text\/html/.test(pub.type), `status ${pub.status} ${pub.type}`);
  check('credit host present', pub.text.includes('id="__tw_credit"'), 'id="__tw_credit"');
  check('credit uses shadow DOM', /attachShadow\(\{mode:'open'\}\)/.test(pub.text), 'attachShadow({mode:open})');
  check('credit host is position:fixed + all:initial (inline !important)', /all:initial!important;position:fixed!important;right:14px!important;bottom:14px!important/.test(pub.text), 'style prefix');
  const hostStyle = pub.text.match(/id="__tw_credit" style="([^"]*)"/)?.[1] || '';
  const decls = hostStyle.split(';').filter(Boolean);
  check('credit host: every declaration is !important (host is a body child, stylesheet !important would otherwise win)', decls.length >= 10 && decls.every((d) => d.trim().endsWith('!important')), `${decls.filter((d) => d.trim().endsWith('!important')).length}/${decls.length}`);
  check('credit z-index is max int', pub.text.includes('z-index:2147483647'), '2147483647');
  check('credit names the brand', pub.text.includes('<b>TruenoWork</b>'), '<b>TruenoWork</b>');
  check('credit links home', /<a href="\/" target="_blank" rel="noopener"/.test(pub.text), 'href="/" target=_blank rel=noopener');
  check('credit is before </body>', /__tw_credit[\s\S]*?<\/script>\s*<\/body>/i.test(pub.text), 'script then </body>');
  const creditIdx = pub.text.indexOf('__tw_credit');
  const appIdx = pub.text.indexOf('<h1>hi</h1>');
  check('credit after app markup', creditIdx > appIdx && appIdx > 0, `app@${appIdx} credit@${creditIdx}`);
  // 只有恰好一个署名条：防止某次改动把 renderApp 和 renderPublicApp 都插一遍
  const count = (pub.text.match(/__tw_credit/g) || []).length;
  check('credit appears once (host+script refs)', count === 2, `count ${count}`);
  // 应用内容本身没被动：署名条是追加的，不是替换
  check('app markup intact', pub.text.includes('<h1>hi</h1>') && pub.text.includes('console.log(1)'), 'h1 + js');
  check('bootstrap mode is public', /var MODE = 'public'/.test(pub.text), "MODE = 'public'");

  // ---- 预览 / 缩略图不带署名 ----
  const prev = await getHtml(`/api/projects/${id}/preview`);
  check('preview has NO credit', prev.status === 200 && !prev.text.includes('__tw_credit'), `status ${prev.status}`);
  check('preview still renders app', prev.text.includes('<h1>hi</h1>'), 'h1 present');

  // ---- 没有版本的项目 / 不存在的 slug ----
  const fresh = await post('/api/projects', { name: '__probe_publish_noversion__', prompt: 'probe' });
  const freshSlug = fresh.body.project.slug;
  const empty = await getHtml(`/view/${freshSlug}`);
  check('/view with no version → 404 branded', empty.status === 404 && empty.text.includes('TruenoWork') && !empty.text.includes('Atoms Demo'), `status ${empty.status}`);
  check('404 page links home', /<a href="\/">/.test(empty.text), 'a href=/');
  await fetch(BASE + `/api/projects/${fresh.body.project.id}`, { method: 'DELETE' });

  const missing = await getHtml(`/view/__no_such_slug__`);
  check('/view unknown slug → 404 branded', missing.status === 404 && missing.text.includes('TruenoWork'), `status ${missing.status}`);
  check('unknown-slug message echoed safely (esc)', missing.text.includes('This app does not exist.'), 'message present');

  // ---- 版本号参数 ----
  const v2 = await post(`/api/projects/${id}/versions`, { files: { ...files, 'index.html': HTML.replace('hi', 'v2') }, summary: 'v2' });
  const pinned = await getHtml(`/view/${slug}?n=1`);
  check('/view?n=1 pins old version + credit', pinned.status === 200 && pinned.text.includes('<h1>hi</h1>') && pinned.text.includes('__tw_credit'), `status ${pinned.status}`);
  check('pinned n matches saved n', v2.body?.version?.n === 2, `n=${v2.body?.version?.n}`);
} finally {
  const del = await fetch(BASE + `/api/projects/${id}`, { method: 'DELETE' });
  check('cleanup temp project', del.status === 200, `status ${del.status}`);
}

console.log(results.join('\n'));
console.log(`\n${pass} passed, ${fail} failed  (${BASE})`);
process.exit(fail ? 1 : 0);
