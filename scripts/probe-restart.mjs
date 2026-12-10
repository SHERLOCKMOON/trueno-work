// scripts/probe-restart.mjs — 重启归零探针：进程重启后，DB 里残留的 running（以及类型上允许的 racing）必须被复位为 idle。
// 为什么单独一个探针：这是唯一一条"要换个进程才测得到"的规则——同一进程里 Set 锁永远自洽，残留状态只在
// "上一个进程死在轮次中途"时出现，而这之前没有任何测试碰过 resetStaleRunning（架构文档 §3 声称的行为没有闸门守）。
// 不调模型：起一个独立实例（独立端口 + 独立数据目录），只走 /api/projects。
// 用法：node scripts/probe-restart.mjs
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import path from 'node:path';

const PORT = 8792;
const dir = mkdtempSync(path.join(tmpdir(), 'atoms-restart-'));
// 数据目录必须在 db.mjs 加载**之前**定好（模块顶层读环境变量）。
process.env.ATOMS_DATA_DIR = dir;
const { DB_PATH, createProject, setProjectStatus, close } = await import('../server/db.mjs');

let pass = 0, fail = 0;
const check = (ok, name, detail = '') => { if (ok) pass++; else fail++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  (' + detail + ')' : ''}`); };

const wasRunning = await createProject({ name: '__probe_restart_running' });
const wasRacing = await createProject({ name: '__probe_restart_racing' });
const idle = await createProject({ name: '__probe_restart_idle' });
await setProjectStatus(wasRunning.id, 'running');
await setProjectStatus(wasRacing.id, 'racing');
// 父进程造完数据就松手：它握着库句柄时，finally 里的临时目录在 Windows 上删不掉。
close();

// 子进程不继承任何模型凭据：这个探针结构上不可能发出模型请求。
const env = { ...process.env, ATOMS_DATA_DIR: dir, PORT: String(PORT), DEEPSEEK_API_KEY: '', DSH_NEWAPI_KEY: '', OPENAI_API_KEY: '' };
const child = spawn(process.execPath, ['--no-warnings=ExperimentalWarning', 'server/index.mjs'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
child.stdout.on('data', (d) => { log += d; });
child.stderr.on('data', (d) => { log += d; });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let base = `http://127.0.0.1:${PORT}`;
try {
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { await sleep(250); try { up = (await fetch(base + '/api/health')).ok; } catch { /* 还没起来 */ } }
  check(up, '独立实例已启动', up ? '' : log.slice(-300));
  if (!up) throw new Error('server did not start');

  const { projects } = await (await fetch(base + '/api/projects')).json();
  const by = Object.fromEntries(projects.map((p) => [p.id, p]));
  check(by[wasRunning.id]?.status === 'idle', '重启后残留的 running 被归零（竞速途中崩溃留下的也是 running——/race 写的是 running）', 'status=' + by[wasRunning.id]?.status);
  // 防御性：产品代码目前不往 DB 写 racing（它只活在进程内 Set 和前端类型里），这条断言守的是
  // "归零语句覆盖 Project.status 类型联合里全部在跑的值"——不是在复现一个已发生的状态。
  check(by[wasRacing.id]?.status === 'idle', '类型上允许的 racing 残留也被归零（防御性，产品代码不产生它）', 'status=' + by[wasRacing.id]?.status);
  check(by[idle.id]?.status === 'idle' && by[idle.id]?.name === '__probe_restart_idle', '原本 idle 的项目不受影响', 'status=' + by[idle.id]?.status);

  // 复位不是"把所有状态抹平"：归零只发生在启动那一刻，实例活着时库里的状态必须原样报告。
  // 写入者用一个独立的短连接（server 之外的第二方），写完立刻关——不经 server 的 API，因为 API 里写 racing 的入口是 /race，要调模型。
  const writer = new DatabaseSync(DB_PATH);
  try { writer.prepare('UPDATE projects SET status = ? WHERE id = ?').run('racing', idle.id); } finally { writer.close(); }
  const again = (await (await fetch(base + '/api/projects')).json()).projects.find((p) => p.id === idle.id);
  check(again?.status === 'racing', '实例运行期间写入的 racing 不会被误清', 'status=' + again?.status);
} catch (e) {
  fail++; console.log('FAIL 探针异常: ' + (e?.stack || e));
} finally {
  // 等子进程真的退出再删目录：Windows 上子进程还握着 sqlite 句柄时 rm 会半途失败（库文件留下、-wal 删了一半）。
  // 只靠固定 sleep 是在猜时序——监听 exit 事件才是"已退出"的证据。
  const exited = new Promise((r) => child.once('exit', r));
  child.kill();
  await Promise.race([exited, sleep(5000)]);
  // 退出后句柄释放仍可能有一小段延迟：短重试几次，而不是删一次失败就算了。
  let removed = false;
  for (let i = 0; i < 10 && !removed; i++) {
    try { rmSync(dir, { recursive: true, force: true }); removed = !existsSync(dir); } catch { /* 下一轮再试 */ }
    if (!removed) await sleep(200);
  }
  check(removed, '探针清理了自己的临时数据目录', dir);
}

// "没碰开发库"的证据是结构性的：db.mjs 是数据目录的唯一真相，它解析出的库路径落在临时目录里，
// 父子两个进程写的就都是这一个文件。开发库（data/atoms.db）从头到尾没被打开过。
const inTemp = path.resolve(DB_PATH).startsWith(path.resolve(dir) + path.sep);
check(inTemp, '探针的库路径落在临时目录里（开发库没被打开过）', DB_PATH);
console.log(`probe-restart: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
