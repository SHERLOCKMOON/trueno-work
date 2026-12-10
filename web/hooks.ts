// web/hooks.ts — 工作台的状态中枢。所有 SSE 事件在这里归约成 UI 状态，组件只读。
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, runStream } from './api';
import type { Project, Message, Files, Validation, RunEvent, TurnMode, Lane, RaceLaneResult } from './types';

export type Activity =
  | { kind: 'plan'; stage: 'brief' | 'architecture'; title: string; items: string[]; at: number }
  // mode 挂在工具卡自身（而不是一个全局"当前模式"）：回放时每张卡自己知道归属，刷新后"设计师"卡不会变回"工程师"。
  | { kind: 'tool'; id: string; tool: string; args: Record<string, unknown>; status: 'running' | 'ok' | 'error'; at: number; mode?: TurnMode }
  | { kind: 'validate'; validation: Validation; at: number }
  | { kind: 'retry'; attempt: number; maxAttempts: number; error: string; at: number }
  | { kind: 'error'; message: string; at: number };

/** 一条竞速 lane 的实时状态：只保留"最近一条文本 / 当前工具 / 是否结束"——两列并排时塞不下完整活动卡。 */
export type LaneLive = {
  /** 模型回复的实时拼接（text_delta）。 */
  text: string;
  /** 最近一次 tool_start 的工具名；tool_end 后清空。 */
  tool: string | null;
  /** 工具调用次数（比活动卡更紧凑的"在干活"信号）。 */
  toolCount: number;
  done: boolean;
  error: string | null;
};

/** 当前这一轮的实时状态（活动卡 + 思考流 + 回复流），完成后折叠成一条 assistant 消息。 */
export type LiveTurn = {
  startedAt: number;
  activities: Activity[];
  /** 模型推理（DeepSeek reasoning_content）的实时拼接；不落库，刷新后消失。 */
  thinking: string;
  text: string;
  done: boolean;
  /** 门卫判定（有值时本轮要么没跑 agent，要么只答不改）；UI 据此显示"没动手"的说明。 */
  intent?: import('./types').Intent;
  /** true = 本轮被门卫拦下，没有执行任何工具。 */
  guarded?: boolean;
  /** 本轮工作模式（design = 点选元素后说话）；intent 事件先到，tool_start 时复制进工具卡。 */
  mode?: TurnMode;
  /** 竞速轮次才有：两条 lane 各自的实时状态；race_done 后 result 有值。 */
  race?: { lanes: Record<Lane, LaneLive>; result: RaceLaneResult[] | null };
};

const emptyLane = (): LaneLive => ({ text: '', tool: null, toolCount: 0, done: false, error: null });
const emptyRace = () => ({ lanes: { A: emptyLane(), B: emptyLane() }, result: null });

