// web/components/FileTree.tsx — 右栏上半：文件 tab + 代码查看。只读（可视化编辑器是后续扩展）。
import { useEffect, useState } from 'react';
import type { Files, Validation } from '../types';

const ORDER = ['index.html', 'styles.css', 'app.js'];
const LANG: Record<string, string> = { 'index.html': 'HTML', 'styles.css': 'CSS', 'app.js': 'JS' };

function esc(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function FileTree({ files, validation }: { files: Files; validation: Validation | null }) {
  const names = [...ORDER.filter((n) => n in files), ...Object.keys(files).filter((n) => !ORDER.includes(n))];
  const [active, setActive] = useState(names[0] ?? '');
  useEffect(() => { if (!names.includes(active)) setActive(names[0] ?? ''); }, [names.join('|')]);

  const code = files[active] ?? '';
  const lines = code.split('\n');
  return (
    <div className="files">
      <div className="file-tabs">
        {names.map((n) => (
          <button key={n} className={`file-tab ${n === active ? 'active' : ''}`} onClick={() => setActive(n)}>
            <span className={`lang lang-${LANG[n]?.toLowerCase() ?? 'x'}`}>{LANG[n] ?? n.split('.').pop()?.toUpperCase()}</span>
            {n}
            <span className="size">{(files[n].length / 1024).toFixed(1)}K</span>
          </button>
        ))}
        {names.length === 0 && <span className="muted">暂无文件</span>}
      </div>
      {validation && !validation.ok && (
        <ul className="validation-errors">
          {validation.errors.map((e, i) => <li key={i}>✗ {e}</li>)}
        </ul>
      )}
      <pre className="code" key={active + code.length}>
        <code>
          {lines.map((l, i) => (
            <div key={i} className="line"><span className="ln">{i + 1}</span><span dangerouslySetInnerHTML={{ __html: esc(l) || ' ' }} /></div>
          ))}
        </code>
      </pre>
    </div>
  );
}
