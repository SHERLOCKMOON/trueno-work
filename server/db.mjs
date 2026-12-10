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

// 服务进程从不关库（活到进程结束，句柄随进程回收）。导出 close 是给"用完即弃的库"用的：
// 测试探针用本模块造完数据后起一个子进程 server 读同一个库文件；父进程不松手，这个库文件在 Windows 上就删不掉（能共享读写 ≠ 能删除），临时目录收不干净。
export function close() { db.close(); }

db.exec(`
CREATE TABLE IF NOT EXISTS projects (
  id          TEXT PRIMARY KEY,
  slug        TEXT UNIQUE NOT NULL,
  name        TEXT NOT NULL,
  prompt      TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'idle',   -- 服务端只写 idle | running（从不写 error）；重启时归零，见 resetStaleRunning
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

// 为什么要有这个 helper：上面的建表语句只会建新库；已有库要加列只能 ALTER TABLE，而 SQLite 的 ALTER 没有 IF NOT EXISTS。
// 用 PRAGMA table_info 先看一眼再改，老库启动时就地升级，不用用户手工迁库。
function addColumnIfMissing(table, colName, colDef) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (cols.some((c) => c.name === colName)) return;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${colName} ${colDef}`);
}

// 竞速：一条 prompt 并行跑 N 条 lane，每条 lane 各出一个候选版本；用户挑一个，pick 才把它变成当前版本。
// lane 记在版本行上而不是另开一张 race 表：竞速被打断时已落库的 lane 版本本身就是全部事实，
// 再开一张表等于给同一件事存两份状态（和 projects.current_version 的关系会漂移）。
// 可空：普通轮次的版本 lane 为 NULL，前端据此只给竞速版本画角标。
addColumnIfMissing('versions', 'lane', 'TEXT');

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
  const versions = db.prepare('SELECT n, summary, model, duration_ms, validation, created_at, lane FROM versions WHERE project_id = ? ORDER BY n').all(row.id);
  return { ...row, current_version: Number(row.current_version), versions: versions.map(rowToVersionMeta) };
}

export async function listProjects() {
  const rows = db.prepare('SELECT id, slug, name, status, current_version, created_at, updated_at FROM projects ORDER BY updated_at DESC').all();
  return rows.map((r) => ({ ...r, current_version: Number(r.current_version) }));
}

export async function setProjectStatus(id, status) {
  db.prepare('UPDATE projects SET status = ?, updated_at = ? WHERE id = ?').run(status, now(), id);
}

// 进程内的 running 锁不持久：server 重启/崩溃时在跑的项目会在 DB 里永远留一个 running。
// 服务端的互斥检查看的是进程内 Set（重启后为空），所以残留值不会造成 409——危害是 API 对外报告一个假状态：
// 没有任何一轮能活过进程，列表却说"还在跑"。启动时统一归零。
// 归零语句把 racing 也列进来，是防御性的：当前产品代码只往 DB 写 running（/race 也写 running，见 routes.mjs 的 race 路由），
// 'racing' 目前只存在于进程内 Set 和前端的类型联合里。但 Project.status 的类型契约声称 DB 可能返回 'racing'，
// 归零语句若只认 running，就是在赌"DB 里永远不出现类型上允许的值"——这个赌注没有闸门守，列进来更便宜。
export async function resetStaleRunning() {
  return db.prepare("UPDATE projects SET status = 'idle' WHERE status IN ('running', 'racing')").run();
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

// 竞速 lane 的版本：和 addVersion 一样占下一个 n，但**不**碰 current_version / status——
// 两条 lane 都落完之前谁都不是"当前"，由用户 pick 那一下决定。addVersion 顺手推进 current_version
// 的副作用对 lane 是错的（B 落库会覆盖 A 的"当前"地位），所以不在这里复用它。
export async function addLaneVersion({ projectId, lane, summary, files, validation, model, durationMs }) {
  const n = Number(db.prepare('SELECT COALESCE(MAX(n),0) AS m FROM versions WHERE project_id = ?').get(projectId).m) + 1;
  db.prepare(
    'INSERT INTO versions (project_id, n, summary, files, validation, model, duration_ms, created_at, lane) VALUES (?,?,?,?,?,?,?,?,?)',
  ).run(projectId, n, summary || '', JSON.stringify(files), JSON.stringify(validation || {}), model || '', durationMs || 0, now(), lane || null);
  return getVersion(projectId, n);
}

// pick 的唯一入口："采用 A" = 把某条 lane 的版本设为当前版本。只是 setCurrentVersion 的语义化别名，
// 单独存在是为了让路由层不必知道"pick 就是一个 UPDATE"——将来 pick 要附带清理 loser lane 时只改这里。
export async function pickLaneVersion(projectId, n) {
  const before = await getVersion(projectId, n);
  if (!before) return null;
  if (before.lane == null) return { error: 'version is not a race lane' };
  await setCurrentVersion(projectId, n);
  return getVersion(projectId, n);
}

export async function listVersions(projectId) {
  return db.prepare('SELECT n, summary, model, duration_ms, validation, created_at, lane FROM versions WHERE project_id = ? ORDER BY n').all(projectId).map(rowToVersionMeta);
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
    lane: row.lane ?? null,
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
