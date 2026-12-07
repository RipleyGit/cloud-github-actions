import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EtagCache, GithubClient } from '../src/backend/github.client';
import { AppError } from '../src/backend/http';

interface Call {
  url: string;
  headers: Record<string, string>;
}

/** 模拟 GitHub：第一次返回 200 + ETag，带上相同 If-None-Match 时返回 304 */
function fakeFetch(calls: Call[], opts: { status?: number; body?: unknown; headers?: Record<string, string> } = {}) {
  return (async (url: string, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ url, headers });
    if (headers['If-None-Match'] === '"v1"') return new Response(null, { status: 304 });
    return new Response(JSON.stringify(opts.body ?? { n: calls.length }), {
      status: opts.status ?? 200,
      headers: { 'content-type': 'application/json', etag: '"v1"', ...opts.headers },
    });
  }) as typeof fetch;
}

test('GET 带 ETag：第二次请求发送 If-None-Match，304 时返回缓存的 JSON', async () => {
  const calls: Call[] = [];
  const client = new GithubClient({
    apiBase: 'https://api.example.test', token: 't1', fetchImpl: fakeFetch(calls), cache: new EtagCache(),
  });
  const first = await client.get<{ n: number }>('/repos/o/r/actions/runs');
  const second = await client.get<{ n: number }>('/repos/o/r/actions/runs');
  assert.deepEqual(first, { n: 1 });
  assert.deepEqual(second, { n: 1 });
  assert.equal(calls[0]?.headers['If-None-Match'], undefined);
  assert.equal(calls[1]?.headers['If-None-Match'], '"v1"');
  assert.equal(calls[0]?.headers.Authorization, 'Bearer t1');
});

test('不同 token 不共享 ETag 缓存', async () => {
  const calls: Call[] = [];
  const cache = new EtagCache();
  const fetchImpl = fakeFetch(calls);
  await new GithubClient({ apiBase: 'https://api.example.test', token: 'a', fetchImpl, cache }).get('/x');
  await new GithubClient({ apiBase: 'https://api.example.test', token: 'b', fetchImpl, cache }).get('/x');
  assert.equal(calls[1]?.headers['If-None-Match'], undefined);
});

test('EtagCache 超过容量时淘汰最久未使用的条目', () => {
  const cache = new EtagCache(2);
  cache.set('a', { etag: '1', body: 1 });
  cache.set('b', { etag: '2', body: 2 });
  cache.get('a');
  cache.set('c', { etag: '3', body: 3 });
  assert.equal(cache.size, 2);
  assert.ok(cache.get('a'));
  assert.equal(cache.get('b'), undefined);
});

test('错误映射：401、配额耗尽、404', async () => {
  const mk = (status: number, headers: Record<string, string> = {}) => new GithubClient({
    apiBase: 'https://api.example.test', token: 't', cache: new EtagCache(),
    fetchImpl: fakeFetch([], { status, body: { message: 'boom' }, headers }),
  });
  const expectError = async (client: GithubClient, pattern: RegExp, status: number) => {
    await assert.rejects(client.get('/x'), (e: unknown) => {
      assert.ok(e instanceof AppError);
      assert.equal(e.code, 'GITHUB_ERROR');
      assert.equal(e.status, status);
      assert.match(e.message, pattern);
      return true;
    });
  };
  await expectError(mk(401), /token 无效/, 401);
  await expectError(mk(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1767225600' }), /配额已用完/, 403);
  await expectError(mk(404), /没有该仓库的访问权限/, 404);
  await expectError(mk(422), /422：boom/, 422);
});

test('写请求：202 空响应体返回 null', async () => {
  const client = new GithubClient({
    apiBase: 'https://api.example.test', token: 't', cache: new EtagCache(),
    fetchImpl: (async () => new Response(null, { status: 202 })) as unknown as typeof fetch,
  });
  assert.equal(await client.write('POST', '/repos/o/r/actions/runs/1/cancel'), null);
});
