// web/App.tsx — 顶层：hash 路由（零依赖）+ 三栏工作台 + 错误边界。
// 路由只有两级：#/ → 项目列表；#/p/<id> → 工作台。
import { Component, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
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
import { RacePanel } from './components/RacePanel';
import type { PickedElement } from './components/PreviewPane';
import { locateElement } from './locate';
import type { Lane, Message, RaceLaneResult, Version } from './types';

/** 中栏视图。默认预览；用户切过之后记在 sessionStorage，刷新/换项目不丢（同一会话里"我在看代码"这件事应该保持）。
 *  race（竞速对比）只对有过竞速的项目有意义：没有竞速却恢复成 race 会是一个空面板，所以 loadView 把它降级回 preview。 */
type StageView = 'preview' | 'code' | 'assets' | 'race';
const VIEW_KEY = 'atoms:stage-view';
function loadView(): StageView {
  const v = sessionStorage.getItem(VIEW_KEY);
  return v === 'code' || v === 'assets' ? v : 'preview';
}

/** 最近一次竞速的结果（回放用）：取最后一条 kind:'race' 消息。没有竞速 → null，竞速 tab 不出现。 */
function lastRace(messages: Message[]): { lanes: RaceLaneResult[] } | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === 'assistant' && m.kind === 'race') return { lanes: m.content.lanes };
  }
  return null;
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
  const { project, messages, files, validation, viewingVersion, live, loadError, send, stop, stopping, reload, viewVersion } = useProject(id);
  const [versions, setVersions] = useState<Version[]>([]);
  const [publishing, setPublishing] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  // 可视化选取：picked 是"点中但还没随 prompt 发出"的元素；picking 是预览是否处于点选态。
  // 两者分开：点中后退出点选态，但 chip 留在输入框上直到发送/移除。
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<PickedElement | null>(null);
  // 「跳到源码行」的请求。每次点都生成新对象：CodeView 按引用触发，同一个元素点两次也要再滚一次。
  const [jumpTo, setJumpTo] = useState<{ file: string; line: number } | null>(null);
  // 定位是纯函数、只依赖「点中的元素 + 当前版本的文件」。放在这里算而不是 ChatPanel 里：
  // ChatPanel 只负责展示；规则只活在 web/locate.ts 一处。
  const pickedLocation = useMemo(() => (picked ? locateElement(files, picked) : null), [picked, files]);
  const currentVersion = project?.current_version ?? 0;
  const [view, setView] = useState<StageView>(loadView);
  const setStageView = (v: StageView) => { setView(v); sessionStorage.setItem(VIEW_KEY, v); };
  // 出了新版本而用户不在预览 → 自动回预览：生成完最想看的是结果，不是代码。只在"有版本之后"触发，
  // 首次加载（0→已有版本号）不算——那时候应该恢复用户上次看的视图。
  // 例外：版本号是用户主动操作产生的（手动保存代码 / 采用竞速 lane）不触发——人正停在代码页干活或在竞速面板上对比，
  // 被弹去预览是打断。采用竞速尤其要留在面板上：用户可能还想看看没选的那个，或者反悔改选。
  // 规则归属在"存版本的那条路径"上，而不是这个全局 effect 猜。
  const hadVersion = useRef(currentVersion > 0);
  const manualVersion = useRef<number | null>(null);
  useEffect(() => {
    if (manualVersion.current === currentVersion) { hadVersion.current = currentVersion > 0; return; }
    const fresh = hadVersion.current && currentVersion > 0 && !viewingVersion;
    hadVersion.current = currentVersion > 0;
    if (fresh && view !== 'preview') setStageView('preview');
  }, [currentVersion]);
  const assetCount = listAssets(files).length;
  // 竞速 tab 的数据源：进行中的竞速看 live.race（result 在 race_done 前为 null）；刷新后 / 普通轮次看最后一条 kind:'race' 消息。
  const liveRace = !!live?.race;
  const raceResult = liveRace ? live.race!.result : lastRace(messages)?.lanes ?? null;
  const hasRace = liveRace || !!raceResult;
  const raceRunning = liveRace && !live?.done;

  // 竞速开始 → 自动切到竞速 tab：两条 lane 的进度是这一轮的主产物，用户此刻最想看的是并排的两个预览。
  // 只在"刚进入竞速"那一帧触发（raceRunning 由 false 变 true），不在 deps 里放 live 整个对象以免每个 delta 都重跑。
  const wasRacing = useRef(false);
  useEffect(() => {
    if (raceRunning && !wasRacing.current) setStageView('race');
    wasRacing.current = raceRunning;
  }, [raceRunning]);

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

  // 采用某条竞速 lane：服务端把它设为 current_version 并 seed 回主工作区；这里和 restore 走同一条 reload 路径，
  // 让预览 / 版本列表 / 代码页全部基于新 current_version 重拉（三处各自己刷新 = 三份状态要同步）。
  // 先记 manualVersion 再 reload：reload 会让 current_version 变化，全局 effect 看到"出了新版本"会把视图弹回预览——
  // 而用户此刻正停在 A|B 对比面板上，采用之后还要能继续看另一个 / 改选（浏览器 e2e 抓到的真问题）。
  const pickLane = async (lane: Lane, n: number) => {
    try {
      await api.pickRace(id, n);
      manualVersion.current = n;
      await reload();
      showToast(`已采用 ${lane}（版本 ${n}），后续生成将以它为基线`);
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
          stopping={stopping}
          onSend={send}
          onStop={stop}
          onRename={async (name) => { try { await api.renameProject(id, name); await reload(); } catch (e) { showToast((e as Error).message); } }}
          picked={picked}
          onClearPick={() => setPicked(null)}
          pickedLocation={pickedLocation}
          onJumpToSource={pickedLocation?.kind === 'found' ? () => { setJumpTo({ file: pickedLocation.file, line: pickedLocation.line }); setStageView('code'); } : undefined}
          onCompare={() => setStageView('race')}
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
            {/* 竞速 tab 只在有竞速（进行中或最近一次结果）时出现：没有竞速的项目多一个永远空着的 tab 只是噪音。 */}
            {hasRace && (
              <button
                role="tab"
                aria-selected={view === 'race'}
                className={`stage-tab ${view === 'race' ? 'active' : ''}`}
                onClick={() => setStageView('race')}
              >
                竞速 A|B
                {raceRunning && <span className="count">进行中</span>}
              </button>
            )}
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
                version={viewingVersion ?? currentVersion}
                files={files}
                validation={validation}
                editable={currentVersion > 0 && !viewingVersion && !running}
                focusLine={jumpTo}
                onSaved={async (n) => { manualVersion.current = n; await reload(); showToast(`已保存为 v${n}`); }}
                onSaveError={(m) => showToast(m)}
              />
            )}
            {view === 'assets' && <AssetsView files={files} />}
            {view === 'race' && hasRace && (
              <RacePanel
                projectId={id}
                lanes={liveRace ? live.race!.lanes : null}
                result={raceResult}
                running={raceRunning}
                currentVersion={currentVersion}
                onPick={pickLane}
              />
            )}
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
