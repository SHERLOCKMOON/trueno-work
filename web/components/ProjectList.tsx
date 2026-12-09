// web/components/ProjectList.tsx — 首页：成品模板起手 + 项目网格。没有账号体系，打开即用。
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { BRAND_PARTS, TAGLINE, FOOTER } from '../brand';
import { ThemeSwitch } from './ThemeSwitch';
import type { Project, Template, Showcase } from '../types';

type Props = { onOpen: (id: string) => void };

/** 首屏默认露出的项目卡数量。首页不该随项目数无限长高，其余折叠进「显示全部」。 */
const HOME_PROJECT_LIMIT = 6;
/** 缩略图里 iframe 的画布尺寸（CSS 里 .thumb iframe 的 width/height 与此配套） */
const THUMB_W = 1280;
const THUMB_H = 800;

export function ProjectList({ onOpen }: Props) {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [showcase, setShowcase] = useState<Showcase[] | null>(null);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [name, setName] = useState('');
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [showTemplates, setShowTemplates] = useState(false);

  useEffect(() => {
    api.listProjects().then((r) => setProjects(r.projects)).catch((e) => setErr((e as Error).message));
    // showcase 列表拉不到（比如后端还没重启到带这条路由的版本）就当没有：首页其余部分照常用
    api.showcase().then((r) => setShowcase(r.showcase)).catch(() => setShowcase([]));
    api.templates().then((r) => setTemplates(r.templates)).catch(() => {});
  }, []);

  const create = async (n: string, p: string) => {
    if (!p.trim() || busy) return;
    setBusy(true);
    setErr(null);
    try {
      const { project } = await api.createProject(n.trim() || p.trim().slice(0, 24), p.trim());
      onOpen(project.id);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };

  const createFromShowcase = async (s: Showcase) => {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      const { project } = await api.createShowcase(s.id);
      onOpen(project.id);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };

  const visible = projects?.slice(0, showAll ? undefined : HOME_PROJECT_LIMIT);

  return (
    <div className="home">
      <header className="home-hero">
        <h1>{BRAND_PARTS[0]}<span>{BRAND_PARTS[1]}</span></h1>
        <p className="tagline">{TAGLINE}</p>
        <ThemeSwitch />
      </header>

      <form className="new-app" onSubmit={(e) => { e.preventDefault(); create(name, prompt); }}>
        <input className="name-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="应用名称（可留空，自动取）" maxLength={80} />
        <textarea
          className="prompt-input"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); create(name, prompt); } }}
          placeholder="一个记录每天喝水的小工具，一键打卡，一眼看出周几喝得最少"
          rows={3}
          autoFocus
        />
        <div className="new-app-foot">
        {/* 不在按钮上写时长：这里的 busy 只覆盖"建项目"那几十毫秒（接口一返回就跳进工作台，真正的生成在那里跑）。
            之前写「约 20 秒」而实测首轮 53s——用户拿着这个数去等，等到的结论是"卡了"。耗时预期放在 README / 文档里如实写。 */}
          <button type="submit" className="btn-primary" disabled={!prompt.trim() || busy}>{busy ? '正在打开…' : '开始生成'}</button>
        </div>
        {err && <p className="err">{err}</p>}
      </form>

      <section className="templates">
        <h2>从成品开始</h2>
        {showcase === null && <p className="muted">加载中…</p>}
        <div className="showcase-grid">
          {showcase?.map((s) => (
            <button key={s.id} className="showcase-card" onClick={() => createFromShowcase(s)} disabled={busy} title={`用「${s.name}」开一个新应用`}>
              <Thumb src={api.showcaseThumbUrl(s.id)} title={s.name} />
              <div className="showcase-meta">
                <strong>{s.name}</strong>
                <span>{s.description}</span>
              </div>
            </button>
          ))}
        </div>
        {templates.length > 0 && (
          <p className="template-links">
            <button type="button" className="link" onClick={() => setShowTemplates((v) => !v)} aria-expanded={showTemplates}>
              {showTemplates ? '收起 ↑' : '或者从一句话需求开始 →'}
            </button>
            {showTemplates && (
              <span className="template-items">
                {templates.map((t, i) => (
                  <span key={t.id}>
                    {i > 0 && ' · '}
                    <button className="link" onClick={() => create(t.name, t.prompt)} disabled={busy} title={t.description}>{t.name}</button>
                  </span>
                ))}
              </span>
            )}
          </p>
        )}
      </section>

      <section className="recent">
        <h2>我的应用</h2>
        {projects === null && <p className="muted">加载中…</p>}
        {projects && projects.length === 0 && <p className="muted">还没有应用。从上面开始，或者点一个成品模板。</p>}
        <div className="project-grid">
          {visible?.map((p) => (
            <ProjectCard key={p.id} p={p} onOpen={() => onOpen(p.id)} onDelete={async () => {
              if (!confirm(`删除「${p.name}」？所有版本和数据都会消失，不可恢复。`)) return;
              await api.deleteProject(p.id).catch(() => {});
              setProjects((ps) => ps?.filter((x) => x.id !== p.id) ?? ps);
            }} />
          ))}
        </div>
        {projects && projects.length > HOME_PROJECT_LIMIT && (
          <button type="button" className="link show-all" onClick={() => setShowAll((v) => !v)} aria-expanded={showAll}>
            {showAll ? '收起' : `显示全部 ${projects.length} 个`}
          </button>
        )}
      </section>

      <footer className="home-footer">
        <p>{FOOTER.line}</p>
        {FOOTER.repoUrl && <a href={FOOTER.repoUrl} target="_blank" rel="noreferrer">源码</a>}
      </footer>
    </div>
  );
}

