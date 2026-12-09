// web/api.ts — 前端唯一和 /api 说话的地方。组件不直接 fetch。
import type { Project, Version, Message, Template, Showcase, Files, Validation, RunEvent } from './types';

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = (await res.json()).error || msg; } catch { /* 非 JSON 错误体 */ }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

export const api = {
  health: () => fetch('/api/health').then((r) => json<{ ok: boolean; provider: string }>(r)),
  templates: () => fetch('/api/templates').then((r) => json<{ templates: Template[] }>(r)),

  showcase: () => fetch('/api/showcase').then((r) => json<{ showcase: Showcase[] }>(r)),
  createShowcase: (id: string) => fetch(`/api/showcase/${id}`, { method: 'POST' }).then((r) => json<{ project: Project }>(r)),
  showcaseThumbUrl: (id: string) => `/api/showcase/${id}/thumb`,

  listProjects: () => fetch('/api/projects').then((r) => json<{ projects: Project[] }>(r)),
  createProject: (name: string, prompt: string) =>
    fetch('/api/projects', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, prompt }),
    }).then((r) => json<{ project: Project }>(r)),
  getProject: (id: string) =>
    fetch(`/api/projects/${id}`).then((r) => json<{ project: Project; messages: Message[] }>(r)),
  renameProject: (id: string, name: string) =>
    fetch(`/api/projects/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) })
      .then((r) => json<{ project: Project }>(r)),
  deleteProject: (id: string) => fetch(`/api/projects/${id}`, { method: 'DELETE' }).then((r) => json<{ ok: boolean }>(r)),

  listVersions: (id: string) =>
    fetch(`/api/projects/${id}/versions`).then((r) => json<{ versions: Version[] }>(r)),
  getVersion: (id: string, n: number) =>
    fetch(`/api/projects/${id}/versions/${n}`).then((r) => json<{ version: Version }>(r)),
  restoreVersion: (id: string, n: string | number) =>
    fetch(`/api/projects/${id}/versions/${n}/restore`, { method: 'POST' }).then((r) => json<{ project: Project }>(r)),
  // 在线编辑存新版本：不跑 agent，服务端校验通过才落盘。整份 files 一起提交——版本本来就是文件集快照，
  // 只传 diff 会多出一份"怎样算出来的"的状态，没必要。
  saveFiles: (id: string, files: Files, summary?: string) =>
    fetch(`/api/projects/${id}/versions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ files, summary }),
    }).then((r) => json<{ project: Project; version: Version }>(r)),
  getFiles: (id: string, n?: number) =>
    fetch(`/api/projects/${id}/files${n ? `?n=${n}` : ''}`).then((r) => json<{ files: Files; validation: Validation }>(r)),
  previewUrl: (id: string, n?: number) => `/api/projects/${id}/preview${n ? `?n=${n}` : ''}`,
  publish: (id: string, n?: number) =>
    fetch(`/api/projects/${id}/publish`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ n }),
    }).then((r) => json<{ url: string; slug: string; n: number }>(r)),

  kvAll: (id: string) => fetch(`/api/projects/${id}/kv`).then((r) => json<{ kv: Record<string, string> }>(r)),
  kvSet: (id: string, key: string, value: string) =>
    fetch(`/api/projects/${id}/kv/${encodeURIComponent(key)}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ value }),
    }).then((r) => json<{ ok: boolean }>(r)),
  kvDelete: (id: string, key: string) =>
    fetch(`/api/projects/${id}/kv/${encodeURIComponent(key)}`, { method: 'DELETE' }).then((r) => json<{ ok: boolean }>(r)),
  /** 采用某条竞速 lane：把它设为当前版本（响应形状对齐 restoreVersion，另带 version）。 */
  pickRace: (id: string, n: number) =>
    fetch(`/api/projects/${id}/race/${n}/pick`, { method: 'POST' }).then((r) => json<{ project: Project; version: Version }>(r)),
};

/**
 * POST /run 并消费 SSE 流。fetch + ReadableStream 而不是 EventSource：
 * EventSource 只能 GET、不能带 body。每条 `data:` 行是一个 JSON 事件。
 * path 参数：竞速（/race）和普通轮次（/run）共用同一套 SSE 解析，只是端点不同——不另抄一份解析器。
 */
export async function runStream(
  id: string,
  prompt: string,
  onEvent: (ev: RunEvent) => void,
  signal?: AbortSignal,
  path = 'run',
): Promise<void> {
  const res = await fetch(`/api/projects/${id}/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt }),
    signal,
  });
  if (!res.ok || !res.body) {
    let msg = res.statusText;
    try { msg = (await res.json()).error || msg; } catch { /* 空 */ }
    throw new Error(msg);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let idx;
    // SSE 以空行分帧；一帧可能被 TCP 切成多块，所以先攒 buf 再切
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      const frame = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      for (const line of frame.split('\n')) {
        if (!line.startsWith('data:')) continue;
        try { onEvent(JSON.parse(line.slice(5).trim())); } catch { /* 半截 JSON 跳过 */ }
      }
    }
  }
}
