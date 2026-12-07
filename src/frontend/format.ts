export function relativeTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const diff = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (diff < 60) return '刚刚';
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  return `${Math.floor(diff / 86400)} 天前`;
}

/** 未结束时按当前时间计算 */
export function duration(start: string | null | undefined, end: string | null | undefined): string {
  if (!start) return '';
  const endMs = end ? Date.parse(end) : Date.now();
  const total = Math.max(0, Math.round((endMs - Date.parse(start)) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m ${s}s`;
  return `${s}s`;
}

export function shortSha(sha: string | null | undefined): string {
  return sha ? sha.slice(0, 7) : '';
}
