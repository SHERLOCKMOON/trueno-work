// scripts/e2e-no-version.mjs — 「agent 空跑一轮、没产出文件」时用户看到什么（核心链路顺滑度）。
// 修之前的症状：转圈结束 → 什么都没有。没版本、没报错、没一句话（no_version 事件前端没有归约，走 default 被丢掉）。
// 要证的是：
//   1. 流式阶段出现一枚虚线气泡，标签「没产出新版本」，正文是服务端给的文案；
//   2. 没有红色错误卡（这不是"出错"，不该按错误渲染）；
//   3. 轮次正常收尾：停止按钮消失、输入框可用、没有残留的转圈。
// 怎么不花 token 地触发：CDP Fetch 域拦掉 POST …/run，返回一段手写的 SSE（start → intent → no_version → done）。
// 只拦浏览器这一跳，server 完全不知道有过这一轮——所以这个脚本证不到"落库后刷新还在"，
// 那一半由 server/routes.mjs 的 no_version 分支负责（形状与门卫回复相同，渲染走 ChatPanel 同一行）。
// 用法：node scripts/e2e-no-version.mjs  （需要 Chrome；server 跑在 :8787；**不调模型**）
import { launch, api, sleep } from './lib/cdp.mjs';
import { noVersionReply } from '../server/intent.mjs';