/**
 * 缩略图：把 1280×800 的真实页面等比缩小铺满 .thumb（16:10）。
 * 缩放比例必须在 JS 里算：CSS 的 calc() 不能除以带单位的长度，所以「按容器宽缩放」写不成纯 CSS。
 * 早先的 width:400% + scale(.25) 只在容器恰好 320px 宽时成立，容器一窄 iframe 就只剩一条。
 */
function Thumb({ src, title }: { src: string; title: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const frame = el.querySelector('iframe') as HTMLIFrameElement | null;
    if (!frame) return;
    const apply = () => { frame.style.transform = `scale(${el.clientWidth / THUMB_W})`; };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div className="thumb" ref={ref}>
      <iframe title={title} sandbox="" tabIndex={-1} src={src} width={THUMB_W} height={THUMB_H} loading="lazy" />
    </div>
  );
}

function ProjectCard({ p, onOpen, onDelete }: { p: Project; onOpen: () => void; onDelete: () => void }) {
  const d = new Date(p.created_at);
  // 缩略图走 /preview：服务端已经把 css/js 内联成一个文档。早先是 srcdoc={index.html}，
  // 但 srcdoc 里的 <link href="styles.css"> 按父页解析成 /styles.css —— 那是 SPA 回退的 HTML，样式表解析失败，
  // 结果所有卡片都是无样式的。sandbox="" 下脚本不执行，bootstrap 无副作用。
  return (
    <div className={`project-card ${p.status === 'running' ? 'running' : ''}`}>
      <div className="thumb-click" onClick={onOpen} title={p.name}>
        {p.current_version
          ? <Thumb src={api.previewUrl(p.id, p.current_version)} title={p.name} />
          : <div className="thumb"><span className="muted">尚无版本</span></div>}
      </div>
      <div className="project-meta">
        <button className="project-title" onClick={onOpen}>{p.name}</button>
        <span className="muted">{d.getMonth() + 1}/{d.getDate()} · v{p.current_version}{p.status === 'running' ? ' · 生成中' : ''}</span>
        <button className="btn-ghost small danger" onClick={onDelete} title="删除">删除</button>
      </div>
    </div>
  );
}
