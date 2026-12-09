// server/env.mjs — 必须是入口的第一个 import：ESM 会把 import 提升，所以 .env 的加载
// 放在独立模块里，保证 kernel.mjs / routes.mjs 读 process.env 时已经就位。
// Node 20.12+ 内置 process.loadEnvFile，不引 dotenv。文件不存在就跳过。
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const envPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.env');
if (existsSync(envPath)) {
  try {
    process.loadEnvFile(envPath);
  } catch (e) {
    console.warn('[env] failed to load .env:', e.message);
  }
}
