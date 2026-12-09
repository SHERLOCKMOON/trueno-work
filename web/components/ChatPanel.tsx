// web/components/ChatPanel.tsx — 左栏：消息流（用户气泡 / assistant 版本卡 / 回放的活动卡）+ 输入框。
import { useEffect, useRef, useState } from 'react';
import type { Message } from '../types';
import type { LiveTurn } from '../hooks';
import { ActivityCard } from './ActivityCard';
import type { PickedElement } from './PreviewPane';

type Props = {
  projectName: string;
  messages: Message[];
  live: LiveTurn | null;
  running: boolean;
  onSend: (text: string) => void;
  onStop: () => void;
  onRename: (name: string) => void;
  /** 用户在预览里点选的元素（附在下次发送的 prompt 里）；null = 没有 */
  picked: PickedElement | null;
  onClearPick: () => void;
};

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

export function ChatPanel({ projectName, messages, live, running, onSend, onStop, onRename, picked, onClearPick }: Props) {
  const [text, setText] = useState('');
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(projectName);
  const listRef = useRef<HTMLDivElement>(null);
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
    onSend(picked ? `${pickContext(picked)}\n${t}` : t);
    setText('');
    onClearPick();
  };

  // 把 DB 消息渲染成列表；连续 event 消息合并为一张活动卡组（回放）
  const rows: React.ReactNode[] = [];
  let group: Message[] = [];
  const flushGroup = (key: string) => {
    if (!group.length) return;
    rows.push(
      <div key={key} className="activity-group">
        {group.map((m, i) => (m.role === 'event' ? <ActivityCard key={i} a={toActivity(m)} /> : null))}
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
      rows.push(<div key={`a${i}`} className="bubble assistant"><div className="bubble-text">{m.content.text}</div><span className="time">{fmtTime(m.created_at)}</span></div>);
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
        {live && <LiveView live={live} />}
      </div>

      <form className="composer" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        {picked && (
          <div className="pick-chip">
            <span className="pick-chip-tag">&lt;{picked.tag}&gt;</span>
            <code>{picked.path}</code>
            {picked.text && <span className="pick-chip-text">{picked.text}</span>}
            <button type="button" className="pick-chip-x" onClick={onClearPick} title="移除">×</button>
          </div>
        )}
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); }
          }}
          placeholder={running ? '生成中…' : '描述需求，Enter 发送，Shift+Enter 换行'}
          rows={2}
          disabled={running}
        />
        {running ? (
          <button type="button" className="btn-stop" onClick={onStop}>停止</button>
        ) : (
          <button type="submit" className="btn-send" disabled={!text.trim()}>发送</button>
        )}
      </form>
    </aside>
  );
}

/** 当前轮次的实时渲染：活动卡逐个出现，assistant 文本流式追加。 */
function LiveView({ live }: { live: LiveTurn }) {
  return (
    <div className="live-turn">
      {live.activities.map((a, i) => <ActivityCard key={i} a={a} />)}
      {live.text && <div className="bubble assistant streaming"><div className="bubble-text">{live.text}</div></div>}
      {!live.done && live.activities.every((a) => a.kind === 'tool' && a.status === 'running' || a.kind === 'plan') && (
        <div className="thinking"><span /><span /><span /></div>
      )}
    </div>
  );
}

function toActivity(m: Extract<Message, { role: 'event' }>): import('../hooks').Activity {
  const ev = m.content as unknown as Record<string, unknown>;
  const at = m.created_at;
  switch (ev.type) {
    case 'plan': return { kind: 'plan', stage: ev.stage as 'brief' | 'architecture', title: String(ev.title ?? ''), items: (ev.items as string[]) ?? [], at };
    case 'tool_end': return { kind: 'tool', id: '', tool: String(ev.tool), args: {}, status: ev.isError ? 'error' : 'ok', at };
    case 'validate': return { kind: 'validate', validation: ev.validation as never, at };
    case 'retry': return { kind: 'retry', attempt: Number(ev.attempt), maxAttempts: Number(ev.maxAttempts), error: String(ev.error ?? ''), at };
    case 'error': return { kind: 'error', message: String(ev.message ?? ''), at };
    default: return { kind: 'error', message: '', at };
  }
}
