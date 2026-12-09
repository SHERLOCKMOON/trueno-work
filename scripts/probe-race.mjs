// scripts/probe-race.mjs — 验证「竞速模式」的服务端契约（纯 REST + fetch，不起浏览器）。
// 和 probe-save-edit.mjs 同理：路由的边界（404 / 409 / 400 / pick 语义 / lane 列）用 fetch 就能逐条钉死。
// 但竞速路由本身一定要调模型（两条 lane 各一轮 build，约 2×50s、真 token），所以本探针把断言分成两层：
//   A. 零 token：404 / 400 / pick 的 404 与 409 / versions 列表带 lane / 非竞速版本 lane === null。
//      其中 lane 版本用 POST /versions 存不出来（那条路不带 lane），所以直接复用 e2e-race 留下的
//      项目——没有就跳过 pick 相关断言并明确打印 SKIP，而不是假装通过。
//   B. 花 token（默认不开，RACE_PROBE_LIVE=1 才跑）：真跑一次竞速，验证 409 锁、race_done 结构、pick 翻转 current_version。
//      默认不开是因为它和 e2e-race.mjs 覆盖同一件事，没必要花两遍钱。
// 用法：node scripts/probe-race.mjs [baseUrl]   默认 http://localhost:8787
// 会建临时项目并在结束时删除；不带 RACE_PROBE_LIVE 时全程不调用模型。
import { writeFileSync, mkdirSync } from 'node:fs';

const BASE = process.argv[2] || 'http://localhost:8787';
const LIVE = process.env.RACE_PROBE_LIVE === '1';
// j 永不抛：非 JSON 响应（比如误打到了 SSE 流）返回 { status, text }，让断言 FAIL 并照常走到 finally 删项目，
// 而不是在 try 外炸掉、留下一个带活竞速的孤儿项目（第一次跑就踩了这个坑）。
const j = async (r) => {
  const text = await r.text();
  try { return { status: r.status, body: JSON.parse(text) }; } catch { return { status: r.status, body: null, text }; }
};
const post = (url, body) => fetch(BASE + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(j);
const get = (url) => fetch(BASE + url).then(j);

let pass = 0, fail = 0, skip = 0;
const results = [];
function check(name, ok, detail = '') {
  results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  ok ? pass++ : fail++;
}
function skipCheck(name, why) {
  results.push(`SKIP  ${name}  — ${why}`);
  skip++;
}

const HTML = '<!doctype html><html><head><title>t</title></head><body><h1>hi</h1></body></html>';

/** 消费一条 SSE 流直到结束，返回全部事件（帧以空行分隔，和 web/api.ts 的解析方式一致）。 */
async function readSse(res, onEvent) {
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      const frame = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      for (const line of frame.split('\n')) {
        if (!line.startsWith('data:')) continue;
        try { onEvent(JSON.parse(line.slice(5).trim())); } catch { /* 半截 JSON 跳过 */ }
      }
    }
  }
}

// 建临时项目
const created = await post('/api/projects', { name: '__probe_race__', prompt: 'probe' });
check('create temp project', created.status === 201, `status ${created.status}`);
const id = created.body.project.id;

