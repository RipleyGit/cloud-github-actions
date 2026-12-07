// GitHub Actions 的读取接口。GitHub 原始响应在这里裁剪成 shared/types 中的精简结构，减少传给前端的数据量。

import {
  isActiveStatus,
  type Annotation, type Artifact, type ArtifactDownloadResult, type DispatchResult, type HeadStatus, type Job, type JobDiagnosis, type PendingDeployment,
  type ReviewRequest, type Run, type RunAction, type RunDetail, type RunDiagnosis, type RunList, type RunStatusFilter,
  type Step, type Workflow, type WorkflowInputs,
} from '../shared/types';
import type { RepoSession } from './repo.service';
import { AppError } from './http';
import { parseDispatchInputs, validateDispatchValues, validateRef } from './workflow-inputs';
import { FAILED_CONCLUSIONS, buildDiagnosisMarkdown, locateAnnotations, mapAnnotation, pickFailedSteps } from './diagnose';
import { loadJobLog } from './logs.service';
import { CONFIG_DIR, ensureGitignored } from './config.service';
import path from 'path';
import { promises as fs } from 'fs';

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

// ---- 失败诊断 ----

const DIAG_MAX_JOBS = 5;
const DIAG_TAIL_LINES = 80;

async function listAnnotations(s: RepoSession, jobId: number): Promise<{ items: Annotation[]; note?: string }> {
  try {
    const raw = await s.client.get<Raw[]>(`${s.repoPath}/check-runs/${jobId}/annotations?per_page=100`);
    return { items: (Array.isArray(raw) ? raw : []).map(mapAnnotation) };
  } catch (e) {
    if (e instanceof AppError && e.status === 403) {
      return { items: [], note: 'token 没有 Checks 读取权限，无法读取报错注解（fine-grained token 需要勾选 Checks: Read）' };
    }
    throw e;
  }
}

export async function getJobAnnotations(s: RepoSession, jobId: number): Promise<Annotation[]> {
  const { items, note } = await listAnnotations(s, jobId);
  if (note) throw new AppError('GITHUB_ERROR', note, 403);
  return items;
}

async function diagnoseJob(s: RepoSession, job: Job): Promise<JobDiagnosis> {
  const [ann, loaded] = await Promise.all([listAnnotations(s, job.id), loadJobLog(s, job.id)]);
  const diag: JobDiagnosis = {
    jobId: job.id,
    jobName: job.name,
    conclusion: job.conclusion,
    htmlUrl: job.htmlUrl,
    annotations: ann.items,
    failedSteps: [],
  };
  const notes: string[] = ann.note ? [ann.note] : [];
  if (loaded.ready) {
    diag.annotations = locateAnnotations(ann.items, loaded.parsed.byStep);
    diag.failedSteps = pickFailedSteps(job.steps, loaded.parsed.byStep, loaded.parsed.all, DIAG_TAIL_LINES);
  } else {
    notes.push(`日志不可用：${loaded.reason}`);
  }
  if (notes.length) diag.logNote = notes.join('；');
  return diag;
}

/** 汇总一个 run 里失败 job 的注解和失败 step 的日志尾部，并生成可以直接交给 Claude 的 markdown */
export async function diagnoseRun(s: RepoSession, runId: number): Promise<RunDiagnosis> {
  const detail = await getRunDetail(s, runId);
  const failed = detail.jobs.filter(j => j.conclusion && FAILED_CONCLUSIONS.has(j.conclusion)).slice(0, DIAG_MAX_JOBS);
  const jobs = await Promise.all(failed.map(j => diagnoseJob(s, j)));
  const repo = `${s.repo.ref.owner}/${s.repo.ref.repo}`;
  return { jobs, markdown: buildDiagnosisMarkdown(detail.run, repo, jobs) };
}

// ---- artifacts ----

export async function listArtifacts(s: RepoSession, runId: number): Promise<Artifact[]> {
  const res = await s.client.get<Raw>(`${s.repoPath}/actions/runs/${runId}/artifacts?per_page=100`);
  const web = s.repo.host.webBase ?? '';
  return (res.artifacts ?? []).map((a: Raw) => ({
    id: a.id,
    name: a.name,
    sizeInBytes: a.size_in_bytes ?? 0,
    expired: a.expired === true,
    expiresAt: a.expires_at ?? null,
    htmlUrl: `${web}/${s.repo.ref.owner}/${s.repo.ref.repo}/actions/runs/${runId}/artifacts/${a.id}`,
  }));
}

// ---- 部署审批 ----

export async function listPendingDeployments(s: RepoSession, runId: number): Promise<PendingDeployment[]> {
  const res = await s.client.get<Raw[]>(`${s.repoPath}/actions/runs/${runId}/pending_deployments`);
  return (Array.isArray(res) ? res : []).map((d: Raw) => ({
    environmentId: d.environment?.id,
    environmentName: d.environment?.name ?? '',
    environmentUrl: d.environment?.html_url ?? null,
    waitTimer: d.wait_timer ?? 0,
    waitTimerStartedAt: d.wait_timer_started_at ?? null,
    currentUserCanApprove: d.current_user_can_approve === true,
    reviewers: (d.reviewers ?? []).map((r: Raw) => r.reviewer?.login ?? r.reviewer?.name ?? r.reviewer?.slug ?? '').filter(Boolean),
  }));
}

