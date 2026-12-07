import { useEffect, useRef } from 'react';

/**
 * 立即执行一次 cb，之后每隔 intervalMs 执行一次（intervalMs 为 null 时只执行一次）。
 * 标签页隐藏时跳过执行，重新可见时立刻补一次。同一时间最多只有一个 cb 在执行。
 * deps 变化时重新开始（例如切换筛选条件）。cb 需要自己处理错误。
 */
export function usePolling(cb: () => Promise<void>, intervalMs: number | null, deps: unknown[]): void {
  const cbRef = useRef(cb);
  cbRef.current = cb;

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let inFlight = false;

    const schedule = () => {
      clearTimeout(timer);
      if (!stopped && intervalMs !== null) timer = setTimeout(tick, intervalMs);
    };

    const tick = async () => {
      if (stopped || inFlight) return;
      if (document.hidden) {
        schedule();
        return;
      }
      inFlight = true;
      try {
        await cbRef.current();
      } catch {
        // cb 自己负责展示错误
      } finally {
        inFlight = false;
      }
      schedule();
    };

    const onVisible = () => {
      if (!document.hidden) void tick();
    };

    void tick();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intervalMs, ...deps]);
}
