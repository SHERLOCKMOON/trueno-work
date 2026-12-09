// web/components/ActivityCard.tsx — 活动卡：把 pi 的工具调用渲染成「谁在做什么」。
// 设计目标：一眼看出阶段（产品经理→架构师→[设计师]→工程师→质检），细节可展开，不抢注意力。
//
// 为什么是"角色表 + 一张映射"而不是每个 if 里写字符串：角色名/颜色/口吻只在 ROLES 定义一次，
// validate 卡以前自己硬编码了一份 "QA"/"stage-qa"——改角色要改两处就是 bug 的温床。
// 为什么设计师是按"模式"而不是按工具归属：同一个 edit 工具，用户点选元素后改的是**视觉**（设计师的活），
// 普通对话里改的是**功能/实现**（工程师的活）。工具分不出来，只有本轮的模式能——所以 mode 由 server 判定后随事件下发。
import { useState } from 'react';
import type { Activity } from '../hooks';
import type { TurnMode } from '../types';

export type Role = 'pm' | 'architect' | 'designer' | 'engineer' | 'qa';

/** 五个角色：名字 + 颜色类 + 一句"这个角色用什么语言说话"。口吻用于卡片 title，让用户知道这个人负责什么。 */
export const ROLES: Record<Role, { who: string; cls: string; voice: string }> = {
  pm: { who: '产品经理', cls: 'stage-pm', voice: '用你的语言说清要做什么' },
  architect: { who: '架构师', cls: 'stage-arch', voice: '用结构的语言决定怎么做' },
  designer: { who: '设计师', cls: 'stage-design', voice: '用视觉的语言打磨界面' },
  engineer: { who: '工程师', cls: 'stage-eng', voice: '用实现的语言写代码' },
  qa: { who: '质检', cls: 'stage-qa', voice: '用结果的语言验收' },
};

const STAGE_META: Record<string, { role: Role; label: string }> = {
  brief: { role: 'pm', label: '需求梳理' },
  architecture: { role: 'architect', label: '方案设计' },
};

/** 工具 → 角色。设计模式下文件类工具改归设计师（见文件头注释）。 */
const TOOL_ROLE: Record<string, { role: Role; label: string; designMode?: boolean }> = {
  write: { role: 'engineer', label: '写入', designMode: true },
  edit: { role: 'engineer', label: '编辑', designMode: true },
  read: { role: 'engineer', label: '读取', designMode: true },
  validate_app: { role: 'qa', label: '校验' },
  // finish_turn 归工程师而不是产品经理：它不是"计划"，是写完码的那个人交活（"改好了 X"）。
  // 以前借 pm 的身份，结果 edit 轮（没有计划卡）末尾还是冒出一张橙色的"产品经理 · 收尾"——
  // 真浏览器实测抓到：eng, eng, eng, qa, qa, pm——用户会以为"改个按钮颜色"又走了首建的仪式。
  finish_turn: { role: 'engineer', label: '收尾' },
  report_plan: { role: 'pm', label: '计划' },
};

/** 工具卡该显示谁：设计模式下，文件类工具（write/edit/read）归设计师，其余不变。 */
export function toolRole(tool: string, mode?: TurnMode): { role: Role; label: string } {
  const m = TOOL_ROLE[tool];
  if (!m) return { role: 'engineer', label: tool };
  return mode === 'design' && m.designMode ? { role: 'designer', label: designLabel(tool) } : { role: m.role, label: m.label };
}

// 设计模式下把动词换成视觉语言：不是"编辑 styles.css"，而是"调整样式"。
const designLabel = (tool: string) => (tool === 'write' ? '重绘' : tool === 'edit' ? '调整' : tool === 'read' ? '查看' : tool);

function fmtBytes(n: unknown) {
  return typeof n === 'number' ? `${(n / 1024).toFixed(1)} KB` : '';
}

export function ActivityCard({ a, onAdjust }: { a: Activity | null; onAdjust?: (title: string, items: string[]) => void }) {
  // 架构卡默认展开：Atoms 的「审查架构」步骤——用户先看到方案，再决定要不要调整。
  // brief 卡仍默认折叠（需求梳理是 agent 自己的复述，不是用户要审的东西）。
  const [open, setOpen] = useState(a?.kind === 'plan' && a.stage === 'architecture');
  if (!a) return null;
  if (a.kind === 'plan') {
    const s = STAGE_META[a.stage] ?? STAGE_META.brief;
    const r = ROLES[s.role];
    return (
      <div className={`card activity ${r.cls} ${open ? 'open' : ''}`}>
        <button className="activity-head" onClick={() => setOpen((o) => !o)} title={r.voice}>
          <span className="who">{r.who}</span>
          <span className="what">{s.label}</span>
          <span className="title">{a.title}</span>
          <span className="chev">{open ? '▴' : '▾'}</span>
        </button>
        {open && (
          <ul className="activity-body">
            {a.items.map((it, i) => <li key={i}>{it}</li>)}
          </ul>
        )}
        {a.stage === 'architecture' && onAdjust && (
          // 语义诚实：agent 不会因为点了这个就停下——它把架构原文带回输入框，
          // 用户改完发送即是**下一轮**的输入（和 Visual Editor 的 chip 同一套机制）。
          <button type="button" className="btn-ghost small adjust" onClick={() => onAdjust(a.title, a.items)} title="把这份架构带回输入框，改成你要的样子再发送（作为下一轮）">
            调整架构
          </button>
        )}
      </div>
    );
  }
  if (a.kind === 'tool') {
    const { role, label } = toolRole(a.tool, a.mode);
    const r = ROLES[role];
    const p = (a.args as { path?: string })?.path;
    const detail = a.tool === 'write' ? fmtBytes((a.args as { bytes?: number })?.bytes)
      : a.tool === 'edit' ? `${((a.args as { edits?: unknown[] })?.edits ?? []).length} 处修改`
      : '';
    return (
      <div className={`card activity compact ${r.cls} ${a.status}`} title={r.voice} data-mode={a.mode}>
        <span className={`dot ${a.status}`} />
        <span className="who">{r.who}</span>
        <span className="what">{label}</span>
        {p && <code className="path">{p}</code>}
        {detail && <span className="detail">{detail}</span>}
        {a.status === 'error' && <span className="err">失败</span>}
      </div>
    );
  }
  if (a.kind === 'validate') {
    const v = a.validation;
    const r = ROLES.qa;
    return (
      <div className={`card activity compact ${r.cls} ${v.ok ? 'ok' : 'bad'}`} title={r.voice}>
        <span className={`dot ${v.ok ? 'ok' : 'error'}`} />
        <span className="who">{r.who}</span>
        <span className="what">{TOOL_ROLE.validate_app.label}</span>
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
