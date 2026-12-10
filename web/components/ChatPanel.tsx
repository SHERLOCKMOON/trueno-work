// web/components/ChatPanel.tsx — 左栏：消息流（用户气泡 / assistant 版本卡 / 回放的活动卡）+ 输入框。
import { useEffect, useRef, useState } from 'react';
import type { Lane, Message, RaceLaneResult, Intent, TurnMode } from '../types';
import type { LiveTurn } from '../hooks';
import { ActivityCard } from './ActivityCard';
import { Markdown } from './Markdown';
import type { PickedElement } from './PreviewPane';
import { describeLocation, type Location } from '../locate';

/** 门卫判定 → 用户看得懂的短标签。措辞是产品文案：说"没动手"而不是"拒绝"，说"不清楚"而不是"非法"。 */
const INTENT_LABEL: Record<Intent, string> = {
  build: '开始搭建',
  edit: '开始修改',
  question: '只回答，没改代码',
  unclear: '没听明白要做什么',
  off_scope: '超出平台范围',
};

/** 虚线气泡上方那枚小标签的文案。没有 intent 的 guarded 消息 = 空产出（服务端 noVersionReply），不是门卫拦的。 */
function guardTag(intent: Intent | undefined, stopped?: boolean) {
  if (stopped) return '已停止';
  return intent ? `没动手 · ${INTENT_LABEL[intent]}` : '没产出新版本';
}

type Props = {
  projectName: string;
  messages: Message[];
  live: LiveTurn | null;
  running: boolean;
  /** 已点停止、服务端还在打断 agent 并收尾：此时没有可再 abort 的流，按钮要禁用并说明"在停"。 */
  stopping: boolean;
  /** opts.race = 竞速发送：同一句 prompt 并行跑 A/B 两条 lane。 */
  onSend: (text: string, opts?: { race?: boolean }) => void;
  onStop: () => void;
  onRename: (name: string) => void;
  /** 用户在预览里点选的元素（附在下次发送的 prompt 里）；null = 没有 */
  picked: PickedElement | null;
  onClearPick: () => void;
  /** 选中元素在源码里的位置（父组件用 locateElement 算好传进来）。这里只展示不计算：定位规则只活在 web/locate.ts 一处。 */
  pickedLocation?: Location | null;
  /** 点 chip 上的定位 → 中栏切到代码并跳到那一行。 */
  onJumpToSource?: () => void;
  /** 回放的竞速卡上点「对比 A|B」：让中栏切到竞速对比视图。 */
  onCompare?: () => void;
};

/** 「调整架构」把架构原文带回输入框的模板；用户只填最后一行「我的要求」。 */
export function adjustTemplate(title: string, items: string[]): string {
  return [
    `调整架构「${title}」——保留合理部分，按我的要求改：`,
    ...items.map((it) => `- ${it}`),
    '',
    '我的要求：',
  ].join('\n');
}

