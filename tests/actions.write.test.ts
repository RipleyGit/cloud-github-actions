// 写操作只用模拟的 GitHub 测试，不会访问网络。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dispatchWorkflow, rerunJob, runAction } from '../src/backend/actions.service';
import { getJobLogs, clearLogCache } from '../src/backend/logs.service';
import { EtagCache, GithubClient } from '../src/backend/github.client';
import { AppError } from '../src/backend/http';
import type { RepoSession } from '../src/backend/repo.service';

interface Call {
  method: string;
  url: string;
  body?: unknown;
  headers: Record<string, string>;
}

type Handler = (call: Call) => Response | Promise<Response>;

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

function session(handler: Handler): { s: RepoSession; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const call: Call = {
      method: init?.method ?? 'GET',
      url,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      headers: (init?.headers ?? {}) as Record<string, string>,
    };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
  const s: RepoSession = {
    repo: {
      ref: { host: 'github.com', owner: 'o', repo: 'r' },
      source: 'remote',
      host: { kind: 'github', apiBase: 'https://api.test', webBase: 'https://github.test' },
    },
    client: new GithubClient({ apiBase: 'https://api.test', token: 't', fetchImpl, cache: new EtagCache() }),
    repoPath: '/repos/o/r',
  };
  return { s, calls };
}

const WORKFLOW_YAML = Buffer.from('on:\n  workflow_dispatch:\n    inputs:\n      env:\n        type: choice\n        options: [dev, prod]\n        required: true\n').toString('base64');

/** 模拟一个可手动触发的 workflow；runsAfter 控制触发后的 run 列表 */
function dispatchHandler(opts: {
  dispatch: (call: Call) => Response;
  runsBefore: number[];
  runsAfter: number[][];
}): Handler {
  let dispatched = false;
  let polls = 0;
  return call => {
    const u = new URL(call.url);
    if (u.pathname === '/repos/o/r/actions/workflows/7') return json({ id: 7, path: '.github/workflows/deploy.yml' });
    if (u.pathname === '/repos/o/r/contents/.github/workflows/deploy.yml') return json({ content: WORKFLOW_YAML });
    if (u.pathname === '/repos/o/r/actions/workflows/7/runs') {
      assert.equal(u.searchParams.get('event'), 'workflow_dispatch');
      assert.equal(u.searchParams.get('branch'), 'main');
      const ids = dispatched ? opts.runsAfter[Math.min(polls++, opts.runsAfter.length - 1)] ?? [] : opts.runsBefore;
      return json({ workflow_runs: ids.map(id => ({ id })) });
    }
    if (u.pathname === '/repos/o/r/actions/workflows/7/dispatches') {
      const res = opts.dispatch(call);
      if (res.ok) dispatched = true;
      return res;
    }
    return json({ message: 'unexpected ' + u.pathname }, 500);
  };
}

const noSleep = { sleep: async () => {} };

test('dispatch：204 后轮询，取比基线大的最小 run ID', async () => {
  const { s, calls } = session(dispatchHandler({
    dispatch: () => new Response(null, { status: 204 }),
    runsBefore: [100, 90],
    runsAfter: [[100, 90], [102, 101, 100]],
  }));
  const res = await dispatchWorkflow(s, 7, { ref: 'main', inputs: { env: 'prod' } }, noSleep);
  assert.deepEqual(res, { runId: 101 });
  const post = calls.find(c => c.method === 'POST');
  assert.deepEqual(post?.body, { ref: 'main', inputs: { env: 'prod' }, return_run_details: true });
});

test('dispatch：响应里有 workflow_run_id 时直接使用，不再轮询', async () => {
  const { s, calls } = session(dispatchHandler({
    dispatch: () => json({ workflow_run_id: 555 }),
    runsBefore: [100],
    runsAfter: [[]],
  }));
  assert.deepEqual(await dispatchWorkflow(s, 7, { ref: 'main', inputs: { env: 'dev' } }, noSleep), { runId: 555 });
  assert.equal(calls.filter(c => c.url.includes('/runs?')).length, 1);
});

test('dispatch：主机不认识 return_run_details 时去掉参数重试', async () => {
  const { s, calls } = session(dispatchHandler({
    dispatch: call => (call.body as Record<string, unknown>).return_run_details
      ? json({ message: 'Invalid request. "return_run_details" is not a permitted key.' }, 422)
      : new Response(null, { status: 204 }),
    runsBefore: [],
    runsAfter: [[1]],
  }));
  assert.deepEqual(await dispatchWorkflow(s, 7, { ref: 'main', inputs: { env: 'dev' } }, noSleep), { runId: 1 });
  assert.equal(calls.filter(c => c.method === 'POST').length, 2);
});

test('dispatch：一直找不到新 run 时返回 null', async () => {
  const { s } = session(dispatchHandler({
    dispatch: () => new Response(null, { status: 204 }),
    runsBefore: [5],
    runsAfter: [[5]],
  }));
  assert.deepEqual(await dispatchWorkflow(s, 7, { ref: 'main', inputs: { env: 'dev' } }, { ...noSleep, pollAttempts: 3 }), { runId: null });
});

