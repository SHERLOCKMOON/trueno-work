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
  | { role: 'assistant'; kind: 'text'; content: { text: string }; created_at: number }
  | { role: 'event'; kind: string; content: RunEvent; created_at: number };

// ---- SSE 事件（server/kernel.mjs emit 的形状）----
export type RunEvent =
  | { type: 'start'; projectId: string }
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
