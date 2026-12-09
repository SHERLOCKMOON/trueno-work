// web/components/VersionList.tsx — 右栏下半：版本时间线。每个版本不可变；「恢复」把工作区切回该版本并以其为基线。
import type { Version, Project } from '../types';

type Props = {
  versions: Version[];
  project: Project;
  viewing: number | null;
  onView: (n: number | null) => void;
  onRestore: (n: number) => void;
};

function fmtTime(ts: number) {
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function VersionList({ versions, project, viewing, onView, onRestore }: Props) {
  const list = [...versions].sort((a, b) => b.n - a.n);
  return (
    <div className="versions">
      <div className="versions-head">
        <span>版本</span>
        <span className="muted">{versions.length}</span>
      </div>
      {list.length === 0 && <div className="muted pad">生成后会出现版本记录</div>}
      <ol className="version-list">
        {list.map((v) => {
          const isCurrent = v.n === project.current_version;
          const isViewing = viewing !== null ? v.n === viewing : isCurrent && false;
          const isBaseline = viewing === null && isCurrent;
          return (
            <li key={v.n} className={`version ${isBaseline || isViewing ? 'active' : ''} ${v.validation.ok ? '' : 'bad'}`}>
              <button className="version-main" onClick={() => onView(isViewing ? null : v.n)} title="预览此版本">
                <span className="tag">v{v.n}</span>
                {/* 竞速 lane 的版本多一个字母标记：时间线里 v2 / v3 / v4 挨着，没有它看不出 v3、v4 是同一次竞速的两个候选。 */}
                {v.lane && <span className="tag" title="竞速候选（未采用）">竞速 {v.lane}</span>}
                <span className="summary">{v.summary || '（无摘要）'}</span>
                <span className="meta">{fmtTime(v.created_at)} · {(v.duration_ms / 1000).toFixed(1)}s{isCurrent ? ' · 当前' : ''}</span>
                {!v.validation.ok && <span className="badge-bad">{v.validation.errors.length} 问题</span>}
              </button>
              {!isCurrent && (
                <button className="btn-ghost small" onClick={() => onRestore(v.n)} disabled={project.status === 'running'} title="把工作区切回这个版本">恢复</button>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
