// 用 esbuild（已是开发依赖）打包 tests/*.test.ts，再用 Node 内置的测试运行器执行，不额外引入测试框架。
import { build } from 'esbuild';
import { readdirSync, rmSync, mkdirSync } from 'fs';
import { spawnSync } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, '.test-build');
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

const entries = readdirSync(path.join(root, 'tests'))
  .filter(f => f.endsWith('.test.ts'))
  .map(f => path.join(root, 'tests', f));

await build({
  entryPoints: entries,
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'cjs',
  outdir: outDir,
  outExtension: { '.js': '.cjs' },
  logLevel: 'warning',
});

const files = readdirSync(outDir).filter(f => f.endsWith('.cjs')).map(f => path.join(outDir, f));
const r = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' });
rmSync(outDir, { recursive: true, force: true });
process.exit(r.status ?? 1);