function fmtTime(ts: number) {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** 把元素描述压成一行、agent 能直接 grep 的上下文 */
export function pickContext(el: PickedElement): string {
  const bits = [`<${el.tag}>`, el.path];
  if (el.attrs) bits.push(el.attrs);
  if (el.text) bits.push(`文本"${el.text}"`);
  return `[选中元素 ${bits.join(' · ')}]`;
}

export function ChatPanel({ projectName, messages, live, running, stopping, onSend, onStop, onRename, picked, onClearPick, pickedLocation, onJumpToSource, onCompare }: Props) {
  const [text, setText] = useState('');
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(projectName);
  // 竞速开关：开着时下一次发送走 /race（两条 lane 并行）。发完自动关——竞速是"这一句我想多看一个方案"的临时选择，
  // 不是常驻模式；忘了关会让后面每一句都花双倍 token。
  const [raceMode, setRaceMode] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const stickBottom = useRef(true);

  useEffect(() => { setNameDraft(projectName); }, [projectName]);

  // 自动滚动：用户没往上翻时才贴底（否则读历史时被拽走很烦）
  useEffect(() => {
    const el = listRef.current;
    if (!el || !stickBottom.current) return;
    el.scrollTop = el.scrollHeight;
  }, [messages, live]);

  const onScroll = () => {
    const el = listRef.current;
    if (!el) return;
    stickBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
  };

  const submit = () => {
    const t = text.trim();
    if (!t || running) return;
    // 选中元素作为前缀而不是拼进用户文本：用户气泡里只显示他打的话，元素上下文由 agent 消费。
    onSend(picked ? `${pickContext(picked)}\n${t}` : t, raceMode ? { race: true } : undefined);
    setText('');
    setRaceMode(false);
    onClearPick();
  };

  // 「调整架构」：把模板填进输入框并把光标放到「我的要求：」后面，用户接着写就行。
  // 运行中不给用：agent 正在按这份架构写文件，此刻"调整"会让人以为能拦住它。
  const adjustPlan = (title: string, items: string[]) => {
    const t = adjustTemplate(title, items);
    setText(t);
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(t.length, t.length);
    });
  };

  // 把 DB 消息渲染成列表；连续 event 消息合并为一张活动卡组（回放）。
  // intent 事件也落库（为了回放时恢复本轮的 mode），但它自己不渲染——所以这里按组扫一遍：
  // 遇到 intent 记下 mode，后面的工具卡就带上它（设计模式的卡刷新后仍显示"设计师"）。
  const rows: React.ReactNode[] = [];
  let group: Message[] = [];
  const flushGroup = (key: string) => {
    if (!group.length) return;
    let mode: TurnMode | undefined;
    const tagged = group.map((m) => {
      if (m.role === 'event' && m.kind === 'intent') mode = (m.content as { mode?: TurnMode }).mode;
      return { m, mode };
    });
    rows.push(
      <div key={key} className="activity-group">
        {tagged.map(({ m, mode: mm }, i) => (m.role === 'event' ? <ActivityCard key={i} a={toActivity(m, mm)} onAdjust={running ? undefined : adjustPlan} /> : null))}
      </div>,
    );
    group = [];
  };
  messages.forEach((m, i) => {
    if (m.role === 'event') { group.push(m); return; }
    flushGroup(`g${i}`);
    if (m.role === 'user') {
      rows.push(<div key={`u${i}`} className="bubble user"><div className="bubble-text">{m.content.text}</div><span className="time">{fmtTime(m.created_at)}</span></div>);
    } else if (m.kind === 'version') {
      const v = m.content;
      rows.push(
        <div key={`v${i}`} className={`bubble assistant version ${v.validation.ok ? '' : 'has-errors'}`}>
          <div className="version-head"><span className="tag">v{v.version}</span>{v.summary}</div>
          {!v.validation.ok && <ul className="inline-errors">{v.validation.errors.map((e, j) => <li key={j}>{e}</li>)}</ul>}
          <span className="time">{fmtTime(m.created_at)}</span>
        </div>,
      );
    } else if (m.kind === 'text' && m.content.text) {
      // guarded = 服务端明确"没动手"的消息，两类：门卫拦下（agent 没跑，带 intent）、空产出（agent 跑了但没写出文件，不带 intent）。
      // 都用小标签说明是哪一类：否则用户以为 AI 只是懒得改。
      const tag = m.content.guarded ? <span className="guard-tag">{guardTag(m.content.intent, m.content.stopped)}</span> : null;
      rows.push(<div key={`a${i}`} className={`bubble assistant${m.content.guarded ? ' guarded' : ''}`} data-intent={m.content.intent}>{tag}<div className="bubble-text"><Markdown text={m.content.text} /></div><span className="time">{fmtTime(m.created_at)}</span></div>);
    } else if (m.kind === 'race') {
      rows.push(<div key={`r${i}`} className="bubble assistant race-card"><RaceCard lanes={m.content.lanes} onCompare={onCompare} /></div>);
    } else if (m.kind === 'race_pick') {
      const pick = m.content;
      const cur = pick.version;
      rows.push(
        <div key={`rp${i}`} className="bubble assistant race-pick-card">
          <span className="tag">v{cur}</span> 已采用竞速方案 {pick.lane ?? ''}，后续生成以它为基线
          <span className="time">{fmtTime(m.created_at)}</span>
        </div>,
      );
    }
  });
  flushGroup('g-end');

  return (
    <aside className="panel chat">
      <header className="chat-head">
        {editingName ? (
          <form onSubmit={(e) => { e.preventDefault(); onRename(nameDraft.trim() || projectName); setEditingName(false); }}>
            <input autoFocus value={nameDraft} onChange={(e) => setNameDraft(e.target.value)} maxLength={80} />
          </form>
        ) : (
          <button className="project-name" title="重命名" onClick={() => setEditingName(true)}>{projectName}</button>
        )}
      </header>

      <div className="chat-list" ref={listRef} onScroll={onScroll}>
        {rows.length === 0 && !live && (
          <div className="empty-chat">
            <h2>描述你想要的应用</h2>
            <p>例如：「一个番茄钟，25 分钟工作、5 分钟休息，记录今天完成的番茄数」</p>
          </div>
        )}
        {rows}
        {live && <LiveView live={live} onAdjust={running ? undefined : adjustPlan} />}
      </div>

      <form className="composer" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        {picked && (
          <div className="pick-chip">
            <span className="pick-chip-tag">&lt;{picked.tag}&gt;</span>
            <code>{picked.path}</code>
            {picked.text && <span className="pick-chip-text">{picked.text}</span>}
            {/* 定位：找到 → 可点按钮跳到源码行；找不到 → 灰字说明原因（脚本生成的元素源码不在 HTML 里）。
                绝不在找不到时显示一个猜测的行号：错的行号比没有行号更伤信任。 */}
            {pickedLocation?.kind === 'found' && onJumpToSource && (
              <button type="button" className="pick-chip-loc" onClick={onJumpToSource} title={`点击跳到 ${pickedLocation.file} 第 ${pickedLocation.line} 行（${pickedLocation.how}）`}>
                {pickedLocation.file}:{pickedLocation.line} ↘
              </button>
            )}
            {pickedLocation?.kind === 'none' && (
              <span className="pick-chip-noloc" title="这个元素在 HTML 源码里没有对应的标签">{describeLocation(pickedLocation)}</span>
            )}
            <button type="button" className="pick-chip-x" onClick={onClearPick} title="移除">×</button>
          </div>
        )}
        <textarea
          ref={inputRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); }
          }}
          placeholder={running ? (live?.race ? '竞速中（A / B 两条方案并行）…' : '生成中…') : raceMode ? '竞速：同一句需求并行出 A / B 两个方案，发完后对比再选' : '描述需求，Enter 发送，Shift+Enter 换行'}
          rows={2}
          disabled={running}
        />
        {running ? (
          // 点了停止之后按钮不是消失而是变成禁用的"正在停止…"：服务端打断 agent、丢弃产出、落"已停止"是异步的，
          // 这几百毫秒里直接消失会让输入框看着能用了、实际再发一句会撞 409。
          <button type="button" className="btn-stop" onClick={onStop} disabled={stopping}>
            {stopping ? '正在停止…' : '停止'}
          </button>
        ) : (
          <>
            {/* 竞速开关放在发送键旁边而不是 textarea 里：textarea 在手机上本来就得省着用，一个 chip 会挤掉一行输入。 */}
            <button
              type="button"
              className={`btn-race-toggle ${raceMode ? 'on' : ''}`}
              aria-pressed={raceMode}
              title="竞速：同一句需求并行生成 A / B 两个方案，对比后选一个（消耗双倍 token）"
              onClick={() => setRaceMode((v) => !v)}
            >竞速</button>
            <button type="submit" className="btn-send" disabled={!text.trim()}>{raceMode ? '竞速发送' : '发送'}</button>
          </>
        )}
      </form>
    </aside>
  );
}

