// web/components/CodeView.tsx — 中栏「代码」视图：文件 tab + 代码阅读 + 在线编辑存版本。
//
// 为什么现在可以在线编辑（之前只读）：之前担心"用户手改、agent 下一轮覆盖或冲突"。解法不是禁止手改，
// 而是把边界说清楚：手改存成一个新的版本快照，agent 下一轮以它为基线（服务端 seedWorkspace 回写工作区）；
// agent 正在跑的时候锁定编辑（它会 write 文件，谁后写谁赢，不能让两边同时动同一份工作区）。
// 没做语法高亮/搜索/diff：引入 CodeMirror/Monaco 是 300KB 级依赖 + 主题适配有损；等真有人要，
// 再在 textarea 下面叠一层只读高亮（highlight.js 的 markup），textarea 本身不动——被否决的方案记在 ARCHITECTURE.md §11。
// 现状就是一个纯 textarea（无高亮），别把上面这句"将来可以"读成"已经做了"。
//
// 草稿只活在本组件里：drafts = { 文件名: 未保存内容 }，没出现在 drafts 里的文件就是"和当前版本一致"。
// 新版本一到（files 变了）就整份丢掉草稿：在刚被替换掉的代码上继续改是错的，这时该让用户看新结果。
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import type { Files, Validation } from '../types';
import '../css/code-editor.css';

export const FILE_ORDER = ['index.html', 'styles.css', 'app.js'];
const LANG: Record<string, string> = { 'index.html': 'HTML', 'styles.css': 'CSS', 'app.js': 'JS' };
const KIND: Record<string, string> = { html: 'HTML', css: 'CSS', js: 'JS', svg: 'SVG' };

export function fileLang(name: string) {
  return LANG[name] ?? KIND[name.split('.').pop()?.toLowerCase() ?? ''] ?? name.split('.').pop()?.toUpperCase() ?? '?';
}

/** 文件按"入口 → 样式 → 逻辑 → 素材 → 其它"排，和 agent 写的顺序一致 */
export function sortFiles(files: Files) {
  const names = Object.keys(files);
  const assets = names.filter((n) => n.startsWith('assets/')).sort();
  const rest = names.filter((n) => !FILE_ORDER.includes(n) && !n.startsWith('assets/'));
  return [...FILE_ORDER.filter((n) => n in files), ...rest, ...assets];
}

