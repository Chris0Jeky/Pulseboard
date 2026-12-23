/** What broke, when, how it was noticed and when it was over: read back from the stored site checks. Nothing here is stored or sent. */
import { projects as registry } from './projects.mjs';

export const INCIDENT_DAYS = 30, LISTED = 100;
/** Checks run every 15 minutes; a longer silence than this means at least two were missed, so nothing was watching. */
export const GAP_AFTER = 45 * 60_000;

/** One row per unbroken run of passes, failures or watching, so a month of checks returns as a handful of rows. */
const RUNS = `WITH near AS (
    SELECT project,checked,ok,LAG(ok) OVER w AS was,LAG(checked) OVER w AS since FROM probe_history
    WHERE project IN (?) AND checked>=? AND checked<=? WINDOW w AS (PARTITION BY project ORDER BY checked)),
  runs AS (SELECT project,checked,ok,SUM(CASE WHEN was=ok AND checked-since<=? THEN 0 ELSE 1 END) OVER (PARTITION BY project ORDER BY checked) AS run FROM near),
  placed AS (SELECT project,checked,ok,run,ROW_NUMBER() OVER (PARTITION BY project,run ORDER BY checked) AS place FROM runs)
  SELECT project,ok,MIN(checked) AS first,MAX(checked) AS last,COUNT(*) AS n,
    MAX(CASE WHEN place=2 THEN checked END) AS second,MAX(CASE WHEN place=3 THEN checked END) AS third
  FROM placed GROUP BY project,run,ok ORDER BY project,first`;

/** Replays the monitor's own rule (contracts.mjs monitorTransition): three failures in a row open, two passes in a row close. */
export function siteIncidents(runs) {
  const incidents = [];
  let open = null, start = null, lastGood = null, failures = 0, passes = 0, back = null, brief = 0;
  for (const { ok, first, last, n, second, third } of runs) {
    const at = [first, second, third];
    if (ok) {
      if (!open) brief += failures;
      if (!passes) back = first;
      if (open && passes + n >= 2) { incidents.push({ ...open, back, confirmed: at[1 - passes] }); open = null; }
      failures = 0; passes += n; lastGood = last;
    } else {
      if (!failures) start = { lastGood, firstBad: first };
      if (open) { open.failed += n; open.lastBad = last; }
      else if (failures + n >= 3) open = { ...start, noticed: at[2 - failures], failed: failures + n, lastBad: last };
      failures += n; passes = 0;
    }
  }
  if (open) incidents.push({ ...open, back: null, confirmed: null });
  else brief += failures;
  return { incidents, brief };
}

export async function readIncidents(db, { now = Date.now(), projects = registry } = {}) {
  const ids = Object.keys(projects).filter(id => projects[id].probe), start = now - INCIDENT_DAYS * 86400000;
  const { results } = await db.prepare(RUNS.replace('(?)', `(${ids.map(() => '?').join(',')})`)).bind(...ids, start, now, GAP_AFTER).all();
  const gaps = new Map(), all = [];
  const sites = ids.map(id => {
    const runs = results.filter(row => row.project === id);
    // The time before the first check and after the newest one counts too: a site added late or a schedule that stopped was not watched.
    const own = [start, ...runs.map(run => run.last)].map((from, i) => ({ from, to: runs[i]?.first ?? null })).filter(gap => (gap.to ?? now) - gap.from > GAP_AFTER);
    own.forEach(({ from, to }) => { const key = `${from}|${to}`; gaps.set(key, { from, to, sites: [...(gaps.get(key)?.sites ?? []), id] }); });
    const { incidents, brief } = siteIncidents(runs);
    // The rule counts failures across a silence, so an outage can span time nobody watched; that part is reported apart.
    all.push(...incidents.map(x => ({ project: id, ...x, unwatched: own.filter(gap => gap.to && gap.from >= x.firstBad && gap.to <= (x.back ?? x.lastBad)).reduce((n, gap) => n + gap.to - gap.from, 0) })));
    return { id, checks: runs.reduce((n, run) => n + run.n, 0), firstCheck: runs[0]?.first ?? null, lastCheck: runs.at(-1)?.last ?? null, brief };
  });
  all.sort((a, b) => b.firstBad - a.firstBad || a.project.localeCompare(b.project));
  const silent = [...gaps.values()].sort((a, b) => b.from - a.from);
  return { schema: 'pulseboard.incidents/1', rule: 'site-check/1', generatedAt: now, window: { start, end: now, days: INCIDENT_DAYS, timezone: 'UTC' },
    sites, incidents: all.slice(0, LISTED), gaps: silent.slice(0, LISTED), omitted: Math.max(0, all.length - LISTED) + Math.max(0, silent.length - LISTED) };
}
