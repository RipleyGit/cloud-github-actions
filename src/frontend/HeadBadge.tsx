// 顶栏里的"当前提交 CI 状态"徽标：汇总本地 HEAD 对应提交上每个 workflow 最新一次 run 的结果。

import React, { useCallback, useEffect, useState } from 'react';
import type { HeadStatus } from '../shared/types';
import type { Client } from './rpc';
import { usePolling } from './usePolling';
import { shortSha } from './format';

const ACTIVE_MS = 10000;
const IDLE_MS = 60000;

export const HeadBadge: React.FC<{ client: Client; sha: string; refreshKey: number }> = ({ client, sha, refreshKey }) => {
  const [data, setData] = useState<HeadStatus | null>(null);

  useEffect(() => setData(null), [sha]);

  const load = useCallback(async () => {
    try {
      const next = await client.headStatus(sha);
      // sha 已经变了就丢弃旧结果
      setData(next.sha === sha ? next : null);
    } catch {
      // 徽标只是辅助信息，失败时不打扰用户，保持隐藏
      setData(null);
    }
  }, [client, sha]);
  usePolling(load, data && data.active > 0 ? ACTIVE_MS : IDLE_MS, [load, refreshKey]);

  if (!data) return null;
  let kind: string;
  let text: string;
  if (data.none) {
    kind = 'none';
    text = '无 run';
  } else if (data.failure > 0) {
    kind = 'failure';
    text = `${data.failure} 失败`;
  } else if (data.active > 0) {
    kind = 'active';
    text = `${data.active} 运行中`;
  } else {
    kind = 'success';
    text = `${data.success}/${data.total} 通过`;
  }
  const title = data.none
    ? 'GitHub 上还没有这个提交的 run（可能还没 push）'
    : `当前提交的 workflow：成功 ${data.success}，失败 ${data.failure}，运行中 ${data.active}，其他 ${data.other}`;
  return (
    <span className={`cga-head-badge cga-head-badge--${kind}`} title={title}>
      <code>{shortSha(sha)}</code> {text}
    </span>
  );
};