export function useProject(id: string | null) {
  const [project, setProject] = useState<Project | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [files, setFiles] = useState<Files>({});
  const [validation, setValidation] = useState<Validation | null>(null);
  const [viewingVersion, setViewingVersion] = useState<number | null>(null); // null = current
  const [live, setLive] = useState<LiveTurn | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    if (!id) return;
    setLoadError(null);
    try {
      const [{ project: p, messages: m }, f] = await Promise.all([api.getProject(id), api.getFiles(id)]);
      setProject(p);
      setMessages(m);
      setFiles(f.files);
      setValidation(f.validation);
      setViewingVersion(null);
      // 进程重启后 status 可能停在 running（SSE 断了）；前端以消息流为准，这里不恢复 live
      if (p.status === 'running') setProject({ ...p, status: 'idle' });
      // 流自然结束的轮次（done=true）：服务端已把本轮事件/版本落库，上面拉回来的 messages 就是它的回放，实时区可以撤了。
      // 不撤的后果是本轮的活动卡和气泡在列表里画两遍（实时一份 + 回放一份），直到切换项目——e2e-no-version 抓到。
      // 只撤 done 的：用户点"停止"时流被掐断、done 没到，服务端却还在跑并会在之后落库；此时保留实时区，用户至少看得到已收到的部分。
      setLive((L) => (L?.done ? null : L));
    } catch (e) {
      setLoadError((e as Error).message);
    }
  }, [id]);

  useEffect(() => {
    setProject(null);
    setMessages([]);
    setFiles({});
    setLive(null);
    void load();
  }, [load]);

  const handleEvent = useCallback((ev: RunEvent) => {
    setLive((L) => {
      const cur: LiveTurn = L ?? { startedAt: Date.now(), activities: [], thinking: '', text: '', done: false };
      const push = (a: Activity) => ({ ...cur, activities: [...cur.activities, a] });
      switch (ev.type) {
        case 'intent':
          return { ...cur, intent: ev.intent, mode: ev.mode };
        case 'guarded':
          // 门卫拦下：没有活动卡，文本直接进气泡；guarded 标记让气泡带"没动手"的样式。
          return { ...cur, text: ev.text, intent: ev.intent, guarded: true };
        case 'answered':
          return { ...cur, text: cur.text + ev.text, intent: 'question' };
        case 'plan':
          return push({ kind: 'plan', stage: ev.stage, title: ev.title, items: ev.items, at: Date.now() });
        case 'tool_start': {
          const a: Activity = { kind: 'tool', id: `${ev.tool}:${String((ev.args as { path?: string })?.path ?? '')}`, tool: ev.tool, args: ev.args, status: 'running', at: Date.now(), mode: cur.mode };
          return { ...cur, activities: [...cur.activities, a] };
        }
        case 'tool_end': {
          // 关闭最早的、同名的 running 卡（并发时 end 不带 path，按 FIFO 配对）
          let closed = false;
          const next = cur.activities.map((a) => {
            if (!closed && a.kind === 'tool' && a.status === 'running' && a.tool === ev.tool) { closed = true; return { ...a, status: ev.isError ? 'error' as const : 'ok' as const }; }
            return a;
          });
          return { ...cur, activities: next };
        }
        case 'thinking_delta':
          return { ...cur, thinking: cur.thinking + ev.delta };
        case 'text_delta':
          return { ...cur, text: cur.text + ev.delta };
        case 'validate':
          return push({ kind: 'validate', validation: ev.validation, at: Date.now() });
        case 'retry':
          return push({ kind: 'retry', attempt: ev.attempt, maxAttempts: ev.maxAttempts, error: ev.error, at: Date.now() });
        case 'error':
          return push({ kind: 'error', message: ev.message, at: Date.now() });
        case 'no_version':
          // 走气泡而不是红色错误卡：这不是"出错"，是"这轮没有结果"。文案由服务端给（和落库的是同一句），刷新前后一致。
          // intent 必须清掉：本轮前面已收到 intent 事件（live.intent = 'edit'），不清的话标签会写成"没动手 · 开始修改"（e2e 抓到）。
          return { ...cur, text: ev.text, guarded: true, intent: undefined };
        case 'race_lane': {
          // 只动被点名的 lane，另一条原样保留；race 不存在时（理论上 race_lane 先于任何 start 到达）建一份空的。
          const race = cur.race ?? emptyRace();
          const L = race.lanes[ev.lane] ?? emptyLane();
          const e = ev.ev;
          if (e.type === 'text_delta') return { ...cur, race: { ...race, lanes: { ...race.lanes, [ev.lane]: { ...L, text: L.text + e.delta } } } };
          if (e.type === 'tool_start') return { ...cur, race: { ...race, lanes: { ...race.lanes, [ev.lane]: { ...L, tool: e.tool, toolCount: L.toolCount + 1 } } } };
          if (e.type === 'tool_end') return { ...cur, race: { ...race, lanes: { ...race.lanes, [ev.lane]: { ...L, tool: null } } } };
          if (e.type === 'error') return { ...cur, race: { ...race, lanes: { ...race.lanes, [ev.lane]: { ...L, error: e.message, done: true } } } };
          if (e.type === 'validate') return { ...cur, race: { ...race, lanes: { ...race.lanes, [ev.lane]: { ...L, tool: null } } } };
          // 其余（plan/thinking_delta/retry）对两列并排的紧凑视图没有增量信息，不进状态。
          return cur;
        }
        case 'race_done':
          return { ...cur, done: true, race: { lanes: cur.race?.lanes ?? emptyRace().lanes, result: ev.lanes } };
        case 'version':
          setProject((p) => (p ? { ...p, current_version: ev.version, status: 'idle' } : p));
          void api.getFiles(id!, ev.version).then((f) => { setFiles(f.files); setValidation(f.validation); setViewingVersion(null); }).catch(() => {});
          return cur;
        case 'done':
          return { ...cur, done: true };
        default:
          return cur;
      }
    });
  }, [id]);

  const send = useCallback(async (prompt: string, opts?: { race?: boolean }) => {
    if (!id || !prompt.trim() || abortRef.current) return;
    const ac = new AbortController();
    abortRef.current = ac;
    setProject((p) => (p ? { ...p, status: 'running' } : p));
    const base = { startedAt: Date.now(), activities: [], thinking: '', text: '', done: false };
    // 竞速轮次：live 一开始就带 race（两列"运行中"立刻出现），而不是等第一个 race_lane 事件才冒出来。
    setLive(opts?.race ? { ...base, race: emptyRace() } : base);
    setMessages((m) => [...m, { role: 'user', kind: 'text', content: { text: prompt }, created_at: Date.now() }]);
    try {
      await runStream(id, prompt, handleEvent, ac.signal, opts?.race ? 'race' : 'run');
    } catch (e) {
      if ((e as Error).name !== 'AbortError') handleEvent({ type: 'error', message: (e as Error).message });
    } finally {
      abortRef.current = null;
      setProject((p) => (p ? { ...p, status: 'idle' } : p));
      // 流已关闭：标记 done。live 不在这里撤——撤的动作归 load()（见上），要等服务端落库的消息拉回来才能换。
      setLive((L) => (L ? { ...L, done: true } : L));
      setTimeout(() => void load(), 400);
    }
  }, [id, handleEvent, load]);

  const stop = useCallback(() => abortRef.current?.abort(), []);

  const viewVersion = useCallback(async (n: number | null) => {
    if (!id) return;
    if (n === null) { setViewingVersion(null); void load(); return; }
    const f = await api.getFiles(id, n);
    setFiles(f.files);
    setValidation(f.validation);
    setViewingVersion(n);
  }, [id, load]);

  return { project, messages, files, validation, viewingVersion, live, loadError, send, stop, reload: load, viewVersion };
}