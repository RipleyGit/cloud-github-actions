import React, { useCallback, useEffect, useRef, useState } from 'react';
import { isActiveStatus, type JobLogs, type RunStatus } from '../shared/types';
import type { Client } from './rpc';
import { errorMessage } from './rpc';
import { usePolling } from './usePolling';

const DEFAULT_TAIL = 1000;
const MAX_TAIL = 5000;
// 运行中的 job 每次都要重新下载整份日志，间隔比 run 详情稍长
const ACTIVE_POLL_MS = 5000;

interface Props {
  client: Client;
  jobId: number;
  step: number;
  jobStatus: RunStatus;
  /** 需要滚动到并高亮的行号（整份 job 日志中的行号）；nonce 变化时重新定位 */
  focus?: { line: number; nonce: number };
}

export const LogViewer: React.FC<Props> = ({ client, jobId, step, jobStatus, focus }) => {
  const [data, setData] = useState<JobLogs | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tail, setTail] = useState(DEFAULT_TAIL);
  const seq = useRef(0);
  const boxRef = useRef<HTMLDivElement>(null);
  const scrolledOnce = useRef(false);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const next = await client.jobLogs(jobId, step, tail);
      if (mine === seq.current) {
        setData(next);
        setError(null);
      }
    } catch (e) {
      if (mine === seq.current) setError(errorMessage(e));
    }
  }, [client, jobId, step, tail]);

  // 日志未就绪时按后端建议的间隔重试；job 运行中时持续刷新；完成后只加载一次
  const notReady = data !== null && !data.ready;
  const active = isActiveStatus(jobStatus) || (data !== null && isActiveStatus(data.jobStatus));
  const interval = notReady ? (data as { retryAfterMs: number }).retryAfterMs : active ? ACTIVE_POLL_MS : null;
  usePolling(load, interval, [load]);

  // 要定位的行不在当前窗口里时，扩大到最大行数再找
  useEffect(() => {
    if (!focus || !data?.ready || tail >= MAX_TAIL) return;
    const first = data.lines[0]?.n;
    if (first !== undefined && focus.line < first && data.totalLines > data.lines.length) setTail(MAX_TAIL);
  }, [focus, data, tail]);

  /** 把指定行滚到日志框中间（只滚动日志框本身，不滚动页面） */
  const scrollToLine = (line: number): boolean => {
    const box = boxRef.current;
    const el = box?.querySelector<HTMLElement>(`[data-n="${line}"]`);
    if (!box || !el) return false;
    box.scrollTop = el.offsetTop - box.clientHeight / 2;
    return true;
  };

  // 首次加载：滚到最后一条报错（没有报错时滚到底部）。
  // 运行中：只在用户停留在底部附近时跟随新输出。
  useEffect(() => {
    const box = boxRef.current;
    if (!box || !data?.ready) return;
    if (focus && scrollToLine(focus.line)) {
      scrolledOnce.current = true;
      return;
    }
    const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    if (!scrolledOnce.current) {
      scrolledOnce.current = true;
      const lastError = [...data.lines].reverse().find(l => l.kind === 'error');
      if (!active && lastError && scrollToLine(lastError.n)) return;
      box.scrollTop = box.scrollHeight;
    } else if (active && nearBottom) {
      box.scrollTop = box.scrollHeight;
    }
    // focus.nonce 变化时重新定位
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, data, focus?.nonce]);

  if (error) {
    return (
      <div className="cga-log cga-log--message">
        <span className="cga-text-error">{error}</span>{' '}
        <button className="cga-link" onClick={() => void load()}>重试</button>
      </div>
    );
  }
  if (!data) return <div className="cga-log cga-log--message cga-muted">加载日志…</div>;
  if (!data.ready) return <div className="cga-log cga-log--message cga-muted">{data.reason}</div>;
  if (data.lines.length === 0) return <div className="cga-log cga-log--message cga-muted">这个 step 没有输出</div>;

  return (
    <div className="cga-log" ref={boxRef}>
      {data.truncated && (
        <div className="cga-log__truncated">
          只显示最后 {data.lines.length} 行（共 {data.totalLines} 行）
          {tail < MAX_TAIL && data.totalLines > data.lines.length && (
            <> · <button className="cga-link" onClick={() => setTail(MAX_TAIL)}>显示最后 {MAX_TAIL} 行</button></>
          )}
        </div>
      )}
      <pre className="cga-log__body">
        {data.lines.map(l => (
          <div
            key={l.n}
            data-n={l.n}
            className={`cga-log__line cga-log__line--${l.kind}${focus?.line === l.n ? ' is-focused' : ''}`}
          >
            <span className="cga-log__n">{l.n}</span>
            <span className="cga-log__text">{l.text}</span>
          </div>
        ))}
      </pre>
    </div>
  );
};
