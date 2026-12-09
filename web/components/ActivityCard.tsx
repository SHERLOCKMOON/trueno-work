// web/components/ActivityCard.tsx — 活动卡：把 pi 的工具调用渲染成「谁在做什么」。
// 设计目标：一眼看出阶段（PM→架构→工程→QA），细节可展开，不抢注意力。
import { useState } from 'react';
import type { Activity } from '../hooks';

const STAGE_META: Record<string, { who: string; label: string; cls: string }> = {
  brief: { who: 'PM', label: '需求梳理', cls: 'stage-pm' },
  architecture: { who: '架构师', label: '方案设计', cls: 'stage-arch' },
};

const TOOL_META: Record<string, { who: string; label: string; cls: string }> = {
  write: { who: '工程师', label: '写入', cls: 'stage-eng' },
  edit: { who: '工程师', label: '编辑', cls: 'stage-eng' },
  read: { who: '工程师', label: '读取', cls: 'stage-eng' },
  validate_app: { who: 'QA', label: '校验', cls: 'stage-qa' },
  finish_turn: { who: 'PM', label: '收尾', cls: 'stage-pm' },
  report_plan: { who: 'PM', label: '计划', cls: 'stage-pm' },
};

function fmtBytes(n: unknown) {
  return typeof n === 'number' ? `${(n / 1024).toFixed(1)} KB` : '';
}

export function ActivityCard({ a }: { a: Activity }) {
  const [open, setOpen] = useState(false);
  if (a.kind === 'plan') {
    const m = STAGE_META[a.stage] ?? STAGE_META.brief;
    return (
      <div className={`card activity ${m.cls} ${open ? 'open' : ''}`}>
        <button className="activity-head" onClick={() => setOpen((o) => !o)}>
          <span className="who">{m.who}</span>
          <span className="what">{m.label}</span>
          <span className="title">{a.title}</span>
          <span className="chev">{open ? '▴' : '▾'}</span>
        </button>
        {open && (
          <ul className="activity-body">
            {a.items.map((it, i) => <li key={i}>{it}</li>)}
          </ul>
        )}
      </div>
    );
  }
  if (a.kind === 'tool') {
    const m = TOOL_META[a.tool] ?? { who: '工具', label: a.tool, cls: 'stage-eng' };
    const p = (a.args as { path?: string })?.path;
    const detail = a.tool === 'write' ? fmtBytes((a.args as { bytes?: number })?.bytes)
      : a.tool === 'edit' ? `${((a.args as { edits?: unknown[] })?.edits ?? []).length} 处修改`
      : '';
    return (
      <div className={`card activity compact ${m.cls} ${a.status}`}>
        <span className={`dot ${a.status}`} />
        <span className="who">{m.who}</span>
        <span className="what">{m.label}</span>
        {p && <code className="path">{p}</code>}
        {detail && <span className="detail">{detail}</span>}
        {a.status === 'error' && <span className="err">失败</span>}
      </div>
    );
  }
  if (a.kind === 'validate') {
    const v = a.validation;
    return (
      <div className={`card activity compact stage-qa ${v.ok ? 'ok' : 'bad'}`}>
        <span className={`dot ${v.ok ? 'ok' : 'error'}`} />
        <span className="who">QA</span>
        <span className="what">校验</span>
        <span className="detail">{v.ok ? '通过' : `${v.errors.length} 个问题`}</span>
        {!v.ok && (
          <ul className="inline-errors">
            {v.errors.map((e, i) => <li key={i}>{e}</li>)}
          </ul>
        )}
      </div>
    );
  }
  if (a.kind === 'retry') {
    return (
      <div className="card activity compact warn">
        <span className="dot running" />
        <span className="what">重试</span>
        <span className="detail">{a.attempt}/{a.maxAttempts} · {a.error.slice(0, 80)}</span>
      </div>
    );
  }
  return (
    <div className="card activity compact bad">
      <span className="dot error" />
      <span className="what">错误</span>
      <span className="detail">{a.message}</span>
    </div>
  );
}
