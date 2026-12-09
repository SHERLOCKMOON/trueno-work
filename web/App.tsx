// web/App.tsx — 顶层：hash 路由（零依赖）+ 三栏工作台 + 错误边界。
// 路由只有两级：#/ → 项目列表；#/p/<id> → 工作台。
import { Component, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { api } from './api';
import { BRAND } from './brand';
import { useProject } from './hooks';
import { ProjectList } from './components/ProjectList';
import { ChatPanel } from './components/ChatPanel';
import { PreviewPane } from './components/PreviewPane';
import { CodeView } from './components/CodeView';
import { AssetsView, listAssets } from './components/AssetsView';
import { VersionList } from './components/VersionList';
import { PublishDialog } from './components/PublishDialog';
import { ThemeSwitch } from './components/ThemeSwitch';
import type { PickedElement } from './components/PreviewPane';
import type { Version } from './types';

/** 中栏视图。默认预览；用户切过之后记在 sessionStorage，刷新/换项目不丢（同一会话里"我在看代码"这件事应该保持）。 */
type StageView = 'preview' | 'code' | 'assets';
const VIEW_KEY = 'atoms:stage-view';
function loadView(): StageView {
  const v = sessionStorage.getItem(VIEW_KEY);
  return v === 'code' || v === 'assets' ? v : 'preview';
}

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
  const [view, setView] = useState<StageView>(loadView);
  const setStageView = (v: StageView) => { setView(v); sessionStorage.setItem(VIEW_KEY, v); };
  // 出了新版本而用户不在预览 → 自动回预览：生成完最想看的是结果，不是代码。只在"有版本之后"触发，
  // 首次加载（0→已有版本号）不算——那时候应该恢复用户上次看的视图。
  // 例外：手动保存代码（v 是用户自己在代码页存的）不触发——人正停在代码页干活，被弹去预览是打断，
  // 而且手动存版本往往要连着改几处。规则归属在"存版本的那条路径"上，而不是这个全局 effect 猜。
  const hadVersion = useRef(currentVersion > 0);
  const manualVersion = useRef<number | null>(null);
  useEffect(() => {
    if (manualVersion.current === currentVersion) { hadVersion.current = currentVersion > 0; return; }
    const fresh = hadVersion.current && currentVersion > 0 && !viewingVersion;
    hadVersion.current = currentVersion > 0;
    if (fresh && view !== 'preview') setStageView('preview');
  }, [currentVersion]);
  const assetCount = listAssets(files).length;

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
          <ThemeSwitch compact />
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
        {/* 中栏：视图切换条 + 当前视图。预览/代码/素材三者都是"看产物"，共用一个头部，切视图不换列。
            选取态只在预览下有意义，所以在头部而非 PreviewPane 内——但按钮归属预览，非预览视图时禁用。 */}
        <section className="panel stage">
          <header className="stage-tabs" role="tablist" aria-label="产物视图">
            {(['preview', 'code', 'assets'] as StageView[]).map((v) => (
              <button
                key={v}
                role="tab"
                aria-selected={view === v}
                className={`stage-tab ${view === v ? 'active' : ''}`}
                onClick={() => setStageView(v)}
              >
                {v === 'preview' ? '预览' : v === 'code' ? '代码' : '素材'}
                {v === 'code' && Object.keys(files).length > 0 && <span className="count">{Object.keys(files).length}</span>}
                {v === 'assets' && assetCount > 0 && <span className="count">{assetCount}</span>}
              </button>
            ))}
            <span className="stage-spacer" />
            {view === 'code' && currentVersion > 0 && (
              <span className="stage-note">
                {viewingVersion ? `查看 v${viewingVersion} 的代码 · 历史快照` : running ? `v${currentVersion} · agent 生成中，暂不能手改` : `v${currentVersion}`}
              </span>
            )}
          </header>
          <div className="stage-body">
            {view === 'preview' && (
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
            )}
            {/* 可手改的条件：看的是当前版本、agent 没在跑。看历史时改了也没地方落（那不是工作区）；
                agent 在跑时它正在 write 同一份文件，谁后写谁赢——两边不能同时动。 */}
            {view === 'code' && (
              <CodeView
                projectId={id}
                files={files}
                validation={validation}
                editable={currentVersion > 0 && !viewingVersion && !running}
                onSaved={async (n) => { manualVersion.current = n; await reload(); showToast(`已保存为 v${n}`); }}
                onSaveError={(m) => showToast(m)}
              />
            )}
            {view === 'assets' && <AssetsView files={files} />}
          </div>
        </section>
        <aside className="panel side">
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
