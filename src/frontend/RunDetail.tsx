import React, { useCallback, useEffect, useRef, useState } from 'react';
import { isActiveStatus, type Job, type RunDetail as RunDetailData } from '../shared/types';
import type { Client } from './rpc';
import { errorMessage } from './rpc';
import { usePolling } from './usePolling';
import { StatusIcon, statusLabel } from './StatusIcon';
import { duration, relativeTime, shortSha } from './format';

interface Props {
  client: Client;
  runId: number;
  onClose(): void;
}

const JobItem: React.FC<{ job: Job; defaultOpen: boolean }> = ({ job, defaultOpen }) => {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <li className="cga-job">
      <button className="cga-job__head" onClick={() => setOpen(o => !o)} aria-expanded={open}>
        <span className="cga-job__caret">{open ? '▾' : '▸'}</span>
        <StatusIcon status={job.status} conclusion={job.conclusion} />
        <span className="cga-job__name">{job.name}</span>
        <span className="cga-job__time">{duration(job.startedAt, job.completedAt)}</span>
      </button>
      {open && (
        <ol className="cga-steps">
          {job.steps.map(s => (
            <li key={s.number} className="cga-step">
              <StatusIcon status={s.status} conclusion={s.conclusion} />
              <span className="cga-step__name">{s.name}</span>
              <span className="cga-step__time">{duration(s.startedAt, s.completedAt)}</span>
            </li>
          ))}
          {job.steps.length === 0 && <li className="cga-step cga-muted">暂无 step 信息</li>}
          <li className="cga-step cga-muted">
            {/* TODO(MVP)：按 step 加载日志，接口 GET /jobs/:id/logs?step=N 已预留 */}
            日志查看开发中，
            <a href={job.htmlUrl} target="_blank" rel="noreferrer">在 GitHub 查看日志 ↗</a>
          </li>
        </ol>
      )}
    </li>
  );
};

export const RunDetail: React.FC<Props> = ({ client, runId, onClose }) => {
  const [data, setData] = useState<RunDetailData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    setData(null);
    setError(null);
  }, [runId]);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const next = await client.run(runId);
      if (mine === seq.current) {
        setData(next);
        setError(null);
      }
    } catch (e) {
      if (mine === seq.current) setError(errorMessage(e));
    }
  }, [client, runId]);

  // run 仍在运行时每 4 秒刷新，结束后停止轮询
  const active = data ? isActiveStatus(data.run.status) : true;
  usePolling(load, active ? 4000 : null, [load]);

  const run = data?.run;
  return (
    <aside className="cga-detail" aria-label="Run 详情">
      <header className="cga-detail__head">
        {run ? (
          <>
            <StatusIcon status={run.status} conclusion={run.conclusion} />
            <div className="cga-detail__title">
              <div>{run.displayTitle}</div>
              <div className="cga-muted">
                {run.name} #{run.runNumber} · {statusLabel(run.status, run.conclusion)} · {run.event}
                {run.branch && <> · <code>{run.branch}</code></>} · <code>{shortSha(run.headSha)}</code>
                {' · '}{relativeTime(run.createdAt)}
              </div>
            </div>
            <a className="cga-btn" href={run.htmlUrl} target="_blank" rel="noreferrer">GitHub ↗</a>
          </>
        ) : (
          <div className="cga-detail__title">Run #{runId}</div>
        )}
        <button className="cga-btn cga-btn--ghost" onClick={onClose} aria-label="关闭">✕</button>
      </header>
      {/* TODO(MVP)：重跑、重跑失败 job、取消按钮，接口 POST /runs/:id/(rerun|rerun-failed|cancel) 已预留 */}
      {error && <div className="cga-notice cga-notice--error">{error}</div>}
      {!data && !error && <div className="cga-empty">加载中…</div>}
      {data && (
        <ul className="cga-jobs">
          {data.jobs.map(j => (
            <JobItem key={j.id} job={j} defaultOpen={j.conclusion === 'failure' || j.status === 'in_progress'} />
          ))}
          {data.jobs.length === 0 && <li className="cga-empty">暂无 job</li>}
        </ul>
      )}
    </aside>
  );
};
