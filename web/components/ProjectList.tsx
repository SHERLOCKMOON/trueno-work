// web/components/ProjectList.tsx — 首页：成品模板起手 + 项目网格。没有账号体系，打开即用。
import { useEffect, useState } from 'react';
import { api } from '../api';
import { BRAND_PARTS, TAGLINE, FOOTER } from '../brand';
import type { Project, Template, Showcase } from '../types';

type Props = { onOpen: (id: string) => void };

export function ProjectList({ onOpen }: Props) {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [showcase, setShowcase] = useState<Showcase[] | null>(null);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [name, setName] = useState('');
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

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

  return (
    <div className="home">
      <header className="home-hero">
        <h1>{BRAND_PARTS[0]}<span>{BRAND_PARTS[1]}</span></h1>
        <p className="tagline">{TAGLINE}</p>
      </header>

      <form className="new-app" onSubmit={(e) => { e.preventDefault(); create(name, prompt); }}>
        <input className="name-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="应用名称（可留空，自动取）" maxLength={80} />
        <textarea
          className="prompt-input"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); create(name, prompt); } }}
          placeholder="想做个什么？例如：一个记账本，能按分类记录支出，月底看饼图"
          rows={3}
          autoFocus
        />
        <div className="new-app-foot">
          <span className="muted">Enter 开始 · 首次生成约 10–30 秒</span>
          <button type="submit" className="btn-primary" disabled={!prompt.trim() || busy}>{busy ? '创建中…' : '开始生成'}</button>
        </div>
        {err && <p className="err">{err}</p>}
      </form>

      <section className="templates">
        <h2>从成品开始 <span className="muted">点开即用，再用对话改</span></h2>
        {showcase === null && <p className="muted">加载中…</p>}
        <div className="showcase-grid">
          {showcase?.map((s) => (
            <button key={s.id} className="showcase-card" onClick={() => createFromShowcase(s)} disabled={busy} title={`用「${s.name}」开一个新应用`}>
              <div className="thumb">
                <iframe title={s.name} sandbox="" tabIndex={-1} src={api.showcaseThumbUrl(s.id)} loading="lazy" />
              </div>
              <div className="showcase-meta">
                <strong>{s.name}</strong>
                <span>{s.description}</span>
              </div>
            </button>
          ))}
        </div>
        {templates.length > 0 && (
          <p className="template-links">
            或从一个需求开始（会生成 10–30 秒）：
            {templates.map((t, i) => (
              <span key={t.id}>
                {i > 0 && ' · '}
                <button className="link" onClick={() => create(t.name, t.prompt)} disabled={busy} title={t.description}>{t.name}</button>
              </span>
            ))}
          </p>
        )}
      </section>

      <section className="recent">
        <h2>我的应用 <span className="muted">{projects ? projects.length : ''}</span></h2>
        {projects === null && <p className="muted">加载中…</p>}
        {projects && projects.length === 0 && <p className="muted">还没有应用。从上面开始，或者点一个成品模板。</p>}
        <div className="project-grid">
          {projects?.map((p) => (
            <ProjectCard key={p.id} p={p} onOpen={() => onOpen(p.id)} onDelete={async () => {
              if (!confirm(`删除「${p.name}」？所有版本和数据都会消失，不可恢复。`)) return;
               await api.deleteProject(p.id).catch(() => {});
               setProjects((ps) => ps?.filter((x) => x.id !== p.id) ?? ps);
            }} />
          ))}
        </div>
      </section>

      <footer className="home-footer">
        <p>{FOOTER.line}</p>
        {FOOTER.repoUrl && <a href={FOOTER.repoUrl} target="_blank" rel="noreferrer">源码仓库</a>}
      </footer>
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
      <div className="thumb" onClick={onOpen}>
        {p.current_version ? <iframe title={p.name} sandbox="" tabIndex={-1} src={api.previewUrl(p.id, p.current_version)} loading="lazy" /> : <span className="muted">v{p.current_version}</span>}
      </div>
      <div className="project-meta">
        <button className="project-title" onClick={onOpen}>{p.name}</button>
        <span className="muted">{d.getMonth() + 1}/{d.getDate()} · v{p.current_version}{p.status === 'running' ? ' · 生成中' : ''}</span>
        <button className="btn-ghost small danger" onClick={onDelete} title="删除">删除</button>
      </div>
    </div>
  );
}
