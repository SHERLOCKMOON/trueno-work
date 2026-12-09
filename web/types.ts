// web/types.ts — 与 server/routes.mjs 的响应形状一一对应。改后端字段时这里必须同步。

export type Validation = { ok: boolean; errors: string[]; warnings: string[] };

export type Project = {
  id: string;
  slug: string;
  name: string;
  prompt: string;
  status: 'idle' | 'running' | 'error';
  current_version: number;
  created_at: number;
};

export type Files = Record<string, string>;

export type Version = {
  id: number;
  n: number;
  summary: string;
  files?: Files;
  validation: Validation;
  model: string;
  duration_ms: number;
  created_at: number;
};

export type Template = { id: string; name: string; description: string; prompt: string };

/** 成品模板（server/seed.mjs SHOWCASE 的列表形状，不含 files）。 */
export type Showcase = { id: string; name: string; description: string; prompt: string };

// ---- 消息（DB 里的 messages 表）----
export type Message =
  | { role: 'user'; kind: 'text'; content: { text: string }; created_at: number }
  | { role: 'assistant'; kind: 'version'; content: { version: number; summary: string; validation: Validation }; created_at: number }
  // intent/guarded 是 server/intent.mjs 门卫留下的：guarded=true 表示这轮没跑 agent（被拦/含糊），intent 是分类结果
  | { role: 'assistant'; kind: 'text'; content: { text: string; intent?: Intent; guarded?: boolean }; created_at: number }
  | { role: 'event'; kind: string; content: RunEvent; created_at: number };

// ---- SSE 事件（server/kernel.mjs emit 的形状 + server/intent.mjs 门卫的形状）----
export type Intent = 'build' | 'edit' | 'question' | 'unclear' | 'off_scope';
/** 本轮工作模式：design = 用户在预览里点选了元素再说话（server/intent.mjs turnMode 判定）。只影响活动卡的归属，不影响放行。 */
export type TurnMode = 'design';

export type RunEvent =
  | { type: 'start'; projectId: string }
  | { type: 'intent'; intent: Intent; reason: string; source: 'rule' | 'model' | 'fallback'; mode?: TurnMode }
  | { type: 'guarded'; intent: Intent; text: string }
  | { type: 'answered'; text: string }
  | { type: 'plan'; stage: 'brief' | 'architecture'; title: string; items: string[] }
  | { type: 'tool_start'; tool: string; args: Record<string, unknown> }
  | { type: 'tool_end'; tool: string; isError?: boolean }
  | { type: 'text_delta'; delta: string }
  | { type: 'thinking_delta'; delta: string }
  | { type: 'validate'; validation: Validation }
  | { type: 'retry'; attempt: number; maxAttempts: number; error: string }
  | { type: 'version'; version: number; summary: string; validation: Validation; durationMs: number; model: string }
  | { type: 'no_version'; error: string }
  | { type: 'error'; message: string }
  | { type: 'done'; durationMs?: number };

export type PlanStage = 'brief' | 'architecture';
