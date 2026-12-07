// job 日志：下载、解析、按 step 切分。已完成 job 的解析结果放在内存缓存里，切换 step 时不重复下载。

import { isActiveStatus, type JobLogs, type LogLine, type RunStatus } from '../shared/types';
import type { RepoSession } from './repo.service';
import { assignSteps, parseLogText, toLogLines, type StepTiming } from './logs.parse';

const MAX_LOG_BYTES = 32 * 1024 * 1024;
const DEFAULT_TAIL = 1000;
const MAX_TAIL = 5000;
const RETRY_MS = 5000;

export interface ParsedJobLog {
  all: LogLine[];
  byStep: Map<number, LogLine[]>;
  truncatedHead: boolean;
}

/** 已完成 job 的解析结果，按插入顺序淘汰，最多 10 个 */
const completedCache = new Map<string, ParsedJobLog>();
const CACHE_MAX = 10;

function cacheSet(key: string, value: ParsedJobLog): void {
  completedCache.delete(key);
  completedCache.set(key, value);
  if (completedCache.size > CACHE_MAX) {
    const oldest = completedCache.keys().next().value;
    if (oldest !== undefined) completedCache.delete(oldest);
  }
}

export function clearLogCache(): void {
  completedCache.clear();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type RawJob = any;

export function clampTail(raw: number | undefined): number {
  if (!raw) return DEFAULT_TAIL;
  return Math.min(Math.max(1, raw), MAX_TAIL);
}

export type LoadedJobLog =
  | { ready: true; status: RunStatus; job: RawJob; parsed: ParsedJobLog }
  | { ready: false; status: RunStatus; job: RawJob; reason: string };

/** 读取 job 信息并下载、解析整份日志。日志诊断和按 step 查看共用 */
export async function loadJobLog(s: RepoSession, jobId: number): Promise<LoadedJobLog> {
  const job = await s.client.get<RawJob>(`${s.repoPath}/actions/jobs/${jobId}`);
  const status = job.status as RunStatus;
  const steps: StepTiming[] = (job.steps ?? []).map((st: RawJob) => ({ number: st.number, startedAt: st.started_at ?? null }));

  if (status !== 'completed' && !steps.some(st => st.startedAt)) {
    return { ready: false, status, job, reason: 'job 还没有开始运行' };
  }

  const cacheKey = `${s.repo.ref.host}/${s.repo.ref.owner}/${s.repo.ref.repo}#${jobId}#${job.run_attempt ?? 1}`;
  let parsed = status === 'completed' ? completedCache.get(cacheKey) : undefined;
  if (!parsed) {
    const res = await s.client.getLogText(`${s.repoPath}/actions/jobs/${jobId}/logs`, MAX_LOG_BYTES);
    if (!res) {
      return {
        ready: false,
        status,
        job,
        reason: isActiveStatus(status) ? '日志还在生成中，稍后自动重试' : 'GitHub 暂时没有返回这个 job 的日志',
      };
    }
    const lines = parseLogText(res.text);
    parsed = { all: toLogLines(lines), byStep: assignSteps(lines, steps), truncatedHead: res.truncatedHead };
    if (status === 'completed') cacheSet(cacheKey, parsed);
  }
  return { ready: true, status, job, parsed };
}

export async function getJobLogs(s: RepoSession, jobId: number, step: number | undefined, tail: number): Promise<JobLogs> {
  const loaded = await loadJobLog(s, jobId);
  if (!loaded.ready) return { ready: false, jobStatus: loaded.status, reason: loaded.reason, retryAfterMs: RETRY_MS };
  const { parsed, status } = loaded;

  const selected = step === undefined ? parsed.all : parsed.byStep.get(step) ?? [];
  const sliced = selected.length > tail ? selected.slice(selected.length - tail) : selected;
  return {
    ready: true,
    jobStatus: status,
    step: step ?? null,
    lines: sliced,
    totalLines: selected.length,
    truncated: sliced.length < selected.length || (parsed.truncatedHead && step === undefined),
    steps: [...parsed.byStep.entries()].map(([number, l]) => ({ number, lineCount: l.length })),
  };
}