function esc(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function CodeView({ projectId, files, validation, initial, focusLine, editable, onSaved, onSaveError }: {
  projectId: string;
  files: Files;
  validation: Validation | null;
  initial?: string;
  /**
   * 从预览「选中元素 → 定位」跳过来：切到该文件并滚到该行。
   * 每次跳转要一个新对象（即使行号相同），所以按对象引用触发，不按内容。
   */
  focusLine?: { file: string; line: number } | null;
  /** 允许编辑：当前版本（不是在看历史）且 agent 没在跑。 */
  editable?: boolean;
  /** 保存成功后的回调：由父组件重新拉取（版本列表、消息流都要跟上）。 */
  onSaved?: (n: number) => void;
  onSaveError?: (message: string) => void;
}) {
  const names = sortFiles(files);
  const [active, setActive] = useState(initial ?? names[0] ?? '');
  // 文件集合变了（新一轮生成）而当前 tab 已不存在 → 回到入口文件，而不是显示空白。
  // 只依赖文件集合、故意不依赖 active：active 自己变的时候不需要再跑一遍。
  useEffect(() => { if (!names.includes(active)) setActive(names[0] ?? ''); }, [names.join('|')]); // eslint-disable-line react-hooks/exhaustive-deps
  const [copied, setCopied] = useState(false);
  const [drafts, setDrafts] = useState<Files>({});
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(false);
  const [flash, setFlash] = useState<{ file: string; line: number } | null>(null);
  const preRef = useRef<HTMLPreElement>(null);

  // 跳行：切文件 → 等这一帧渲染出行元素 → 滚过去 → 高亮 1.6s。
  // 跳转时强制退出编辑态：行号只在只读的 <pre> 里有 DOM 锚点，textarea 态下没有"第 N 行"这个元素。
  useEffect(() => {
    if (!focusLine || !(focusLine.file in files)) return;
    setActive(focusLine.file);
    setEditing(false);
    setFlash(focusLine);
    const t = setTimeout(() => setFlash(null), 1600);
    return () => clearTimeout(t);
  }, [focusLine]); // eslint-disable-line react-hooks/exhaustive-deps

  // flash 变了就把目标行滚进视口。单独一个 effect：setActive 触发的重渲染要先落成 DOM。
  useEffect(() => {
    if (!flash) return;
    const el = preRef.current?.querySelector<HTMLElement>(`[data-line="${flash.line}"]`);
    // block:'center' 在行数很少、容器撑不满时不会滚，这是对的——本来就在视口里
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [flash]);

  // 新版本到达 → 草稿作废。依赖是 files 的内容签名而不是对象引用（父组件可能传同一份）。
  const signature = useMemo(() => JSON.stringify(files), [files]);
  useEffect(() => { setDrafts({}); setEditing(false); }, [signature]);

  const saved = files[active] ?? '';
  const code = drafts[active] ?? saved;
  const dirtyNames = useMemo(() => Object.keys(drafts).filter((n) => drafts[n] !== files[n]), [drafts, files]);
  const dirty = dirtyNames.includes(active);
  const anyDirty = dirtyNames.length > 0;
  const lines = code.split('\n');

  const copy = async () => {
    try { await navigator.clipboard.writeText(code); setCopied(true); setTimeout(() => setCopied(false), 1200); } catch { /* 剪贴板权限被拒：静默，按钮不变 */ }
  };

  const edit = (value: string) => {
    // 改回和已保存内容完全一样 → 从草稿里删掉，别留一个"假脏"的文件
    setDrafts((d) => {
      const next = { ...d };
      if (value === files[active]) delete next[active]; else next[active] = value;
      return next;
    });
  };

  const discard = () => { setDrafts({}); setEditing(false); };

  const save = async () => {
    if (!anyDirty || saving) return;
    setSaving(true);
    try {
      const next: Files = { ...files };
      for (const n of dirtyNames) next[n] = drafts[n];
      const res = await api.saveFiles(projectId, next);
      setDrafts({});
      setEditing(false);
      onSaved?.(res.version.n);
    } catch (e) {
      onSaveError?.((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  // 有未保存改动时，关页面/刷新前拦一下。这是唯一会"丢用户劳动"的路径。
  useEffect(() => {
    if (!anyDirty) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [anyDirty]);

  // Tab 键插入两个空格而不是跳走焦点：代码编辑器的基本预期。只在 textarea 里生效。
  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Tab') return;
    e.preventDefault();
    const ta = e.currentTarget;
    const { selectionStart: s, selectionEnd: en } = ta;
    const next = code.slice(0, s) + '  ' + code.slice(en);
    edit(next);
    // 受控 textarea 重渲染后浏览器会把光标重置到末尾，所以提交完这一帧再把光标放回插入点之后。
    requestAnimationFrame(() => { ta.selectionStart = ta.selectionEnd = s + 2; });
  };

  return (
    <section className="stage-code">
      <header className="code-head">
        <div className="file-tabs">
          {names.map((n) => (
            <button key={n} className={`file-tab ${n === active ? 'active' : ''} ${dirtyNames.includes(n) ? 'dirty' : ''}`} onClick={() => setActive(n)} title={n}>
              <span className={`lang lang-${fileLang(n).toLowerCase()}`}>{fileLang(n)}</span>
              {n}
              {dirtyNames.includes(n) && <span className="ce-dot" aria-label="未保存" />}
              <span className="size">{((drafts[n] ?? files[n]).length / 1024).toFixed(1)}K</span>
            </button>
          ))}
          {names.length === 0 && <span className="muted">暂无文件</span>}
        </div>
        <div className="ce-bar">
          {editable && !editing && !anyDirty && <button className="btn-ghost small" onClick={() => setEditing(true)} disabled={!code}>编辑</button>}
          {(editing || anyDirty) && (
            <>
              {anyDirty && <span className="ce-dirty">未保存</span>}
              <button className="btn-ghost small" onClick={discard} disabled={saving || !anyDirty}>放弃</button>
              <button className="btn-primary small" onClick={save} disabled={saving || !anyDirty}>{saving ? '保存中…' : '保存为新版本'}</button>
            </>
          )}
          <button className="btn-ghost small" onClick={copy} disabled={!code}>{copied ? '已复制' : '复制'}</button>
        </div>
      </header>
      {validation && !validation.ok && (
        <ul className="validation-errors">
          {validation.errors.map((e, i) => <li key={i}>✗ {e}</li>)}
        </ul>
      )}
      {editable && editing ? (
        <Editor code={code} lines={lines.length} onChange={edit} onKey={onKey} />
      ) : (
        <pre className="code full" key={active + code.length} ref={preRef}>
          <code>
            {lines.map((l, i) => (
              <div key={i} className={`line${flash?.file === active && flash.line === i + 1 ? ' ce-flash' : ''}`} data-line={i + 1}>
                <span className="ln">{i + 1}</span>
                <span dangerouslySetInnerHTML={{ __html: esc(l) || ' ' }} />
              </div>
            ))}
          </code>
        </pre>
      )}
    </section>
  );
}

/** 行号栏 + textarea。行号不自己滚动，跟 textarea 的 scrollTop 走（transform），保证逐行对齐。 */
function Editor({ code, lines, onChange, onKey }: { code: string; lines: number; onChange: (v: string) => void; onKey: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void }) {
  const gutterRef = useRef<HTMLDivElement>(null);
  const onScroll = (e: React.UIEvent<HTMLTextAreaElement>) => {
    if (gutterRef.current) gutterRef.current.style.transform = `translateY(${-e.currentTarget.scrollTop}px)`;
  };
  return (
    <div className="code-editor ce-metrics">
      <div className="ce-gutter" aria-hidden="true">
        <div className="ce-gutter-inner" ref={gutterRef}>
          {Array.from({ length: lines }, (_, i) => <div key={i}>{i + 1}</div>)}
        </div>
      </div>
      <textarea
        value={code}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKey}
        onScroll={onScroll}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        aria-label="编辑代码"
      />
    </div>
  );
}
