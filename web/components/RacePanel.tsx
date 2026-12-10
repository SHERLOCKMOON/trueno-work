// web/components/RacePanel.tsx — 竞速对比：A | B 两列并排，各自一个 sandboxed iframe（复用 PreviewPane 的 compact 模式），
// 每列头部是 lane 字母 / 状态 / 耗时 / 摘要 / 「采用」。进行中每列底部显示最近一条文本片段 + 当前工具。
//
// 为什么复用 PreviewPane 而不是自己写 iframe：sandbox / srcDoc 淡入 / KV 桥接 / 只信自家 contentWindow 这套安全模型
// 只该有一份实现；两列并排只是少一个工具条、多一个显式版本号，所以给 PreviewPane 加 compact 模式而不是复制。
// 为什么"采用"要 disabled 当 version === currentVersion：pick 之后再点一次没有任何效果却会多落一条 race_pick 消息，
// 按钮灰掉比"点了没反应"诚实。
import '../css/race.css';
import { PreviewPane } from './PreviewPane';
import type { Lane, RaceLaneResult } from '../types';
import type { LaneLive } from '../hooks';

const LANES: Lane[] = ['A', 'B'];

type Props = {
  projectId: string;
  /** 进行中的竞速：两条 lane 的实时状态；非进行中为 null。 */
  lanes: Record<Lane, LaneLive> | null;
  /** 竞速结果（race_done / 回放）；进行中且未完成时为 null。 */
  result: RaceLaneResult[] | null;
  running: boolean;
  currentVersion: number;
  onPick: (lane: Lane, n: number) => void;
};

const fmtSec = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

export function RacePanel({ projectId, lanes, result, running, currentVersion, onPick }: Props) {
  const byLane = (lane: Lane) => result?.find((r) => r.lane === lane) ?? null;

  return (
    <section className="race" aria-label="竞速对比">
      <div className="race-cols">
        {LANES.map((lane) => {
          const r = byLane(lane);
          const live = lanes?.[lane] ?? null;
          // 一列的状态：先看有没有结束（结束 = 有结果，或实时里已标记 done/error）；没结束就是进行中。
          // 结束后 result 一定有（失败的 lane 以 error 字段表示），error 优先于 done 显示。
          const error = r?.error ?? live?.error ?? null;
          const done = !!r || !!live?.done;
          const status: 'running' | 'done' | 'error' = !done ? 'running' : error ? 'error' : 'done';
          const versionN = r?.version ?? null;
          const isCurrent = versionN !== null && versionN === currentVersion;
          const summary = r?.summary || '';
          const duration = r?.durationMs ?? 0;
          // 进行中的"最近动态"，三级兜底：正在调用的工具 → 回复文本的尾巴 → 已执行步数。
          // 第三级不能省：toolCount 只增不减，而 tool 只在调用期间有值（read/edit 往往几百毫秒就完），
          // 模型思考时前两级都是空——面板就只剩一句"正在生成…"，用户看不出它是在动还是卡住了。
          const snippet = !done && live ? (live.tool ? `调用 ${live.tool}` : live.text.trim() ? live.text.trim().slice(-80) : live.toolCount > 0 ? `已执行 ${live.toolCount} 步` : '') : '';
          return (
            <div className={`race-lane ${done ? '' : 'is-running'} ${status === 'error' ? 'is-error' : ''}`} key={lane}>
              <header className="race-head">
                <span className="race-letter">{lane}</span>
                {versionN !== null && <span className="tag">v{versionN}</span>}
                <span className="race-status">
                  {status === 'running' && <><span className="dot running" /> 进行中</>}
                  {status === 'done' && <><span className="dot ok" /> 完成 · {fmtSec(duration)}</>}
                  {status === 'error' && <><span className="dot error" /> 失败</>}
                </span>
                <button
                  className="btn-primary small race-pick"
                  disabled={running || !versionN || isCurrent}
                  onClick={() => versionN !== null && onPick(lane, versionN)}
                  title={isCurrent ? '已经是当前版本' : running ? '等两条方案都完成后再选' : `采用 ${lane}，作为后续生成的基线`}
                >
                  {isCurrent ? '已采用' : '采用'}
                </button>
              </header>
              {summary && <p className="race-summary">{summary}</p>}
              {status === 'error' && <p className="race-error">{r?.error || live?.error}</p>}
              <div className="race-preview">
                {versionN !== null ? (
                  <PreviewPane
                    projectId={projectId}
                    files={{}}
                    version={null}
                    currentVersion={0}
                    picking={false}
                    onStartPick={() => {}}
                    onCancelPick={() => {}}
                    onPicked={() => {}}
                    compact={{ versionN, title: lane }}
                  />
                ) : (
                  <div className="race-wait">
                    {running ? (
                      <>
                        <span className="dot running" /> 正在生成…
                        {snippet && <pre className="race-snippet">{snippet}</pre>}
                      </>
                    ) : (
                      <span>这条方案没有产出文件</span>
                    )}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
