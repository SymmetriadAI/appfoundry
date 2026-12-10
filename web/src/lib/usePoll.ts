import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { ControlError } from './control';

type ReadState<T> = { key: string; data?: T; readAt?: number; error?: ControlError };

export function usePoll<T>(
  key: string,
  enabled: boolean,
  interval: number | ((data?: T) => number),
  read: (signal: AbortSignal) => Promise<T>,
) {
  const [state, setState] = useState<ReadState<T>>();
  const latest = useRef<ReadState<T> | undefined>(undefined);
  const channel = useRef<{ refresh: () => void; stop: () => void } | undefined>(undefined);
  const publish = useCallback((result: ReadState<T> | undefined) => {
    latest.current = result;
    setState(result);
  }, []);

  useLayoutEffect(() => {
    if (!enabled) return;
    let current: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    let lastReadFinishedAt = 0;

    function schedule() {
      clearTimeout(timer);
      const data = latest.current?.key === key ? latest.current.data : undefined;
      const period = typeof interval === 'function' ? interval(data) : interval;
      const delay = document.hidden ? Math.max(period, 12_000) : period;
      timer = setTimeout(refresh, Math.max(100, lastReadFinishedAt + delay - Date.now()));
    }

    function refresh() {
      clearTimeout(timer);
      if (current) return;
      if (latest.current?.key === key && latest.current.error?.status === 404) {
        publish({ key });
      }
      stopped = false;
      const controller = new AbortController();
      current = controller;
      void read(controller.signal).then(data => {
        if (controller.signal.aborted) return;
        const result = { key, data, readAt: Date.now() };
        publish(result);
      }, error => {
        if (controller.signal.aborted || error?.name === 'AbortError') return;
        if (error?.status === 404) {
          publish({ key, error });
          stopped = true;
          return;
        }
        const previous = latest.current?.key === key ? latest.current : undefined;
        publish({ ...previous, key, error });
      }).finally(() => {
        if (current !== controller) return;
        current = undefined;
        lastReadFinishedAt = Date.now();
        if (!stopped) schedule();
      });
    }

    function stop() {
      stopped = true;
      clearTimeout(timer);
      current?.abort();
      current = undefined;
    }

    function onVisibility() {
      if (stopped) return;
      if (document.hidden) {
        if (!current) schedule();
      } else refresh();
    }

    const previous = latest.current;
    if (previous?.key === key && previous.readAt && !previous.error) {
      lastReadFinishedAt = previous.readAt;
      schedule();
    } else refresh();

    channel.current = { refresh, stop };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      stop();
      channel.current = undefined;
    };
  }, [key, enabled, interval, read, publish]);

  return {
    ...(state?.key === key ? state : undefined),
    refresh: () => channel.current?.refresh(),
    stop: () => channel.current?.stop(),
    publish,
  };
}
