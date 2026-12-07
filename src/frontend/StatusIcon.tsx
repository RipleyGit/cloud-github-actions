import React from 'react';
import type { Conclusion, RunStatus } from '../shared/types';

type Tone = 'success' | 'failure' | 'cancelled' | 'skipped' | 'running' | 'queued' | 'neutral';

const GLYPH: Record<Tone, string> = {
  success: '✓', failure: '✕', cancelled: '⊘', skipped: '↷', running: '●', queued: '○', neutral: '•',
};

const STATUS_LABEL: Record<string, string> = {
  queued: '排队中', in_progress: '运行中', waiting: '等待审批', requested: '已请求', pending: '等待中',
};

const CONCLUSION_LABEL: Record<string, string> = {
  success: '成功', failure: '失败', cancelled: '已取消', skipped: '已跳过', timed_out: '超时',
  action_required: '需要操作', neutral: '中性', stale: '已过期', startup_failure: '启动失败',
};

function tone(status: RunStatus, conclusion: Conclusion): Tone {
  if (status === 'in_progress') return 'running';
  if (status !== 'completed') return 'queued';
  switch (conclusion) {
    case 'success': return 'success';
    case 'failure': case 'timed_out': case 'startup_failure': return 'failure';
    case 'cancelled': return 'cancelled';
    case 'skipped': return 'skipped';
    default: return 'neutral';
  }
}

export function statusLabel(status: RunStatus, conclusion: Conclusion): string {
  if (status !== 'completed') return STATUS_LABEL[status] ?? status;
  return (conclusion && CONCLUSION_LABEL[conclusion]) ?? '已完成';
}

export const StatusIcon: React.FC<{ status: RunStatus; conclusion: Conclusion }> = ({ status, conclusion }) => {
  const t = tone(status, conclusion);
  const label = statusLabel(status, conclusion);
  return (
    <span className={`cga-status cga-status--${t}`} title={label} aria-label={label}>
      {GLYPH[t]}
    </span>
  );
};
