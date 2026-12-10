// web/types.ts — 与 server/routes.mjs 的响应形状一一对应。改后端字段时这里必须同步。

export type Validation = { ok: boolean; errors: string[]; warnings: string[] };

export type Project = {
  id: string;
  slug: string;
  name: string;
  prompt: string;
  // 与 server/db.mjs 实际写入的值一致（setProjectStatus / addVersion / 竞速路由）。之前写成 'idle'|'running'|'error'：
  // 'error' 服务端从不写，'racing' 却漏了——竞速中被重启兜底漏掉，类型检查也抓不到。
  status: 'idle' | 'running' | 'racing';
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
  /** 竞速 lane：'A' | 'B' 表示这一版是竞速候选；null = 普通轮次 / 手动保存的版本。 */
  lane: Lane | null;
};

export type Lane = 'A' | 'B';

/** 一条竞速 lane 的结果（race_done 事件 & kind:'race' 消息里的形状）。 */
export type RaceLaneResult = { lane: Lane; version: number | null; summary: string; durationMs: number; error: string | null };

export type Template = { id: string; name: string; description: string; prompt: string };

/** 成品模板（server/seed.mjs SHOWCASE 的列表形状，不含 files）。 */
export type Showcase = { id: string; name: string; description: string; prompt: string };

// ---- 消息（DB 里的 messages 表）----
export type Message =
  | { role: 'user'; kind: 'text'; content: { text: string }; created_at: number }
  | { role: 'assistant'; kind: 'version'; content: { version: number; summary: string; validation: Validation }; created_at: number }
  // intent/guarded 是 server/intent.mjs 门卫留下的：guarded=true 表示这轮没跑 agent（被拦/含糊），intent 是分类结果
  | { role: 'assistant'; kind: 'text'; content: { text: string; intent?: Intent; guarded?: boolean; stopped?: boolean }; created_at: number }
  // 竞速结果：两条 lane 各出一个候选版本，version=null 表示这条 lane 没产出文件。回放时 ChatPanel 画"对比 A|B"卡。
  | { role: 'assistant'; kind: 'race'; content: { lanes: RaceLaneResult[]; prompt: string }; created_at: number }
  // 用户采用了某条 lane：content.version 是被采用的版本号。回放时一行"已采用 A（版本 n）"。
  | { role: 'assistant'; kind: 'race_pick'; content: { version: number; lane: Lane | null }; created_at: number }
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
  | { type: 'no_version'; error: string; text: string }
  | { type: 'error'; message: string }
  // 竞速：lane 内的事件原样包一层（ev 就是上面的 RunEvent），前端按 lane 分流到各自的列。
  | { type: 'race_lane'; lane: Lane; ev: Exclude<RunEvent, { type: 'race_lane' } | { type: 'race_done' }> }
  | { type: 'race_done'; lanes: RaceLaneResult[] }
  | { type: 'done'; durationMs?: number };

export type PlanStage = 'brief' | 'architecture';
