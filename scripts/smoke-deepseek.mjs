// 一次性冒烟：用 DEEPSEEK_API_KEY 直连跑一轮生成，不经 server。
// 目的：R1（openai-completions 适配层对 deepseek 是否顺畅）之前只在本地网关路径验证过，
// 生产走的是直连，必须单独证明。用法：node --no-warnings=ExperimentalWarning scripts/smoke-deepseek.mjs
import '../server/env.mjs'; // 副作用导入：加载 .env。必须是第一个 import（ESM import 提升，见 env.mjs 注释）
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { resolveProvider, runTurn } from '../server/kernel.mjs';

const resolved = resolveProvider();
if (resolved.kind !== 'deepseek') {
  console.log('SKIP: resolveProvider 没有选到 deepseek，当前 kind=' + resolved.kind);
  process.exit(0);
}
console.log(`provider=${resolved.provider} model=${resolved.modelId}`);

const cwd = mkdtempSync(path.join(tmpdir(), 'atoms-smoke-'));
const events = [];
const t0 = Date.now();
let result;
try {
  result = await runTurn({
    projectId: 'smoke-deepseek',
    cwd,
    prompt: '一个倒计时器页面，可以设置秒数，开始/暂停/重置',
    history: [],
    emit: (e) => { e._t = ((Date.now() - t0) / 1000).toFixed(1); events.push(e); },
  });
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
const secs = ((Date.now() - t0) / 1000).toFixed(1);
const toolNames = events.filter((e) => e.type === 'tool_start').map((e) => e.tool);
console.log(`done in ${secs}s  validation.ok=${result?.validation?.ok}  files=${Object.keys(result?.files || {}).join(',')}`);
console.log(`tools=${toolNames.join(' > ')}`);
console.log(`events=${events.length}  errors=${events.filter((e) => e.type === 'error').length}  summary=${(result?.summary || '').slice(0, 80)}`);
// 思考流（DeepSeek reasoning_content → pi thinking_delta → kernel 转发）：事件数 / 字符数 / 首个事件到达秒数。
// 0 条不是失败（thinkingLevel=off 或模型没开 reasoning），但要能一眼看出来。
const think = events.filter((e) => e.type === 'thinking_delta');
console.log(`thinking_delta=${think.length} events, ${think.reduce((n, e) => n + (e.delta || '').length, 0)} chars, ${think.length ? `first at ${think[0]._t}s, last at ${think.at(-1)._t}s` : 'none'}`);
if (!result?.validation?.ok) console.log('validation=', JSON.stringify(result?.validation));
const ok = result && Object.keys(result.files).length >= 2 && result.validation?.ok && !result.error;
console.log(ok ? 'SMOKE OK' : 'SMOKE FAIL');
process.exit(ok ? 0 : 1);
