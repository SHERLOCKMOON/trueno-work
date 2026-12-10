// web/components/PublishDialog.tsx — 发布对话框：展示公开链接 + 复制。零依赖（不引二维码库）。
import { useEffect, useState } from 'react';
import { api } from '../api';

type Props = { projectId: string; version: number; onClose: () => void };

type State = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; url: string };

export function PublishDialog({ projectId, version, onClose }: Props) {
  const [state, setState] = useState<State>({ status: 'loading' });
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let alive = true;
    api.publish(projectId, version)
      .then((r) => { if (alive) setState({ status: 'ready', url: new URL(r.url, location.origin).toString() }); })
      .catch((e) => { if (alive) setState({ status: 'error', message: (e as Error).message }); });
    return () => { alive = false; };
  }, [projectId, version]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const copy = async () => {
    if (state.status !== 'ready') return;
    try { await navigator.clipboard.writeText(state.url); setCopied(true); setTimeout(() => setCopied(false), 1500); }
    catch { /* 剪贴板权限被拒时用户可手动选中 */ }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <h3>发布 v{version}</h3>
        {state.status === 'loading' && <p className="muted">正在生成链接…</p>}
        {state.status === 'error' && <p className="err">{state.message}</p>}
        {state.status === 'ready' && (
          <>
            <p className="muted">任何人无需登录即可访问。发布的是当前版本的快照，之后的修改不影响它。</p>
            <div className="url-row">
              <input readOnly value={state.url} onFocus={(e) => e.currentTarget.select()} />
              <button className="btn-primary" onClick={copy}>{copied ? '已复制' : '复制'}</button>
            </div>
            <a className="link" href={state.url} target="_blank" rel="noreferrer">在新标签打开 →</a>
            {/* 两个下载都是纯 <a download>，不走 fetch+blob：服务端 Content-Disposition 已经定了文件名
                （slug-vN.html / slug-vN.zip），前端再拼一份就得维护两处命名。
                HTML = 单文件版，file:// 双击能开；ZIP = 工程源码，拿去别处继续改。 */}
            {' '}
            <a className="link" href={`/api/projects/${projectId}/export?n=${version}`} download>下载 HTML ⤓</a>
            {' '}
            <a className="link" href={`/api/projects/${projectId}/export.zip?n=${version}`} download>下载 ZIP ⤓</a>
          </>
        )}
        <div className="modal-actions">
          <button className="btn-ghost" onClick={onClose}>关闭</button>
        </div>
      </div>
    </div>
  );
}
