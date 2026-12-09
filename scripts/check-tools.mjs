// 闸门：用 kernel 同一份 AGENT_TOOLS 建 session，断言 pi 实际暴露的工具恰好等于白名单。
// 为什么需要：2026-12-09 发现 allowedToolNames 不是 createAgentSession 的参数，被 SDK 静默丢弃，
// agent 实际能跑 bash（用户项目历史里有执行成功的记录）。注释写得对不等于代码做得到——这里用事实断言。
// 用法：node scripts/check-tools.mjs（需要 DEEPSEEK_API_KEY 或本地网关 key，和 server 相同；不调模型，秒级）
import { mkdirSync, rmSync } from 'node:fs';
import { createAgentSession, DefaultResourceLoader, AuthStorage, ModelRegistry, SessionManager, defineTool } from '@mariozechner/pi-coding-agent';
import { getModel } from '@mariozechner/pi-ai';
import '../server/env.mjs';
import { AGENT_TOOLS, resolveProvider, resolveThinkingLevel } from '../server/kernel.mjs';

const cwd = 'data/work/.check-tools';
mkdirSync(cwd, { recursive: true });
const cfg = resolveProvider();
// AGENT_TOOLS 里只有 read/write/edit 是 pi 内置；其余名字 kernel 用 defineTool 自定义，这里用同名 stub 占位——
// 闸门验证的是"pi 暴露的工具集 == 白名单"，不关心自定义工具的实现。
const BUILTIN = ['read', 'write', 'edit'];
const stub = (name) => defineTool({ name, description: 'stub', parameters: { type: 'object', properties: {} }, async execute() { return { ok: true }; } });
const customTools = AGENT_TOOLS.filter((n) => !BUILTIN.includes(n)).map(stub);
const sessionManager = SessionManager.inMemory(cwd);
const authStorage = AuthStorage.inMemory();
authStorage.setRuntimeApiKey(cfg.provider, cfg.apiKey);
const modelRegistry = ModelRegistry.inMemory(authStorage);
if (cfg.kind === 'newapi') {
  modelRegistry.registerProvider(cfg.provider, { name: 'stub', baseUrl: cfg.baseUrl, apiKey: cfg.apiKeyEnv, api: 'openai-completions', models: [{ id: cfg.modelId, name: cfg.modelId, reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1, maxTokens: 1 }] });
}
const resourceLoader = new DefaultResourceLoader({ cwd, agentDir: cwd + '/.pi', noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, systemPrompt: 'check-tools' });
await resourceLoader.reload();
const model = getModel(cfg.provider, cfg.modelId);
const { session } = await createAgentSession({ cwd, model, thinkingLevel: resolveThinkingLevel(), tools: [...AGENT_TOOLS], customTools, sessionManager, authStorage, modelRegistry, resourceLoader });

const registry = [...session._toolRegistry.keys()].sort();
const active = [...session.getActiveToolNames()].sort();
const expected = [...AGENT_TOOLS].sort();
const forbidden = ['bash', 'grep', 'find', 'ls'].filter((n) => registry.includes(n));
console.log('registry :', registry.join(','));
console.log('active   :', active.join(','));
console.log('expected :', expected.join(','));
const ok = JSON.stringify(registry) === JSON.stringify(expected) && JSON.stringify(active) === JSON.stringify(expected) && forbidden.length === 0;
session.dispose();
rmSync(cwd, { recursive: true, force: true });
if (!ok) {
  console.error(forbidden.length ? `FAIL: forbidden tools exposed: ${forbidden.join(',')}` : 'FAIL: tool registry does not match AGENT_TOOLS');
  process.exit(1);
}
console.log('OK: agent tool registry == AGENT_TOOLS, no shell tools');

// 第二层：运行中的服务。进程内探针测的是"同样的参数在 pi 里得到什么"，这一层测的是"生产进程实际交给了模型什么"。
// 只有本进程跑过至少一次 turn 才有观测值，所以作为 e2e 末尾的断言而不是启动前置条件。
if (process.argv.includes('--live')) {
  const base = process.env.ATOMS_URL || 'http://127.0.0.1:8787';
  const h = await (await fetch(base + '/api/health')).json();
  console.log('live /api/health tools:', JSON.stringify(h.tools), 'toolsOk:', h.toolsOk);
  if (h.toolsOk !== true) {
    console.error('FAIL: live server tool set does not match AGENT_TOOLS (or no turn has run yet)');
    process.exit(1);
  }
  console.log('OK: live server exposes exactly AGENT_TOOLS');
}