test('dispatch：参数不合法时不会发出触发请求', async () => {
  const { s, calls } = session(dispatchHandler({
    dispatch: () => new Response(null, { status: 204 }),
    runsBefore: [],
    runsAfter: [[]],
  }));
  await assert.rejects(dispatchWorkflow(s, 7, { ref: 'main', inputs: { env: 'staging' } }, noSleep), /env 必须是以下之一/);
  await assert.rejects(dispatchWorkflow(s, 7, { ref: 'main', inputs: { env: 'dev', extra: '1' } }, noSleep), /没有声明这些参数/);
  await assert.rejects(dispatchWorkflow(s, 7, { ref: '../x' }, noSleep), /ref 格式不正确/);
  assert.equal(calls.filter(c => c.method === 'POST').length, 0);
});

test('rerun / rerun-failed / cancel / 单个 job 重跑：调用正确的接口', async () => {
  const { s, calls } = session(() => new Response(null, { status: 201 }));
  await runAction(s, 9, 'rerun');
  await runAction(s, 9, 'rerun-failed');
  await runAction(s, 9, 'cancel');
  await rerunJob(s, 3);
  assert.deepEqual(calls.map(c => `${c.method} ${new URL(c.url).pathname}`), [
    'POST /repos/o/r/actions/runs/9/rerun',
    'POST /repos/o/r/actions/runs/9/rerun-failed-jobs',
    'POST /repos/o/r/actions/runs/9/cancel',
    'POST /repos/o/r/actions/jobs/3/rerun',
  ]);
});

test('写操作错误映射：取消已结束的 run、权限不足', async () => {
  const conflict = session(() => json({ message: 'Cannot cancel a workflow run that is completed.' }, 409)).s;
  await assert.rejects(runAction(conflict, 9, 'cancel'), (e: unknown) => e instanceof AppError && /已经结束/.test(e.message));
  const forbidden = session(() => json({ message: 'Resource not accessible by personal access token' }, 403)).s;
  await assert.rejects(runAction(forbidden, 9, 'rerun'), (e: unknown) => e instanceof AppError && /Actions 写权限/.test(e.message));
});

// ---- 日志下载 ----

const JOB = {
  id: 3, status: 'completed', run_attempt: 1,
  steps: [{ number: 1, started_at: '2026-01-01T00:00:00Z' }, { number: 2, started_at: '2026-01-01T00:00:10Z' }],
};
const LOG_TEXT = '2026-01-01T00:00:00.1Z setup\n2026-01-01T00:00:10.1Z ##[group]Run make\n2026-01-01T00:00:11.0Z ##[error]boom\n';

test('日志：手动跟随 302，blob 请求不带 token；已完成 job 的结果会缓存', async () => {
  clearLogCache();
  const { s, calls } = session(call => {
    const u = new URL(call.url);
    if (u.pathname === '/repos/o/r/actions/jobs/3') return json(JOB);
    if (u.pathname === '/repos/o/r/actions/jobs/3/logs') {
      return new Response(null, { status: 302, headers: { location: 'https://blob.test/log?sig=1' } });
    }
    if (u.host === 'blob.test') return new Response(LOG_TEXT, { status: 200 });
    return json({}, 500);
  });
  const step2 = await getJobLogs(s, 3, 2, 100);
  assert.equal(step2.ready, true);
  if (step2.ready) {
    assert.deepEqual(step2.lines.map(l => [l.kind, l.text]), [['group', 'Run make'], ['error', 'boom']]);
    assert.deepEqual(step2.steps, [{ number: 1, lineCount: 1 }, { number: 2, lineCount: 2 }]);
  }
  const blob = calls.find(c => c.url.startsWith('https://blob.test'));
  assert.equal(blob?.headers.Authorization, undefined);

  await getJobLogs(s, 3, 1, 100);
  assert.equal(calls.filter(c => c.url.includes('/logs')).length, 1, '第二次读取走缓存');
});

test('日志：tail 只返回最后几行', async () => {
  clearLogCache();
  const { s } = session(call => {
    const u = new URL(call.url);
    if (u.pathname === '/repos/o/r/actions/jobs/3') return json(JOB);
    return new Response(LOG_TEXT, { status: 200 });
  });
  const res = await getJobLogs(s, 3, undefined, 1);
  assert.ok(res.ready);
  if (res.ready) {
    assert.equal(res.totalLines, 3);
    assert.equal(res.truncated, true);
    assert.deepEqual(res.lines.map(l => l.text), ['boom']);
  }
});

test('日志：运行中的 job 日志 404 时返回 ready=false 并提示重试', async () => {
  clearLogCache();
  const { s } = session(call => {
    const u = new URL(call.url);
    if (u.pathname === '/repos/o/r/actions/jobs/3') return json({ ...JOB, status: 'in_progress' });
    return json({ message: 'The specified blob does not exist.' }, 404);
  });
  const res = await getJobLogs(s, 3, 1, 100);
  assert.equal(res.ready, false);
  if (!res.ready) assert.ok(res.retryAfterMs > 0);
});

test('日志：拒绝非 https 的跳转地址', async () => {
  clearLogCache();
  const { s } = session(call => {
    const u = new URL(call.url);
    if (u.pathname === '/repos/o/r/actions/jobs/3') return json(JOB);
    return new Response(null, { status: 302, headers: { location: 'http://evil.test/x' } });
  });
  await assert.rejects(getJobLogs(s, 3, 1, 100), /无效的日志下载地址/);
});
