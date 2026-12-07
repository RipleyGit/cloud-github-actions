import React from 'react';
import type { RunList as RunListData } from '../shared/types';
import { StatusIcon } from './StatusIcon';
import { duration, relativeTime, shortSha } from './format';

interface Props {
  data: RunListData | null;
  error: string | null;
  selected: number | null;
  onSelect(id: number): void;
}

export const RunList: React.FC<Props> = ({ data, error, selected, onSelect }) => {
  if (error) return <div className="cga-notice cga-notice--error">{error}</div>;
  if (!data) return <div className="cga-empty">加载中…</div>;
  if (data.runs.length === 0) return <div className="cga-empty">没有符合条件的 run</div>;

  return (
    <ul className="cga-runs">
      {data.runs.map(r => (
        <li key={r.id}>
          <button
            className={`cga-run${selected === r.id ? ' is-active' : ''}`}
            onClick={() => onSelect(r.id)}
          >
            <StatusIcon status={r.status} conclusion={r.conclusion} />
            <span className="cga-run__main">
              <span className="cga-run__title">{r.displayTitle}</span>
              <span className="cga-run__meta">
                {r.name} #{r.runNumber}
                {r.runAttempt > 1 && ` · 第 ${r.runAttempt} 次尝试`}
                {' · '}{r.event}
                {r.branch && <> · <code>{r.branch}</code></>}
                {' · '}<code>{shortSha(r.headSha)}</code>
                {r.actor && ` · ${r.actor.login}`}
              </span>
            </span>
            <span className="cga-run__time">
              <span>{relativeTime(r.createdAt)}</span>
              <span>{duration(r.runStartedAt, r.status === 'completed' ? r.updatedAt : null)}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
};
