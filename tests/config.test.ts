import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { readBoardToken, readConfig, toView, writeConfig } from '../src/backend/config.service';
import { buildContext } from '../src/backend/repo.service';
import { AppError } from '../src/backend/http';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'cga-config-'));
  execFileSync('git', ['init', '-q', dir]);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

test('写入后读取：token 不出现在 view 中，留空 token 时保留原值', async () => {
  await writeConfig(dir, { owner: 'o', repo: 'r', token: 'secret-1' });
  assert.equal((await readConfig(dir))?.token, 'secret-1');

  await writeConfig(dir, { owner: 'o', repo: 'r2', token: '' });
  const cfg = await readConfig(dir);
  assert.equal(cfg?.token, 'secret-1');
  assert.equal(cfg?.repo, 'r2');

  const view = toView(cfg);
  assert.equal(view.hasToken, true);
  assert.equal(JSON.stringify(view).includes('secret-1'), false);
});

test('配置文件权限为 0600（非 Windows）', async (t) => {
  if (process.platform === 'win32') return t.skip();
  await writeConfig(dir, { token: 'x' });
  const mode = statSync(path.join(dir, '.GitHubActions', 'config.json')).mode & 0o777;
  assert.equal(mode, 0o600);
});

test('自动追加 .gitignore，且只追加一次', async () => {
  writeFileSync(path.join(dir, '.gitignore'), 'node_modules/');
  const first = await writeConfig(dir, { token: 'x' });
  const second = await writeConfig(dir, { token: 'y' });
  assert.equal(first.gitignoreUpdated, true);
  assert.equal(second.gitignoreUpdated, false);
  const lines = readFileSync(path.join(dir, '.gitignore'), 'utf8').split('\n');
  assert.equal(lines[0], 'node_modules/');
  assert.equal(lines.filter(l => l === '.GitHubActions/').length, 1);
});

test('owner/repo 必须同时填写或同时留空；格式非法时拒绝', async () => {
  await assert.rejects(writeConfig(dir, { owner: 'o' }), AppError);
  await assert.rejects(writeConfig(dir, { owner: 'o', repo: 'r', host: 'bad host' }), AppError);
  await assert.rejects(writeConfig(dir, { token: 'has space' }), AppError);
});

test('owner/repo 清空后回到自动识别，并移除 host', async () => {
  await writeConfig(dir, { host: 'ghe.mycorp.com', owner: 'o', repo: 'r' });
  assert.equal((await readConfig(dir))?.host, 'ghe.mycorp.com');
  await writeConfig(dir, { host: 'ghe.mycorp.com', owner: '', repo: '' });
  const cfg = await readConfig(dir);
  assert.equal(cfg?.owner, undefined);
  assert.equal(cfg?.host, undefined);
});

test('buildContext：从 git remote 识别仓库，回退使用 .GitHubBoard 的 token', async () => {
  execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', 'git@github.com:acme/widgets.git']);
  let ctx = await buildContext(dir);
  assert.equal(ctx.resolved, true);
  assert.equal(ctx.repo?.owner, 'acme');
  assert.equal(ctx.repo?.source, 'remote');
  assert.equal(ctx.repo?.webUrl, 'https://github.com/acme/widgets');
  assert.equal(ctx.tokenSource, 'none');

  mkdirSync(path.join(dir, '.GitHubBoard'));
  writeFileSync(path.join(dir, '.GitHubBoard', 'github-sync.json'), JSON.stringify({ token: 'board', owner: 'acme', repo: 'widgets' }));
  assert.equal(await readBoardToken(dir), 'board');
  ctx = await buildContext(dir);
  assert.equal(ctx.tokenSource, 'github-board');

  await writeConfig(dir, { token: 'own' });
  ctx = await buildContext(dir);
  assert.equal(ctx.tokenSource, 'config');
});

test('buildContext：remote 指向 GitLab 时返回 UNSUPPORTED_HOST；非 git 目录返回 NOT_CONFIGURED', async () => {
  execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', 'https://gitlab.com/acme/widgets.git']);
  const ctx = await buildContext(dir);
  assert.equal(ctx.resolved, false);
  assert.equal(ctx.code, 'UNSUPPORTED_HOST');

  const plain = mkdtempSync(path.join(tmpdir(), 'cga-plain-'));
  try {
    const ctx2 = await buildContext(plain);
    assert.equal(ctx2.code, 'NOT_CONFIGURED');
  } finally {
    rmSync(plain, { recursive: true, force: true });
  }
});