/** 回放的竞速结果卡：两条 lane 各一行（字母 / 版本 / 摘要 / 耗时），失败的那条标出来；「对比 A|B」打开中栏的并排预览。 */
function RaceCard({ lanes, onCompare }: { lanes: RaceLaneResult[]; onCompare?: () => void }) {
  return (
    <div className="race-card-body">
      <div className="race-card-title">竞速结果</div>
      {(['A', 'B'] as Lane[]).map((lane) => {
        const r = lanes.find((x) => x.lane === lane);
        return (
          <div key={lane} className={`race-card-row ${r?.error ? 'is-error' : ''}`}>
            <span className="race-letter">{lane}</span>
            {r?.version != null && <span className="tag">v{r.version}</span>}
            <span className="race-card-summary">{r ? (r.error || r.summary || '（无摘要）') : '（无结果）'}</span>
            {r && !r.error && <span className="race-card-time">{(r.durationMs / 1000).toFixed(1)}s</span>}
          </div>
        );
      })}
      <button type="button" className="btn-ghost small" onClick={onCompare} disabled={!onCompare}>对比 A|B</button>
    </div>
  );
}

/** 进行中的竞速在左栏的紧凑进度条：两列各一个状态点 + 当前工具 + 工具次数。完整进度在中栏的 RacePanel。 */
function RaceLiveStrip({ live }: { live: LiveTurn }) {
  const lanes = live.race?.lanes;
  if (!lanes) return null;
  return (
    <div className="race-strip">
      {(['A', 'B'] as Lane[]).map((lane) => {
        const L = lanes[lane];
        return (
          <span key={lane} className={`race-strip-lane ${L.error ? 'is-error' : L.done ? 'is-done' : ''}`}>
            <span className={`dot ${L.error ? 'error' : L.done ? 'ok' : 'running'}`} />
            <b>{lane}</b>
            {L.error ? '失败' : L.done ? '完成' : L.tool ? `调用 ${L.tool}` : L.toolCount ? `${L.toolCount} 次工具` : '思考中'}
          </span>
        );
      })}
    </div>
  );
}

