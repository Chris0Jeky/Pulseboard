/** Pulseboard Desk v1. Pure decision helpers shared by the UI and tests. GPL-3.0-only. */
export const DAY = 86_400_000;
export const RULE_VERSION = 'desk-rules/1';
export const MIN_OUTCOMES = 20;
export const STALE_AFTER = 30 * 60_000;
export const sum = (xs, get = x => x) => xs.reduce((n, x) => n + get(x), 0);
export const percent = value => value === null || !Number.isFinite(value) ? '—' : `${(value * 100).toFixed(1)}%`;
export const count = value => Number.isFinite(value) ? new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 }).format(value) : '—';

export function wilson(successes, total) {
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(successes) || total <= 0 || successes < 0 || successes > total) return null;
  const z2 = 1.96 ** 2, p = successes / total, d = 1 + z2 / total;
  const centre = (p + z2 / (2 * total)) / d;
  const radius = 1.96 * Math.sqrt(p * (1 - p) / total + z2 / (4 * total ** 2)) / d;
  return [Math.max(0, centre - radius), Math.min(1, centre + radius)];
}
export function fraction(numerator, denominator) {
  return { numerator, denominator, value: denominator > 0 ? numerator / denominator : null, interval: wilson(numerator, denominator) };
}
export function monitorState(project, now) {
  if (!project.probeExpected) return 'local';
  if (!Number.isFinite(project.monitor.checked)) return 'unknown';
  if (project.monitor.checked > now || now - project.monitor.checked > STALE_AFTER) return 'stale';
  return ['up', 'down', 'unknown'].includes(project.monitor.state) ? project.monitor.state : 'unknown';
}
/** Keep recorded state and reading freshness separate while a live refresh is unavailable. */
export function monitorDisplay(project, now, refreshFailed = false) {
  const freshness = monitorState(project, now);
  if (refreshFailed && project.probeExpected) {
    if (project.monitor?.state === 'down') return { state: 'down', freshness, lastKnown: true };
    return { state: 'stale', freshness, lastKnown: false };
  }
  return { state: freshness, freshness, lastKnown: false };
}
/** `other` is a combined bucket, never one version or a valid comparison cohort. */
export const releaseLabel = release => release === 'other' ? 'other (smaller versions combined)' : release;
/** Labels for the source bar and the command palette. A sample is not a connection, so it is never "disconnected". */
export const sourceControls = mode => mode === 'demo'
  ? { sample: 'Change sample', leave: 'Exit sample' }
  : { sample: 'Try sample data', leave: 'Disconnect' };
