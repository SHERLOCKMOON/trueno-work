// server/db.mjs — 唯一数据入口。
// 设计原则：SQLite 是唯一事实源；消息、版本快照、KV 都在这里，别处不另存副本。
// 驱动用 node:sqlite（Node 22 内置，零依赖）；所有接口 async，方便将来换 @libsql/client。
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.ATOMS_DATA_DIR || path.join(__dirname, '..', 'data');
mkdirSync(DATA_DIR, { recursive: true });
export const DB_PATH = process.env.ATOMS_DB_PATH || path.join(DATA_DIR, 'atoms.db');

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS projects (
  id          TEXT PRIMARY KEY,
  slug        TEXT UNIQUE NOT NULL,
  name        TEXT NOT NULL,
  prompt      TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'idle',   -- idle | running | error
  current_version INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS versions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  n           INTEGER NOT NULL,
  summary     TEXT NOT NULL DEFAULT '',
  files       TEXT NOT NULL,                  -- JSON { "index.html": "...", ... }
  validation  TEXT NOT NULL DEFAULT '{}',     -- JSON { ok, errors: [], warnings: [] }
  model       TEXT NOT NULL DEFAULT '',
  duration_ms INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  UNIQUE(project_id, n)
);
CREATE TABLE IF NOT EXISTS messages (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  role        TEXT NOT NULL,                  -- user | assistant | event
  kind        TEXT NOT NULL DEFAULT 'text',   -- text | plan | activity | version | error
  content     TEXT NOT NULL,                  -- JSON，结构见 kernel.mjs 的事件映射
  created_at  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS kv (
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  k           TEXT NOT NULL,
  v           TEXT NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (project_id, k)
);
CREATE INDEX IF NOT EXISTS idx_versions_project ON versions(project_id, n);
CREATE INDEX IF NOT EXISTS idx_messages_project ON messages(project_id, id);
`);

const now = () => Date.now();

// ---------- projects ----------
export async function createProject({ name, prompt = '' }) {
  const id = crypto.randomUUID();
  const slug = `${slugify(name)}-${id.slice(0, 6)}`;
  const t = now();
  db.prepare('INSERT INTO projects (id, slug, name, prompt, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?)')
    .run(id, slug, name, prompt, 'idle', t, t);
  return getProject(id);
}

export async function getProject(idOrSlug) {
  const row = db.prepare('SELECT * FROM projects WHERE id = ? OR slug = ?').get(idOrSlug, idOrSlug);
  if (!row) return null;
  const versions = db.prepare('SELECT n, summary, model, duration_ms, validation, created_at FROM versions WHERE project_id = ? ORDER BY n').all(row.id);
  return { ...row, current_version: Number(row.current_version), versions: versions.map(rowToVersionMeta) };
}

export async function listProjects() {
  const rows = db.prepare('SELECT id, slug, name, status, current_version, created_at, updated_at FROM projects ORDER BY updated_at DESC').all();
  return rows.map((r) => ({ ...r, current_version: Number(r.current_version) }));
}

export async function setProjectStatus(id, status) {
  db.prepare('UPDATE projects SET status = ?, updated_at = ? WHERE id = ?').run(status, now(), id);
}

// 进程内的 running 锁不持久：server 重启/崩溃时在跑的项目会在 DB 里永远留一个 running，
// 表现为"按钮一直显示运行中、再发消息 409"。启动时统一归零——没有任何一轮能活过进程。
export async function resetStaleRunning() {
  return db.prepare("UPDATE projects SET status = 'idle' WHERE status = 'running'").run();
}

export async function setProjectName(id, name) {
  db.prepare('UPDATE projects SET name = ?, updated_at = ? WHERE id = ?').run(name, now(), id);
}

export async function deleteProject(id) {
  db.prepare('DELETE FROM projects WHERE id = ?').run(id);
}

// ---------- versions ----------
export async function addVersion({ projectId, summary, files, validation, model, durationMs }) {
  const n = Number(db.prepare('SELECT COALESCE(MAX(n),0) AS m FROM versions WHERE project_id = ?').get(projectId).m) + 1;
  db.prepare(
    'INSERT INTO versions (project_id, n, summary, files, validation, model, duration_ms, created_at) VALUES (?,?,?,?,?,?,?,?)',
  ).run(projectId, n, summary || '', JSON.stringify(files), JSON.stringify(validation || {}), model || '', durationMs || 0, now());
  db.prepare('UPDATE projects SET current_version = ?, status = ?, updated_at = ? WHERE id = ?').run(n, 'idle', now(), projectId);
  return getVersion(projectId, n);
}

export async function getVersion(projectId, n) {
  const row = db.prepare('SELECT * FROM versions WHERE project_id = ? AND n = ?').get(projectId, n);
  return row ? rowToVersion(row) : null;
}

export async function getVersionFiles(projectId, n) {
  const row = db.prepare('SELECT files FROM versions WHERE project_id = ? AND n = ?').get(projectId, n);
  return row ? JSON.parse(row.files) : null;
}

export async function setCurrentVersion(projectId, n) {
  db.prepare('UPDATE projects SET current_version = ?, updated_at = ? WHERE id = ?').run(n, now(), projectId);
}

export async function listVersions(projectId) {
  return db.prepare('SELECT n, summary, model, duration_ms, validation, created_at FROM versions WHERE project_id = ? ORDER BY n').all(projectId).map(rowToVersionMeta);
}

function rowToVersion(row) {
  return {
    id: Number(row.id),
    project_id: row.project_id,
    n: Number(row.n),
    summary: row.summary,
    model: row.model,
    duration_ms: Number(row.duration_ms),
    validation: JSON.parse(row.validation || '{}'),
    created_at: Number(row.created_at),
    files: row.files ? JSON.parse(row.files) : undefined,
  };
}

function rowToVersionMeta(row) {
  const { files, ...rest } = rowToVersion(row);
  return rest;
}

// ---------- messages ----------
export async function addMessage({ projectId, role, kind = 'text', content }) {
  const r = db.prepare('INSERT INTO messages (project_id, role, kind, content, created_at) VALUES (?,?,?,?,?)')
    .run(projectId, role, kind, JSON.stringify(content ?? null), now());
  return { id: Number(r.lastInsertRowid), project_id: projectId, role, kind, content, created_at: now() };
}

export async function listMessages(projectId) {
  return db.prepare('SELECT id, role, kind, content, created_at FROM messages WHERE project_id = ? ORDER BY id').all(projectId)
    .map((m) => ({ id: Number(m.id), role: m.role, kind: m.kind, content: JSON.parse(m.content), created_at: Number(m.created_at) }));
}

export async function clearMessages(projectId) {
  db.prepare('DELETE FROM messages WHERE project_id = ?').run(projectId);
}

// ---------- kv（生成应用的业务数据）----------
const KV_MAX_VALUE = 64 * 1024;
const KV_MAX_KEYS_PER_PROJECT = 200;

export async function kvGet(projectId, key) {
  const row = db.prepare('SELECT v FROM kv WHERE project_id = ? AND k = ?').get(projectId, key);
  return row ? row.v : null;
}

export async function kvSet(projectId, key, v) {
  if (typeof v !== 'string' || v.length > KV_MAX_VALUE) {
    const err = new Error('value too large or not a string');
    err.status = 413;
    throw err;
  }
  const count = db.prepare('SELECT COUNT(*) AS c FROM kv WHERE project_id = ?').get(projectId).c;
  if (count >= KV_MAX_KEYS_PER_PROJECT) {
    const err = new Error('too many keys');
    err.status = 413;
    throw err;
  }
  db.prepare('INSERT INTO kv (project_id, k, v, updated_at) VALUES (?,?,?,?) ON CONFLICT(project_id, k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at')
    .run(projectId, key, v, now());
}

export async function kvAll(projectId) {
  return db.prepare('SELECT k, v FROM kv WHERE project_id = ?').all(projectId)
    .reduce((acc, r) => { acc[r.k] = r.v; return acc; }, {});
}

export async function kvDelete(projectId, key) {
  db.prepare('DELETE FROM kv WHERE project_id = ? AND k = ?').run(projectId, key);
}

export async function kvClear(projectId) {
  db.prepare('DELETE FROM kv WHERE project_id = ?').run(projectId);
}

function slugify(s) {
  return String(s || 'app')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'app';
}
