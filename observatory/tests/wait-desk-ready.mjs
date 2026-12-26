import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { setTimeout as pause } from 'node:timers/promises';

/** The browser CI lane only starts its own loopback server, with collection disabled. */
export async function waitForDeskReady(origin, pid, {
  timeoutMs = 30_000,
  intervalMs = 250,
  requestMs = 1_000,
  alive = () => {
    try { process.kill(pid, 0); return true; }
    catch (error) {
      if (error.code === 'ESRCH') return false;
      throw error;
    }
  },
} = {}) {
  const url = new URL(origin);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port ||
      url.pathname !== '/' || url.username || url.password || url.search || url.hash) {
    throw new Error('Browser readiness requires a loopback HTTP origin with an explicit port');
  }
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Browser readiness requires a positive server PID');

  const deadline = performance.now() + timeoutMs;
  for (;;) {
    if (!alive()) throw new Error('Local Desk server exited before readiness');
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw new Error('Local Desk did not prove collection-disabled readiness before the deadline');

    let ready = false;
    try {
      const response = await fetch(new URL('/readyz', url), {
        redirect: 'error',
        signal: AbortSignal.timeout(Math.max(1, Math.min(requestMs, Math.floor(remaining)))),
      });
      if (response.ok) {
        const payload = await response.json();
        ready = payload?.ready === true && payload?.collection?.enabled === false;
      } else {
        await response.body?.cancel();
      }
    } catch {
      // Refused, stalled or malformed responses are never readiness evidence.
    }
    if (!alive()) throw new Error('Local Desk server exited before readiness');
    if (ready && performance.now() < deadline) return;
    const backoff = Math.min(intervalMs, deadline - performance.now());
    if (backoff > 0) await pause(backoff);
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const [, , origin, pid] = process.argv;
    await waitForDeskReady(origin, Number(pid));
    console.log('Local Desk ready; collection disabled.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
