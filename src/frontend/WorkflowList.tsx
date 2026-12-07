import React from 'react';
import type { Workflow } from '../shared/types';

interface Props {
  workflows: Workflow[];
  selected: number | null;
  onSelect(id: number | null): void;
}

export const WorkflowList: React.FC<Props> = ({ workflows, selected, onSelect }) => (
  <nav className="cga-workflows" aria-label="Workflows">
    <button
      className={`cga-workflows__item${selected === null ? ' is-active' : ''}`}
      onClick={() => onSelect(null)}
    >
      全部 workflow
    </button>
    {workflows.map(w => (
      <button
        key={w.id}
        className={`cga-workflows__item${selected === w.id ? ' is-active' : ''}`}
        onClick={() => onSelect(w.id)}
        title={w.path}
      >
        <span className="cga-workflows__name">{w.name}</span>
        {w.state !== 'active' && <span className="cga-tag">已禁用</span>}
      </button>
    ))}
  </nav>
);
