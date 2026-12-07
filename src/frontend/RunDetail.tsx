import React, { useCallback, useEffect, useRef, useState } from 'react';
import { isActiveStatus, type Job, type RunDetail as RunDetailData, type Step } from '../shared/types';
import type { Client } from './rpc';
import { errorMessage } from './rpc';
import { usePolling } from './usePolling';
import { StatusIcon, statusLabel } from './StatusIcon';
import { LogViewer } from './LogViewer';
import type { ConfirmRequest } from './ConfirmDialog';
import { ArtifactsPanel, DeploymentsPanel, DiagnosisPanel, type LogFocus } from './RunExtras';
import { duration, relativeTime, shortSha } from './format';

interface Props {
  client: Client;
  runId: number;
  onClose(): void;
  confirm(req: ConfirmRequest): void;
  notify(message: string): void;
}

const FAILED = new Set(['failure', 'timed_out', 'startup_failure']);

/** 默认展开的 step：失败的 step，否则正在运行的 step */
function defaultStep(job: Job): number | null {
  const failed = job.steps.find(s => s.conclusion && FAILED.has(s.conclusion));
  if (failed) return failed.number;
  const running = job.steps.find(s => s.status === 'in_progress');
  return running ? running.number : null;
}

const StepItem: React.FC<{
  client: Client; job: Job; step: Step; open: boolean; onToggle(): void; focus?: { line: number; nonce: number };
}> = ({ client, job, step, open, onToggle, focus }) => {
  const hasLog = step.status !== 'queued' && step.status !== 'pending' && step.conclusion !== 'skipped';
  return (
    <li className="cga-step-wrap">
      <button className="cga-step" onClick={onToggle} disabled={!hasLog} aria-expanded={open}>
        <span className="cga-job__caret">{hasLog ? (open ? '▾' : '▸') : ''}</span>
        <StatusIcon status={step.status} conclusion={step.conclusion} />
        <span className="cga-step__name">{step.name}</span>
        <span className="cga-step__time">{duration(step.startedAt, step.completedAt)}</span>
      </button>
      {open && <LogViewer client={client} jobId={job.id} step={step.number} jobStatus={job.status} focus={focus} />}
    </li>
  );
};

