// web/components/PreviewPane.tsx — 中栏：sandboxed iframe 加载生成应用，并把它的 localStorage 桥到服务端 KV。
//
// 安全模型：
//  - iframe sandbox="allow-scripts"（无 allow-same-origin）→ 文档是不透明源，拿不到 parent 的 DOM/cookie/storage。
//  - 父窗口只信自己发出的 postMessage 回包：校验 event.source === iframe.contentWindow。
//  - 生成代码里的 window.localStorage 由 server 端注入的 bootstrap 替换成 postMessage 实现（见 routes.mjs renderApp）。
//    KV 在 server 渲染时内联进 HTML（app 初始化脚本是同步读的，postMessage 灌数据会晚一拍）；
//    这里只负责收写回：atoms:kv 消息 → api.kvSet/kvDelete。
//    HTML 只在 server 渲染一份——前端不重复拼装，协议变了只改一处。
//  - 可视化选取也走同一条消息通道：父页发 atoms:pick:start → bootstrap 在 iframe 内挂 hover/click → 回 atoms:pick。
//    父页拿不到 iframe DOM（opaque origin），所以选取逻辑只能在 bootstrap 里。
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { Files } from '../types';

type Props = {
  projectId: string;
  files: Files;
  /** 要预览的版本；null = 当前版本。变化即重载 iframe。 */
  version: number | null;
  currentVersion: number;
  /** 选取模式（受控）：true 时预览进入"点选元素"态 */
  picking: boolean;
  onStartPick: () => void;
  onCancelPick: () => void;
  /** 用户在预览里点中了一个元素 */
  onPicked: (el: PickedElement) => void;
  onError?: (msg: string) => void;
  /** 竞速对比列：显式指定版本号并隐藏工具条（宽度 / 选取 / 新标签）。父组件手里没有 lane 的 files，
   *  所以不能用 hasIndex 门——直接按 n 去 /preview 取。标题由调用方给（"A" / "B"）。 */
  compact?: { versionN: number; title: string };
};

type KvMsg = { type: 'atoms:kv'; key: string | null; value: string | null; remove?: boolean; clear?: boolean };

/** iframe 回传的元素描述：路径给 agent 定位源码，文本/attrs 给它确认找对了 */
export type PickedElement = { type: 'atoms:pick'; path: string; tag: string; text: string; attrs: string };

export function PreviewPane({ projectId, files, version, currentVersion, picking, onStartPick, onCancelPick, onPicked, onError, compact }: Props) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [doc, setDoc] = useState<string>('');
  const [ready, setReady] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const n = compact ? compact.versionN : version ?? currentVersion;

  // HTML 从 server 取（而不是本地拼）：bootstrap 注入逻辑只在 server 一处。
  // 只依赖版本号 n：files 引用变了（流结束后的 load() 会再 set 一次相同内容）不代表内容变了，
  // 否则会 setReady(false) 后 iframe 不 remount（key 相同）、onLoad 不再触发，淡入态卡住。
  const hasIndex = !!compact || !!files['index.html'];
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

  // 选取态同步给 iframe 内的 bootstrap。iframe 重载（版本变/手动刷新）后新文档不知道自己在选取态，
  // 所以依赖里带 ready/n/reloadNonce：新文档 onload 后重新发一次 start。
  // 父页 Esc 取消：iframe 没焦点时它自己的 keydown 收不到，Esc 必须两边都能收。
  useEffect(() => {
    const w = iframeRef.current?.contentWindow;
    if (!w || !ready) return;
    w.postMessage({ type: picking ? 'atoms:pick:start' : 'atoms:pick:stop' }, '*');
    if (!picking) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancelPick(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [picking, ready, n, reloadNonce, onCancelPick]);

  // 收生成应用的 KV 写入，异步落库（失败则提示）；以及选取层回传的元素。
  // 两种消息用 type 字面量区分，TS 才能收窄（交叉类型会让 type 变成 never）。
  useEffect(() => {
    const onMessage = async (e: MessageEvent<KvMsg | PickedElement>) => {
      if (e.source !== iframeRef.current?.contentWindow) return; // 只信我们的 iframe
      const d = e.data;
      if (!d) return;
      if (d.type === 'atoms:pick') { onPicked(d); return; }
      if (d.type !== 'atoms:kv') return;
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
  }, [projectId, onError, onPicked]);

  const openTab = useCallback(() => {
    const w = window.open(api.previewUrl(projectId, n), '_blank');
    if (!w) onError?.('浏览器拦截了弹窗');
  }, [projectId, n, onError]);

  // 设备宽度：产物是响应式的，手机宽度下排不排得开只有切过去才知道。不改 iframe 内容，只改容器宽度。
  const [device, setDevice] = useState<'desktop' | 'mobile'>('desktop');

  if (compact) {
    return (
      <section className={`panel preview preview-compact device-${device}`}>
        <header className="preview-head">
          <span className="preview-title">{compact.title}</span>
        </header>
        <div className="preview-frame">
          {!doc ? (
            <div className="empty-preview"><p>还没有可预览的版本</p></div>
          ) : (
            <div className="preview-device">
              <iframe
                ref={iframeRef}
                key={`${n}-${reloadNonce}-${doc.length}`}
                title={`app-preview-${compact.title}`}
                className={ready ? 'loaded' : ''}
                sandbox="allow-scripts"
                srcDoc={doc}
                onLoad={onLoad}
              />
            </div>
          )}
        </div>
      </section>
    );
  }

  return (
    <section className={`panel preview device-${device}`}>
      <header className="preview-head">
        <span className="preview-title">预览{version !== null && <span className="tag">v{version}</span>}</span>
        <div className="seg" role="group" aria-label="预览宽度">
          <button className={device === 'desktop' ? 'on' : ''} onClick={() => setDevice('desktop')} title="桌面宽度">桌面</button>
          <button className={device === 'mobile' ? 'on' : ''} onClick={() => setDevice('mobile')} title="手机宽度 390px">手机</button>
        </div>
        <span className="preview-hint">{picking ? '点击预览中的元素 · Esc 取消' : ''}</span>
        <div className="preview-actions">
          <button
            className={`btn-ghost pick-toggle ${picking ? 'active' : ''}`}
            onClick={picking ? onCancelPick : onStartPick}
            title="点选预览中的元素，然后告诉 agent 改它"
            disabled={!doc}
          >✦ 选取</button>
          <button className="btn-ghost" onClick={() => setReloadNonce((x) => x + 1)} title="重新加载">↻</button>
          <button className="btn-ghost" onClick={openTab} title="新标签打开">⧉</button>
        </div>
      </header>
      <div className="preview-frame">
        {!doc ? (
          <div className="empty-preview"><p>还没有可预览的版本</p><span>在左侧描述需求，生成后会显示在这里</span></div>
        ) : (
          <div className="preview-device">
            <iframe
              ref={iframeRef}
              key={`${n}-${reloadNonce}-${doc.length}`}
              title="app-preview"
              className={ready ? 'loaded' : ''}
              sandbox="allow-scripts"
              srcDoc={doc}
              onLoad={onLoad}
            />
          </div>
        )}
      </div>
    </section>
  );
}
