// scripts/e2e-race.mjs — 竞速模式的端到端冒烟（纯 REST：fetch + SSE，不起浏览器）。
// 和 e2e-save-edit.mjs 不同：那条要验证"在线编辑"的 UI 路径所以开 headless Chrome；这里要验证的是
// "两条 lane 真的并行跑、事件真的交织、结果真的落两个版本、pick 真的翻转"——全是服务端可观测的契约，
// 浏览器只会给 2×50s 的真实生成再加一层不稳定性，不值。
// 花费：一次完整的 2-lane 竞速（两条 lane 各一轮 build，真 token）。所以只跑一次，不循环、不重试。
// 用法：node scripts/e2e-race.mjs [baseUrl]   默认 http://localhost:8787
// 会建临时项目并在结束时删除。
import { writeFileSync, mkdirSync } from 'node:fs';

const BASE = process.argv[2] || 'http://localhost:8787';
// j 永不抛：非 JSON 响应返回 { status, body:null, text }，让断言 FAIL 并照常走到 finally 删项目，而不是炸在 try 外留下孤儿项目。
const j = async (r) => {
  const text = await r.text();
  try { return { status: r.status, body: JSON.parse(text) }; } catch { return { status: r.status, body: null, text }; }
};
const post = (url, body) => fetch(BASE + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(j);
const get = (url) => fetch(BASE + url).then(j);

let pass = 0, fail = 0;
const results = [];
function check(name, ok, detail = '') {
  results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  ok ? pass++ : fail++;
}

// 刻意选最小 build：目标是让两条 lane 尽快跑完（省 token / 省时间），比的是"并行 + 落库 + pick"这条链路，
// 不是生成质量。也不能用"把标题改成蓝色"这类 edit——新项目 current_version=0，edit 模式没有基线文件。
const PROMPT = '一个只有标题和一句口号的极简落地页';

const t0 = Date.now();
const stamp = () => `[${((Date.now() - t0) / 1000).toFixed(1)}s]`;

const created = await post('/api/projects', { name: '__e2e_race__', prompt: PROMPT });
check('create temp project', created.status === 201, `status ${created.status}`);
const id = created.body.project.id;
console.log(`${stamp()} project ${id}`);

try {
  // 竞速开始前 current_version 必须是 0（新项目）；竞速本身不能动它。
  const before = (await get(`/api/projects/${id}`)).body.project;
  check('current_version is 0 before race', before.current_version === 0, `cv=${before.current_version}`);

  const tRace = Date.now();
  const res = await fetch(`${BASE}/api/projects/${id}/race`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: PROMPT }),
  });
  check('race → 200 event-stream', res.status === 200 && /text\/event-stream/.test(res.headers.get('content-type') || ''), `status ${res.status} ct=${res.headers.get('content-type')}`);
  console.log(`${stamp()} race stream open`);

  // 消费 SSE。记录每个事件的 (lane, type, t)，用来断言交织：两条 lane 的首个工具事件都早于对方的最后一个事件。
  const events = [];
  const laneFirst = { A: Infinity, B: Infinity };
  const laneLast = { A: -Infinity, B: -Infinity };
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let firstEventAt = null;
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
        let ev;
        try { ev = JSON.parse(line.slice(5).trim()); } catch { continue; }
        const now = Date.now();
        if (firstEventAt === null) { firstEventAt = now; console.log(`${stamp()} first event: ${ev.type}`); }
        events.push(ev);
        if (ev.type === 'race_lane') {
          laneFirst[ev.lane] = Math.min(laneFirst[ev.lane], now);
          laneLast[ev.lane] = Math.max(laneLast[ev.lane], now);
        }
        // ev.mode 是 turnMode 的"设计师归属信号"（只有 [选中元素 …] 前缀才是 'design'，否则 undefined 被 JSON 丢掉），不是 build/edit。
        if (ev.type === 'intent') console.log(`${stamp()} intent=${ev.intent} design-mode=${ev.mode ?? '-'}`);
        if (ev.type === 'race_done') console.log(`${stamp()} race_done: ${JSON.stringify(ev.lanes.map((l) => [l.lane, l.version, Math.round(l.durationMs / 100) / 10 + 's', l.error]))}`);
      }
    }
  }
  const wall = Date.now() - tRace;
  console.log(`${stamp()} stream closed after ${(wall / 1000).toFixed(1)}s, ${events.length} events`);

  // 1. 流的结构：start → intent → race_lane* → race_done → done
  const types = events.map((e) => e.type);
  check('first event is start', types[0] === 'start', `first=${types[0]}`);
  check('intent emitted exactly once (not per lane)', types.filter((t) => t === 'intent').length === 1, `count=${types.filter((t) => t === 'intent').length}`);
  const iDone = types.indexOf('race_done');
  check('race_done present and before final done', iDone >= 0 && types.lastIndexOf('done') > iDone, `race_done@${iDone} lastDone@${types.lastIndexOf('done')}`);
  check('no top-level error event', !types.includes('error'), types.includes('error') ? JSON.stringify(events.find((e) => e.type === 'error')) : '');

  // 2. 两条 lane 都有事件，而且交织（并行，不是串行）：A 的首个 lane 事件早于 B 的最后一个，反之亦然。
  const laneEv = events.filter((e) => e.type === 'race_lane');
  const lanesSeen = [...new Set(laneEv.map((e) => e.lane))].sort();
  check('both lanes emitted events', lanesSeen.join(',') === 'A,B', `lanes=${lanesSeen.join(',')}`);
  const interleaved = laneFirst.A < laneLast.B && laneFirst.B < laneLast.A;
  check('lane streams interleave (parallel, not serial)', interleaved, `A=[${((laneFirst.A - tRace) / 1000).toFixed(1)}s..${((laneLast.A - tRace) / 1000).toFixed(1)}s] B=[${((laneFirst.B - tRace) / 1000).toFixed(1)}s..${((laneLast.B - tRace) / 1000).toFixed(1)}s]`);
  // 并行的硬证据：墙钟时间明显小于两条 lane 时长之和。
  const doneEv = events.find((e) => e.type === 'race_done');
  const sumLane = doneEv.lanes.reduce((s, l) => s + l.durationMs, 0);
  check('wall time < sum of lane durations (ran concurrently)', wall < sumLane, `wall=${(wall / 1000).toFixed(1)}s sum=${(sumLane / 1000).toFixed(1)}s`);
  const toolEv = laneEv.filter((e) => e.ev?.type === 'tool_end');
  check('both lanes ran tools', new Set(toolEv.map((e) => e.lane)).size === 2, `tool_end per lane: A=${toolEv.filter((e) => e.lane === 'A').length} B=${toolEv.filter((e) => e.lane === 'B').length}`);

  // 3. race_done 的内容
  check('race_done has 2 lanes', doneEv?.lanes?.length === 2, `n=${doneEv?.lanes?.length}`);
  check('race_done lanes are A and B', doneEv?.lanes?.map((l) => l.lane).join(',') === 'A,B', JSON.stringify(doneEv?.lanes?.map((l) => l.lane)));
  check('race_done lanes have no error', doneEv?.lanes?.every((l) => l.error === null), JSON.stringify(doneEv?.lanes?.map((l) => l.error)));
  check('race_done lanes carry numeric versions', doneEv?.lanes?.every((l) => Number.isInteger(l.version)), JSON.stringify(doneEv?.lanes?.map((l) => l.version)));

  // 4. 竞速不动 current_version；落了两个带 lane 的版本；一条 kind:'race' 消息；用户消息只落一次
  const after = (await get(`/api/projects/${id}`)).body;
  // project.versions 是元数据（不含 files，rowToVersionMeta）；files 要按 n 单独取。
  const versions = after.project.versions;
  const laneVersionsFull = await Promise.all(versions.filter((v) => v.lane).map((v) => get(`/api/projects/${id}/versions/${v.n}`).then((r) => r.body.version)));
  check('current_version still 0 after race (pick decides)', after.project.current_version === 0, `cv=${after.project.current_version}`);
  check('project idle after race', after.project.status === 'idle');
  const laneVersions = versions.filter((v) => v.lane);
  check('two lane versions recorded', laneVersions.length === 2 && laneVersions.map((v) => v.lane).sort().join(',') === 'A,B', JSON.stringify(laneVersions.map((v) => [v.n, v.lane])));
  check('version numbers in DB match race_done', laneVersions.map((v) => v.n).sort().join(',') === doneEv.lanes.map((l) => l.version).sort().join(','), `db=${laneVersions.map((v) => v.n).join(',')} done=${doneEv.lanes.map((l) => l.version).join(',')}`);
  check('lane versions have files & index.html', laneVersionsFull.length === 2 && laneVersionsFull.every((v) => v.files && v.files['index.html'] && Object.keys(v.files).length >= 1), JSON.stringify(laneVersionsFull.map((v) => Object.keys(v.files || {}).length)));
  const raceMsg = after.messages.filter((m) => m.role === 'assistant' && m.kind === 'race');
  check('one assistant/race message', raceMsg.length === 1, `count=${raceMsg.length}`);
  check('race message carries prompt + 2 lanes', raceMsg[0]?.content?.prompt === PROMPT && raceMsg[0]?.content?.lanes?.length === 2);
  check('user prompt persisted once', after.messages.filter((m) => m.role === 'user').length === 1, `user=${after.messages.filter((m) => m.role === 'user').length} (create does not persist a user message)`);
  const raceLaneMsgs = after.messages.filter((m) => m.kind === 'race_lane');
  check('lane events persisted as kind:race_lane (deltas skipped)', raceLaneMsgs.length > 0 && raceLaneMsgs.every((m) => !['text_delta', 'thinking_delta', 'tool_start', 'done'].includes(m.content?.ev?.type)), `count=${raceLaneMsgs.length} types=${[...new Set(raceLaneMsgs.map((m) => m.content?.ev?.type))].join(',')}`);

  // 5. pick 翻转 current_version；文件回到主工作区；落 kind:'race_pick'
  const target = laneVersionsFull.find((v) => v.lane === 'B');
  const pk = await post(`/api/projects/${id}/race/${target.n}/pick`, {});
  check('pick → 200', pk.status === 200, `status ${pk.status} ${pk.body?.error || ''}`);
  check('pick flips current_version to lane B', pk.body?.project?.current_version === target.n, `cv=${pk.body?.project?.current_version} expected=${target.n}`);
  check('pick echoes version with lane', pk.body?.version?.n === target.n && pk.body?.version?.lane === 'B', `n=${pk.body?.version?.n} lane=${pk.body?.version?.lane}`);
  const files = await get(`/api/projects/${id}/files`);
  check('picked files seeded into main workspace', JSON.stringify(Object.keys(files.body?.files || {}).sort()) === JSON.stringify(Object.keys(target.files).sort()), `keys=${Object.keys(files.body?.files || {}).join(',')}`);
  const pv = await fetch(`${BASE}/api/projects/${id}/preview`).then((r) => r.text());
  check('preview renders the picked lane', pv.length > 200 && pv.includes('<html'), `len=${pv.length}`);
  const final = (await get(`/api/projects/${id}`)).body;
  const pickMsg = final.messages.filter((m) => m.role === 'assistant' && m.kind === 'race_pick');
  check('assistant/race_pick recorded', pickMsg.length === 1 && pickMsg[0].content?.version === target.n && pickMsg[0].content?.lane === 'B', `count=${pickMsg.length}`);
  check('project still idle after pick', final.project.status === 'idle');

  // 6. pick 之后，另一条 lane 的版本仍在（没被删）：对比卡刷新后还能回放
  check('other lane version still present after pick', (await get(`/api/projects/${id}`)).body.project.versions.some((v) => v.lane === 'A'));

  // 时间报告
  const timing = {
    wallSec: +(wall / 1000).toFixed(1),
    firstEventSec: firstEventAt ? +((firstEventAt - tRace) / 1000).toFixed(1) : null,
    lanes: doneEv.lanes.map((l) => ({ lane: l.lane, version: l.version, sec: +(l.durationMs / 1000).toFixed(1) })),
  };
  results.push('', `timing: ${JSON.stringify(timing)}`);
} finally {
  const del = await fetch(`${BASE}/api/projects/${id}`, { method: 'DELETE' }).then((r) => r.status);
  check('temp project deleted', del === 200, `status ${del}`);
  console.log(`${stamp()} done`);
}

// 报告（写到文件再打印：PS 管道对中文不可靠）
const out = [...results, '', `e2e-race: ${pass} passed, ${fail} failed`].join('\n');
mkdirSync('.tmp-reports', { recursive: true });
writeFileSync('.tmp-reports/e2e-race.txt', out, 'utf8');
console.log(out);
process.exit(fail ? 1 : 0);
