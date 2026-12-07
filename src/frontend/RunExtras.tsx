// run 详情里的附加面板：失败诊断、等待审批的部署、artifacts。

import React, { useCallback, useEffect, useState } from 'react';
import type { Artifact, PendingDeployment, RunDiagnosis } from '../shared/types';
import type { Client } from './rpc';
import { errorMessage } from './rpc';
import type { ConfirmRequest } from './ConfirmDialog';

/** 点击注解时要定位到的位置 */
export interface LogFocus {
  jobId: number;
  step: number;
  line: number;
  /** 每次点击递增，重复点击同一位置也能触发 */
  nonce: number;
}

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    // 宿主页面不一定允许剪贴板 API，退回 execCommand
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand('copy');
  ta.remove();
  if (!ok) throw new Error('浏览器不允许写入剪贴板');
}

const LEVEL_LABEL = { failure: '错误', warning: '警告', notice: '提示' } as const;

export const DiagnosisPanel: React.FC<{
  client: Client;
  runId: number;
  /** run 的 attempt 变化（重跑）后重新加载 */
  attempt: number;
  onFocus(f: Omit<LogFocus, 'nonce'>): void;
  notify(msg: string): void;
}> = ({ client, runId, attempt, onFocus, notify }) => {
  const [data, setData] = useState<RunDiagnosis | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showMd, setShowMd] = useState(false);

  useEffect(() => {
    let alive = true;
    setData(null);
    setError(null);
    client.diagnosis(runId)
      .then(d => { if (alive) setData(d); })
      .catch(e => { if (alive) setError(errorMessage(e)); });
    return () => { alive = false; };
  }, [client, runId, attempt]);

  const copy = async () => {
    if (!data) return;
    try {
      await copyText(data.markdown);
      notify('失败上下文已复制，可以直接粘贴到 Claude 对话里');
    } catch (e) {
      setShowMd(true);
      notify(`复制失败：${errorMessage(e)}，请手动复制下方文本`);
    }
  };

  return (
    <section className="cga-panel cga-panel--failure">
      <header className="cga-panel__head">
        <span className="cga-panel__title">失败诊断</span>
        {data && (
          <>
            <button className="cga-btn cga-btn--small cga-btn--primary" onClick={copy}>复制给 Claude</button>
            <button className="cga-link" onClick={() => setShowMd(v => !v)}>{showMd ? '收起文本' : '查看文本'}</button>
          </>
        )}
      </header>
      {error && <div className="cga-text-error">{error}</div>}
      {!data && !error && <div className="cga-muted">正在汇总失败的 job…</div>}
      {data && data.jobs.length === 0 && <div className="cga-muted">没有找到失败的 job（可能是被取消或启动失败）。</div>}
      {data?.jobs.map(j => (
        <div key={j.jobId} className="cga-diag-job">
          <div className="cga-diag-job__name">{j.jobName}</div>
          {j.annotations.length === 0 && j.failedSteps.length > 0 && (
            <div className="cga-muted">没有报错注解，失败的 step：{j.failedSteps.map(s => s.name).join('、')}</div>
          )}
          <ul className="cga-annotations">
            {j.annotations.map((a, i) => {
              const canFocus = a.step !== undefined && a.line !== undefined;
              return (
                <li key={i} className={`cga-annotation cga-annotation--${a.level}`}>
                  <span className="cga-annotation__level">{LEVEL_LABEL[a.level]}</span>
                  <span className="cga-annotation__msg">
                    {a.file && <code>{a.file}{a.fileLine ? `:${a.fileLine}` : ''}</code>} {a.title && <b>{a.title}：</b>}
                    {a.message.split('\n')[0]}
                  </span>
                  {canFocus && (
                    <button
                      className="cga-link"
                      onClick={() => onFocus({ jobId: j.jobId, step: a.step as number, line: a.line as number })}
                    >
                      定位日志
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          {j.logNote && <div className="cga-muted">{j.logNote}</div>}
        </div>
      ))}
      {showMd && data && <textarea className="cga-diag-md" readOnly value={data.markdown} onFocus={e => e.currentTarget.select()} />}
    </section>
  );
};

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export const ArtifactsPanel: React.FC<{ client: Client; runId: number; notify(msg: string): void }> = ({ client, runId, notify }) => {
  const [items, setItems] = useState<Artifact[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const [saved, setSaved] = useState<Record<number, string>>({});

  useEffect(() => {
    let alive = true;
    setItems(null);
    setError(null);
    client.artifacts(runId)
      .then(a => { if (alive) setItems(a); })
      .catch(e => { if (alive) setError(errorMessage(e)); });
    return () => { alive = false; };
  }, [client, runId]);

  if (error) return <section className="cga-panel"><div className="cga-text-error">{error}</div></section>;
  if (!items || items.length === 0) return null;

  const download = async (a: Artifact) => {
    setBusy(a.id);
    try {
      const res = await client.downloadArtifact(a.id);
      setSaved(prev => ({ ...prev, [a.id]: res.relativePath }));
      notify(`已保存到 ${res.relativePath}`);
    } catch (e) {
      notify(`下载失败：${errorMessage(e)}`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="cga-panel">
      <header className="cga-panel__head"><span className="cga-panel__title">Artifacts（{items.length}）</span></header>
      <ul className="cga-artifacts">
        {items.map(a => (
          <li key={a.id} className="cga-artifact">
            <span className="cga-artifact__name">{a.name}</span>
            <span className="cga-muted">{formatSize(a.sizeInBytes)}</span>
            {a.expired ? (
              <span className="cga-tag">已过期</span>
            ) : (
              <>
                {saved[a.id] ? (
                  <code className="cga-artifact__saved" title="相对项目根目录">{saved[a.id]}</code>
                ) : (
                  <button className="cga-btn cga-btn--small" onClick={() => download(a)} disabled={busy !== null}>
                    {busy === a.id ? '下载中…' : '下载到项目'}
                  </button>
                )}
                <a className="cga-btn cga-btn--small" href={a.htmlUrl} target="_blank" rel="noreferrer" title="在 GitHub 下载">↗</a>
              </>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
};

export const DeploymentsPanel: React.FC<{
  client: Client;
  runId: number;
  confirm(req: ConfirmRequest): void;
  notify(msg: string): void;
  onReviewed(): void;
}> = ({ client, runId, confirm, notify, onReviewed }) => {
  const [items, setItems] = useState<PendingDeployment[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [comment, setComment] = useState('');

  const load = useCallback(async () => {
    try {
      setItems(await client.pendingDeployments(runId));
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [client, runId]);

  useEffect(() => { void load(); }, [load]);

  if (error) return <section className="cga-panel"><div className="cga-text-error">{error}</div></section>;
  if (!items || items.length === 0) return null;

  const approvable = items.filter(i => i.currentUserCanApprove);
  const review = (state: 'approved' | 'rejected') => {
    const names = approvable.map(i => i.environmentName).join('、');
    confirm({
      title: state === 'approved' ? '批准部署' : '拒绝部署',
      message: state === 'approved'
        ? <>确定批准部署到 <b>{names}</b>？批准后 workflow 会立即继续，向这些环境部署。</>
        : <>确定拒绝部署到 <b>{names}</b>？对应的 job 会失败。</>,
      confirmLabel: state === 'approved' ? '批准部署' : '拒绝',
      danger: true,
      action: async () => {
        await client.reviewDeployments(runId, { environmentIds: approvable.map(i => i.environmentId), state, comment });
        notify(state === 'approved' ? '已批准部署' : '已拒绝部署');
        setComment('');
        onReviewed();
        await load();
      },
    });
  };

  return (
    <section className="cga-panel cga-panel--waiting">
      <header className="cga-panel__head"><span className="cga-panel__title">等待审批的部署</span></header>
      <ul className="cga-artifacts">
        {items.map(d => (
          <li key={d.environmentId} className="cga-artifact">
            <span className="cga-artifact__name">
              {d.environmentUrl ? <a href={d.environmentUrl} target="_blank" rel="noreferrer">{d.environmentName}</a> : d.environmentName}
            </span>
            {d.reviewers.length > 0 && <span className="cga-muted">审批人：{d.reviewers.join('、')}</span>}
            {!d.currentUserCanApprove && <span className="cga-tag">你没有审批权限</span>}
          </li>
        ))}
      </ul>
      {approvable.length > 0 && (
        <div className="cga-row cga-row--inline cga-deploy-actions">
          <input value={comment} onChange={e => setComment(e.target.value)} placeholder="审批意见（可选）" maxLength={1000} />
          <button className="cga-btn cga-btn--danger-outline" onClick={() => review('rejected')}>拒绝</button>
          <button className="cga-btn cga-btn--primary" onClick={() => review('approved')}>批准</button>
        </div>
      )}
    </section>
  );
};