/** Absence is not zero when low-volume release detail has been folded away. */
export function unattributedEvents(releases) {
  const exact = releases.find(row => row.release === 'unattributed');
  return exact ? exact.events : releases.some(row => row.release === 'other') ? null : 0;
}
export function compareReleases(baseline, candidate) {
  if (!baseline || !candidate || baseline.release === candidate.release || [baseline.release, candidate.release].some(release => ['unattributed', 'other'].includes(release))) {
    return { supported: false, reason: 'Choose two different, attributed release cohorts.', delta: null };
  }
  const a = fraction(baseline.failed, baseline.completed + baseline.failed);
  const b = fraction(candidate.failed, candidate.completed + candidate.failed);
  const supported = Math.min(a.denominator, b.denominator) >= MIN_OUTCOMES;
  return { supported, baseline: a, candidate: b, delta: supported ? b.value - a.value : null,
    reason: supported ? 'Descriptive difference in reported outcomes. Different users, routes and time periods can explain it.'
      : `At least ${MIN_OUTCOMES} reported outcomes per cohort are required. This is a display guard, not a significance test.` };
}
export function fingerprint(value) {
  let hash = 2166136261;
  for (const c of JSON.stringify(value)) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619);
  return (hash >>> 0).toString(16);
}
/** Rules surface inspectable observations, never diagnoses or automated changes. */
export function buildSignals(snapshot, now = Date.now(), refreshFailed = false) {
  const signals = [];
  const add = (project, rule, severity, title, detail, evidence, next, version = RULE_VERSION) => {
    const id = `${project?.id || 'portfolio'}:${rule}`;
    signals.push({ id, key: `${snapshot.mode}:${id}:${fingerprint(evidence)}`, project: project?.id || null,
      label: project?.label || 'Portfolio', rule, version, severity, title, detail, evidence, next });
  };
  if (!snapshot.collectionEnabled) add(null, 'collection.paused', 'note', 'Collection is switched off',
    'You can still read past numbers, but the collector is not accepting new events from any site.', { collectionEnabled: false },
    'Switch collection back on (COLLECT_ENABLED) once the rollout checks pass.');
  if (now - snapshot.generatedAt > STALE_AFTER || snapshot.generatedAt > now) add(null, 'snapshot.stale', 'warning', 'These numbers are out of date',
    'Treat them as history, not as how the sites are doing now.', { generatedAt: snapshot.generatedAt }, 'Reconnect to load a fresh reading.');
  if (refreshFailed === true) add(null, 'snapshot.refresh_failed', 'warning', 'The latest refresh failed',
    'Current readings are unknown. Everything shown comes from the last reading that worked.',
    { generatedAt: snapshot.generatedAt, lastKnown: true }, 'Reconnect before trusting any number as current.');
  for (const p of snapshot.projects) {
    // Sites send counts and product events. No session events is the normal state, so only leftovers from an older setup are worth a note.
    const retainedEvents = p.totals.events;
    if (snapshot.collectionEnabled && p.collectionEligible && !p.collectionAdmitted && retainedEvents > 0) {
      const detail = `${retainedEvents} older session events are in this window, but the collector no longer accepts detailed session events from this site. The Usage and Product pages show whether it sends counts and product events.`;
      add(p, 'collection.not_admitted', 'note', `${p.label} sends no detailed session events`, detail,
        { collectionEnabled: true, collectionEligible: true, collectionAdmitted: false, retainedEvents },
        'Nothing to do here. Check its Usage page; detailed session events would need an owner decision and its id in COLLECT_PROJECTS.');
    }
    const state = monitorState(p, now);
    const recordedDown = p.monitor?.state === 'down';
    const lastKnownDown = refreshFailed === true && recordedDown;
    if (state === 'down' || lastKnownDown) {
      const lastKnown = refreshFailed === true;
      add(p, 'monitor.down', 'critical', lastKnown ? `${p.label} was failing its site check (last-known)` : `${p.label} is failing its site check`,
        lastKnown ? 'The last reading that worked showed the check failing. The current state is unknown.'
          : 'The scheduled site check failed 3 times in a row (the page errored, timed out or lacked its expected content) and has not passed twice since. Other pages may still work.',
        { state: p.monitor.state, freshness: state, checked: p.monitor.checked, failures: p.monitor.failures, status: p.monitor.status,
          ...(lastKnown ? { lastKnown: true } : {}) },
        lastKnown ? 'Refresh, then open the site yourself and look at its latest deployment.'
          : 'Open the site yourself, then look at its latest deployment.');
    }
    if (state === 'stale') add(p, 'monitor.stale', 'warning', `${p.label} has not been checked recently`,
      'The last site check is over 30 minutes old, so its current state is unknown.', { checked: p.monitor.checked }, 'Check that the scheduled cron is running (HOSTING.md) and that the collector is ready.');
    if (state === 'unknown') add(p, 'monitor.unknown', 'note', `${p.label} has no settled site check yet`,
      'Its checks have not yet passed twice or failed 3 times in a row, so it is neither healthy nor broken.', { state }, 'Wait for more scheduled checks (every 15 minutes when hosted); if this persists, the checks may be alternating or the cron may be off.');
    const ratio = p.budget.limit > 0 ? p.budget.used / p.budget.limit : null;
    if (ratio !== null && ratio >= 0.8) add(p, 'budget.pressure', 'warning', `${p.label} is close to its daily event budget`,
      'Over 80% of today’s budget is used. Past the limit, new session events and counts are refused until midnight UTC, so they would undercount traffic. Product events have their own budget.',
      { used: p.budget.used, limit: p.budget.limit, day: p.budget.day }, 'Find out what is sending so many events before raising the budget.');
    const outcomes = p.totals.completed + p.totals.failed;
    if (outcomes >= MIN_OUTCOMES && p.totals.failed / outcomes >= 0.1) add(p, 'outcomes.failure', 'warning', `${p.label}: many actions are failing`,
      'At least 10% of reported actions failed (out of 20 or more). A retried action can count more than once.',
      { failed: p.totals.failed, outcomes, interval: wilson(p.totals.failed, outcomes), threshold: 0.1, minimum: MIN_OUTCOMES },
      'Compare versions on the Releases page, and check where the site reports its failures before concluding anything.');
    for (const operation of p.operations || []) {
      const evidence = { operation: operation.id, version: operation.version, attempts: operation.attempts,
        completed: operation.completed, failed: operation.failed, open: operation.open, retries: operation.retries,
        minimum: MIN_OUTCOMES };
      const lastKnown = refreshFailed === true || snapshot.generatedAt > now || now - snapshot.generatedAt > STALE_AFTER;
      const detailAvailable = snapshot.schema === 'pulseboard.portfolio/3';
      const unmatched = detailAvailable ? { ...operation.unmatched } : null;
      const pairing = { ...evidence, sourceSchema: snapshot.schema, sourceMode: snapshot.mode, lastKnown, unmatched };
      const suffix = lastKnown ? ' (last-known)' : '';
      const refreshFirst = lastKnown ? 'Refresh and reopen the evidence before treating it as current. ' : '';
      if (!detailAvailable) add(p, `operation.${operation.id}.missingness_unavailable`, 'note',
        `${p.label}: ${operation.id} pairing detail is unavailable${suffix}`,
        'This older reading does not report unmatched outcomes. Missing detail is unavailable, not zero.', pairing,
        refreshFirst + 'Use a collector that supports portfolio v3 to inspect missing pairing evidence.', 'operation-evidence/1');
      else if (unmatched.completed + unmatched.failed > 0) add(p, `operation.${operation.id}.unmatched`, 'note',
        `${p.label}: unmatched ${operation.id} outcomes${suffix}`,
        `${unmatched.completed} completed and ${unmatched.failed} failed events did not resolve a matching start. These are not extra failed attempts; missing starts, sequence ties, extra terminals or route changes can explain them.`, pairing,
        refreshFirst + 'Inspect hook ordering, sequence and route/release boundaries. This legacy session-event read does not prove current product-journey coverage.', 'operation-evidence/1');
      if (p.collectionAdmitted && p.totals.events > 0 && operation.attempts === 0) add(p, `operation.${operation.id}.no_evidence`, 'note',
        `${p.label}: no ${operation.id} attempts reported`,
        'No attempts is unknown, not healthy: nobody may have tried, or the reporting may be broken.', evidence,
        'Try it yourself with consent given, then check it arrives.');
      else if (operation.attempts > 0 && operation.completed + operation.failed < MIN_OUTCOMES) add(p, `operation.${operation.id}.low_sample`, 'note',
        `${p.label}: too few ${operation.id} results to judge`,
        // Gate on resolved attempts: many starts with few terminals (abandoned or unhooked) must not read as healthy.
        `${operation.attempts} attempts reported, ${operation.completed + operation.failed} finished or failed. That is too few to judge; unfinished attempts and retries are counted separately.`, evidence,
        `Wait for at least ${MIN_OUTCOMES} finished or failed attempts, then look at the failures.`);
      else {
        const resolved = operation.completed + operation.failed;
        if (operation.failed / resolved >= 0.1) add(p, `operation.${operation.id}.failure`, 'warning',
          `${p.label}: many ${operation.id} attempts are failing`,
          'At least 10% of finished attempts failed. This describes what browsers reported; it is not a diagnosis.',
          { ...evidence, interval: wilson(operation.failed, resolved), resolved, threshold: 0.1 },
          'Try it yourself, compare versions on the Releases page, and check where the site reports failures.');
      }
    }
    const unattributed = unattributedEvents(p.releases);
    if (unattributed === null) add(p, 'release.attribution_unknown', 'note', `${p.label}: some version detail is combined`,
      'Smaller release rows are combined. The exact number of events without a version label is not available in this window.',
      { unattributed: null, foldedEvents: p.releases.find(row => row.release === 'other').events, total: p.totals.events },
      'Try a shorter window to inspect individual labels. Do not treat missing attribution detail as zero.');
    if (unattributed !== null && p.totals.events > 0 && unattributed / p.totals.events >= 0.5) add(p, 'release.unattributed', 'note', `${p.label} events are missing version labels`,
      'At least half of its events do not say which version of the site sent them, so Releases cannot compare them.', { unattributed, total: p.totals.events },
      'Register the version name in the collector and in the site’s Pulseboard setup.');
  }
  const rank = { critical: 0, warning: 1, note: 2 };
  return signals.sort((a, b) => rank[a.severity] - rank[b.severity] || a.label.localeCompare(b.label) || a.rule.localeCompare(b.rule));
}
export function reviewState(signal, reviews, now = Date.now()) {
  const review = reviews[signal.key];
  if (!review || review.until <= now) return 'open';
  return review.state === 'acknowledged' ? 'acknowledged' : review.state === 'snoozed' ? 'snoozed' : 'open';
}
/** `stale` means the last refresh failed: the snapshot below is last-good history, not a current reading. */
export function makeBrief(snapshot, signals, stale = false, activity = null, activityFailed = false) {
  const projects = snapshot.projects;
  const eligible = projects.filter(project => project.collectionEligible).length;
  const admitted = projects.filter(project => project.collectionAdmitted).length;
  const sessions = sum(projects, p => p.totals.sessions);
  const mode = snapshot.mode === 'demo' ? 'SYNTHETIC DEMO' : 'PRIVATE AGGREGATE SNAPSHOT';
  return [`# Pulseboard field note`, '', `${mode}. Generated ${new Date(snapshot.generatedAt).toISOString()}.`,
    ...(stale === true ? ['REFRESH FAILED. Last-good snapshot; current health unknown.'] : []),
    `Window: ${new Date(snapshot.window.start).toISOString()} to ${new Date(snapshot.window.end).toISOString()} (end exclusive).`,
    '', `${projects.length} projects.`,
    activity?.projects.some(p => p.admitted || p.daily.length) ? `${sum(activity.projects, p => sum(p.daily, d => d.views))} page views counted, not verified people, from ${activity.window.startDay} to ${activity.window.endDay} (UTC days, the last one partial). Counts read ${new Date(activity.generatedAt).toISOString()}${activityFailed ? '; the latest read failed' : ''}.`
      : 'No page-view counts for this window.',
    ...(sessions > 0 ? [`${sessions} legacy sessions reported.`] : []),
    `Collection switch: ${snapshot.collectionEnabled ? 'enabled' : 'disabled'}. Legacy session-event admission: ${admitted}/${eligible} eligible projects. ${signals.length} rule observations.`, '',
    ...signals.flatMap(s => [`## ${s.title}`, s.detail, `Evidence: ${JSON.stringify(s.evidence)}`, `Next check: ${s.next}`, '']),
    '## Reading limits', ...snapshot.limitations.map(x => `- ${x}`), '',
    'This is an operator note, not an instruction to merge, deploy, page anyone, or publish private data.', ''].join('\n');
}
export function makeHandoff(snapshot, signal, stale = false) {
  return { schema: 'pulseboard.handoff/1', mode: snapshot.mode, generatedAt: snapshot.generatedAt, stale: stale === true,
    destination: 'review-before-import', title: signal.title, project: signal.project,
    observation: signal.detail, evidence: signal.evidence, nextCheck: signal.next,
    rule: { id: signal.rule, version: signal.version }, window: snapshot.window,
    boundaries: ['No automatic task creation or execution.', 'Contains aggregates, not event rows.', 'Review before sharing.'] };
}
