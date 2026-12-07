// 二期：失败诊断、部署审批、artifact 文件名、当前提交状态。全部离线，GitHub 用模拟 fetch。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDiagnosisMarkdown, locateAnnotations, mapAnnotation, pickFailedSteps } from '../src/backend/diagnose';
import { getHeadStatus, reviewDeployments, safeFileName, validateReview } from '../src/backend/actions.service';
import { EtagCache, GithubClient } from '../src/backend/github.client';
import { AppError } from '../src/backend/http';
import type { RepoSession } from '../src/backend/repo.service';
import type { Annotation, LogLine, Run } from '../src/shared/types';

interface Call { method: string; url: string; body?: unknown }

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function session(handler: (call: Call) => Response): { s: RepoSession; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const call: Call = {
      method: init?.method ?? 'GET',
      url,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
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

const line = (n: number, kind: LogLine['kind'], text: string): LogLine => ({ n, kind, text });

// ---- mapAnnotation ----

test('mapAnnotation keeps real file paths and drops runner/unsafe paths', () => {
  const real = mapAnnotation({ annotation_level: 'failure', message: 'boom', path: 'src/a.ts', start_line: 12, title: 'T' });
  assert.deepEqual(real, { level: 'failure', title: 'T', message: 'boom', file: 'src/a.ts', fileLine: 12 });

  for (const p of ['.github', '/etc/passwd', 'a/../b', '../x']) {
    const a = mapAnnotation({ annotation_level: 'failure', message: 'm', path: p, start_line: 3 });
    assert.equal(a.file, undefined, p);
    assert.equal(a.fileLine, undefined, p);
  }
});

test('mapAnnotation normalizes unknown level and caps message length', () => {
  const a = mapAnnotation({ annotation_level: 'bogus', message: 'x'.repeat(5000) });
  assert.equal(a.level, 'notice');
  assert.equal(a.message.length, 2000);
  assert.equal(a.title, '');
});

// ---- locateAnnotations ----

test('locateAnnotations matches by first message line and uses each log line once', () => {
  const byStep = new Map<number, LogLine[]>([
    [2, [line(10, 'plain', 'Process completed with exit code 1.'), line(11, 'error', 'Process completed with exit code 1.')]],
    [4, [line(30, 'error', 'Process completed with exit code 1.'), line(31, 'warning', 'deprecated thing')]],
  ]);
  const anns: Annotation[] = [
    { level: 'failure', title: '', message: 'Process completed with exit code 1.' },
    { level: 'failure', title: '', message: 'Process completed with exit code 1.\nmore detail' },
    { level: 'warning', title: '', message: 'deprecated thing' },
    { level: 'failure', title: '', message: 'from a problem matcher, not in log' },
  ];
  const out = locateAnnotations(anns, byStep);
  // plain 行不算候选；两条相同消息依次对应 11 和 30
  assert.deepEqual(out.map(a => [a.step, a.line]), [[2, 11], [4, 30], [4, 31], [undefined, undefined]]);
});

test('locateAnnotations prefers a line of the same level', () => {
  const byStep = new Map<number, LogLine[]>([[1, [line(5, 'warning', 'same text'), line(9, 'error', 'same text')]]]);
  const out = locateAnnotations([{ level: 'failure', title: '', message: 'same text' }], byStep);
  assert.equal(out[0]?.line, 9);
});

// ---- pickFailedSteps ----

test('pickFailedSteps returns tails of failed steps, or the job tail when no step failed', () => {
  const all = Array.from({ length: 10 }, (_, i) => line(i + 1, 'plain', `l${i + 1}`));
  const byStep = new Map<number, LogLine[]>([[1, all.slice(0, 4)], [2, all.slice(4)]]);
  const steps = [
    { number: 1, name: 'ok', conclusion: 'success' },
    { number: 2, name: 'test', conclusion: 'failure' },
  ];
  const failed = pickFailedSteps(steps, byStep, all, 3);
  assert.deepEqual(failed.map(f => [f.number, f.tail.map(l => l.n)]), [[2, [8, 9, 10]]]);

  const none = pickFailedSteps([{ number: 1, name: 'ok', conclusion: 'success' }], byStep, all, 2);
  assert.deepEqual(none.map(f => [f.number, f.tail.map(l => l.n)]), [[0, [9, 10]]]);
  assert.deepEqual(pickFailedSteps([], new Map(), [], 5), []);
});

// ---- buildDiagnosisMarkdown ----

const RUN: Run = {
  id: 1, name: 'CI', displayTitle: 'fix', workflowId: 2, runNumber: 42, runAttempt: 1, event: 'push',
  status: 'completed', conclusion: 'failure', branch: 'main', headSha: 'abcdef0123456789abcdef0123456789abcdef01',
  actor: null, createdAt: '', updatedAt: '', runStartedAt: null, htmlUrl: 'https://github.test/o/r/actions/runs/1',
};

test('buildDiagnosisMarkdown keeps log content inside its code fence', () => {
  const md = buildDiagnosisMarkdown(RUN, 'o/r', [{
    jobId: 9, jobName: 'build', conclusion: 'failure', htmlUrl: '',
    annotations: [
      { level: 'failure', title: '', message: 'type error\nsecond line', file: 'src/a.ts', fileLine: 3 },
      { level: 'notice', title: '', message: 'just a notice' },
    ],
    failedSteps: [{ number: 3, name: 'Test', tail: [line(1, 'plain', 'before'), line(2, 'plain', '```'), line(3, 'plain', 'after')] }],
  }]);
  assert.match(md, /## CI 失败：CI #42/);
  assert.match(md, /- \[failure\] `src\/a\.ts:3` type error\n/);
  assert.doesNotMatch(md, /just a notice/);
  assert.doesNotMatch(md, /second line/);
  // 只有我们自己写的一对 fence
  assert.equal(md.match(/^```$/gm)?.length, 2);
  assert.match(md, /^'''$/m);
});

test('buildDiagnosisMarkdown handles no failed jobs', () => {
  assert.match(buildDiagnosisMarkdown(RUN, 'o/r', []), /没有找到失败的 job/);
});

// ---- validateReview / reviewDeployments ----

test('validateReview rejects malformed requests', () => {
  const bad: unknown[] = [
    null,
    { state: 'maybe', environmentIds: [1] },
    { state: 'approved', environmentIds: [] },
    { state: 'approved', environmentIds: [0] },
    { state: 'approved', environmentIds: ['1'] },
    { state: 'approved', environmentIds: [1.5] },
    { state: 'approved', environmentIds: Array.from({ length: 51 }, (_, i) => i + 1) },
    { state: 'approved', environmentIds: [1], comment: 'x'.repeat(1001) },
  ];
  for (const b of bad) assert.throws(() => validateReview(b), (e: unknown) => e instanceof AppError && e.code === 'BAD_REQUEST');
  assert.deepEqual(validateReview({ state: 'rejected', environmentIds: [3], comment: '  no  ' }), {
    state: 'rejected', environmentIds: [3], comment: 'no',
  });
});

const PENDING = [
  { environment: { id: 1, name: 'staging' }, current_user_can_approve: true, reviewers: [] },
  { environment: { id: 2, name: 'prod' }, current_user_can_approve: false, reviewers: [{ reviewer: { login: 'boss' } }] },
];

test('reviewDeployments only approves environments the user can approve', async () => {
  const { s, calls } = session(c => (c.method === 'GET' ? json(PENDING) : new Response(null, { status: 200 })));
  await assert.rejects(
    reviewDeployments(s, 5, { state: 'approved', environmentIds: [1, 2] }),
    (e: unknown) => e instanceof AppError && e.code === 'BAD_REQUEST',
  );
  assert.equal(calls.filter(c => c.method === 'POST').length, 0);

  assert.deepEqual(await reviewDeployments(s, 5, { state: 'approved', environmentIds: [1] }), { accepted: true });
  const post = calls.find(c => c.method === 'POST');
  assert.equal(post?.url, 'https://api.test/repos/o/r/actions/runs/5/pending_deployments');
  // GitHub 要求 comment 存在，空意见时填默认值
  assert.deepEqual(post?.body, { environment_ids: [1], state: 'approved', comment: 'Approved from CloudCLI' });
});

// ---- safeFileName ----

test('safeFileName strips path separators and leading dots', () => {
  // 没有路径分隔符就无法跳出目录；中间残留的点无害
  assert.equal(safeFileName('../../etc/passwd'), '_.._etc_passwd');
  assert.equal(safeFileName('a\\b/c'), 'a_b_c');
  assert.equal(safeFileName('coverage report (linux)'), 'coverage_report_linux_');
  assert.equal(safeFileName('...'), 'artifact');
  assert.equal(safeFileName('a'.repeat(300)).length, 100);
  assert.equal(safeFileName('dist-v1.2.tar'), 'dist-v1.2.tar');
});

// ---- getHeadStatus ----

test('getHeadStatus counts only the latest run per workflow and event', async () => {
  const run = (id: number, workflow_id: number, status: string, conclusion: string | null, event = 'push') =>
    ({ id, workflow_id, status, conclusion, event, name: 'w', head_sha: 'a'.repeat(40) });
  const { s, calls } = session(() => json({
    workflow_runs: [
      run(1, 10, 'completed', 'failure'),
      run(2, 10, 'completed', 'success'), // 重跑后成功，覆盖 id=1
      run(3, 11, 'in_progress', null),
      run(4, 12, 'completed', 'cancelled'),
      run(5, 12, 'completed', 'timed_out', 'pull_request'),
    ],
  }));
  const st = await getHeadStatus(s, 'a'.repeat(40));
  assert.deepEqual(st, { sha: 'a'.repeat(40), total: 4, success: 1, failure: 1, active: 1, other: 1, none: false });
  assert.match(calls[0]?.url ?? '', /head_sha=a{40}/);

  const empty = session(() => json({ workflow_runs: [] }));
  assert.equal((await getHeadStatus(empty.s, 'b'.repeat(40))).none, true);
});