/** 当前轮次的实时渲染：思考流 → 活动卡逐个出现 → assistant 文本流式追加。 */
function LiveView({ live, onAdjust }: { live: LiveTurn; onAdjust?: (title: string, items: string[]) => void }) {
  return (
    <div className="live-turn">
      {live.race && <RaceLiveStrip live={live} />}
      {live.thinking && <ThinkingBlock live={live} />}
      {live.activities.map((a, i) => <ActivityCard key={i} a={a} onAdjust={onAdjust} />)}
      {live.text && (
        <div className={`bubble assistant streaming${live.guarded ? ' guarded' : ''}`} data-intent={live.intent}>
          {live.guarded && <span className="guard-tag">{guardTag(live.intent)}</span>}
          <div className="bubble-text"><Markdown text={live.text} /></div>
        </div>
      )}
      {!live.done && !live.thinking && live.activities.every((a) => a.kind === 'tool' && a.status === 'running' || a.kind === 'plan') && (
        <div className="thinking"><span /><span /><span /></div>
      )}
    </div>
  );
}

/**
 * 思考流：展示模型的推理文本（DeepSeek reasoning_content）。
 * 默认展开；一旦模型开始动手（首个 tool_start）或开始回复（首个 text_delta）就自动折叠成一行，
 * 之后用户仍可手动展开回看。折叠状态由用户点击后锁定，不被后续事件覆盖。
 */
function ThinkingBlock({ live }: { live: LiveTurn }) {
  const busy = live.activities.some((a) => a.kind === 'tool') || !!live.text;
  const [userToggled, setUserToggled] = useState(false);
  const [open, setOpen] = useState(true);
  useEffect(() => {
    if (busy && !userToggled) setOpen(false);
  }, [busy, userToggled]);
  const toggle = () => { setUserToggled(true); setOpen((o) => !o); };
  return (
    <div className={`think-block${open ? ' open' : ''}`}>
      <button type="button" className="think-head" onClick={toggle} aria-expanded={open}>
        <span className="chev">{open ? '▾' : '▸'}</span>
        {live.done ? '思考过程' : '思考中…'}
        <span className="think-len">{live.thinking.length} 字符</span>
      </button>
      {/* 折叠时不卸载：文本留在 DOM 里（display:none），流式追加照常进行，展开时不用重新攒 */}
      <div className="thinking-text" hidden={!open}>{live.thinking}</div>
    </div>
  );
}

function toActivity(m: Extract<Message, { role: 'event' }>, mode?: TurnMode): import('../hooks').Activity | null {
  const ev = m.content as unknown as Record<string, unknown>;
  const at = m.created_at;
  switch (ev.type) {
    case 'plan': return { kind: 'plan', stage: ev.stage as 'brief' | 'architecture', title: String(ev.title ?? ''), items: (ev.items as string[]) ?? [], at };
    case 'tool_end': return { kind: 'tool', id: '', tool: String(ev.tool), args: {}, status: ev.isError ? 'error' : 'ok', at, mode };
    case 'validate': return { kind: 'validate', validation: ev.validation as never, at };
    case 'retry': return { kind: 'retry', attempt: Number(ev.attempt), maxAttempts: Number(ev.maxAttempts), error: String(ev.error ?? ''), at };
    case 'error': return { kind: 'error', message: String(ev.message ?? ''), at };
    // intent 事件只为回放 mode 而落库，不渲染；其余未知类型（将来 server 新加的事件）也不该变成一张空白"错误"卡。
    default: return null;
  }
}
