// GitHub Actions 的读取接口。GitHub 原始响应在这里裁剪成 shared/types 中的精简结构，减少传给前端的数据量。

import type {
  DispatchResult, Job, Run, RunAction, RunDetail, RunList, RunStatusFilter, Step, Workflow, WorkflowInputs,
} from '../shared/types';
import type { RepoSession } from './repo.service';
import { AppError } from './http';
import { parseDispatchInputs, validateDispatchValues, validateRef } from './workflow-inputs';

// GitHub 原始响应只在本文件内使用，不为它维护完整类型
type Raw = any;

function mapWorkflow(w: Raw): Workflow {
  return { id: w.id, name: w.name, path: w.path, state: w.state, htmlUrl: w.html_url };
}

export function mapRun(r: Raw): Run {
  return {
    id: r.id,
    name: r.name ?? '',
    displayTitle: r.display_title ?? r.name ?? '',
    workflowId: r.workflow_id,
    runNumber: r.run_number,
    runAttempt: r.run_attempt ?? 1,
    event: r.event,
    status: r.status,
    conclusion: r.conclusion ?? null,
    branch: r.head_branch ?? null,
    headSha: r.head_sha,
    actor: r.actor ? { login: r.actor.login, avatarUrl: r.actor.avatar_url } : null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    runStartedAt: r.run_started_at ?? null,
    htmlUrl: r.html_url,
  };
}

function mapStep(s: Raw): Step {
  return {
    number: s.number,
    name: s.name,
    status: s.status,
    conclusion: s.conclusion ?? null,
    startedAt: s.started_at ?? null,
    completedAt: s.completed_at ?? null,
  };
}

function mapJob(j: Raw): Job {
  return {
    id: j.id,
    name: j.name,
    status: j.status,
    conclusion: j.conclusion ?? null,
    startedAt: j.started_at ?? null,
    completedAt: j.completed_at ?? null,
    htmlUrl: j.html_url,
    runnerName: j.runner_name ?? null,
    steps: Array.isArray(j.steps) ? j.steps.map(mapStep) : [],
  };
}

export async function listWorkflows(s: RepoSession): Promise<Workflow[]> {
  const res = await s.client.get<Raw>(`${s.repoPath}/actions/workflows?per_page=100`);
  return (res.workflows ?? []).map(mapWorkflow);
}

export interface RunFilter {
  workflowId?: number;
  branch?: string;
  status?: RunStatusFilter;
  event?: string;
  page?: number;
  perPage?: number;
}

export async function listRuns(s: RepoSession, f: RunFilter): Promise<RunList> {
  const q = new URLSearchParams({ per_page: String(f.perPage ?? 30), page: String(f.page ?? 1) });
  if (f.branch) q.set('branch', f.branch);
  if (f.status) q.set('status', f.status);
  if (f.event) q.set('event', f.event);
  const base = f.workflowId ? `${s.repoPath}/actions/workflows/${f.workflowId}/runs` : `${s.repoPath}/actions/runs`;
  const res = await s.client.get<Raw>(`${base}?${q}`);
  return { totalCount: res.total_count ?? 0, runs: (res.workflow_runs ?? []).map(mapRun) };
}

export async function getRunDetail(s: RepoSession, runId: number): Promise<RunDetail> {
  const [run, jobs] = await Promise.all([
    s.client.get<Raw>(`${s.repoPath}/actions/runs/${runId}`),
    s.client.get<Raw>(`${s.repoPath}/actions/runs/${runId}/jobs?filter=latest&per_page=100`),
  ]);
  return { run: mapRun(run), jobs: (jobs.jobs ?? []).map(mapJob) };
}

// ---- workflow_dispatch ----

function encodeRepoPath(p: string): string {
  return p.split('/').map(encodeURIComponent).join('/');
}

export async function getWorkflowInputs(s: RepoSession, workflowId: number, rawRef: unknown): Promise<WorkflowInputs> {
  const ref = validateRef(rawRef);
  const wf = await s.client.get<Raw>(`${s.repoPath}/actions/workflows/${workflowId}`);
  if (typeof wf.path !== 'string' || !wf.path.startsWith('.github/workflows/')) {
    return { workflowId, ref, dispatchable: false, reason: '这个 workflow 不是仓库里的 workflow 文件（可能是 GitHub 内置的动态 workflow）', inputs: [] };
  }
  let file: Raw;
  try {
    file = await s.client.get<Raw>(`${s.repoPath}/contents/${encodeRepoPath(wf.path)}?ref=${encodeURIComponent(ref)}`);
  } catch (e) {
    if (e instanceof AppError && e.status === 404) {
      return { workflowId, ref, dispatchable: false, reason: `ref "${ref}" 上没有 ${wf.path}`, inputs: [] };
    }
    throw e;
  }
  if (typeof file.content !== 'string') {
    return { workflowId, ref, dispatchable: false, reason: '无法读取 workflow 文件内容', inputs: [] };
  }
  const text = Buffer.from(file.content, 'base64').toString('utf8');
  return { workflowId, ref, ...parseDispatchInputs(text) };
}

