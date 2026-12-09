// web/components/CodeView.tsx — 中栏「代码」视图：文件 tab + 全高代码阅读。只读。
//
// 为什么只读、不做在线编辑：这个平台的定位是对话驱动——用户改代码，agent 下一轮会覆盖或冲突
// （Atoms 自己也警告"等 agent 跑完再手改"）。看代码 + 复制就够；真要改，回输入框说一句。
// 和旧右栏 300px 代码摘要的区别：这里占满中栏，行号 + 长行横向滚动 + 复制，是"读"的地方。
import { useEffect, useState } from 'react';
import type { Files, Validation } from '../types';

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
  const rest = names.filter((n) => !FILE_ORDER.includes(n) && !n.startsWith('assets/')).sort();
  return [...FILE_ORDER.filter((n) => n in files), ...rest, ...assets];
}

function esc(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function CodeView({ files, validation, initial }: { files: Files; validation: Validation | null; initial?: string }) {
  const names = sortFiles(files);
  const [active, setActive] = useState(initial ?? names[0] ?? '');
  // 文件集合变了（新一轮生成）而当前 tab 已不存在 → 回到入口文件，而不是显示空白
  useEffect(() => { if (!names.includes(active)) setActive(names[0] ?? ''); }, [names.join('|')]);
  const [copied, setCopied] = useState(false);

  const code = files[active] ?? '';
  const lines = code.split('\n');
  const copy = async () => {
    try { await navigator.clipboard.writeText(code); setCopied(true); setTimeout(() => setCopied(false), 1200); } catch { /* 剪贴板权限被拒：静默，按钮不变 */ }
  };

  return (
    <section className="stage-code">
      <header className="code-head">
        <div className="file-tabs">
          {names.map((n) => (
            <button key={n} className={`file-tab ${n === active ? 'active' : ''}`} onClick={() => setActive(n)} title={n}>
              <span className={`lang lang-${fileLang(n).toLowerCase()}`}>{fileLang(n)}</span>
              {n}
              <span className="size">{(files[n].length / 1024).toFixed(1)}K</span>
            </button>
          ))}
          {names.length === 0 && <span className="muted">暂无文件</span>}
        </div>
        <button className="btn-ghost small" onClick={copy} disabled={!code}>{copied ? '已复制' : '复制'}</button>
      </header>
      {validation && !validation.ok && (
        <ul className="validation-errors">
          {validation.errors.map((e, i) => <li key={i}>✗ {e}</li>)}
        </ul>
      )}
      <pre className="code full" key={active + code.length}>
        <code>
          {lines.map((l, i) => (
            <div key={i} className="line"><span className="ln">{i + 1}</span><span dangerouslySetInnerHTML={{ __html: esc(l) || ' ' }} /></div>
          ))}
        </code>
      </pre>
    </section>
  );
}