const BASE = process.env.BASE || 'http://127.0.0.1:8787';
const j = api(BASE);
const results = [];
const check = (ok, label, extra = '') => { results.push({ ok, label }); console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${extra ? '  ' + extra : ''}`); };
let projId = null;
let b = null;

// 直接用服务端函数生成垫片里的文案（intent.mjs 不碰 DB/模型，import 无副作用）：手抄一份的话，文案一改，
// 这里测的就变成"旧文案还能渲染"，而真正要钉的是"服务端此刻的文案原样到了气泡里"。
const TEXT = noVersionReply('');

try {
  // 先种一个版本：否则工作台一打开就自动发首轮（auto-first-turn），输入框还没等我们点就已在跑。
  const c = await j('POST', '/api/projects', { name: '__e2e_no_version__', prompt: 'probe' });
  projId = c.body.project.id;
  const HTML = '<!doctype html><html lang="zh"><head><title>空产出探针</title></head><body><h1>已有应用</h1><button id="b">点我</button></body></html>';
  const v = await j('POST', `/api/projects/${projId}/versions`, { files: { 'index.html': HTML }, summary: 'seed' });
  if (v.status >= 300) throw new Error('seed version failed ' + v.status + ' ' + JSON.stringify(v.body));

  b = await launch({ port: 9342, tag: 'e2e-no-version', base: BASE });
  const { evaluate, waitFor } = b;

  // 为什么在页面里包 fetch、而不用 CDP 的 Fetch 域：Fetch.requestPaused 是事件，共享传输层（lib/cdp.mjs）
  // 的 onmessage 没有它的 case，没人回 fulfillRequest 请求就永远挂着；为这一个脚本去改共享层不划算。
  // 页面内垫片走的是 React 代码真实读的那条路（res.body.getReader() + TextDecoder），断言面一样。
  const shim = `(() => {
    const orig = window.fetch.bind(window);
    const enc = new TextEncoder();
    window.__nv = { hit: 0, aborted: 0 };
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (!/\\/run$/.test(url)) return orig(input, init);
      window.__nv.hit += 1;
      const events = ${JSON.stringify([
        { type: 'intent', intent: 'edit', reason: 'probe', source: 'rule' },
        { type: 'no_version', error: '', text: TEXT },
        { type: 'done', durationMs: 1200 },
      ])};
      const stream = new ReadableStream({
        async start(controller) {
          for (const e of events) {
            if (init?.signal?.aborted) { window.__nv.aborted += 1; controller.close(); return; }
            controller.enqueue(enc.encode('data: ' + JSON.stringify(e) + '\\n\\n'));
            await new Promise((r) => setTimeout(r, 350));
          }
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };
  })()`;

  await b.navigate(`${BASE}/#/p/${projId}`);
  check(await waitFor(`document.querySelector('.stage-body iframe') !== null`, 15000), '工作台打开，预览 iframe 存在');
  await evaluate(shim);
  check((await evaluate(`typeof window.__nv`)) === 'object', 'fetch 垫片已装上');

  const type = async (text) => evaluate(`(() => { const t = document.querySelector('.composer textarea'); if (!t) return false; const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(t, ${JSON.stringify(text)}); t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  check(await type('把标题换成蓝色'), '输入一句话');
  check(await waitFor(`(() => { const b = document.querySelector('.btn-send'); return b && !b.disabled; })()`, 3000), '发送按钮可用');
  check(await evaluate(`document.querySelector('.btn-send').click(); true`), '点发送');

  // 流式中：no_version 帧到达后气泡出现。
  check(await waitFor(`document.querySelector('.live-turn .bubble.guarded') !== null`, 8000), '空产出后出现虚线气泡');
  const tag = await evaluate(`document.querySelector('.live-turn .guard-tag')?.textContent ?? null`);
  check(tag === '没产出新版本', '标签写「没产出新版本」（不是"没听明白"，不怪用户）', JSON.stringify(tag));
  const body = await evaluate(`document.querySelector('.live-turn .bubble.guarded .bubble-text')?.textContent ?? ''`);
  check(body.includes('当前应用没有变化') && body.includes('换个说法'), '正文是服务端文案：说明应用没变 + 下一步', body.slice(0, 40));
  check((await evaluate(`document.querySelector('.live-turn .bubble-text')?.textContent ?? ''`)).includes('不会被改坏'), '文案里的"不会被改坏"原样到达');
  const cards = await evaluate(`[...document.querySelectorAll('.live-turn .activity, .live-turn [data-kind="error"]')].map((e) => e.className + '|' + e.textContent.slice(0, 30))`);
  check(!cards.some((x) => /error/i.test(x)), '没有红色错误卡', JSON.stringify(cards));
  // 此刻不查转圈：done 帧还没到，进行中的转圈是正确行为。"没有残留"放到收尾之后断言。

  // 收尾：done 之后 finally 置 done、400ms 后 load() 把 done 的 live 撤掉（重复渲染的修复点：撤之前每轮的活动卡/气泡会在列表里画两遍）。
  // 垫片不落库，所以这里的回放气泡是 0 个——真服务端会是 1 个（上面已断言它出现过，所以 0 表示"撤掉了"而不是"没出现过"）。
  check(await waitFor(`document.querySelector('.btn-stop') === null && document.querySelector('.btn-send') !== null`, 10000), '轮次收尾：停止按钮消失、发送按钮回来');
  check(await waitFor(`document.querySelector('.composer textarea') !== null && !document.querySelector('.composer textarea').disabled`, 3000), '输入框恢复可用');
  check(await waitFor(`document.querySelector('.live-turn') === null && document.querySelector('.thinking') === null`, 8000), '收尾后 done 的 live 被撤（否则每轮实时区与回放画两遍）、没有残留的转圈');
  check((await evaluate(`[...document.querySelectorAll('.bubble.guarded')].filter((b) => b.textContent.includes('这一轮没有产出新版本')).length`)) === 0, '空产出气泡没有残留在页面上', 'count=' + (await evaluate(`document.querySelectorAll('.bubble.guarded').length`)));
  check((await evaluate(`window.__nv.hit`)) === 1, '垫片只拦到这一次 /run（没有重试风暴）', 'hit=' + (await evaluate(`window.__nv.hit`)));

  // 应用没被动过：版本列表仍是 1 个版本、预览还是种下去的内容。
  const p = await j('GET', `/api/projects/${projId}`);
  check(p.body.project.current_version === 1 && p.body.project.versions.length === 1, '项目仍只有 1 个版本（空产出不产生版本）', `cv=${p.body.project.current_version} n=${p.body.project.versions.length}`);
} catch (e) {
  check(false, 'unexpected error', e?.message || String(e));
} finally {
  b?.close();
  if (projId) {
    // 删除可能撞 409（项目仍在 running 的极短窗口）：最多等 10 × 2s，别把临时项目留在用户列表里。
    let d = { status: 0 };
    for (let i = 0; i < 10 && d.status !== 200; i++) { d = await j('DELETE', `/api/projects/${projId}`); if (d.status !== 200) await sleep(2000); }
    check(d.status === 200, '临时项目已删除', 'status ' + d.status);
  }
  const passed = results.filter((r) => r.ok).length;
  console.log(`\ne2e-no-version: ${passed} passed, ${results.length - passed} failed`);
  process.exit(results.every((r) => r.ok) ? 0 : 1);
}
