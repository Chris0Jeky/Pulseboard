/** Past outages, read back from the stored site checks (src/incidents.mjs): the contract check, the table's words and a synthetic twin. */
import { requireValue, exactKeys, list, unique } from './desk-bridge.mjs';

export const INCIDENTS_MAX_BYTES = 131072;
const MINUTE = 60_000, UNWATCHED = 45 * MINUTE;
export function requestIncidents(fetcher, { token, signal }) {
  return fetcher('/v1/incidents', { headers: { authorization: `Bearer ${token}` }, cache: 'no-store', credentials: 'omit', redirect: 'error', signal });
}
export function assertIncidents(input) {
  requireValue(input?.schema === 'pulseboard.incidents/1' && input.rule === 'site-check/1', 'Unexpected incident contract');
  exactKeys(input, ['schema', 'rule', 'generatedAt', 'window', 'sites', 'incidents', 'gaps', 'omitted', ...(input?.mode === 'demo' ? ['mode'] : [])]);
  exactKeys(input.window, ['start', 'end', 'days', 'timezone']);
  const { start, end, days, timezone } = input.window, whole = value => requireValue(Number.isSafeInteger(value) && value >= 0, 'Invalid incident count');
  requireValue(Number.isSafeInteger(end) && end === input.generatedAt && days === 30 && end - start === days * 86400000 && timezone === 'UTC', 'Invalid incident window');
  // Every list of times must be inside the window and in the order it happened.
  const ordered = times => requireValue([start, ...times, end].every((at, i, all) => Number.isSafeInteger(at) && (!i || all[i - 1] <= at)), 'Invalid incident time');
  whole(input.omitted);
  const ids = list(input.sites, 64).map(s => {
    exactKeys(s, ['id', 'checks', 'firstCheck', 'lastCheck', 'brief']); whole(s.checks); whole(s.brief);
    requireValue(/^[a-z0-9-]{1,64}$/.test(s.id) && s.brief <= s.checks, 'Invalid incident site');
    if (s.checks) ordered([s.firstCheck, s.lastCheck]); else requireValue(s.firstCheck === null && s.lastCheck === null, 'Invalid incident site');
    return s.id;
  });
  unique(ids);
  unique(list(input.incidents, 100).map(x => {
    exactKeys(x, ['project', 'lastGood', 'firstBad', 'noticed', 'failed', 'lastBad', 'back', 'confirmed', 'unwatched']); whole(x.failed); whole(x.unwatched);
    requireValue(ids.includes(x.project) && x.failed >= 3 && (x.back === null) === (x.confirmed === null)
      && x.unwatched <= (x.back ?? x.lastBad) - x.firstBad, 'Invalid incident');
    ordered([...(x.lastGood === null ? [] : [x.lastGood]), x.firstBad, x.noticed, x.lastBad, ...(x.back === null ? [] : [x.back, x.confirmed])]);
    return `${x.project} ${x.firstBad}`;
  }));
  list(input.gaps, 100).forEach(g => {
    exactKeys(g, ['from', 'to', 'sites']); ordered([g.from, ...(g.to === null ? [] : [g.to])]);
    unique(list(g.sites, 64)); requireValue(g.sites.length > 0 && g.sites.every(id => ids.includes(id)), 'Invalid incident gap');
  });
  return input;
}
export function howLong(ms) {
  const minutes = Math.max(1, Math.round(ms / MINUTE)), hours = Math.floor(minutes / 60);
  return [Math.floor(hours / 24) && `${Math.floor(hours / 24)} d`, hours % 24 && `${hours % 24} h`, hours < 24 && minutes % 60 && `${minutes % 60} min`].filter(Boolean).join(' ');
}
/** The sample's journal agrees with the sample's site states: a site that is down has an open outage, an overdue one a gap. */
export function makeIncidentsDemo(snapshot, recovered = false) {
  const end = snapshot.generatedAt, start = end - 30 * 86400000, checked = snapshot.projects.filter(p => p.probeExpected), late = checked.filter(p => end - p.monitor.checked > UNWATCHED);
  const outage = (project, noticed, last, back) => ({ project, lastGood: noticed - 45 * MINUTE, firstBad: noticed - 30 * MINUTE, noticed, failed: last > noticed ? 4 : 3, lastBad: last, back, confirmed: back && back + 15 * MINUTE, unwatched: 0 });
  const past = end - 9 * 86400000;
  return { schema: 'pulseboard.incidents/1', rule: 'site-check/1', mode: 'demo', generatedAt: end, window: { start, end, days: 30, timezone: 'UTC' },
    sites: checked.map((p, i) => ({ id: p.id, checks: 2880, firstCheck: start, lastCheck: p.monitor.checked, brief: i === 2 ? 2 : 0 })),
    incidents: [...checked.filter(p => p.monitor.state === 'down').map(p => outage(p.id, p.monitor.opened, p.monitor.checked, null)),
      ...(recovered ? [outage(checked[0].id, end - 120 * MINUTE, end - 105 * MINUTE, end - 90 * MINUTE)] : []), outage(checked[1].id, past, past + 15 * MINUTE, past + 30 * MINUTE)],
    gaps: late.length ? [{ from: late[0].monitor.checked, to: null, sites: late.map(p => p.id) }] : [], omitted: 0 };
}