export function validateReview(body: unknown): ReviewRequest {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  if (b.state !== 'approved' && b.state !== 'rejected') throw new AppError('BAD_REQUEST', 'state 必须是 approved 或 rejected');
  const ids = b.environmentIds;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 50 || !ids.every(id => Number.isSafeInteger(id) && (id as number) > 0)) {
    throw new AppError('BAD_REQUEST', 'environmentIds 必须是非空的正整数数组');
  }
  const comment = typeof b.comment === 'string' ? b.comment.trim() : '';
  if (comment.length > 1000) throw new AppError('BAD_REQUEST', '审批意见不能超过 1000 字');
  return { state: b.state, environmentIds: ids as number[], comment };
}

/** 批准或拒绝等待审批的部署。只提交当前 run 确实在等待、且当前用户有权审批的环境 */
export async function reviewDeployments(s: RepoSession, runId: number, body: unknown): Promise<{ accepted: true }> {
  const req = validateReview(body);
  const pending = await listPendingDeployments(s, runId);
  const allowed = new Set(pending.filter(p => p.currentUserCanApprove).map(p => p.environmentId));
  const bad = req.environmentIds.filter(id => !allowed.has(id));
  if (bad.length) throw new AppError('BAD_REQUEST', '部分环境不在等待审批，或你没有审批权限，请刷新后重试');
  await s.client.write('POST', `${s.repoPath}/actions/runs/${runId}/pending_deployments`, {
    environment_ids: req.environmentIds,
    state: req.state,
    // GitHub 要求 comment 字段存在
    comment: req.comment || (req.state === 'approved' ? 'Approved from CloudCLI' : 'Rejected from CloudCLI'),
  });
  return { accepted: true };
}

// ---- 当前提交的 CI 状态 ----

export async function getHeadStatus(s: RepoSession, sha: string): Promise<HeadStatus> {
  const res = await s.client.get<Raw>(`${s.repoPath}/actions/runs?head_sha=${sha}&per_page=100`);
  const runs: Run[] = (res.workflow_runs ?? []).map(mapRun);
  // 同一个 workflow 可能被重跑过多次，只看每个 workflow + event 的最新一次
  const latest = new Map<string, Run>();
  for (const r of runs) {
    const key = `${r.workflowId}:${r.event}`;
    const prev = latest.get(key);
    if (!prev || r.id > prev.id) latest.set(key, r);
  }
  const status: HeadStatus = { sha, total: 0, success: 0, failure: 0, active: 0, other: 0, none: latest.size === 0 };
  for (const r of latest.values()) {
    status.total++;
    if (isActiveStatus(r.status)) status.active++;
    else if (r.conclusion === 'success' || r.conclusion === 'skipped' || r.conclusion === 'neutral') status.success++;
    else if (r.conclusion && FAILED_CONCLUSIONS.has(r.conclusion)) status.failure++;
    else status.other++;
  }
  return status;
}

// ---- artifact 下载 ----

export const ARTIFACT_MAX_BYTES = 1024 * 1024 * 1024;

/** artifact 名称转成安全的文件名：只保留字母、数字、点、横线、下划线，且不以点开头 */
export function safeFileName(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '').slice(0, 100);
  return cleaned || 'artifact';
}

/**
 * 下载 artifact 到 <project>/.GitHubActions/artifacts/<runId>/<name>.zip（目录已被 .gitignore 忽略）。
 * 只保存 zip，不解压，避免压缩包里的路径穿越。
 */
export async function downloadArtifact(s: RepoSession, projectPath: string, artifactId: number): Promise<ArtifactDownloadResult> {
  const a = await s.client.get<Raw>(`${s.repoPath}/actions/artifacts/${artifactId}`);
  if (a.expired) throw new AppError('BAD_REQUEST', 'artifact 已过期，无法下载');
  if ((a.size_in_bytes ?? 0) > ARTIFACT_MAX_BYTES) {
    throw new AppError('BAD_REQUEST', `artifact 大于 ${ARTIFACT_MAX_BYTES / 1024 / 1024} MB，请在 GitHub 网页下载`);
  }
  const runId = Number(a.workflow_run?.id);
  const dirRel = path.join(CONFIG_DIR, 'artifacts', Number.isSafeInteger(runId) && runId > 0 ? String(runId) : 'unknown');
  const dir = path.join(projectPath, dirRel);
  await fs.mkdir(dir, { recursive: true });
  await ensureGitignored(projectPath);
  const file = `${safeFileName(String(a.name ?? ''))}.zip`;
  const bytes = await s.client.downloadToFile(`${s.repoPath}/actions/artifacts/${artifactId}/zip`, path.join(dir, file), ARTIFACT_MAX_BYTES);
  return { relativePath: path.join(dirRel, file), bytes };
}
