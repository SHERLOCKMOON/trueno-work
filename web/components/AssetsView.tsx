// web/components/AssetsView.tsx — 中栏「素材」视图：assets/ 下的图片文件，网格缩略图 + 点开看大图。
//
// 编码方式和 server/routes.mjs inlineAssets 完全一致（encodeURIComponent），所以这里看到的就是预览/公开页里的样子。
// 现在只有 SVG——它是文本，能存进 files JSON。位图（png/jpg）要外部生图服务，是扩展项，这里按扩展名预留了分类但不假装支持。
import { useEffect, useState } from 'react';
import type { Files } from '../types';

const isImage = (n: string) => /^assets\/.+\.(svg|png|jpe?g|gif|webp)$/i.test(n);
const isSvg = (n: string) => /\.svg$/i.test(n);
const uriOf = (name: string, content: string) =>
  isSvg(name) ? 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(content.trim()) : '';

export function listAssets(files: Files) {
  return Object.keys(files).filter(isImage).sort();
}

export function AssetsView({ files }: { files: Files }) {
  const assets = listAssets(files);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => { if (open && !assets.includes(open)) setOpen(null); }, [assets.join('|')]);
  // Esc 关大图：和选取态的 Esc 行为一致
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  if (assets.length === 0) {
    return (
      <section className="stage-assets">
        <div className="empty-preview">
          <p>这个应用还没有图片素材</p>
          <span>生成的应用是纯代码 + CSS 画的。想要插图，在左侧告诉 agent，例如「首页加一张插画」</span>
        </div>
      </section>
    );
  }

  const current = open ? assets.find((a) => a === open) ?? assets[0] : null;
  return (
    <section className="stage-assets">
      <div className="asset-grid">
        {assets.map((n) => (
          <button key={n} className={`asset-card ${n === open ? 'active' : ''}`} onClick={() => setOpen(n)} title={n}>
            <div className="asset-thumb"><img src={uriOf(n, files[n])} alt="" /></div>
            <div className="asset-meta"><span className="asset-name">{n.replace(/^assets\//, '')}</span><span className="size">{(files[n].length / 1024).toFixed(1)}K</span></div>
          </button>
        ))}
      </div>
      {current && (
        <div className="asset-lightbox" onClick={() => setOpen(null)} role="button" aria-label="关闭">
          <img src={uriOf(current, files[current])} alt={current} onClick={(e) => e.stopPropagation()} />
          <div className="asset-lightbox-meta">
            <code>{current}</code>
            <span>{(files[current].length / 1024).toFixed(1)}K · SVG</span>
            <button className="btn-ghost small" onClick={() => setOpen(null)}>关闭 · Esc</button>
          </div>
        </div>
      )}
    </section>
  );
}
