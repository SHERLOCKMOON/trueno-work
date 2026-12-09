// web/App.tsx — 顶层：hash 路由（零依赖）+ 三栏工作台 + 错误边界。
// 路由只有两级：#/ → 项目列表；#/p/<id> → 工作台。
import { Component, useCallback, useEffect, useState, type ReactNode } from 'react';
import { api } from './api';
import { BRAND } from './brand';
import { useProject } from './hooks';
import { ProjectList } from './components/ProjectList';
import { ChatPanel } from './components/ChatPanel';
import { PreviewPane } from './components/PreviewPane';
import { FileTree } from './components/FileTree';
import { VersionList } from './components/VersionList';
import { PublishDialog } from './components/PublishDialog';
import type { PickedElement } from './components/PreviewPane';
import type { Version } from './types';

function parseHash(): { view: 'home' } | { view: 'project'; id: string } {
  const m = location.hash.match(/^#\/p\/([A-Za-z0-9_-]+)/);
  return m ? { view: 'project', id: m[1] } : { view: 'home' };
}

export function App() {
  const [route, setRoute] = useState(parseHash);
  useEffect(() => {
    const onHash = () => setRoute(parseHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  return (
    <ErrorBoundary>
      {/* key={route.id}：同一位置的 <Workbench> 换 id 时若不 remount，上一个项目晚到的 load()（send 收尾的
          setTimeout(load, 400)）会把它的 project/messages 写进当前项目的工作台——名字、版本号、可发布版本全是别人的。
          remount 让旧实例的 setState 落在已卸载组件上被 React 丢弃；顺带清掉不该跨项目的选取 chip。 */}
      {route.view === 'home' ? <ProjectList onOpen={(id) => { location.hash = `/p/${id}`; }} /> : <Workbench key={route.id} id={route.id} />}
    </ErrorBoundary>
  );
}

function Workbench({ id }: { id: string }) {
  const { project, messages, files, validation, viewingVersion, live, loadError, send, stop, reload, viewVersion } = useProject(id);
  const [versions, setVersions] = useState<Version[]>([]);
  const [publishing, setPublishing] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  // 可视化选取：picked 是"点中但还没随 prompt 发出"的元素；picking 是预览是否处于点选态。
  // 两者分开：点中后退出点选态，但 chip 留在输入框上直到发送/移除。
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<PickedElement | null>(null);
  const currentVersion = project?.current_version ?? 0;

  // 版本列表随 current_version 变化重拉（新一轮生成 / 恢复版本后都会变）
  useEffect(() => {
    if (!currentVersion) { setVersions([]); return; }
    api.listVersions(id).then((r) => setVersions(r.versions)).catch(() => {});
  }, [id, currentVersion]);

  const showToast = useCallback((m: string) => { setToast(m); setTimeout(() => setToast(null), 3000); }, []);

  // 首页点了"开始生成"进来的：项目刚建、没有版本也没有消息 → 自动发起首轮生成。
  // 用户在首页输入的需求不能丢（否则到了工作台是空输入框，要再打一遍）。
  // sessionStorage 防重入：用户手动停止后刷新页面不应该又自动跑一次。
  useEffect(() => {
    if (!project || project.current_version !== 0 || !project.prompt) return;
    if (messages.length > 0) return;
    const key = `atoms:auto:${id}`;
    if (sessionStorage.getItem(key)) return;
    sessionStorage.setItem(key, '1');
    void send(project.prompt);
  }, [project, messages, send, id]);

  if (loadError) return <div className="center-msg"><p>加载失败：{loadError}</p><button className="btn-primary" onClick={() => reload()}>重试</button></div>;
  if (!project) return <div className="center-msg"><p>加载中…</p></div>;

  const running = project.status === 'running';

  const restore = async (n: number) => {
    try {
      await api.restoreVersion(id, n);
      await reload();
      showToast(`已恢复到 v${n}，后续生成将以它为基线`);
    } catch (e) { showToast((e as Error).message); }
  };

  return (
    <div className="workbench">
      <nav className="topbar">
        <a className="brand" href="#/">←{BRAND}</a>
        <span className="topbar-status" title={provider}>
          <span className={`dot ${running ? 'running' : 'ok'}`} /> {running ? '生成中' : '就绪'}
        </span>
        <div className="topbar-actions">
          <button className="btn-primary" disabled={!currentVersion} onClick={() => setPublishing(true)}>发布</button>
        </div>
      </nav>
      <div className="columns">
        <ChatPanel
          projectName={project.name}
          messages={messages}
          live={live}
          running={running}
          onSend={send}
          onStop={stop}
          onRename={async (name) => { try { await api.renameProject(id, name); await reload(); } catch (e) { showToast((e as Error).message); } }}
          picked={picked}
          onClearPick={() => setPicked(null)}
        />
        <PreviewPane
          projectId={id}
          files={files}
          version={viewingVersion}
          currentVersion={currentVersion}
          picking={picking}
          onStartPick={() => setPicking(true)}
          onCancelPick={() => setPicking(false)}
          onPicked={(el) => { setPicked(el); setPicking(false); showToast('已选中元素，描述你想怎么改'); }}
          onError={showToast}
        />
        <aside className="panel side">
          <FileTree files={files} validation={validation} />
          <VersionList versions={versions} project={project} viewing={viewingVersion} onView={viewVersion} onRestore={restore} />
        </aside>
      </div>
      {publishing && currentVersion > 0 && <PublishDialog projectId={id} version={viewingVersion ?? currentVersion} onClose={() => setPublishing(false)} />}
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

// 健康状态：只在顶栏显示一个点；/api/health 失败时也照常渲染（server 可能晚于前端起来）
let provider = '';
api.health().then((h) => { provider = h.provider; }).catch(() => {});

class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  render() {
    if (this.state.error) {
      return (
        <div className="center-msg">
          <h2>页面出错了</h2>
          <pre>{this.state.error.message}</pre>
          <button className="btn-primary" onClick={() => location.reload()}>刷新</button>
        </div>
      );
    }
    return this.props.children;
  }
}
