// GitHub Actions 的读取接口。GitHub 原始响应在这里裁剪成 shared/types 中的精简结构，减少传给前端的数据量。

import type { Job, Run, RunDetail, RunList, RunStatusFilter, Step, Workflow } from '../shared/types';
import type { RepoSession } from './repo.service';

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
