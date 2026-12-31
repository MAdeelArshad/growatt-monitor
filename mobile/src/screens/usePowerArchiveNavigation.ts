import { useEffect, useMemo, useState } from 'react';
import { LIVE_POWER_WINDOW_MS } from '../livePowerSession';
import type { PowerArchiveReader, PowerWindow } from '../model/powerArchive';

type Direction = 'earlier' | 'later';
interface ArchiveRequest {
  scope: { read: PowerArchiveReader; startedAt: number };
  end: number;
  liveEdge: number;
  direction: Direction;
}
type Page = ArchiveRequest &
  ({ status: 'loading' | 'error' } | { status: 'ready'; data: PowerWindow });

// All pages share the same 15-minute grid, including after a jump over a gap.
function endContaining(at: number, anchor: number) {
  const offset = Math.floor((at - anchor) / LIVE_POWER_WINDOW_MS) + 1;
  return anchor + offset * LIVE_POWER_WINDOW_MS;
}

export function usePowerArchiveNavigation(
  read: PowerArchiveReader | null | undefined,
  startedAt: number,
  now: number,
  trimmedBefore?: number,
) {
  const scope = useMemo(() => read && { read, startedAt }, [read, startedAt]);
  const [saved, setPage] = useState<Page | null>(null);
  const page = saved?.scope === scope ? saved : null;
  const pending = page?.status === 'loading' ? page : null;
  useEffect(() => {
    if (!pending) return;
    let cancelled = false;
    const request = pending;
    function finish(next: Page | null) {
      if (!cancelled)
        setPage(previous => (previous === request ? next : previous));
    }
    async function load() {
      let end = request.end;
      const readWindow = () =>
        request.scope.read(end - LIVE_POWER_WINDOW_MS, end);
      try {
        let data = await readWindow();
        if (cancelled) return;
        if (!data.points.length) {
          const goingBack = request.direction === 'earlier';
          const neighbor = goingBack ? data.earlierAt : data.laterAt;
          if (
            !goingBack &&
            (neighbor === null || neighbor >= request.liveEdge)
          ) {
            finish(null);
            return;
          }
          if (neighbor !== null) {
            end = endContaining(neighbor, end);
            data = await readWindow();
          }
        }
        finish({ ...request, end, status: 'ready', data });
      } catch {
        finish({ ...request, end, status: 'error' });
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [pending]);

  // Live admits only readings strictly after the foreground session began.
  // The first half-open archive page must also include the start millisecond.
  const liveEdge = Math.max(
    startedAt + 1,
    now - LIVE_POWER_WINDOW_MS,
    trimmedBefore ?? 0,
  );
  function open(end: number, direction: Direction) {
    if (!scope) return;
    setPage(previous =>
      previous?.scope === scope && previous.status === 'loading'
        ? previous
        : { scope, end, direction, liveEdge, status: 'loading' },
    );
  }
  function earlier() {
    if (!page) open(liveEdge, 'earlier');
    else if (page.status === 'ready' && page.data.earlierAt !== null) {
      open(endContaining(page.data.earlierAt, page.end), 'earlier');
    }
  }
  function later() {
    if (page?.status !== 'ready') return;
    const next = page.data.laterAt;
    if (page.end >= liveEdge || (next !== null && next >= liveEdge)) {
      setPage(null);
    } else {
      // More readings may have arrived while this page was held open.
      open(endContaining(next ?? page.end, page.end), 'later');
    }
  }
  if (!scope) return null;
  return {
    page,
    earlier,
    later,
    live: () => setPage(null),
    retry: () => {
      if (page?.status === 'error') open(page.end, page.direction);
    },
  };
}
