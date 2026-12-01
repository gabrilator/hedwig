/**
 * Reports a page change in the app that took longer than SLOW_NAV_MS, with where the time went, so a slow page can be
 * told apart from a slow connection. The numbers come from the browser's own timing of the page's data request:
 * `queue` is the time the browser held the request before sending it (a busy or dead connection, an extension),
 * `server` is from sending to the first byte back (the server's work plus the network), `download` the rest.
 * The report goes to /slow-nav (stored for a week, listed on /admin/system).
 */
export const SLOW_NAV_MS = 2000;

export interface SlowNav {
  /** app: the server's own processing time (its Server-Timing header); server minus app is the network */
  path: string; total: number; queue: number | null; server: number | null; app: number | null; download: number | null;
  protocol: string | null; bytes: number | null; idleSec: number | null; hiddenBefore: boolean; online: boolean; connection: string | null;
}

/** Where the time of one page change went, from the data request's timing entry (null when it was preloaded or cached). */
export function breakdown(entry: Pick<PerformanceResourceTiming, 'startTime' | 'requestStart' | 'responseStart' | 'responseEnd' | 'nextHopProtocol' | 'transferSize'> & { serverTiming?: readonly { name: string; duration: number }[] } | undefined) {
  const appTiming = entry?.serverTiming?.find((t) => t.name === 'app');
  const app = appTiming ? Math.round(appTiming.duration) : null;
  if (!entry || !entry.requestStart) return { queue: null, server: null, app, download: null, protocol: entry?.nextHopProtocol || null, bytes: entry?.transferSize ?? null };
  return {
    queue: Math.round(entry.requestStart - entry.startTime),
    server: Math.round(entry.responseStart - entry.requestStart),
    app,
    download: Math.round(entry.responseEnd - entry.responseStart),
    protocol: entry.nextHopProtocol || null,
    bytes: entry.transferSize ?? null
  };
}

let started = 0;
let lastDone = 0;
/** the tab was in the background at some point since the last page change (a laptop asleep, another tab) */
let hiddenSinceLast = false;
let hiddenBefore = false;

/** Call from beforeNavigate. */
export function navStart() {
  started = performance.now();
  hiddenBefore = hiddenSinceLast;
}
/** Call from afterNavigate: sends a report when the change was slow. */
export function navEnd(path: string) {
  if (!started) return;
  const now = performance.now();
  const total = Math.round(now - started);
  const idleSec = lastDone ? Math.round((started - lastDone) / 1000) : null;
  lastDone = now;
  const from = started;
  started = 0;
  hiddenSinceLast = document.visibilityState === 'hidden';
  if (total < SLOW_NAV_MS) return;
  const entry = (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
    .filter((e) => e.startTime >= from - 50 && /\/__data\.json/.test(e.name)).pop();
  const report: SlowNav = {
    path, total, ...breakdown(entry), idleSec, hiddenBefore, online: navigator.onLine,
    connection: (navigator as any).connection?.effectiveType ?? null
  };
  try { navigator.sendBeacon('/slow-nav', new Blob([JSON.stringify(report)], { type: 'application/json' })); } catch { /* reporting must never break the app */ }
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') hiddenSinceLast = true; });
}