const JobItem: React.FC<{ client: Client; job: Job; onRerun(job: Job): void; focus: LogFocus | null }> = (
  { client, job, onRerun, focus },
) => {
  const [open, setOpen] = useState(() => job.conclusion === 'failure' || job.status === 'in_progress');
  const [openSteps, setOpenSteps] = useState<Set<number>>(() => {
    const s = defaultStep(job);
    return new Set(s === null ? [] : [s]);
  });
  const myFocus = focus && focus.jobId === job.id ? focus : null;
  const rootRef = useRef<HTMLLIElement>(null);

  // 从失败诊断点击"定位日志"：展开 job 和对应 step，并把 job 滚到可见区域
  useEffect(() => {
    if (!myFocus) return;
    setOpen(true);
    setOpenSteps(prev => (prev.has(myFocus.step) ? prev : new Set([...prev, myFocus.step])));
    rootRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [myFocus?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggleStep = (n: number) => setOpenSteps(prev => {
    const next = new Set(prev);
    if (next.has(n)) next.delete(n);
    else next.add(n);
    return next;
  });

  return (
    <li className="cga-job" ref={rootRef}>
      <div className="cga-job__head">
        <button className="cga-job__toggle" onClick={() => setOpen(o => !o)} aria-expanded={open}>
          <span className="cga-job__caret">{open ? '▾' : '▸'}</span>
          <StatusIcon status={job.status} conclusion={job.conclusion} />
          <span className="cga-job__name">{job.name}</span>
          <span className="cga-job__time">{duration(job.startedAt, job.completedAt)}</span>
        </button>
        {job.status === 'completed' && (
          <button className="cga-btn cga-btn--small" onClick={() => onRerun(job)} title="只重跑这个 job">重跑</button>
        )}
        <a className="cga-btn cga-btn--small" href={job.htmlUrl} target="_blank" rel="noreferrer" title="在 GitHub 打开">↗</a>
      </div>
      {open && (
        <ol className="cga-steps">
          {job.steps.map(s => (
            <StepItem
              key={s.number}
              client={client}
              job={job}
              step={s}
              open={openSteps.has(s.number)}
              onToggle={() => toggleStep(s.number)}
              focus={myFocus && myFocus.step === s.number ? { line: myFocus.line, nonce: myFocus.nonce } : undefined}
            />
          ))}
          {job.steps.length === 0 && <li className="cga-step cga-muted">暂无 step 信息</li>}
        </ol>
      )}
    </li>
  );
};

export const RunDetail: React.FC<Props> = ({ client, runId, onClose, confirm, notify }) => {
  const [data, setData] = useState<RunDetailData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [focus, setFocus] = useState<LogFocus | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    setData(null);
    setError(null);
    setFocus(null);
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
  const label = run ? `${run.name} #${run.runNumber}` : `Run #${runId}`;

  const ask = (title: string, message: React.ReactNode, confirmLabel: string, act: () => Promise<unknown>, done: string, danger = false) =>
    confirm({
      title, message, confirmLabel, danger,
      action: async () => {
        await act();
        notify(done);
        void load();
      },
    });

  const onCancel = () => ask(
    '取消运行', <>确定取消 <b>{label}</b>？已经在运行的 step 会被中止。</>, '取消运行',
    () => client.runAction(runId, 'cancel'), '已请求取消，GitHub 需要几秒钟停止 run', true,
  );
  const onRerun = (failedOnly: boolean) => ask(
    failedOnly ? '重跑失败的 job' : '全部重跑',
    <>确定{failedOnly ? '重跑失败的 job' : '重跑全部 job'}：<b>{label}</b>？会消耗 Actions 分钟数。</>,
    failedOnly ? '重跑失败的 job' : '全部重跑',
    () => client.runAction(runId, failedOnly ? 'rerun-failed' : 'rerun'), '已提交重跑',
  );
  const onRerunJob = (job: Job) => ask(
    '重跑 job', <>确定重跑 job <b>{job.name}</b>？</>, '重跑',
    () => client.rerunJob(job.id), `已提交重跑：${job.name}`,
  );

  const hasFailedJob = data?.jobs.some(j => j.conclusion && (FAILED.has(j.conclusion) || j.conclusion === 'cancelled'));

  return (
    <aside className="cga-detail" aria-label="Run 详情">
      <header className="cga-detail__head">
        {run ? (
          <>
            <StatusIcon status={run.status} conclusion={run.conclusion} />
            <div className="cga-detail__title">
              <div>{run.displayTitle}</div>
              <div className="cga-muted">
                {label} · {statusLabel(run.status, run.conclusion)} · {run.event}
                {run.branch && <> · <code>{run.branch}</code></>} · <code>{shortSha(run.headSha)}</code>
                {' · '}{relativeTime(run.createdAt)}
                {run.runAttempt > 1 && ` · 第 ${run.runAttempt} 次尝试`}
              </div>
            </div>
            <a className="cga-btn" href={run.htmlUrl} target="_blank" rel="noreferrer">GitHub ↗</a>
          </>
        ) : (
          <div className="cga-detail__title">{label}</div>
        )}
        <button className="cga-btn cga-btn--ghost" onClick={onClose} aria-label="关闭">✕</button>
      </header>
      {run && (
        <div className="cga-detail__actions">
          {isActiveStatus(run.status) ? (
            <button className="cga-btn cga-btn--danger-outline" onClick={onCancel}>取消运行</button>
          ) : (
            <>
              {hasFailedJob && <button className="cga-btn" onClick={() => onRerun(true)}>重跑失败的 job</button>}
              <button className="cga-btn" onClick={() => onRerun(false)}>全部重跑</button>
            </>
          )}
        </div>
      )}
      {error && <div className="cga-notice cga-notice--error">{error}</div>}
      {!data && !error && <div className="cga-empty">加载中…</div>}
      {run?.status === 'waiting' && (
        <DeploymentsPanel client={client} runId={runId} confirm={confirm} notify={notify} onReviewed={() => void load()} />
      )}
      {run && run.status === 'completed' && run.conclusion && FAILED.has(run.conclusion) && (
        <DiagnosisPanel
          client={client}
          runId={runId}
          attempt={run.runAttempt}
          notify={notify}
          onFocus={f => setFocus(prev => ({ ...f, nonce: (prev?.nonce ?? 0) + 1 }))}
        />
      )}
      {data && (
        <ul className="cga-jobs">
          {data.jobs.map(j => <JobItem key={j.id} client={client} job={j} onRerun={onRerunJob} focus={focus} />)}
          {data.jobs.length === 0 && <li className="cga-empty">暂无 job</li>}
        </ul>
      )}
      {run?.status === 'completed' && <ArtifactsPanel client={client} runId={runId} notify={notify} />}
    </aside>
  );
};
