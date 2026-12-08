// gh CLI 查找：PATH 里没有 gh 时回退到常见安装路径。用假的可执行脚本验证，不访问网络。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { ghAuthToken } from '../src/backend/git.service';

/** 在临时目录里放一个假的 gh，执行时返回给定输出 */
function makeFakeGh(output: string): { dir: string; cleanup(): void } {
  const dir = mkdtempSync(path.join(tmpdir(), 'cga-gh-'));
  const script = path.join(dir, 'gh');
  writeFileSync(script, `#!/bin/sh\necho ${output}\n`);
  chmodSync(script, 0o755);
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

async function withPath<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  const before = process.env.PATH;
  process.env.PATH = dir;
  try {
    return await fn();
  } finally {
    process.env.PATH = before;
  }
}

test('PATH 里的 gh 输出的 token 被采用', async () => {
  const fake = makeFakeGh('ghp_fake_token_for_test');
  try {
    assert.equal(await withPath(fake.dir, () => ghAuthToken('github.com')), 'ghp_fake_token_for_test');
  } finally {
    fake.cleanup();
  }
});

test('gh 未登录该主机时返回 null', async () => {
  const fake = makeFakeGh('not logged in to nonexistent.invalid');
  try {
    // 假 gh 输出多个词，不构成合法 token；随后回退到常见安装路径，对本机不存在的域名同样失败
    assert.equal(await withPath(fake.dir, () => ghAuthToken('nonexistent.invalid')), null);
  } finally {
    fake.cleanup();
  }
});

test('PATH 为空时仍会尝试常见安装路径（不抛异常）', async () => {
  const empty = mkdtempSync(path.join(tmpdir(), 'cga-gh-empty-'));
  try {
    // 本机装了 gh 的话这里可能拿到真实 token，所以只断言返回 string 或 null，不抛异常即可
    const token = await withPath(empty, () => ghAuthToken('nonexistent.invalid'));
    assert.equal(token, null);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});