try {
  // ---------- A. 零 token 的契约 ----------
  // 1. 404：项目不存在
  const r404 = await post('/api/projects/nope-nope/race', { prompt: '做一个页面' });
  check('race → 404 on unknown project', r404.status === 404, `status ${r404.status}`);
  // 注意顺序：未知项目 + 空 prompt 也必须是 404（和 /run 一致：先找项目再校验 body），否则前端把"项目没了"显示成"请输入需求"。
  const r404b = await post('/api/projects/nope-nope/race', {});
  check('race → 404 beats 400 (project lookup first)', r404b.status === 404, `status ${r404b.status}`);

  // 2. 400：空 prompt（不能用模型来告诉我"你没写需求"）。
  //    不要拿非字符串（如 42）当反例：路由和 /run 一样用 String(...) 强转，42 会被当成合法 prompt 真跑一轮竞速（花 token）。
  for (const [label, body] of [['missing prompt', {}], ['empty prompt', { prompt: '' }], ['blank prompt', { prompt: '   \n ' }]]) {
    const r = await post(`/api/projects/${id}/race`, body);
    check(`race → 400 on ${label}`, r.status === 400, `status ${r.status} ${r.body?.error || ''}`);
  }
  check('project still idle after rejected race', (await get(`/api/projects/${id}`)).body.project.status === 'idle');

  // 3. pick 的 404 / 409
  const p404 = await post(`/api/projects/nope-nope/race/1/pick`, {});
  check('pick → 404 on unknown project', p404.status === 404, `status ${p404.status}`);
  const p404b = await post(`/api/projects/${id}/race/999/pick`, {});
  check('pick → 404 on missing version', p404b.status === 404, `status ${p404b.status} ${p404b.body?.error || ''}`);

  // 非竞速版本不能被 pick：它已经是普通时间线的一員，pick 语义是"从候选里选"，对它没有意义。
  const saved = await post(`/api/projects/${id}/versions`, { files: { 'index.html': HTML } });
  check('save a normal version (v1)', saved.status === 201 && saved.body?.version?.n === 1, `status ${saved.status} n=${saved.body?.version?.n}`);
  const p409 = await post(`/api/projects/${id}/race/1/pick`, {});
  check('pick → 409 on non-race version', p409.status === 409 && /not a race lane/.test(p409.body?.error || ''), `status ${p409.status} ${p409.body?.error || ''}`);

  // 4. versions 列表带 lane 字段；非竞速版本 lane === null（不是 undefined——前端类型是 Lane | null）
  //    GET /projects/:id 回 { project, messages }，project.versions 内嵌了一份元数据（含 lane）；/versions 是同一份数据的独立入口。两处都验。
  const vs = await get(`/api/projects/${id}/versions`);
  const v1 = vs.body?.versions?.find((v) => v.n === 1);
  check('versions list exposes lane', vs.status === 200 && 'lane' in (v1 || {}), `keys=${Object.keys(v1 || {}).join(',')}`);
  check('non-race version has lane === null', v1?.lane === null, `lane=${JSON.stringify(v1?.lane)}`);
  const proj = await get(`/api/projects/${id}`);
  check('project payload embeds versions with lane', Array.isArray(proj.body?.project?.versions) && proj.body.project.versions.some((v) => v.n === 1 && v.lane === null), `n=${proj.body?.project?.versions?.length}`);
  check('project payload has messages array', Array.isArray(proj.body?.messages));

  // 5. pick 之后 current_version 不变（上面那次 409 不能有副作用）
  check('current_version untouched after rejected pick', proj.body.project.current_version === 1, `cv=${proj.body.project.current_version}`);

  if (!LIVE) {
    skipCheck('409 while a race is running', 'needs a live race (RACE_PROBE_LIVE=1); covered by e2e-race.mjs');
    skipCheck('pick flips current_version', 'needs a lane version (RACE_PROBE_LIVE=1); covered by e2e-race.mjs');
  } else {
    // ---------- B. 真跑一次竞速 ----------
    const t0 = Date.now();
    const stamp = () => `[${((Date.now() - t0) / 1000).toFixed(1)}s]`;
    let inFlight = true;
    const events = [];
    const race = await fetch(`${BASE}/api/projects/${id}/race`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: '把标题改成蓝色，并加一句口号' }),
    });
    check('race → 200 event-stream', race.status === 200 && /text\/event-stream/.test(race.headers.get('content-type') || ''), `status ${race.status}`);
    const done = readSse(race, (ev) => events.push(ev)).then(() => { inFlight = false; });
    // 竞速进行中：同一项目的 run / race / restore / pick 都必须 409。等首个事件到达再打，确保 racing 已置位。
    await new Promise((r) => { const t = setInterval(() => { if (events.length || !inFlight) { clearInterval(t); r(); } }, 20); });
    if (!inFlight) {
      skipCheck('409 while a race is running', 'race finished before the probe could race it (unexpectedly fast)');
    } else {
      const st = (await get(`/api/projects/${id}`)).body.project.status;
      check('project status is running during race', st === 'running', `status=${st}`);
      const a = await post(`/api/projects/${id}/run`, { prompt: 'x' });
      check('run → 409 while racing', a.status === 409, `status ${a.status}`);
      const b = await post(`/api/projects/${id}/race`, { prompt: 'x' });
      check('race → 409 while racing', b.status === 409, `status ${b.status}`);
      const c = await post(`/api/projects/${id}/versions/1/restore`, {});
      check('restore → 409 while racing', c.status === 409, `status ${c.status}`);
      const d = await post(`/api/projects/${id}/versions`, { files: { 'index.html': HTML } });
      check('save version → 409 while racing', d.status === 409, `status ${d.status}`);
      const e = await fetch(`${BASE}/api/projects/${id}`, { method: 'DELETE' });
      check('delete → 409 while racing', e.status === 409, `status ${e.status}`);
    }
    await done;
    console.log(`${stamp()} race stream closed, ${events.length} events`);

    const laneEv = events.filter((ev) => ev.type === 'race_lane');
    const lanesSeen = [...new Set(laneEv.map((ev) => ev.lane))].sort();
    check('both lanes emitted events', lanesSeen.join(',') === 'A,B', `lanes=${lanesSeen.join(',')}`);
    const doneEv = events.find((ev) => ev.type === 'race_done');
    check('race_done present', !!doneEv);
    check('race_done has 2 lanes', doneEv?.lanes?.length === 2, `n=${doneEv?.lanes?.length}`);
    check('race_done lanes carry versions', doneEv?.lanes?.every((l) => typeof l.version === 'number'), JSON.stringify(doneEv?.lanes?.map((l) => [l.lane, l.version])));
    check('top-level done present', events.some((ev) => ev.type === 'done'));

    const after = await get(`/api/projects/${id}`);
    const afterVs = (await get(`/api/projects/${id}/versions`)).body.versions;
    check('current_version unchanged by race', after.body.project.current_version === 1, `cv=${after.body.project.current_version}`);
    check('project idle after race', after.body.project.status === 'idle');
    const withLane = afterVs.filter((v) => v.lane);
    check('two lane versions recorded', withLane.length === 2 && withLane.map((v) => v.lane).sort().join(',') === 'A,B', JSON.stringify(withLane.map((v) => [v.n, v.lane])));
    const raceMsg = after.body.messages.filter((m) => m.role === 'assistant' && m.kind === 'race');
    check('one assistant/race message', raceMsg.length === 1, `count=${raceMsg.length}`);
    const userMsgs = after.body.messages.filter((m) => m.role === 'user');
    check('user prompt persisted exactly once (createProject stores none)', userMsgs.length === 1, `user messages=${userMsgs.length}`);

    // pick 翻转 current_version，并把文件 seed 回主工作区
    const target = afterVs.find((v) => v.lane === 'B');
    const pk = await post(`/api/projects/${id}/race/${target.n}/pick`, {});
    check('pick → 200 { project, version }', pk.status === 200 && pk.body?.project?.current_version === target.n && pk.body?.version?.lane === 'B', `status ${pk.status} cv=${pk.body?.project?.current_version} lane=${pk.body?.version?.lane}`);
    check('picked version echoed', pk.body?.version?.n === target.n, `n=${pk.body?.version?.n}`);
    const files = await get(`/api/projects/${id}/files`);
    check('picked files seeded into main workspace', JSON.stringify(Object.keys(files.body?.files || {}).sort()) === JSON.stringify(Object.keys(target.files).sort()), `keys=${Object.keys(files.body?.files || {}).join(',')}`);
    const pickMsg = (await get(`/api/projects/${id}`)).body.messages.filter((m) => m.role === 'assistant' && m.kind === 'race_pick');
    check('assistant/race_pick recorded', pickMsg.length === 1 && pickMsg[0].content?.version === target.n, `count=${pickMsg.length}`);
    // 再 pick 同一个：current_version 已是它，幂等（不报错、不推进）
    const again = await post(`/api/projects/${id}/race/${target.n}/pick`, {});
    check('re-pick same lane is idempotent', again.status === 200 && again.body?.project?.current_version === target.n, `status ${again.status}`);
    console.log(`${stamp()} live race section done`);
  }
} finally {
  const del = await fetch(`${BASE}/api/projects/${id}`, { method: 'DELETE' }).then((r) => r.status);
  check('temp project deleted', del === 200, `status ${del}`);
}

// 报告（写到文件再打印：PS 管道对中文不可靠）
const out = [...results, '', `probe-race: ${pass} passed, ${fail} failed, ${skip} skipped${LIVE ? ' (live)' : ' (no model calls)'}`].join('\n');
mkdirSync('.tmp-reports', { recursive: true });
writeFileSync('.tmp-reports/probe-race.txt', out, 'utf8');
console.log(out);
process.exit(fail ? 1 : 0);