export interface DispatchOptions {
  /** 测试时替换，默认真实等待 */
  sleep?: (ms: number) => Promise<void>;
  pollAttempts?: number;
  pollIntervalMs?: number;
}

const defaultSleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

async function latestDispatchRunIds(s: RepoSession, workflowId: number, ref: string): Promise<number[]> {
  const q = new URLSearchParams({ event: 'workflow_dispatch', branch: ref, per_page: '10' });
  const res = await s.client.get<Raw>(`${s.repoPath}/actions/workflows/${workflowId}/runs?${q}`);
  return (res.workflow_runs ?? []).map((r: Raw) => Number(r.id)).filter((id: number) => Number.isFinite(id));
}

/**
 * 触发 workflow 并尽量找出新建的 run。
 *
 * GitHub 自 2026-02 起支持 return_run_details，响应里带 run ID，但官方文档未确认字段名，
 * 所以这里只把 workflow_run_id 当作可选的快捷方式；主要做法是：
 * 触发前记下最新的 dispatch run ID，触发后轮询同一 workflow、同一 ref 的 dispatch run，取比基线大的最小 ID。
 * 同一时间别人也在同一 ref 上手动触发时，可能拿到别人的 run，这是已知的竞态。
 * 旧版 GHES 不认识 return_run_details 时（400/422），去掉该参数重试一次。
 */
export async function dispatchWorkflow(
  s: RepoSession,
  workflowId: number,
  body: unknown,
  opts: DispatchOptions = {},
): Promise<DispatchResult> {
  const req = (body && typeof body === 'object' ? body : {}) as { ref?: unknown; inputs?: unknown };
  const spec = await getWorkflowInputs(s, workflowId, req.ref);
  if (!spec.dispatchable) throw new AppError('BAD_REQUEST', spec.reason ?? '该 workflow 不能手动触发');
  const inputs = validateDispatchValues(spec.inputs, req.inputs);
  const ref = spec.ref;

  const baseline = Math.max(0, ...(await latestDispatchRunIds(s, workflowId, ref)));
  const path = `${s.repoPath}/actions/workflows/${workflowId}/dispatches`;
  let res: Raw;
  try {
    res = await s.client.write<Raw>('POST', path, { ref, inputs, return_run_details: true });
  } catch (e) {
    if (e instanceof AppError && (e.status === 400 || e.status === 422) && /return_run_details/i.test(e.message)) {
      res = await s.client.write<Raw>('POST', path, { ref, inputs });
    } else {
      throw e;
    }
  }

  const direct = Number(res?.workflow_run_id);
  if (Number.isSafeInteger(direct) && direct > baseline) return { runId: direct };

  const sleep = opts.sleep ?? defaultSleep;
  const attempts = opts.pollAttempts ?? 5;
  for (let i = 0; i < attempts; i++) {
    await sleep(opts.pollIntervalMs ?? 1000);
    const fresh = (await latestDispatchRunIds(s, workflowId, ref)).filter(id => id > baseline);
    if (fresh.length) return { runId: Math.min(...fresh) };
  }
  return { runId: null };
}

// ---- 重跑与取消 ----

const RUN_ACTION_PATH: Record<RunAction, string> = {
  rerun: 'rerun',
  'rerun-failed': 'rerun-failed-jobs',
  cancel: 'cancel',
};

function friendlyWriteError(e: unknown, action: RunAction | 'rerun-job'): never {
  if (e instanceof AppError && e.code === 'GITHUB_ERROR') {
    if (action === 'cancel' && e.status === 409) throw new AppError('GITHUB_ERROR', '这个 run 已经结束，无法取消', 409);
    if (action !== 'cancel' && (e.status === 403 || e.status === 409) && /not (yet )?completed|in progress|running/i.test(e.message)) {
      throw new AppError('GITHUB_ERROR', 'run 还在运行，结束后才能重跑', e.status);
    }
  }
  throw e;
}

export async function runAction(s: RepoSession, runId: number, action: RunAction): Promise<{ accepted: true }> {
  try {
    await s.client.write('POST', `${s.repoPath}/actions/runs/${runId}/${RUN_ACTION_PATH[action]}`);
  } catch (e) {
    friendlyWriteError(e, action);
  }
  return { accepted: true };
}

export async function rerunJob(s: RepoSession, jobId: number): Promise<{ accepted: true }> {
  try {
    await s.client.write('POST', `${s.repoPath}/actions/jobs/${jobId}/rerun`);
  } catch (e) {
    friendlyWriteError(e, 'rerun-job');
  }
  return { accepted: true };
}
