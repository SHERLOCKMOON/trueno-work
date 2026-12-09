// web/components/ProjectList.tsx — 首页：模板起手 + 项目网格。没有账号体系，打开即用。
import { useEffect, useState } from 'react';
import { api } from '../api';
import { BRAND_PARTS, TAGLINE, FOOTER } from '../brand';
import type { Project, Template } from '../types';

type Props = { onOpen: (id: string) => void };

export function ProjectList({ onOpen }: Props) {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [name, setName] = useState('');
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api.listProjects().then((r) => setProjects(r.projects)).catch((e) => setErr((e as Error).message));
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
        <h2>从模板开始</h2>
        <div className="template-grid">
          {templates.map((t) => (
            <button key={t.id} className="template" onClick={() => create(t.name, t.prompt)} disabled={busy}>
              <strong>{t.name}</strong>
              <span>{t.description}</span>
            </button>
          ))}
        </div>
      </section>

      <section className="recent">
        <h2>我的应用 <span className="muted">{projects ? projects.length : ''}</span></h2>
        {projects === null && <p className="muted">加载中…</p>}
        {projects && projects.length === 0 && <p className="muted">还没有应用。从上面开始，或者点一个模板。</p>}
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
  const [thumb, setThumb] = useState<string>('');
  // 缩略图：直接拿当前版本的 HTML 当 iframe 内容，零成本还原真实外观
  useEffect(() => {
    if (!p.current_version) return;
    api.getVersion(p.id, p.current_version).then(({ version }) => setThumb(version.files?.['index.html'] ?? '')).catch(() => {});
  }, [p.id, p.current_version]);
  const d = new Date(p.created_at);
  return (
    <div className={`project-card ${p.status === 'running' ? 'running' : ''}`}>
      <div className="thumb" onClick={onOpen}>
        {thumb ? <iframe title={p.name} sandbox="" tabIndex={-1} srcDoc={thumb} /> : <span className="muted">v{p.current_version}</span>}
      </div>
      <div className="project-meta">
        <button className="project-title" onClick={onOpen}>{p.name}</button>
        <span className="muted">{d.getMonth() + 1}/{d.getDate()} · v{p.current_version}{p.status === 'running' ? ' · 生成中' : ''}</span>
        <button className="btn-ghost small danger" onClick={onDelete} title="删除">删除</button>
      </div>
    </div>
  );
}
