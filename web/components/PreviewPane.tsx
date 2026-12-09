// web/components/PreviewPane.tsx — 中栏：sandboxed iframe 加载生成应用，并把它的 localStorage 桥到服务端 KV。
//
// 安全模型：
//  - iframe sandbox="allow-scripts"（无 allow-same-origin）→ 文档是不透明源，拿不到 parent 的 DOM/cookie/storage。
//  - 父窗口只信自己发出的 postMessage 回包：校验 event.source === iframe.contentWindow。
//  - 生成代码里的 window.localStorage 由 server 端注入的 bootstrap 替换成 postMessage 实现（见 routes.mjs renderApp）。
//    KV 在 server 渲染时内联进 HTML（app 初始化脚本是同步读的，postMessage 灌数据会晚一拍）；
//    这里只负责收写回：atoms:kv 消息 → api.kvSet/kvDelete。
//    HTML 只在 server 渲染一份——前端不重复拼装，协议变了只改一处。
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { Files } from '../types';

type Props = {
  projectId: string;
  files: Files;
  /** 要预览的版本；null = 当前版本。变化即重载 iframe。 */
  version: number | null;
  currentVersion: number;
  onError?: (msg: string) => void;
};

type KvMsg = { type: 'atoms:kv'; key: string | null; value: string | null; remove?: boolean; clear?: boolean };

export function PreviewPane({ projectId, files, version, currentVersion, onError }: Props) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [doc, setDoc] = useState<string>('');
  const [ready, setReady] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const n = version ?? currentVersion;

  // HTML 从 server 取（而不是本地拼）：bootstrap 注入逻辑只在 server 一处。
  // 只依赖版本号 n：files 引用变了（流结束后的 load() 会再 set 一次相同内容）不代表内容变了，
  // 否则会 setReady(false) 后 iframe 不 remount（key 相同）、onLoad 不再触发，淡入态卡住。
  const hasIndex = !!files['index.html'];
  useEffect(() => {
    let cancelled = false;
    setReady(false);
    if (!hasIndex || !n) { setDoc(''); return; }
    fetch(api.previewUrl(projectId, n))
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(r.statusText))))
      .then((html) => { if (!cancelled) setDoc(html); })
      .catch((e) => { if (!cancelled) onError?.((e as Error).message); });
    return () => { cancelled = true; };
  }, [projectId, n, hasIndex, onError]);

  // onLoad 只用于视觉状态：iframe 文档就绪前先淡着，避免 srcdoc 替换瞬间白屏闪一下。
  const onLoad = useCallback(() => setReady(true), []);

  // 收生成应用的 KV 写入，异步落库（失败则提示）。
  useEffect(() => {
    const onMessage = async (e: MessageEvent<KvMsg>) => {
      if (e.source !== iframeRef.current?.contentWindow) return; // 只信我们的 iframe
      const d = e.data;
      if (!d || d.type !== 'atoms:kv') return;
      try {
        if (d.clear) {
          const { kv } = await api.kvAll(projectId);
          await Promise.all(Object.keys(kv).map((k) => api.kvDelete(projectId, k)));
        } else if (d.key !== null && d.remove) await api.kvDelete(projectId, d.key);
        else if (d.key !== null) await api.kvSet(projectId, d.key, d.value ?? '');
      } catch (err) {
        onError?.((err as Error).message);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [projectId, onError]);

  const openTab = useCallback(() => {
    const w = window.open(api.previewUrl(projectId, n), '_blank');
    if (!w) onError?.('浏览器拦截了弹窗');
  }, [projectId, n, onError]);

  return (
    <section className="panel preview">
      <header className="preview-head">
        <span className="preview-title">预览{version !== null && <span className="tag">v{version}</span>}</span>
        <span className="preview-hint">应用数据自动保存到服务端</span>
        <div className="preview-actions">
          <button className="btn-ghost" onClick={() => setReloadNonce((x) => x + 1)} title="重新加载">↻</button>
          <button className="btn-ghost" onClick={openTab} title="新标签打开">⧉</button>
        </div>
      </header>
      <div className="preview-frame">
        {!doc ? (
          <div className="empty-preview"><p>还没有可预览的版本</p><span>在左侧描述需求，生成后会显示在这里</span></div>
        ) : (
          <iframe
            ref={iframeRef}
            key={`${n}-${reloadNonce}-${doc.length}`}
            title="app-preview"
            className={ready ? 'loaded' : ''}
            sandbox="allow-scripts"
            srcDoc={doc}
            onLoad={onLoad}
          />
        )}
      </div>
    </section>
  );
}
