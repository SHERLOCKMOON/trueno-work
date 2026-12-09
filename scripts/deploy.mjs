// 本机侧部署：打包 → scp（代码 + .env 分开）→ 远端执行 deploy-remote.sh → 外网验证。
//
// 用法（在 trueno_work 下）：
//   node scripts/deploy.mjs user@1.2.3.4            # docker 模式（服务器有 docker compose）
//   node scripts/deploy.mjs user@1.2.3.4 --no-docker # 裸 node 模式
//   node scripts/deploy.mjs user@1.2.3.4 --port 2222 # 非标准 ssh 端口
// 环境：DEPLOY_SSH_KEY=<私钥路径>（可选；默认走 ssh-agent / ~/.ssh/id_*）
//
// key 的处理：不读 .env 内容到内存、不进命令行、不进日志。只是把本地 .env 原样 scp 到远端同名文件，
// 远端脚本用 chmod 600 收尾。打印时只显示 fingerprint。
import { execSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const host = args.find((a) => !a.startsWith('--'));
if (!host || !host.includes('@')) { console.error('usage: node scripts/deploy.mjs user@host [--no-docker] [--port N]'); process.exit(2); }
const noDocker = args.includes('--no-docker');
const portIdx = args.indexOf('--port');
const sshPort = portIdx >= 0 ? args[portIdx + 1] : '22';
const pubHost = host.split('@')[1];

// 闸门 1：本地必须是 CLEAN 的（key 没进任何会被打包的文件）
const scan = spawnSync(process.execPath, ['scripts/key-leak-scan.mjs'], { encoding: 'utf8' });
process.stdout.write(scan.stdout.split('\n').slice(-2).join('\n') + '\n');
if (scan.status !== 0) { console.error('ABORT: key-leak-scan 不干净，不打包'); process.exit(1); }

// 闸门 2：工作区必须干净，否则部署的不是任何一个 commit
const dirty = execSync('git status --porcelain', { encoding: 'utf8' }).trim();
if (dirty) { console.error('ABORT: 工作区有未提交改动，先 commit：\n' + dirty); process.exit(1); }
const head = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();
console.log(`deploying commit ${head}`);

if (!existsSync('.env')) { console.error('ABORT: 没有 .env（需要 DEEPSEEK_API_KEY）'); process.exit(1); }
const envKey = readFileSync('.env', 'utf8').match(/DEEPSEEK_API_KEY=(\S+)/)?.[1];
console.log(`local .env key: ${envKey ? envKey.slice(0, 5) + '…' + envKey.slice(-4) : '(none!)'}`);
if (!envKey) { console.error('ABORT: .env 里没有 DEEPSEEK_API_KEY，部署上去每次生成都失败'); process.exit(1); }

// 打包：排除 node_modules / data / .git / .env / 构建中间物（服务器 npm ci 会重建）
const tmp = mkdtempSync(join(tmpdir(), 'atoms-deploy-'));
const tar = join(tmp, 'trueno_work.tar.gz');
execSync(`tar --exclude=trueno_work/node_modules --exclude=trueno_work/data --exclude=trueno_work/.git --exclude=trueno_work/.env --exclude=trueno_work/.tmp-esbuild --exclude=trueno_work/web/dist -czf "${tar}" trueno_work`, { cwd: resolve('..'), stdio: 'inherit' });
console.log(`tar: ${(statSync(tar).size / 1024).toFixed(0)} KB`);

const sshOpts = ['-o', 'StrictHostKeyChecking=accept-new', ...(process.env.DEPLOY_SSH_KEY ? ['-i', process.env.DEPLOY_SSH_KEY] : [])];
// ssh 用 -p 指定端口，scp 用 -P（大写）——唯一区别，其余选项共用
const ssh = (...a) => spawnSync('ssh', [...sshOpts, '-p', sshPort, host, ...a], { stdio: 'inherit' });
const scp = (src, dst) => spawnSync('scp', [...sshOpts, '-P', sshPort, src, `${host}:${dst}`], { stdio: 'inherit' });

// 远端先 mkdir，再传
console.log('\n== 远端准备 ==');
if (ssh('mkdir -p /opt/atoms/trueno_work /opt/atoms/data').status !== 0) { console.error('ssh 失败'); process.exit(1); }

console.log('\n== 上传 ==');
if (scp(tar, '/opt/atoms/trueno_work.tar.gz').status !== 0) { console.error('scp tar 失败'); process.exit(1); }
if (scp('.env', '/opt/atoms/trueno_work/.env').status !== 0) { console.error('scp .env 失败'); process.exit(1); }
if (scp('scripts/deploy-remote.sh', '/opt/atoms/deploy-remote.sh').status !== 0) { console.error('scp 脚本失败'); process.exit(1); }

console.log('\n== 远端部署（输出只显示尾部）==');
const remote = ssh('bash', '/opt/atoms/deploy-remote.sh', '/opt/atoms/trueno_work.tar.gz', ...(noDocker ? ['--no-docker'] : []));
if (remote.status !== 0) { console.error(`远端部署失败 (exit ${remote.status})。登服务器看：/opt/atoms/data/server.log 或 cd /opt/atoms/trueno_work && docker compose logs`); process.exit(remote.status ?? 1); }

// 外网验证：从本机走公网 IP，不是远端 localhost——这一步才证明"评测人能打开"
console.log('\n== 外网验证 ==');
const ok = await fetch(`http://${pubHost}:8787/api/health`, { signal: AbortSignal.timeout(10000) }).then(async (r) => ({ status: r.status, body: await r.json() })).catch((e) => ({ error: e.cause?.code || e.message }));
console.log(`http://${pubHost}:8787/api/health →`, JSON.stringify(ok));
if (ok.status === 200 && ok.body?.ok) {
  const home = await fetch(`http://${pubHost}:8787/`, { signal: AbortSignal.timeout(10000) }).then((r) => r.status).catch(() => 0);
  console.log(`http://${pubHost}:8787/ → HTTP ${home}`);
  console.log(`\n✅ 公网可访问：http://${pubHost}:8787  —— 把这个填进 docs/笔试-Atoms-Demo-***REMOVED***.md 第 4 节`);
} else {
  console.log(`\n⚠️  本机 localhost 通了但公网不通 → 九成是阿里云「防火墙」没放行 TCP 8787（轻量服务器默认只开 22/80/443）。控制台 → 实例 → 防火墙 → 添加规则 → TCP 8787 / 0.0.0.0/0。`);
  process.exit(3);
}
