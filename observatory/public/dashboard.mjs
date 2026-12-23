import { DAY, sum, count, percent, monitorState, monitorDisplay, buildSignals, reviewState, makeBrief, MIN_OUTCOMES, makeHandoff, releaseLabel, sourceControls } from './desk-model.mjs';
import { makeIdentifiedHandoff } from './desk-handoff-export.mjs';
import { makeDemo, makeGithubDemo, makeProductDemo, makeProductEventsDemo, SCENARIOS } from './desk-demo.mjs';
import { BRIDGE_MAX_BYTES, parseBridge, makePublicPulse, readLimitedJson, assertPortfolio } from './desk-bridge.mjs';
import { READ_TIMEOUT_MS, requestPortfolio } from './desk-network.mjs';
import { operationReading, operationPanel } from './desk-operations.mjs';
import { requestIncidents, assertIncidents, howLong, makeIncidentsDemo, INCIDENTS_MAX_BYTES } from './desk-incidents.mjs';
import { requestActivity, assertActivity, activityReading, activityDays, activityOutdated, makeActivityDemo, requestStatistics, assertStatistics, usageReading, usageQuestions, makeStatisticsDemo, foldTop, hourSeries, STATISTICS_MAX_BYTES, USAGE_WINDOWS } from './desk-usage.mjs';
import { requestProduct, requestProductEvents, assertProduct, assertProductEvents, propertyBreakdown, vitalRating, errorCoverage, PRODUCT_MAX_BYTES, PRODUCT_EVENTS_MAX_BYTES, PRODUCT_EVENTS_LIMIT } from './desk-product.mjs';
import { productPanel } from './products/index.mjs';
import { requestVoices, assertVoices, makeVoicesDemo, voiceKindCounts, voiceContent, VOICE_KINDS, VOICE_CONTENT_NAMES, VOICES_MAX_BYTES } from './desk-voices.mjs';
import { assertGithubEvidence, deploymentLeads, pinInvestigation, makeReleaseNote, releaseNoteMarkdown } from './desk-release.mjs';

const $ = selector => document.querySelector(selector);
/** One visible-tab poll interval, named once: it sets the collector read multiplier documented in docs/ENGINEERING.md. */
const REFRESH_MS = 30_000;
/** The Overview is the page left open all day, so its counts are re-read less often than its site checks; Refresh reads both at once. */
const ACTIVITY_MS = 5 * 60_000;
/** The incident journal scans a month of site checks, so it is re-read rarely, or at once when a site's outage starts or ends. */
const INCIDENTS_MS = 30 * 60_000;
const state = { snapshot: null, token: '', days: 7, scenario: 'release', phase: 1, query: '', sort: 'attention',
  view: 'overview', reviewed: false, reviews: {},
  stale: false, busy: false, epoch: 0, controller: null, timer: null, export: null, error: '', imported: {}, pendingImport: null, publicSelection: [], github: {}, pin: null, activity: null, activityAt: 0, activityFor: 0, incidents: null, incidentsAt: 0, incidentsFor: null, usage: null, product: null, voices: null, errors: { incidents: '', activity: '', usage: '', product: '', voices: '' }, reads: { incidents: null, activity: null, usage: null, product: null, voices: null }, usageProject: 'alibi', usageDays: 7,
  explorer: null, explorerName: '', plugin: null, guideClosed: {}, voiceKind: 'all', content: null, notice: '' };
const views = {
  overview: ['Overview', 'Every site at a glance: which are up, how busy they are, and what needs you.'],
  signals: ['Alerts', 'Things the rules noticed. Open one to see why, then mark it reviewed or snooze it.'],
  releases: ['Releases', 'Which version visitors are on, and whether a new one brought more errors.'],
  connections: ['Connections', 'Where the numbers come from, and the other tools this desk can read.'],
  usage: ['Usage', 'How much each site is used, and by what kind of visitor. Counts, never people.'],
  product: ['Product', 'What visitors do inside a site: steps, speed and errors.'],
  voices: ['Voices', 'What players chose to tell you: written feedback, survey answers and puzzle ratings.'],
};
/** One short "how to read this page" per view. Plain words; every claim here matches what the view computes. */
const guides = {
  overview: ['The four cards sum up every site over the time window picked above.',
    'What needs you lists the most important alerts. The Alerts page has all of them.',
    'Status is the 15-minute site check: it passes when the page loads with its expected content, and flips only after 2 passes or 3 failures in a row.',
    'Page views and Main action are counts from browsers that allow the Counts category. Main action is the most frequent named step on that site, such as puzzle.started.',
    'A site with no counts is not proof of no visitors: they may have declined, or its reporting may be broken.',
    'Every number counts events, never people.'],
  signals: ['Each alert comes from a fixed rule, such as a failed site check. Nothing is guessed.',
    'See evidence shows the exact numbers behind an alert.',
    'Review hides an alert on this browser for 7 days; Snooze hides it for an hour. It comes back sooner if the numbers change.',
    'Red is critical, amber is a warning, grey is a note.',
    'What broke lists past outages from the stored site checks. It is a record to look back on; it never sends anything.'],
  releases: ['Each row is one version of a site, highest version number first, with the days its counts arrived. Two versions can overlap while visitors still have the old page open.',
    'Errors per 100 views compares versions with different traffic. It needs 20 views. One visitor can cause several errors, and visitors choose separately whether to send errors and views. 0 can also mean the collector had reached its daily limit for error reports.',
    'A difference is a lead to look into, not proof that the new code caused it.'],
  connections: ['Live data comes from the collector. Connect with your read token (Connect live data, top right).',
    'The CommitAtlas and Developer Lens cards read a file you choose. Nothing is uploaded.',
    'Public pulse builds a small file you can share. You see the whole file before it downloads.'],
  usage: ['Pick a site and a window. Each number counts events that visitors\u2019 browsers sent, so a busy visitor counts several times.',
    'The top cards show page views and the site\u2019s main action. Day by day shows the trend; Questions worth asking points at things worth a look.',
    'Who and where splits the counts by country, device, browser, where visitors came from and more. With few visitors, one row can be one person.',
    'Counts come only from browsers that allow the Counts category. Visitors can switch it off in the site\u2019s bar.'],
  product: ['Product events are what a site reports: named steps such as puzzle.started and journeys need the Journeys category; speed, errors and time on page need Diagnostics. The totals include both.',
    'A session is one browser tab. Journeys lists the steps each tab took, newest first. Last step before leaving shows where tabs stopped.',
    'Speed and errors: page speed (web vitals, rated Good, Needs work or Poor by web.dev thresholds) and errors grouped by message.',
    'Explorer reads the raw events for one name so you can see every property. Some sites add their own panel, like Alibi\u2019s puzzle view.'],
  voices: ['Only what players chose to send: a message they pressed Send on, a survey they submitted, or a rating they tapped. Nothing here is measured behind their back.',
    'Feedback lists the newest messages; filter by kind. Links, e-mail and IP addresses and phone-number-like runs were removed before storage, and each message says how many.',
    'Survey bars count installations, not people: one installation counts once per survey with its latest answers. A question that allows several answers can add up to more than 100%.',
    'Ratings come from the completion screen: too easy, just right or too hard, and More like this. Family and tier totals count every rating.',
    'Content reads the puzzle events on demand and sets what players start and finish beside what they rate.'],
};
const labels = { up: 'Check passing', down: 'Check failing', stale: 'Check overdue', unknown: 'Not checked', local: 'Local only' };
const e = (tag, attrs = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key.startsWith('on')) node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (value !== false && value !== null && value !== undefined) node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat(Infinity)) if (child !== null && child !== undefined) node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  return node;
};
const svg = (tag, attrs = {}, ...children) => {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  for (const child of children.flat(Infinity)) node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  return node;
};
const button = (label, action, className = '') => e('button', { type: 'button', class: className, onClick: action }, label);
const date = value => Number.isFinite(value) ? new Date(value).toISOString().replace('T', ' ').slice(0, 16) + ' UTC' : 'Not observed';
const relative = value => {
  if (!Number.isFinite(value)) return 'No reading';
  const minutes = Math.max(0, Math.floor((Date.now() - value) / 60_000));
  return minutes < 1 ? 'Just now' : minutes < 60 ? `${minutes}m ago` : minutes < 1440 ? `${Math.floor(minutes / 60)}h ago` : `${Math.floor(minutes / 1440)}d ago`;
};
const matches = p => `${p.label} ${p.id}`.toLowerCase().includes(state.query);
/** Every export warning starts here, so an invented snapshot stays labelled whichever exporter wrote the preview. */
const demoPrefix = () => state.snapshot?.mode === 'demo' ? 'SYNTHETIC DEMO. ' : '';
const signalSet = () => state.snapshot ? buildSignals(state.snapshot, Date.now(), state.stale) : [];
const signals = () => signalSet().filter(s => !state.query || `${s.label} ${s.title} ${s.rule}`.toLowerCase().includes(state.query));
function notify(message) { const toast = $('#toast'); toast.textContent = message; toast.hidden = false; clearTimeout(notify.timer); notify.timer = setTimeout(() => { toast.hidden = true; }, 4500); }
function showDialog(id) { const dialog = $(id); if (!dialog.open) dialog.showModal(); }
function empty(title, detail, action = null) { return e('section', { class: 'empty' }, e('div', { class: 'empty-mark', 'aria-hidden': true }, '⌁'), e('h2', {}, title), e('p', {}, detail), action); }
function guide(view) {
  if (state.guidesHidden || !guides[view]) return null;
  // Collapsing one guide is remembered for the tab, so a refresh re-render does not reopen it.
  return e('details', { class: 'guide', open: !state.guideClosed[view], onToggle: event => { state.guideClosed[view] = !event.target.open; } }, e('summary', {}, 'How to read this page'),
    e('div', { class: 'guide-body' }, e('ul', {}, guides[view].map(text => e('li', {}, text))),
      e('p', { class: 'guide-foot' }, button('Hide all guides', toggleGuides), e('span', { class: 'tiny' }, 'Bring them back from the menu on the left, or with Ctrl K.'))));
}
function stat(title, value, note, accent = '') { return e('article', { class: 'stat' }, e('div', { class: 'stat-title' }, title), e('strong', { class: `stat-value ${accent}` }, value), e('div', { class: 'stat-note' }, note)); }
/** A failed refresh makes the reading unknown; it never erases a last-known failure or invents a probe claim. */
function chip(p) {
  const failedRefresh = state.stale && state.snapshot?.mode === 'live';
  const display = monitorDisplay(p, Date.now(), failedRefresh);
  if (display.lastKnown) {
    const age = display.freshness === 'stale' ? ' · old reading' : '';
    return e('span', { class: 'state-chip down last-known' }, `${labels.down} · last known${age}`);
  }
  return failedRefresh && p.probeExpected ? e('span', { class: 'state-chip stale' }, 'Reading unknown')
    : e('span', { class: `state-chip ${display.state}` }, labels[display.state]);
}
function panel(title, body, action = null) { return e('section', { class: 'panel' }, e('div', { class: 'panel-top' }, e('h2', {}, title), action), body); }
function table(headers, rows) { return e('table', {}, e('thead', {}, e('tr', {}, headers.map(text => e('th', { scope: 'col' }, text)))), e('tbody', {}, rows.map(row => e('tr', {}, row.map(cell => e('td', {}, cell)))))); }
function readSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem('pulseboard.desk.reviews') || '{}');
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      state.reviews = Object.fromEntries(Object.entries(saved).slice(-500).filter(([key, value]) => key.length < 160 && value
        && ['acknowledged', 'snoozed'].includes(value.state) && Number.isFinite(value.until) && value.until > Date.now()));
    }
    if (localStorage.getItem('pulseboard.desk.density') === 'compact') document.body.dataset.density = 'compact';
    state.guidesHidden = localStorage.getItem('pulseboard.desk.guides') === 'hidden';
  } catch { /* Restricted storage is a supported mode. */ }
}
/** Owner decision 2026-09-27 (HUMAN_TODO q-26): the read token may be remembered on this browser so the desk connects
 * by itself. It is kept only when the owner leaves "Remember" ticked; Disconnect and any 401 remove it. Never in a URL or export. */
const TOKEN_KEY = 'pulseboard.desk.token';
function rememberedToken() { try { const t = localStorage.getItem(TOKEN_KEY) || ''; return t.length >= 32 && t.length <= 256 ? t : ''; } catch { return ''; } }
/** With a token, forget only if it is the one stored: a stale tab's 401 must not erase a token another tab just saved. */
function forgetToken(only = '') { try { if (!only || localStorage.getItem(TOKEN_KEY) === only) localStorage.removeItem(TOKEN_KEY); } catch { /* Restricted storage keeps nothing. */ } }
function connectWith(token) { disconnect(); state.token = token; refresh(); }
function review(signal, kind) {
  state.reviews[signal.key] = { state: kind, until: Date.now() + (kind === 'snoozed' ? 3600_000 : 7 * DAY) };
  state.reviews = Object.fromEntries(Object.entries(state.reviews).filter(([, r]) => r.until > Date.now()).slice(-500));
  try { localStorage.setItem('pulseboard.desk.reviews', JSON.stringify(state.reviews)); } catch { notify('Review kept in memory; browser storage is unavailable.'); }
  render(); notify(kind === 'snoozed' ? 'Snoozed for one hour on this browser.' : 'Reviewed on this browser. Changed evidence will resurface.');
}
function signalCard(signal, compact = false) {
  const status = reviewState(signal, state.reviews);
  return e('article', { class: `signal ${signal.severity}` }, e('div', { class: 'signal-header' }, e('span', { class: 'severity-mark', 'aria-hidden': true }),
    e('div', {}, e('h3', {}, signal.title), !compact ? e('div', { class: 'subline' }, `${signal.severity.toUpperCase()} / ${signal.rule} / ${signal.version}`) : null,
      e('p', {}, compact ? signal.next : signal.detail))),
    e('div', { class: 'signal-actions' }, button('See evidence ↗', () => signalDetail(signal)),
      status === 'open' ? button('Review', () => review(signal, 'acknowledged')) : e('span', { class: 'state-label' }, status),
      status === 'open' ? button('Snooze 1h', () => review(signal, 'snoozed')) : null));
}
function signalDetail(signal, evidenceSnapshot = state.snapshot, evidenceStale = state.stale) {
  const exportStale = () => evidenceStale || state.stale;
  const exportSignal = () => signal.version === 'operation-evidence/1'
    ? buildSignals(evidenceSnapshot, Date.now(), exportStale()).find(s => s.id === signal.id) || signal : signal;
  const identified = button('Prepare identified handoff (v2)', async () => {
    // Capture the read epoch per preparation, not when the drawer first opened.
    // A hidden-tab cancellation invalidates pending hashing, not a later click.
    const evidenceEpoch = state.epoch;
    const current = () => state.epoch === evidenceEpoch && identified.isConnected && $('#detail-dialog').open
      && document.querySelectorAll('dialog[open]').length === 1;
    identified.disabled = true;
    try {
      const packet = await makeIdentifiedHandoff(evidenceSnapshot, exportSignal(), exportStale());
      // Hashing is asynchronous. Closing/replacing the drawer or disconnecting invalidates this preparation.
      if (!current()) return;
      $('#detail-dialog').close();
      preview(JSON.stringify(packet, null, 2), `pulseboard-${packet.mode}-handoff-v2.json`, 'application/json');
    } catch {
      if (current()) notify('Could not prepare the identified handoff. The original v1 export remains available.');
    } finally { identified.disabled = false; }
  });
  $('#detail').replaceChildren(e('h2', { id: 'detail-title' }, signal.title), e('p', { class: 'muted' }, signal.detail),
    e('div', { class: 'subline' }, `${signal.severity.toUpperCase()} / ${signal.rule} / ${signal.version}`),
    e('section', { class: 'drawer-section' }, e('h3', {}, 'The evidence'), e('pre', { class: 'code-evidence', tabindex: '0' }, JSON.stringify(signal.evidence, null, 2))),
    signal.rule.startsWith('operation.') && evidenceSnapshot.projects.some(p => p.id === signal.project)
      ? button('Inspect operation evidence', () => projectDetail(evidenceSnapshot.projects.find(p => p.id === signal.project), evidenceSnapshot, exportStale())) : null,
    e('section', { class: 'drawer-section' }, e('h3', {}, 'A sensible next check'), e('p', {}, signal.next),
      button('Prepare a task handoff ↗', () => {
        $('#detail-dialog').close();
        preview(JSON.stringify(makeHandoff(evidenceSnapshot, exportSignal(), exportStale()), null, 2), `pulseboard-${evidenceSnapshot.mode}-handoff.json`, 'application/json');
      }, 'primary'), identified,
      e('p', { class: 'tiny muted' }, 'V2 adds a stable observation identity for compatible receivers. The original task handoff remains v1. Neither file grants execution permission.')),
    e('p', { class: 'tiny muted' }, 'Rules are deterministic. A signal is an observation to inspect, not a diagnosis, productivity score, or instruction to deploy.'));
  showDialog('#detail-dialog');
  $('#detail-title').tabIndex = -1; $('#detail-title').focus();
}
function spark(values) {
  const max = Math.max(1, ...values), points = values.map((n, i) => `${i * 88 / Math.max(1, values.length - 1)},${22 - n / max * 19}`).join(' ');
  return svg('svg', { viewBox: '0 0 90 25', class: 'spark', role: 'img', 'aria-label': `Page views by UTC day: ${values.join(', ')}` }, svg('polyline', { points, class: 'spark-line' }));
}
function projectTable() {
  const ss = signalSet();
  const priority = p => sum(ss.filter(s => s.project === p.id), s => s.severity === 'critical' ? 100 : s.severity === 'warning' ? 10 : 1);
  const a = activityNow(), reads = new Map(state.snapshot.projects.map(p => [p.id, a && activityReading(a, p.id)])), viewsOf = p => reads.get(p.id)?.pageViews ?? -1;
  const lastCount = (p, r) => !p.collectionEligible ? 'Nothing collected, by design' : !a ? state.errors.activity ? 'Counts unavailable' : 'Reading counts…' : !r ? 'Counts not admitted'
    : r.lastDay ? `Last count ${r.lastDay === new Date().toISOString().slice(0, 10) ? 'today' : r.lastDay}` : 'No counts in this window';
  const projects = state.snapshot.projects.filter(matches).sort((a, b) => state.sort === 'name' ? a.label.localeCompare(b.label)
    : state.sort === 'events' ? viewsOf(b) - viewsOf(a) || a.label.localeCompare(b.label)
      : priority(b) - priority(a) || a.label.localeCompare(b.label));
  const headerButton = (text, sort) => button(text + (state.sort === sort ? ' ↓' : ''), () => { state.sort = sort; render(); });
  const content = e('table', {}, e('thead', {}, e('tr', {},
    e('th', { scope: 'col', 'aria-sort': state.sort === 'name' ? 'ascending' : 'none' }, headerButton('Site', 'name')),
    e('th', { scope: 'col', 'aria-sort': state.sort === 'attention' ? 'descending' : 'none' }, headerButton('Status', 'attention')),
    e('th', { scope: 'col', class: 'right', 'aria-sort': state.sort === 'events' ? 'descending' : 'none' }, headerButton('Page views', 'events')),
    e('th', { scope: 'col', class: 'right' }, 'Main action'), e('th', { scope: 'col', class: 'right' }, 'Daily budget used'))),
    e('tbody', {}, projects.map(p => [p, reads.get(p.id)]).map(([p, r]) => e('tr', {},
      e('td', {}, e('div', { class: 'project-name' }, e('span', { class: 'project-glyph', 'aria-hidden': true }, p.label.slice(0, 2).toUpperCase()), e('div', {}, button(p.label, () => projectDetail(p)), e('small', {}, lastCount(p, r))))),
      e('td', {}, chip(p), e('div', { class: 'tiny muted' }, p.probeExpected ? `Checked ${relative(p.monitor.checked).toLowerCase()}` : 'Not checked from outside, by design')), e('td', { class: 'right mono' }, r ? [count(r.pageViews), spark(r.views)] : '—'),
      e('td', { class: 'right' }, e('span', { class: 'mono' }, r?.action ? count(r.action.n) : '—'), r?.action ? e('div', { class: 'tiny muted' }, r.action.event) : null),
      e('td', { class: 'right' }, e('span', { class: 'mono' }, `${count(p.budget.used)} / ${count(p.budget.limit)}`), e('meter', { class: 'budget-meter', min: 0, max: Math.max(1, p.budget.limit), value: p.budget.used, 'aria-label': `${p.label}: ${p.budget.used} of ${p.budget.limit} daily admission units used` }))))));
  return e('section', {}, e('div', { class: 'section-heading' }, e('h2', {}, 'Your sites'), e('p', {}, `${projects.length} shown. Click a column name to sort, or a site name for its details.`)),
    projects.length ? e('div', { class: 'table-shell', tabindex: '0', role: 'region', 'aria-label': 'Project register; scroll horizontally on small screens' }, content) : empty('No matches.', 'Try another project name or clear the search.'));
}
/** The counts that belong to the portfolio window on screen, or null: a read for another window is never shown under this one. */
const activityNow = () => state.activity?.window.days === state.snapshot?.window.days && !activityOutdated(state.activity, state.snapshot) ? state.activity : null;
/** The counts on screen are older than the last attempt to read them, whichever of the two reads failed. */
const countsFailed = () => state.snapshot?.mode === 'live' && Boolean(state.errors.activity || state.stale);
const countsMissing = a => a ? 'The collector takes counts from no site yet.' : state.errors.activity ? `${state.errors.activity} Press Refresh to try again.` : 'Reading counts…';
function overview() {
  const ps = state.snapshot.projects, open = signals().filter(signal => reviewState(signal, state.reviews) === 'open');
  const failed = state.stale && state.snapshot.mode === 'live', checked = ps.filter(p => p.probeExpected), passing = checked.filter(p => monitorDisplay(p, Date.now(), failed).state === 'up').length;
  const a = activityNow(), counted = a?.projects.some(p => activityReading(a, p.id)), missing = countsMissing(a);
  const old = countsFailed() ? `Read ${date(a?.generatedAt)}; the latest read failed. ` : '';
  const reads = a ? ps.map(p => [p, activityReading(a, p.id)]).filter(([, r]) => r) : [], silent = reads.filter(([, r]) => !r.total).map(([p]) => p.label);
  const days = a ? activityDays(a) : [], views = days.map((_, i) => sum(reads, ([, r]) => r.views[i]));
  return [e('section', { class: 'stats-grid', 'aria-label': 'Whole portfolio summary' },
    stat('Site checks passing', failed ? '—' : `${passing} / ${checked.length}`, failed ? 'The last refresh failed, so the current status is unknown.' : 'Public pages, checked every 15 minutes', 'lime'),
    stat('Needs a look', count(signalSet().filter(x => x.severity !== 'note').length), 'Warnings and critical alerts', 'orange'),
    stat('Page views', counted ? count(sum(views)) : '—', counted ? `${old}${reads.length === 1 ? 'One measured site' : `${reads.length} measured sites`}, ${a.window.days === 1 ? 'today so far' : `last ${a.window.days} UTC days`}. Views, not people.` : missing),
    stat('Sites sending counts', counted ? `${reads.length - silent.length} / ${reads.length}` : '—', !counted ? missing : silent.length ? `${old}Nothing from ${silent.join(', ')}: no visitors who allow counts, or a broken sender.` : `${old}Every measured site sent counts in this window`)),
    e('div', { class: 'overview-grid' }, panel('What needs you', open.length ? e('div', {}, open.slice(0, 2).map(x => signalCard(x, true)))
      : e('p', { class: 'muted' }, 'Nothing open right now. A site can still break in ways no rule here sees.'), button('All alerts →', () => navigate('signals'))),
      panel('Page views per day', counted ? barChart(views, days.map(dayLabel), 'Page views by UTC day', [`UTC days; today is partial. Read ${date(a.generatedAt)}${old ? '. The latest read failed; this is the previous one' : ''}`], 'UTC day')
        : e('p', { class: 'muted' }, missing), tag('ALL SITES'))), projectTable()];
}
function projectDetail(p, snapshot = state.snapshot, stale = state.stale) {
  // Pass this pin through drawer-to-signal links; globals may change during a poll.
  const evidenceSnapshot = structuredClone(snapshot), evidenceStale = stale;
  p = evidenceSnapshot.projects.find(project => project.id === p.id);
  state.drawerSnapshot = evidenceSnapshot; state.drawerStale = evidenceStale;
  // The counts carry their own read time: they are a separate read from the pinned snapshot.
  const outcomes = p.totals.completed + p.totals.failed, legacy = p.totals.events > 0, a = activityNow(), r = a && activityReading(a, p.id);
  $('#detail').replaceChildren(...[e('h2', { id: 'detail-title' }, p.label), chip(p),
    e('div', { class: 'facts' }, ...[...(r ? [['Page views', count(r.pageViews)], ['All counts', count(r.total)], ['Main action', r.action ? `${r.action.event} · ${count(r.action.n)}` : 'None counted'], ['Last day with counts', r.lastDay ?? 'None in this window']]
      : [['Counts', !p.collectionEligible ? 'Not collected (local only)' : a ? 'Not admitted' : 'Not read yet']]),
      ['Site checks passed / run', `${p.probeSamples.numerator} / ${p.probeSamples.denominator}`],
      ...(legacy ? [['Session events', count(p.totals.events)], ['Sessions', count(p.totals.sessions)], ['Finished / finished or failed', `${p.totals.completed} / ${outcomes}`]] : [])]
      .map(([label, value]) => e('div', { class: 'fact' }, e('span', {}, label), e('strong', {}, value)))),
    p.collectionEligible ? button('Open usage →', () => { state.usageProject = p.id; state.usageDays = evidenceSnapshot.window.days; resetSiteReads(); $('#detail-dialog').close(); navigate('usage'); }) : null,
    e('section', { class: 'drawer-section' }, e('h3', {}, 'Where these numbers come from'), e('p', { class: 'muted' }, `Read ${date(evidenceSnapshot.generatedAt)}. Last site check: ${date(p.monitor.checked)}. ${r ? `Counts read ${date(a.generatedAt)}. ` : ''}Counts come from visitors’ browsers that allow them, and are self-reported. Site status comes from the scheduled site check.`)),
    ...(!legacy ? [] : [e('section', { class: 'drawer-section' }, e('h3', {}, 'Started and finished'), e('p', {}, `${p.flow.numerator} of ${p.flow.denominator} groups that started something also finished it (${percent(p.flow.value)}). A group is one session on one page and version.`),
      e('p', { class: 'muted' }, 'A finish only counts when a later event matches the same session, page and version. This is not retention or a conversion funnel.')),
    operationPanel(operationReading(evidenceSnapshot, p.id, Date.now(), evidenceStale), { e, button, table, count, date }, (id, kind) => {
      if (state.drawerSnapshot !== evidenceSnapshot) return;
      const signal = buildSignals(evidenceSnapshot, Date.now(), evidenceStale || state.stale).find(s => s.project === p.id && s.rule === `operation.${id}.${kind}`);
      if (signal) signalDetail(signal, evidenceSnapshot, evidenceStale);
    }),
    e('section', { class: 'drawer-section' }, e('h3', {}, 'Events by page'), e('div', { class: 'table-shell' }, table(['Page (route)', 'Events'], p.routes.map(r => [r.route, count(r.n)])))),
    e('section', { class: 'drawer-section' }, e('h3', {}, 'By version'), e('div', { class: 'table-shell' }, table(['Version', 'Finished or failed', 'Failed', 'Time (95% took this long or less)'], p.releases.map(r => [releaseLabel(r.release), count(r.completed + r.failed), count(r.failed), r.duration ? `${count(r.duration.p95)} ms · ${count(r.duration.n)} samples` : 'No samples']))))]),
    e('section', { class: 'drawer-section' }, e('h3', {}, 'Builds, deploys and releases (GitHub)'), e('div', { id: 'github-evidence', 'data-project': p.id }, githubView(p.id))),
    e('section', { class: 'drawer-section' }, e('h3', {}, 'Limits of these numbers'), e('ul', {}, evidenceSnapshot.limitations.map(text => e('li', {}, text))))].filter(Boolean));
  showDialog('#detail-dialog');
  $('#detail-title').tabIndex = -1; $('#detail-title').focus();
}
const githubClass = { passing: 'up', observed: 'up', failing: 'down', stale: 'stale', 'rate-limited': 'stale' };
function githubRow(repository, kind, name, item) {
  const v = item.state === 'stale' ? item.lastKnown : item, x = v.evidence;
  const identity = x?.runId ? `run ${x.runId} #${x.runAttempt} · ${x.headSha.slice(0, 7)}` : x?.sha ? `deployment ${x.deploymentId} · ${x.sha.slice(0, 7)}` : x?.releases ? x.releases.map(r => r.tag).join(', ') : 'No identity';
  return [repository, `${kind}: ${name}`, e('span', { class: `state-chip ${githubClass[item.state] || 'unknown'}` }, `${item.state} · ${item.reason}`),
    item.state === 'stale' ? `last known ${v.state} · ${date(v.sourceTime)}` : date(item.sourceTime), identity];
}
/** Filled only by the button: never by the poll, never into signals or a public pulse. */
function githubView(id) {
  const ev = state.github[id], read = button('Read workflow evidence', () => readGithub(id), 'primary');
  if (!ev) return e('div', {}, e('p', { class: 'muted' }, 'Not read. Workflow, deployment and release evidence loads only when you ask, and stays out of signals and public exports.'), read);
  const rows = ev.repositories.flatMap(r => { const name = r.repository + (r.renamed ? ` (now ${r.renamed.observed})` : '');
    return [...r.workflows.map(i => githubRow(name, 'Workflow', `${i.target.path} @ ${i.target.branch}`, i)), ...r.environments.map(i => githubRow(name, 'Deployment', i.target.name, i)), githubRow(name, 'Releases', `latest ${r.releases.target.max}`, r.releases)]; });
  return e('div', {}, e('p', { class: 'tiny muted' }, `${ev.mode === 'demo' ? 'SYNTHETIC · ' : ''}${ev.configuration.toUpperCase()} · mapping r${ev.mapping.revision} · read ${date(ev.generatedAt)} · ${ev.rules}`),
    rows.length ? e('div', { class: 'table-shell' }, table(['Repository', 'Evidence', 'State', 'Source time', 'Identity'], rows))
      : e('p', { class: 'muted' }, 'No reviewed repository mapping for this project. Nothing was requested from GitHub.'),
    deploymentLeads(ev, state.drawerSnapshot ?? state.snapshot).map(l => e('p', { class: l.kind === 'lead' ? 'notice' : 'tiny muted' }, `${l.kind.toUpperCase()} · ${l.environment} ${l.sha.slice(0, 7)} deployed ${date(l.deployedAt)}. ${l.text}`)),
    e('ul', { class: 'tiny muted' }, ev.limitations.map(text => e('li', {}, text))), read, rows.length ? button('Pin to release notebook', () => pinGithub(id)) : null);
}
async function readGithub(id) {
  const epoch = state.epoch;
  try {
    let ev;
    if (state.snapshot?.mode === 'demo') ev = makeGithubDemo(state.snapshot, id);
    else {
      if (!state.token) throw new Error('Connect the collector first.');
      const response = await fetch(`/v1/github-evidence?project=${encodeURIComponent(id)}`, { headers: { authorization: `Bearer ${state.token}` }, cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(90_000) });
      if (epoch !== state.epoch) return;
      if (response.status === 401) { forgetToken(state.token); disconnect(); notify('Read token rejected. Private data and the saved token were cleared.'); return; }
      if (!response.ok) throw new Error('GitHub evidence is unavailable.');
      ev = await readLimitedJson(response, 65536);
    }
    if (epoch !== state.epoch) return;
    assertGithubEvidence(ev); if (ev.project !== id) throw new Error('Unexpected GitHub evidence project');
    state.github[id] = ev;
    const view = $('#github-evidence'); if (view?.dataset.project === id) view.replaceChildren(githubView(id));
  } catch (error) { if (epoch === state.epoch) notify(error.message || 'Could not read GitHub evidence.'); }
}
function pinGithub(id) {
  try {
    // A drawer opened on a failed refresh keeps that marker even if a later poll succeeds.
    if (state.drawerSnapshot ? state.drawerStale : state.stale) throw new Error('Refresh the collector and reopen the project before pinning.');
    state.pin = pinInvestigation(state.drawerSnapshot ?? state.snapshot, state.github[id], id);
  } catch (error) { notify(error.message); return; }
  $('#suspected').value = ''; $('#alternative-check').value = '';
  $('#notebook-summary').textContent = `${state.pin.mode === 'demo' ? 'SYNTHETIC DEMO. ' : ''}Pinned ${date(state.pin.pinnedAt)} · snapshot ${state.pin.snapshot.fingerprint} · mapping r${state.pin.mapping.revision} · ${state.pin.leads.filter(l => l.kind === 'lead').length} deployment lead(s). The pinned copy does not change on refresh.`;
  $('#detail-dialog').close(); showDialog('#notebook-dialog');
}
function inbox() {
  const ss = signals().filter(s => state.reviewed || reviewState(s, state.reviews) === 'open');
  return [e('div', { class: 'filter-row' }, e('p', { class: 'muted' }, `${ss.length} alert${ss.length === 1 ? '' : 's'} from fixed rules. Nothing pages you automatically.`),
    e('label', {}, e('input', { type: 'checkbox', checked: state.reviewed, onChange: event => { state.reviewed = event.target.checked; render(); } }), 'Show reviewed and snoozed')),
    ss.length ? e('section', { class: 'panel signal-list' }, ss.map(s => signalCard(s))) : empty('No open alerts.', 'Nothing needs you right now. Reviewed alerts come back if their numbers change.'), journalPanel()];
}
function journalPanel() {
  const j = state.incidents, failed = state.errors.incidents, sites = state.snapshot.projects.filter(p => p.probeExpected && matches(p)), label = id => sites.find(p => p.id === id)?.label;
  const past = xs => xs.filter(x => label(x.project ?? x.id)), checked = past(j?.sites ?? []).filter(s => s.checks), brief = checked.filter(s => s.brief);
  // Checks older than the records are gone, so an outage already running at the first one may have started, and been noticed, earlier.
  const rows = past(j?.incidents ?? []).map(x => { const early = x.lastGood === null, note = text => e('div', { class: 'tiny muted' }, text), last = checked.find(s => s.id === x.project)?.lastCheck;
    return [label(x.project), e('div', {}, date(x.firstBad), early ? note('or earlier, before the records') : null), e('div', {}, date(x.noticed), early ? note('or earlier') : null),
      x.back !== null ? date(x.back) : last > x.lastBad ? 'Passed once, needs two in a row' : 'Still failing at the last check',
      e('div', {}, (early ? 'At least ' : '') + howLong((x.back ?? x.lastBad) - x.firstBad) + (x.back === null ? ' so far' : ''), x.unwatched ? note(`${howLong(x.unwatched)} of it without checks`) : null), count(x.failed)]; });
  const gaps = (j?.gaps ?? []).filter(g => g.sites.some(label)), whole = g => j.sites.every(s => g.sites.includes(s.id));
  return panel('What broke in the last 30 days', e('div', {}, rows.length ? e('div', { class: 'table-shell versions incidents' }, table(['Site', 'First failed check', 'Noticed', 'Passing again', 'How long', 'Failed checks'], rows))
    : e('p', { class: 'muted' }, !j ? failed || 'Reading the stored site checks.' : !sites.length ? 'No matching project. Clear the search.' : !checked.length ? 'No site checks are stored yet.'
      : `${state.query ? 'The sites shown did not fail' : 'No site failed'} three checks in a row in the ${j.omitted ? 'newest entries kept here' : 'stored checks'}.`),
  brief.length ? e('p', { class: 'muted' }, `Other failed checks, fewer than three in a row in these records: ${brief.map(s => `${label(s.id)} ${count(s.brief)}`).join(', ')}.`) : null,
  gaps.length ? e('div', { class: 'muted' }, 'Times when no check ran, so an outage could have been missed:', e('ul', {}, gaps.slice(0, 10).map(g => e('li', {}, `${date(g.from)} ${g.to === null ? 'until this was read' : `to ${date(g.to)}`}: ${whole(g) ? 'all sites' : g.sites.map(label).filter(Boolean).join(', ')}`)),
    gaps.length > 10 ? e('li', {}, `${count(gaps.length - 10)} earlier ones`) : null)) : null,
  j ? e('p', { class: 'tiny muted' }, `Worked out from the site checks kept for 30 days, one every 15 minutes, so each time is only as exact as that. A failed check means the page did not load with its expected content. Noticed is the third failure in a row.${j.omitted ? ` ${count(j.omitted)} older entries are left out.` : ''} Read ${date(j.generatedAt)}${failed ? '. The latest read failed; this is the previous one' : ''}.`) : null), tag('ALL SITES'));
}
function selectControl(label, id, options, value, change) {
  return e('label', { for: id }, label, e('select', { id, onChange: event => change(event.target.value) }, options.map(([val, text]) => e('option', { value: val, selected: val === value }, text))));
}
function versionsPanel() {
  const a = activityNow(), ps = state.snapshot.projects.filter(matches), known = ps.map(p => [p.label, a && activityReading(a, p.id)]).filter(([, r]) => r);
  const reads = known.filter(([, r]) => r.versions.length), unnamed = reads.filter(([, r]) => r.versions.every(v => v.release === 'unattributed')).map(([label]) => label);
  const silent = known.filter(([, r]) => !r.versions.length).map(([label]) => label);
  // Labels that are not version numbers ('other', 'unattributed') go last.
  const numbered = v => /^\d/.test(v.release);
  const rows = reads.flatMap(([label, r]) => [...r.versions]
    .sort((x, y) => numbered(y) - numbered(x) || y.release.localeCompare(x.release, 'en', { numeric: true }))
    .map(v => [label, v.release === 'unattributed' ? 'No version name' : releaseLabel(v.release), v.firstDay, v.lastDay, count(v.views), v.errors === null ? 'Not measured' : count(v.errors),
      v.errors === null ? 'Not measured' : v.views >= MIN_OUTCOMES ? (v.errors / v.views * 100).toFixed(1) : 'Too few views']));
  return panel('Versions in use', e('div', {}, rows.length ? e('div', { class: 'table-shell versions' }, table(['Site', 'Version', 'First day', 'Last day', 'Page views', 'Browser errors', 'Errors per 100 views'], rows))
    : e('p', { class: 'muted' }, !ps.length ? 'No matching project. Clear the search.' : known.length ? 'No counts in this window.' : a?.projects.some(p => p.admitted) ? 'The collector takes no counts from the sites shown.' : countsMissing(a)),
  unnamed.length ? e('p', { class: 'muted' }, `${unnamed.join(', ')}: counts arrive without a version name, so a new version cannot be told from the old one.`) : null,
  rows.length && silent.length ? e('p', { class: 'muted' }, `${silent.join(', ')}: nothing counted in this window.`) : null,
  a ? e('p', { class: 'tiny muted' }, `First and last day are inside this window (${a.window.startDay} to ${a.window.endDay}, UTC). Read ${date(a.generatedAt)}${countsFailed() ? '. The latest read failed; this is the previous one' : ''}.`) : null), tag('ALL SITES'));
}
function importControl(kind, label) {
  return e('label', { class: 'file-control' }, label, e('input', { id: `import-${kind}`, type: 'file', accept: '.json,application/json', onChange: async event => {
    const file = event.target.files?.[0], epoch = state.epoch; event.target.value = ''; if (!file) return;
    try {
      if (file.size > BRIDGE_MAX_BYTES) throw new Error('Choose a JSON file no larger than 256 KiB.');
      const context = parseBridge(await file.text());
      if (epoch !== state.epoch) return;
      if (context.kind !== kind) throw new Error('This file belongs to the other adapter.');
      state.pendingImport = context; $('#import-preview').textContent = JSON.stringify(context, null, 2); showDialog('#import-dialog');
    } catch (error) { if (epoch === state.epoch) notify(error.message || 'Unsupported context file.'); }
  } }));
}
function publicPulseForm() {
  if (!state.snapshot) return e('p', { class: 'muted' }, 'Load a snapshot before selecting a public pulse.');
  const eligible = state.snapshot.projects.filter(p => p.probeExpected);
  // A background refresh re-renders this view; the operator's selection is held in state so it survives.
  state.publicSelection = state.publicSelection.filter(id => eligible.some(p => p.id === id));
  const choices = e('div', { class: 'public-choices' }, eligible.map(p =>
    e('label', {}, e('input', { type: 'checkbox', value: p.id, name: 'public-project', checked: state.publicSelection.includes(p.id),
      onChange: event => { state.publicSelection = event.target.checked ? [...state.publicSelection, p.id] : state.publicSelection.filter(id => id !== p.id); } }), p.label)));
  return e('div', {}, choices, button('Preview public pulse', () => {
    try {
      const selected = [...choices.querySelectorAll('input:checked')].map(node => node.value);
      if (state.stale) throw new Error('Refresh the collector before preparing a public pulse.');
      const packet = makePublicPulse(state.snapshot, selected);
      preview(JSON.stringify(packet, null, 2), `pulseboard-${state.snapshot.mode}-public-pulse.json`, 'application/json');
      $('#export-warning').textContent = `${demoPrefix()}PUBLIC PULSE CANDIDATE. Only selected project IDs and synthetic probe aggregates are included. No usage counts or imported findings. Review before sharing; no CommitAtlas consumer is installed by this action.`;
    } catch (error) { notify(error.message); }
  }));
}
function importedContext() {
  return Object.values(state.imported).map(context => {
    const stale = Date.now() - context.generatedAt > DAY || context.generatedAt > Date.now();
    const detail = context.kind === 'commitatlas'
      ? e('div', { class: 'table-shell' }, table(['Repository', 'Lifecycle', 'Imported CI claim', 'Named workflow', 'Release supplied', 'Open issues + PRs'], context.projects.map(p =>
          [p.repo, p.lifecycle, p.ci.state, p.ci.workflow || 'Not configured', p.releaseTag || 'Not supplied', count(p.openIssuesAndPullRequests)])))
      : e('div', {}, e('p', { class: 'muted' }, `${context.mode.toUpperCase()} · ${context.coverage.observed} observed / ${context.coverage.eligible} eligible · ${context.coverage.censored} censored · ${context.coverage.missing} missing`),
          ...context.findings.map(finding => e('article', { class: 'lens-finding' }, e('span', { class: 'mini-label' }, `${finding.kind.toUpperCase()} / n=${finding.n}`), e('h3', {}, finding.title), e('p', {}, finding.detail), e('p', { class: 'tiny muted' }, finding.limitations.join(' ')))));
    return panel(context.kind === 'commitatlas' ? 'CommitAtlas context' : 'Developer Lens context', e('div', {},
      e('p', { class: 'tiny muted' }, `UNVERIFIED FILE · ${date(context.generatedAt)}${stale ? ' · OLD OR FUTURE-DATED ARTIFACT' : ''} · separate from telemetry`), detail,
      e('ul', { class: 'tiny muted' }, context.limitations.map(text => e('li', {}, text)))),
      button('Remove', () => { delete state.imported[context.kind]; render(); }));
  });
}
function connections() {
  const card = (badge, title, detail, action = null) => e('section', { class: 'panel connection-card' }, e('span', { class: 'badge' }, badge), e('h2', {}, title), e('p', {}, detail), action);
  return [e('div', { class: 'flow-map', 'aria-label': 'Your sites send data to the collector; you read it on this desk; you decide the next step' },
    e('div', { class: 'flow-node' }, 'YOUR SITES SEND', e('strong', {}, 'Collector')), e('span', { class: 'flow-arrow', 'aria-hidden': true }, '→'),
    e('div', { class: 'flow-node' }, 'YOU READ', e('strong', {}, 'This desk')), e('span', { class: 'flow-arrow', 'aria-hidden': true }, '→'),
    e('div', { class: 'flow-node' }, 'YOU DECIDE', e('strong', {}, 'Your next step'))),
    e('div', { class: 'connections-grid' },
      card('LIVE DATA', 'Collector', 'Where your sites’ counts, product events, site checks and daily budgets are kept. Connect with your read token to read them; reading never changes what is collected.', button('Connect live data', () => showDialog('#connect-dialog'))),
      card('TASK FILE', 'Taskdeck or a coding agent', 'Open an alert and turn it into a small JSON task file. The file is only a suggestion: nothing is created or run.', button('Open alerts', () => navigate('signals'))),
      card('READS A FILE', 'CommitAtlas', 'Choose a CommitAtlas projects.json file to see each repository’s CI, lifecycle and latest release here. It stays separate from site status, and links in the file are never opened.', importControl('commitatlas', 'Review a projects.json file')),
      card('READS A FILE', 'Developer Lens', 'Choose a reviewed Developer Lens projection file (pulseboard.lens-projection/1) to see its findings here with their caveats intact. Lens cannot write this file by itself yet.', importControl('developer-lens', 'Review a redacted projection')),
      card('SHAREABLE FILE', 'Public pulse', 'Build a small, expiring file with only the site-check status of the sites you pick, for a status card elsewhere. No usage numbers, tasks or private findings go in it, and you review it before download.', publicPulseForm()),
      card('SEPARATE APP', 'Feed workbench (legacy)', 'The older FastAPI and Vue dashboard for system metrics, HTTP JSON and custom feeds still runs from legacy/. Nothing from it was moved into this desk.'),
      card('NOT BUILT', 'OpenTelemetry and other tools', 'Traces and high-volume metrics belong in tools built for them. A small adapter could link them here later; nothing receives them today.')),
    ...importedContext()];
}
const wholeReads = { incidents: { request: requestIncidents, check: assertIncidents, max: INCIDENTS_MAX_BYTES, fail: 'Past outages are unavailable.' }, activity: { request: requestActivity, check: assertActivity, max: STATISTICS_MAX_BYTES, fail: 'Counts are unavailable.' } };
const siteReads = {
  usage: { request: requestStatistics, check: assertStatistics, max: STATISTICS_MAX_BYTES, fail: 'Usage statistics are unavailable.' },
  product: { request: requestProduct, check: assertProduct, max: PRODUCT_MAX_BYTES, fail: 'Product data is unavailable.' },
  voices: { request: requestVoices, check: assertVoices, max: VOICES_MAX_BYTES, fail: 'Voices are unavailable.' },
};
/** The Overview reads every site over the portfolio window; the site views read one site over their own. */
const scope = kind => Object.hasOwn(wholeReads, kind) ? { days: state.days, project: null } : { days: state.usageDays, project: state.usageProject };
const readFor = view => ['overview', 'releases'].includes(view) ? 'activity' : view === 'signals' ? 'incidents' : Object.hasOwn(siteReads, view) ? view : null;
const outagesNow = () => state.snapshot?.projects.map(({ monitor: m }) => (m.opened ? `${m.opened}${m.failures ? '' : ' passed once'}` : '')).join();
/** The two reads that cover every site are kept between polls; each says when its copy is too old to show. */
const outdated = {
  activity: () => state.activityFor !== state.days || Date.now() - state.activityAt >= ACTIVITY_MS || activityOutdated(state.activity, state.snapshot),
  incidents: () => state.incidentsFor !== outagesNow() || Date.now() - state.incidentsAt >= INCIDENTS_MS,
};
/** Read only while the Overview, Alerts, Releases, Usage, Product or Voices view is open: the 30 s portfolio poll pays for one of these reads on that view alone. */
async function readSite(kind, asked = false) {
  // Keyed by read epoch, site and window, so a read cancelled by a change or disconnect cannot leave the view stuck busy.
  if (!kind || (!asked && outdated[kind]?.() === false)) return;
  const epoch = state.epoch, { days, project } = scope(kind), busy = state.reads[kind];
  if (!state.token || (busy?.epoch === epoch && busy.project === project && busy.days === days)) return;
  const outages = outagesNow(), read = { epoch, project, days }, current = () => epoch === state.epoch && days === scope(kind).days && project === scope(kind).project;
  state.reads[kind] = read;
  if (kind === 'activity' && state.activityFor !== days) state.errors.activity = '';
  try {
    const { request, check, max, fail } = wholeReads[kind] ?? siteReads[kind];
    const response = await request(fetch, { project, token: state.token, days, signal: AbortSignal.timeout(READ_TIMEOUT_MS) });
    if (epoch !== state.epoch) return;
    if (response.status === 401) { forgetToken(state.token); disconnect(); notify('Read token rejected. Private data and the saved token were cleared.'); return; }
    if (!response.ok) throw new Error(fail);
    const data = check(await readLimitedJson(response, max), days, project);
    if (current()) { state[kind] = data; state.errors[kind] = ''; }
  } catch (error) { if (current()) state.errors[kind] = error.message || 'Could not read this site.'; }
  finally { if (kind === 'activity' && current()) { state.activityFor = days; state.activityAt = Date.now(); } if (kind === 'incidents' && current()) { state.incidentsFor = outages; state.incidentsAt = Date.now(); } if (state.reads[kind] === read) state.reads[kind] = null; if (epoch === state.epoch && readFor(state.view) === kind) render(); }
}
/** Raw events for one name, on demand only. Returns null when a disconnect, site or window change overtook the read. */
async function productEvents(name, limit) {
  const epoch = state.epoch, project = state.usageProject, days = state.usageDays;
  let data;
  if (state.snapshot?.mode === 'demo') data = makeProductEventsDemo(days, state.product?.generatedAt ?? Date.now(), project, name, limit);
  else {
    if (!state.token) throw new Error('Connect the collector first.');
    const response = await requestProductEvents(fetch, { project, token: state.token, days, name, limit, signal: AbortSignal.timeout(3 * READ_TIMEOUT_MS) });
    if (epoch !== state.epoch) return null;
    if (response.status === 401) { forgetToken(state.token); disconnect(); notify('Read token rejected. Private data and the saved token were cleared.'); return null; }
    if (!response.ok) throw new Error('Product events are unavailable.');
    data = await readLimitedJson(response, PRODUCT_EVENTS_MAX_BYTES);
  }
  return epoch === state.epoch && project === state.usageProject && days === state.usageDays ? assertProductEvents(data, days, project, name) : null;
}
/** One on-demand read at a time per slot; a later click or a site change supersedes the earlier one. */
async function onDemand(slot, work) {
  const key = {}; state[slot] = { key, busy: true }; render();
  try { const value = await work(); if (state[slot]?.key === key) state[slot] = value ? { key, ...value } : null; }
  catch (error) { if (state[slot]?.key === key) state[slot] = { key, error: error.message || 'Could not read product events.' }; }
  finally { render(); }
}
function readExplorer() {
  const name = explorerName(); if (!name) return;
  onDemand('explorer', async () => { const data = await productEvents(name, 1000); return data && { name, data, rows: propertyBreakdown(data.events) }; });
}
function readPlugin(plugin) {
  onDemand('plugin', async () => {
    const reads = [];
    for (const name of plugin.names) { const data = await productEvents(name, PRODUCT_EVENTS_LIMIT); if (!data) return null; reads.push(data); }
    return { model: plugin.compute(reads.flatMap(r => r.events)), truncated: reads.filter(r => r.truncated).map(r => r.name) };
  });
}
const ratio = value => value === null ? '—' : value.toFixed(2);
const dayLabel = day => new Date(day + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const every = length => Math.max(1, Math.ceil(length / 12));
function usageChart(reading) {
  const width = 680, left = 38, right = 8, plot = width - left - right, totals = reading.series.all, starts = reading.series.started, max = Math.max(1, ...totals);
  const slot = plot / Math.max(1, totals.length), gap = Math.min(10, slot * 0.3);
  const image = svg('svg', { viewBox: `0 0 ${width} 190`, class: 'chart', role: 'img', 'aria-label': `Aggregate counts by UTC day: ${totals.join(', ')}. ${reading.journey} starts: ${starts.join(', ')}. Today is partial.` });
  for (const r of [0, 0.5, 1]) { const y = 148 - r * 126; image.append(svg('line', { x1: left, x2: width - right, y1: y, y2: y, class: 'chart-grid' }), svg('text', { x: left - 7, y: y + 4, 'text-anchor': 'end', class: 'chart-text' }, count(Math.round(max * r)))); }
  totals.forEach((n, i) => {
    const x = left + i * slot + gap / 2, w = Math.max(1, slot - gap), h = n / max * 126, hs = starts[i] / max * 126;
    image.append(svg('rect', { x, y: 148 - h, width: w, height: h, rx: 2, class: 'chart-bar' }, svg('title', {}, `${reading.days[i]}: ${count(n)} counts, ${count(starts[i])} ${reading.journey} starts`)),
      svg('rect', { x: x + w * 0.3, y: 148 - hs, width: w * 0.4, height: hs, rx: 1, class: 'chart-bar-accent' }));
    if (i % every(totals.length) === 0) image.append(svg('text', { x: x + w / 2, y: 175, 'text-anchor': 'middle', class: 'chart-text' }, dayLabel(reading.days[i])));
  });
  return e('div', {}, image, e('div', { class: 'chart-caption' }, e('span', { class: 'chart-legend' }, 'All counts'), e('span', { class: 'chart-legend inner' }, `${reading.journey[0].toUpperCase()}${reading.journey.slice(1)} starts`), e('span', {}, 'UTC days; today is partial')),
    e('details', { class: 'chart-data' }, e('summary', {}, 'Inspect daily counts'), table(['UTC date', 'All counts', 'Page views', 'Starts', 'Completions'],
      reading.days.map((d, i) => [d, count(totals[i]), count(reading.series.views[i]), count(starts[i]), count(reading.series.completed[i])]))));
}
/** One series of bars with its numbers in an accessible table; used for UTC hours and product days. */
function barChart(values, labels, aria, caption, heading = 'Bucket') {
  const max = Math.max(1, ...values), width = 680, left = Math.max(38, 12 + 7 * count(max).length), right = 8, plot = width - left - right, slot = plot / Math.max(1, values.length), gap = Math.min(10, slot * 0.3);
  const image = svg('svg', { viewBox: `0 0 ${width} 190`, class: 'chart', role: 'img', 'aria-label': `${aria}: ${values.join(', ')}` });
  for (const r of [0, 0.5, 1]) { const y = 148 - r * 126; image.append(svg('line', { x1: left, x2: width - right, y1: y, y2: y, class: 'chart-grid' }), svg('text', { x: left - 7, y: y + 4, 'text-anchor': 'end', class: 'chart-text' }, count(Math.round(max * r)))); }
  values.forEach((n, i) => {
    const x = left + i * slot + gap / 2, w = Math.max(1, slot - gap), h = n / max * 126;
    image.append(svg('rect', { x, y: 148 - h, width: w, height: h, rx: 2, class: 'chart-bar' }, svg('title', {}, `${labels[i]}: ${count(n)}`)));
    if (i % every(values.length) === 0) image.append(svg('text', { x: x + w / 2, y: 175, 'text-anchor': 'middle', class: 'chart-text' }, labels[i]));
  });
  return e('div', {}, image, e('div', { class: 'chart-caption' }, caption.map(text => e('span', {}, text))),
    e('details', { class: 'chart-data' }, e('summary', {}, 'Inspect counts'), table([heading, 'Counts'], labels.map((l, i) => [l, count(values[i])]))));
}
function share(rows, key, total, heading = key[0].toUpperCase() + key.slice(1), fold = false) {
  if (!rows.length) return e('p', { class: 'muted' }, 'No counts in this window.');
  const shown = fold ? foldTop(rows) : { rows, other: null };
  const meter = (label, n) => e('div', { class: 'share-cell' }, e('meter', { class: 'share-meter', min: 0, max: Math.max(1, total), value: n, 'aria-label': `${label}: ${n} of ${total}` }),
    e('span', { class: 'share-pct' }, total > 0 ? `${Math.round(n / total * 100)}%` : '—'));
  return e('div', { class: 'table-shell' }, table([heading, 'Counts', 'Share'], [...shown.rows.map(r => {
    const label = key === 'release' ? releaseLabel(r[key]) : r[key];
    return [label, count(r.n), meter(label, r.n)];
  }),
    ...(shown.other ? [[`All others (${count(shown.other.values)} values)`, count(shown.other.n), meter('All others', shown.other.n)]] : [])]));
}
function coverage() {
  const describe = p => !p.collectionEligible ? 'Not measured: runs only on your computer'
    : p.id !== state.usage?.project ? 'Pick it in Site to see its counts'
      : state.usage.collectionAdmitted ? 'Measured (shown above)' : 'Not measured: the collector does not admit its counts';
  return panel('Which sites are measured', e('div', { class: 'table-shell' }, table(['Site', 'Usage counts', 'Site check'],
    state.snapshot.projects.map(p => [p.label, describe(p), chip(p)]))), e('span', { class: 'mini-label' }, 'ALL SITES'));
}
/** Site and window are shared by Usage, Product and Voices; changing either drops every read and on-demand result for the old pair. */
function resetSiteReads() {
  const demo = state.snapshot?.mode === 'demo', now = Date.now();
  state.usage = demo ? makeStatisticsDemo(state.usageDays, now, state.usageProject) : null;
  state.product = demo ? makeProductDemo(state.usageDays, now, state.usageProject) : null;
  state.voices = demo ? makeVoicesDemo(state.usageDays, now, state.usageProject) : null;
  state.errors = { ...state.errors, usage: '', product: '', voices: '' }; state.explorer = null; state.plugin = null; state.voiceKind = 'all'; state.content = null;
  if (Object.hasOwn(siteReads, state.view)) readSite(state.view);
  render();
}
function sitePicker(detail) {
  const eligible = state.snapshot.projects.filter(p => p.collectionEligible);
  return e('div', { class: 'filter-row' }, e('div', { class: 'site-controls' },
    selectControl('Site', 'usage-project', eligible.map(p => [p.id, p.label]), state.usageProject, id => { state.usageProject = id; resetSiteReads(); }),
    selectControl('Window', 'usage-window', USAGE_WINDOWS.map(d => [String(d), d === 1 ? '24 hours' : `${d} days`]), String(state.usageDays), d => { state.usageDays = Number(d); resetSiteReads(); })),
  e('p', { class: 'muted' }, detail));
}
/** Which data this is, in one line: sample or live, which site, which days, when it was read. */
function readingLine(mode, label, window, population, at, error) {
  return e('p', { class: 'reading-line' }, e('span', { class: `pill${mode === 'demo' ? ' demo' : ''}` }, mode === 'demo' ? 'SYNTHETIC sample data' : 'Live data'),
    `${label} · ${window.startDay} to ${window.endDay} (UTC) · ${population} · read ${date(at)}`, error ? e('span', { class: 'pill demo' }, 'Last read failed; showing the previous one') : null);
}
const siteLabel = () => state.snapshot.projects.find(p => p.id === state.usageProject)?.label ?? state.usageProject;
function siteMissing(kind, noun) {
  return state.reads[kind] !== null || !state.errors[kind] ? empty(`Reading ${kind}…`, `Fetching ${siteLabel()} ${noun} for this window.`)
    : empty(`${kind[0].toUpperCase()}${kind.slice(1)} unavailable.`, state.errors[kind], button('Try again', () => { readSite(kind); render(); }, 'primary'));
}
const tag = text => e('span', { class: 'mini-label' }, text);
const DIMENSION_PANELS = [['country', 'Country', 'FROM THE NETWORK · IP NOT KEPT', true], ['region', 'Region', 'FROM THE NETWORK · TOP 10', true],
  ['device', 'Device', 'BY SCREEN WIDTH'], ['browser', 'Browser', 'NAME ONLY · NO VERSION'], ['os', 'Operating system', 'NAME ONLY'],
  ['scheme', 'Light or dark mode', 'BROWSER SETTING'], ['source', 'How visitors arrived', 'SEARCH, SOCIAL, DIRECT…'], ['referrer', 'Referrer host', 'SITE NAME ONLY · TOP 10', true],
  ['visit', 'New or returning', 'THIS MONTH · NO ID KEPT'], ['campaign', 'Campaign', 'FROM LINK TAGS · TOP 10', true], ['language', 'Language', 'BROWSER LANGUAGE · TOP 10', true]];
function dimensionPanels(u) {
  const panels = DIMENSION_PANELS.filter(([name]) => u.dimensions[name]).map(([name, title, label, fold]) => panel(title, share(u.dimensions[name], 'value', u.total, title, fold), tag(label)));
  if (u.dimensions.hour) {
    const { hours, unknown } = hourSeries(u.dimensions.hour), labels = hours.map((_, h) => String(h).padStart(2, '0'));
    panels.push(panel('Hour of day', barChart(hours, labels, 'Counts by UTC hour of receipt', ['UTC hour of receipt', unknown ? `${count(unknown)} without an hour` : 'Every count has an hour'], 'UTC hour'), tag('UTC · SERVER CLOCK')));
  }
  return Array.from({ length: Math.ceil(panels.length / 2) }, (_, i) => e('div', { class: 'overview-grid' }, panels.slice(i * 2, i * 2 + 2)));
}
function usageView() {
  const u = state.usage, label = siteLabel();
  const picker = sitePicker('Aggregate counts for one site at a time. Counts are events, never people.');
  if (!u) return [picker, siteMissing('usage', 'aggregate counts'), coverage()];
  const r = usageReading(u), qs = usageQuestions(u, r);
  return [picker, readingLine(u.mode, label, u.window, u.population, u.generatedAt, state.errors.usage), guide('usage'),
    e('section', { class: 'stats-grid', 'aria-label': `${label} usage summary` },
      stat('Page views', count(r.views), r.busiest ? `Busiest day ${r.busiest.day} (${count(r.busiest.n)} counts)` : 'No counts in this window', 'lime'),
      stat(r.journey === 'puzzle' ? 'Puzzle starts' : 'Action starts', count(r.started), `${count(r.failed)} reported failures`),
      stat('Completions per start', ratio(r.completedPerStart), `${count(r.completed)} completions. Two independent counts, not a per-player rate.`),
      r.journey === 'puzzle' ? stat('Hints per start', ratio(r.hintsPerStart), `${count(r.hints)} hint requests · ${count(r.errors)} app errors`, r.errors ? 'orange' : '')
        : stat('Errors per 100 views', r.errorsPer100Views === null ? '—' : r.errorsPer100Views.toFixed(1), `${count(r.errors)} app errors · two independent counts`, r.errors ? 'orange' : '')),
    e('div', { class: 'overview-grid' },
      panel('Questions worth asking', qs.length ? e('ul', {}, qs.map(q => e('li', { class: q.kind === 'boundary' ? 'notice' : '' }, q.text))) : e('p', { class: 'muted' }, 'Nothing stands out in these counts. That is not proof the experience is good; watch a real session.'), tag('LEADS, NOT VERDICTS')),
      panel('Day by day', usageChart(r), tag('AGGREGATE COUNTS'))),
    e('div', { class: 'overview-grid' },
      panel('Where activity happens', share(u.routes, 'route', u.total), tag('ROUTE MIX')),
      panel('What gets done', share(u.events, 'event', u.total), tag('EVENT MIX'))),
    e('section', {}, e('div', { class: 'section-heading' }, e('h2', {}, 'Who and where'),
      e('p', {}, 'Share of counts, not of visitors: a busy visit weighs more than a quick one. Separate totals, never crossed. With a handful of testers, a row can still describe one person.')),
      dimensionPanels(u)),
    e('div', { class: 'overview-grid' },
      panel('Which build sent counts', share(u.releases, 'release', u.total), tag('RELEASE MIX')),
      panel('Limits of these numbers', e('ul', { class: 'tiny muted' }, u.limitations.map(text => e('li', {}, text))))),
    coverage()];
}
const seconds = ms => ms === null ? '—' : ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60_000)} min ${Math.round(ms % 60_000 / 1000)} s`;
const vitalClass = { good: 'up', 'needs-improvement': 'stale', poor: 'down', unknown: 'unknown' };
const vitalValue = (metric, v) => metric === 'CLS' ? v.toFixed(3) : `${count(v)} ms`;
function explorerName() {
  const names = state.product?.totals.names ?? [];
  return names.some(r => r.name === state.explorerName) ? state.explorerName : names[0]?.name ?? '';
}
function histogram(numeric) {
  const max = Math.max(1, ...numeric.histogram.map(b => b.n)), w = 120 / numeric.histogram.length;
  return svg('svg', { viewBox: '0 0 120 28', class: 'histogram', role: 'img', 'aria-label': `Histogram: ${numeric.histogram.map(b => `${b.lo}–${b.hi}: ${b.n}`).join(', ')}` },
    numeric.histogram.map((b, i) => svg('rect', { x: i * w + 0.5, y: 28 - b.n / max * 26, width: Math.max(1, w - 1), height: b.n / max * 26, class: 'chart-bar' }, svg('title', {}, `${b.lo} to ${b.hi}: ${b.n}`))));
}
function explorerResult(x) {
  const n = x.data.events.length;
  const rows = x.rows.map(r => [e('code', {}, r.key), r.kind, `${count(r.present)} / ${count(n)}`,
    r.numeric ? e('div', {}, e('span', { class: 'mono' }, `min ${r.numeric.min} · median ${r.numeric.median} · p90 ${r.numeric.p90} · max ${r.numeric.max}`), histogram(r.numeric)) : null,
    r.values.length ? e('div', {}, r.values.map(v => e('span', { class: 'step-chip' }, `${v.value} × ${count(v.n)}`)), r.otherValues ? e('span', { class: 'tiny muted' }, ` +${count(r.otherValues)} more values`) : null) : null]);
  return [e('p', { class: 'tiny muted' }, `${x.data.mode === 'demo' ? 'SYNTHETIC · ' : ''}${count(n)} ${x.name} events, newest first${x.data.truncated ? `, capped at ${count(x.data.limit)}` : ''} · read ${date(x.data.generatedAt)} · computed in this tab`),
    rows.length ? e('div', { class: 'table-shell' }, table(['Property', 'Kind', 'Present', 'Numbers', 'Top values'], rows)) : e('p', { class: 'muted' }, 'These events carry no properties.'),
    e('h3', { class: 'subhead' }, 'Recent events'),
    n ? e('div', { class: 'table-shell' }, table(['Received', 'Route', 'Release', 'Device', 'Properties'], x.data.events.slice(0, 50).map(v =>
      [date(v.received), v.route, v.release, v.device, e('code', { class: 'props-json' }, JSON.stringify(v.props))]))) : e('p', { class: 'muted' }, 'No events with this name in this window.')];
}
function explorer() {
  const names = state.product.totals.names, x = state.explorer, name = explorerName();
  const controls = e('div', { class: 'site-controls' }, selectControl('Event name', 'explorer-name', names.map(r => [r.name, `${r.name} (${count(r.n)})`]), name, v => { state.explorerName = v; state.explorer = null; render(); }),
    button(x?.busy ? 'Reading…' : 'Read events', () => readExplorer(), 'primary'));
  const body = !names.length ? [e('p', { class: 'muted' }, 'No product events in this window.')] : !x ? [e('p', { class: 'muted' }, 'Not read. Raw events load only when you ask; their properties are summarised in this tab and never sent anywhere.')]
    : x.busy ? [e('p', { class: 'muted' }, 'Reading raw events…')] : x.error ? [e('p', { class: 'notice' }, x.error)] : explorerResult(x);
  return panel('Explorer', e('div', {}, names.length ? controls : null, ...body), tag('RAW EVENTS · ON DEMAND'));
}
function pluginSection(plugin) {
  const x = state.plugin, ui = { e, table, panel, count, percent };
  let body;
  if (!x) body = [e('p', { class: 'muted' }, `Reads the raw ${plugin.names.join(', ')} events for this window on demand, newest ${count(PRODUCT_EVENTS_LIMIT)} per name.`)];
  else if (x.busy) body = [e('p', { class: 'muted' }, 'Reading raw events…')];
  else if (x.error) body = [e('p', { class: 'notice' }, x.error)];
  else {
    try { body = plugin.render(x.model, ui); } catch { body = [e('p', { class: 'notice' }, 'This product panel could not render the events it read.')]; }
    if (x.truncated.length) body.push(e('p', { class: 'notice' }, `Capped at the newest ${count(PRODUCT_EVENTS_LIMIT)} for ${x.truncated.join(', ')}: older events in the window are not counted here.`));
  }
  return e('section', { class: 'product-plugin' }, e('div', { class: 'section-heading' }, e('h2', {}, plugin.title), button(x && !x.busy && !x.error ? 'Read again' : 'Read events', () => readPlugin(plugin), 'primary')), ...body);
}
function productView() {
  const p = state.product, label = siteLabel(), plugin = productPanel(state.usageProject);
  const picker = sitePicker('Product events from browsers that allow them. Sessions are browser tabs, never people.');
  if (!p) return [picker, siteMissing('product', 'product events')];
  const coverage = errorCoverage(p);
  const days = [];
  for (let t = Date.parse(p.window.startDay); t <= Date.parse(p.window.endDay); t += 86400000) days.push(new Date(t).toISOString().slice(0, 10));
  const perDay = days.map(d => p.totals.days.find(r => r.day === d)?.n ?? 0), s = p.sessions;
  return [picker, readingLine(p.mode, label, p.window, p.population, p.generatedAt, state.errors.product), guide('product'),
    e('section', { class: 'stats-grid', 'aria-label': `${label} product summary` },
      stat('Product events', count(p.total), `${count(p.totals.names.length)} event names`, 'lime'),
      stat('Sessions', count(s.n), 'Browser tabs with Journeys allowed. Not people.'),
      stat('Events per session', s.medianEvents === null ? '—' : count(s.medianEvents), 'Median'),
      stat('Session length', seconds(s.medianDurationMs), 'Median, first to last event')),
    e('div', { class: 'overview-grid' },
      panel('Event names', e('div', {}, share(p.totals.names, 'name', p.total, 'Event'), p.totals.truncated.names ? e('p', { class: 'tiny muted' }, 'The collector capped this list; rarer names are not shown.') : null), tag(p.totals.truncated.names ? 'CAPPED LIST' : 'ALL EVENTS')),
      panel('Day by day', barChart(perDay, days.map(dayLabel), 'Product events by UTC day', ['Product events', 'UTC · today is partial'], 'UTC day'), tag('RAW COUNTS'))),
    e('div', { class: 'overview-grid' },
      panel('Journeys', p.journeys.length ? e('div', { class: 'journey-list', tabindex: '0', role: 'region', 'aria-label': 'Latest journeys' }, p.journeys.map(j => e('div', { class: 'journey' },
        e('div', { class: 'tiny muted' }, `${date(j.startedAt)} · ${seconds(j.durationMs)} · ${j.steps.length} steps`),
        e('div', {}, j.steps.slice(0, 30).map(step => e('span', { class: 'step-chip' }, step)), j.steps.length > 30 ? e('span', { class: 'tiny muted' }, ` +${j.steps.length - 30} more`) : null,
          j.stepsTruncated ? e('span', { class: 'tiny muted' }, ' · later steps capped by the collector') : null))))
        : e('p', { class: 'muted' }, 'No sessions in this window. Journeys need the Journeys category allowed.'), tag(`LATEST ${p.journeys.length}`)),
      panel('Last step before leaving', e('div', {}, share(p.exits, 'name', s.n, 'Last event'), p.exitsTruncated ? e('p', { class: 'tiny muted' }, 'The collector capped this list; rarer last steps are not shown.') : null), tag(p.exitsTruncated ? 'CAPPED LIST' : 'EXITS · PER SESSION'))),
    e('section', {}, e('div', { class: 'section-heading' }, e('h2', {}, 'Speed and errors'), e('p', {}, 'Speed is the 75th percentile (three in four page loads were this fast or faster), rated with web.dev thresholds. INP is approximate in this SDK.')),
      e('div', { class: 'overview-grid' },
        panel('Web vitals', p.vitals.length ? e('div', { class: 'table-shell' }, table(['Metric', 'Route', 'p75', 'Samples', 'Rating'], p.vitals.map(v => {
          const rating = vitalRating(v.metric, v.p75);
          return [v.metric === 'INP' ? 'INP (approximate)' : v.metric, v.route, e('span', { class: 'nowrap' }, vitalValue(v.metric, v.p75)), count(v.n), e('span', { class: `state-chip ${vitalClass[rating]}` }, ({ good: 'Good', 'needs-improvement': 'Needs work', poor: 'Poor' })[rating] ?? 'Unknown')];
        })), p.vitalsTruncated ? e('p', { class: 'tiny muted' }, 'The collector capped this list; metric and route pairs with fewer samples are not shown.') : null) : e('p', { class: 'muted' }, 'No web vitals in this window.'), tag(p.vitalsTruncated ? 'P75 · CAPPED LIST' : 'P75 · NEVER AVERAGED')),
        panel('Errors', e('div', {}, coverage.notice ? e('p', { class: 'tiny muted' }, coverage.notice) : null,
          p.errors.length ? e('div', { class: 'table-shell' }, table(['Kind', 'Message', coverage.countHeading, 'Last seen'], p.errors.map(x => [x.kind, x.message, count(x.n), date(x.lastSeen)])))
          : e('p', { class: 'muted' }, coverage.state === 'complete' ? 'No errors reported in this window.' : 'No error groups returned; coverage is incomplete or unknown.')), tag(coverage.tag)))),
    plugin ? pluginSection(plugin) : null, explorer(),
    panel('Limits of these numbers', e('ul', { class: 'tiny muted' }, p.limitations.map(text => e('li', {}, text))))].filter(Boolean);
}
const voiceTally = (n, total) => `${count(n)}${total ? ` · ${Math.round(n / total * 100)}%` : ''}`;
function voiceRatingRows(rows, key) {
  return rows.map(r => [r[key], count(r.n), voiceTally(r.tooEasy, r.n), voiceTally(r.justRight, r.n), voiceTally(r.tooHard, r.n), voiceTally(r.more, r.n)]);
}
function voiceSurvey(s) {
  const bars = s.questions.map(q => {
    const bar = (label, n) => e('div', { class: 'share-cell' }, e('meter', { class: 'share-meter', min: 0, max: Math.max(1, q.answered), value: n,
      'aria-label': `${q.id}: ${label}, ${n} of ${q.answered} who answered` }), e('span', { class: 'share-pct' }, q.answered ? `${Math.round(n / q.answered * 100)}%` : '—'));
    return e('div', { class: 'voice-question' }, e('h3', { class: 'subhead' }, q.id, e('span', { class: 'tiny muted' },
      ` · ${count(q.answered)} of ${count(s.respondents)} answered${q.type === 'many' ? ` · up to ${q.max} each, so shares can sum above 100%` : ''}${q.required ? '' : ' · optional'}`)),
    e('div', { class: 'table-shell' }, table(['Answer', 'Respondents', 'Share of answers'], q.options.map(o => [o.id, count(o.n), bar(o.id, o.n)]))));
  });
  return e('section', { class: 'voice-survey' }, e('div', { class: 'section-heading' }, e('h2', {}, `Survey · ${s.survey}`),
    e('p', {}, `${count(s.respondents)} respondents in this window. One installation counts once, with its latest answers.`)),
  e('div', { class: 'overview-grid' }, bars),
  panel('Comments', s.comments.length ? e('div', { class: 'voice-list', tabindex: '0', role: 'region', 'aria-label': `${s.survey} comments` },
    s.comments.map(text => e('p', { class: 'voice-text voice-item' }, text))) : e('p', { class: 'muted' }, 'No comments in this window.'),
  tag(s.commentsTruncated ? 'NEWEST 100 · CAPPED' : 'NO AUTHOR · TEXT ONLY')));
}
const minutes = value => value === null ? '—' : value < 60 ? `${Math.round(value)} s` : `${Math.floor(value / 60)} min ${Math.round(value % 60)} s`;
function readContent() {
  onDemand('content', async () => {
    const reads = [];
    for (const name of VOICE_CONTENT_NAMES) { const data = await productEvents(name, PRODUCT_EVENTS_LIMIT); if (!data) return null; reads.push(data); }
    return { model: voiceContent(reads.flatMap(r => r.events), state.voices?.ratings ?? null), truncated: reads.filter(r => r.truncated).map(r => r.name) };
  });
}
function contentTable(result, dim, heading) {
  const share = (n, total) => total ? `${Math.round(n / total * 100)}%` : '—';
  return e('div', {}, e('div', { class: 'table-shell voice-scroll', tabindex: '0', role: 'region', 'aria-label': `Content by ${dim}` },
    table([heading, 'Started', 'Completed', 'Completions per start', 'Median time', 'Hints per completion', 'Rated', 'Too hard', 'More like this'],
      result.rows.map(x => [x[dim], count(x.started), count(x.completed), ratio(x.completionRate), `${minutes(x.medianSeconds)}${x.timed ? ` · n=${count(x.timed)}` : ''}`,
        ratio(x.hintsPerCompletion), x.ratings ? count(x.ratings.n) : '—', x.ratings ? share(x.ratings.tooHard, x.ratings.n) : '—', x.ratings ? share(x.ratings.more, x.ratings.n) : '—']))),
  result.more ? e('p', { class: 'tiny muted' }, `+${count(result.more)} more ${dim} values with fewer starts are not shown.`) : null);
}
function contentSection() {
  const x = state.content;
  let body;
  if (!x) body = [e('p', { class: 'muted' }, `Reads the raw ${VOICE_CONTENT_NAMES.join(', ')} events for this window on demand, newest ${count(PRODUCT_EVENTS_LIMIT)} per name, and groups them by the family and tier they carry. Computed in this tab.`)];
  else if (x.busy) body = [e('p', { class: 'muted' }, 'Reading raw events…')];
  else if (x.error) body = [e('p', { class: 'notice' }, x.error)];
  else {
    const m = x.model;
    body = m.families.rows.length || m.tiers.rows.length ? [e('div', { class: 'overview-grid' },
      panel('By family', contentTable(m.families, 'family', 'Family'), tag('PLAYED · FINISHED · RATED')),
      panel('By tier', contentTable(m.tiers, 'tier', 'Tier'), tag('PLAYED · FINISHED · RATED')))]
      : [e('p', { class: 'muted' }, m.unattributed ? 'No puzzle event in this window carries a family or tier yet.' : 'No puzzle events in this window.')];
    if (m.unattributed) body.push(e('p', { class: 'tiny muted' }, `${count(m.unattributed)} puzzle events carry no family or tier (sent before the release that adds them) and are not counted here.`));
    if (x.truncated.length) body.push(e('p', { class: 'notice' }, `Capped at the newest ${count(PRODUCT_EVENTS_LIMIT)} for ${x.truncated.join(', ')}: older events in the window are not counted here.`));
  }
  return e('section', { class: 'product-plugin' }, e('div', { class: 'section-heading' }, e('h2', {}, 'Content: what players play, finish and rate'),
    button(x && !x.busy && !x.error ? 'Read again' : 'Read puzzle events', () => readContent(), 'primary')), ...body,
  e('p', { class: 'tiny muted' }, 'Completions per start and hints per completion divide two independent event counts; they are not per-player rates. Median time is the nearest-rank median of the raw seconds on completions. Ratings are the roll-ups above.'));
}
function voicesView() {
  const v = state.voices, label = siteLabel();
  const picker = sitePicker('Only what players chose to send: written feedback, survey answers and puzzle ratings.');
  if (!v) return [picker, siteMissing('voices', 'feedback, surveys and ratings')];
  const kinds = voiceKindCounts(v.feedback), kind = VOICE_KINDS.includes(state.voiceKind) ? state.voiceKind : 'all';
  const shown = kind === 'all' ? v.feedback : v.feedback.filter(f => f.kind === kind);
  const respondents = v.surveys.reduce((sum, s) => sum + s.respondents, 0), r = v.ratings;
  const filter = e('div', { class: 'site-controls' }, selectControl('Kind', 'voice-kind', [['all', `All (${count(v.feedback.length)})`], ...kinds.map(k => [k.kind, `${k.kind} (${count(k.n)})`])],
    kind, value => { state.voiceKind = value; render(); }));
  const messages = shown.length ? e('div', { class: 'voice-list', tabindex: '0', role: 'region', 'aria-label': 'Feedback messages, newest first' }, shown.map(f => e('article', { class: 'voice-item' },
    e('div', { class: 'tiny muted' }, [f.day, f.kind, f.route, f.subject || null, f.release, f.device, f.country, `${f.browser} / ${f.os}`,
      f.written !== f.day ? `written ${f.written}` : null, f.redacted ? `${f.redacted} removed` : null].filter(Boolean).join(' · ')),
    e('p', { class: 'voice-text' }, f.text))))
    : e('p', { class: 'muted' }, v.feedback.length ? 'No feedback of this kind in the rows read.' : 'No feedback in this window.');
  return [picker, readingLine(v.mode, label, v.window, v.population, v.generatedAt, state.errors.voices),
    v.collectionAdmitted ? null : e('p', { class: 'notice' }, 'This site is not admitted for Voices: nothing new can arrive until the collector lists it.'), guide('voices'),
    e('section', { class: 'stats-grid', 'aria-label': `${label} voices summary` },
      stat('Feedback', count(v.feedback.length), v.feedbackTruncated ? 'Newest 500 shown; more exist in this window' : 'Messages players sent', 'lime'),
      stat('Survey respondents', count(respondents), `${v.surveys.length} survey${v.surveys.length === 1 ? '' : 's'} · installations, not people`),
      stat('Puzzle ratings', r ? count(r.n) : '—', r ? `${count(r.subjects.length)} puzzles rated` : 'No rating survey for this site'),
      stat('Removed from text', count(v.feedback.reduce((sum, f) => sum + f.redacted, 0)), 'Links, addresses and numbers, best effort', 'orange')),
    panel('Feedback', e('div', {}, filter, messages), tag(v.feedbackTruncated ? 'NEWEST 500 · CAPPED' : 'TEXT AS SENT, REDACTED')),
    ...v.surveys.map(voiceSurvey),
    ...(r ? [e('section', {}, e('div', { class: 'section-heading' }, e('h2', {}, 'Puzzle ratings'),
      e('p', {}, 'How was it, and "More like this", from the completion screen. Each installation counts once per puzzle with its latest tap.')),
      e('div', { class: 'overview-grid' },
        panel('By family', e('div', { class: 'table-shell' }, table(['Family', 'Ratings', 'Too easy', 'Just right', 'Too hard', 'More like this'], voiceRatingRows(r.families, 'family'))), tag('EVERY RATING')),
        panel('By tier', e('div', { class: 'table-shell' }, table(['Tier', 'Ratings', 'Too easy', 'Just right', 'Too hard', 'More like this'], voiceRatingRows(r.tiers, 'tier'))), tag('EVERY RATING'))),
      panel('By puzzle', r.subjects.length ? e('div', { class: 'table-shell voice-scroll', tabindex: '0', role: 'region', 'aria-label': 'Ratings by puzzle' },
        table(['Puzzle', 'Family', 'Tier', 'Ratings', 'Too easy', 'Just right', 'Too hard', 'More like this'],
          r.subjects.map(x => [x.subject, x.family, x.tier, count(x.n), count(x.tooEasy), count(x.justRight), count(x.tooHard), count(x.more)])))
        : e('p', { class: 'muted' }, 'No puzzle ratings in this window.'), tag(r.subjectsTruncated ? 'TOP 500 BY RATINGS · CAPPED' : 'MOST RATED FIRST')))] : []),
    contentSection(),
    panel('Limits of these numbers', e('ul', { class: 'tiny muted' }, v.limitations.map(text => e('li', {}, text))))].filter(Boolean);
}
function render() {
  const focusId = document.activeElement?.id;
  const [title, subtitle] = views[state.view];
  $('#page-title').textContent = title; $('#page-subtitle').textContent = subtitle; $('#breadcrumb').textContent = title.toUpperCase();
  for (const link of document.querySelectorAll('nav a')) { if (link.dataset.view === state.view) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current'); }
  const openAlerts = state.snapshot ? signalSet().filter(s => reviewState(s, state.reviews) === 'open').length : 0;
  $('#signal-count').textContent = String(openAlerts); $('#signal-count').classList.toggle('hot', openAlerts > 0);
  $('#density').textContent = document.body.dataset.density === 'compact' ? 'Comfortable view' : 'Compact view';
  $('#guides').textContent = state.guidesHidden ? 'Show page guides' : 'Hide page guides';
  $('#brief').disabled = !state.snapshot; $('#refresh').disabled = state.busy || (!state.token && !state.snapshot);
  // The portfolio window does not drive the site views, which carry their own.
  $('#window').closest('label').hidden = Object.hasOwn(siteReads, state.view);
  $('#disconnect').hidden = !state.snapshot && !state.token && !Object.keys(state.imported).length; $('#demo-controls').hidden = state.snapshot?.mode !== 'demo';
  const source = sourceControls(state.snapshot?.mode);
  $('#demo').textContent = `${source.sample} →`; $('#disconnect').textContent = source.leave; sampleCommand.textContent = source.sample;
  const mode = $('#mode'); mode.className = 'badge';
  if (!state.snapshot) { mode.textContent = state.busy ? 'CONNECTING' : 'NOT CONNECTED'; $('#message').textContent = state.busy ? 'Reading your live data…' : state.error || state.notice || 'No data loaded yet. Connect your live data, or try sample data first.'; }
  else if (state.snapshot.mode === 'demo') { mode.textContent = 'SYNTHETIC DEMO'; mode.classList.add('demo'); $('#message').textContent = `Sample data: ${SCENARIOS[state.scenario]}. Every number is invented, not from your sites.`; }
  else { mode.textContent = state.stale ? 'STALE SNAPSHOT' : 'CONNECTED'; mode.classList.add(state.stale ? 'stale' : 'live'); $('#message').textContent = state.stale ? 'The last refresh failed. You are seeing the previous reading; current status is unknown.' : `Live data · collection ${state.snapshot.collectionEnabled ? 'enabled' : 'disabled'} · ${document.hidden ? 'updates paused while this tab is hidden' : `updates every ${REFRESH_MS / 1000} s`}.`; }
  $('#stamp').textContent = state.snapshot ? `Read ${date(state.snapshot.generatedAt)} · ${state.snapshot.window.days}-day window` : 'No data loaded';
  $('#replay-label').textContent = ['Before', 'Incident', 'Recovery'][state.phase];
  const view = $('#view');
  if (state.view === 'connections') view.replaceChildren(...[guide('connections'), ...connections()].filter(Boolean));
  else if (!state.snapshot) view.replaceChildren(empty('See how your sites are doing.',
    'Pulseboard shows how your sites are used and whether they are healthy, without identifying anyone. Opening this page collects nothing.',
    e('div', { class: 'onramp' }, e('ol', { class: 'steps' },
      e('li', {}, e('strong', {}, 'Connect'), 'Paste your read token to load live numbers, or try sample data first.'),
      e('li', {}, e('strong', {}, 'Scan the overview'), 'See which sites are online, how busy they are, and which alerts are open.'),
      e('li', {}, e('strong', {}, 'Dig into a site'), 'Usage shows who visits and from where; Product shows what they do inside.')),
    e('div', { class: 'onramp-actions' }, button('Connect live data', () => showDialog('#connect-dialog'), 'primary'), button('Try sample data', () => enterSample())))));
  else {
    const content = state.view === 'overview' ? overview() : state.view === 'signals' ? inbox() : state.view === 'usage' ? usageView() : state.view === 'product' ? productView() : state.view === 'voices' ? voicesView() : versionsPanel();
    const list = Array.isArray(content) ? content : [content];
    // Usage and Product place their guide under the site picker, where the reading starts.
    view.replaceChildren(...(Object.hasOwn(siteReads, state.view) ? list : [guide(state.view), ...list]).filter(Boolean));
  }
  if (focusId && document.activeElement === document.body) document.getElementById(focusId)?.focus({ preventScroll: true });
}
function navigate(view) { if (!Object.hasOwn(views, view)) return; if (location.hash === '#' + view) { state.view = view; render(); } else location.hash = view; }
function cancelRead() { state.epoch++; clearTimeout(state.timer); state.controller?.abort(); state.controller = null; state.busy = false; }
function disconnect() { cancelRead(); state.token = ''; state.snapshot = null; state.stale = false; state.error = ''; state.imported = {}; state.pendingImport = null; state.export = null; state.publicSelection = []; state.github = {}; state.pin = null; state.activity = null; state.activityFor = 0; state.incidents = null; state.incidentsFor = null; state.usage = null; state.product = null; state.voices = null; state.errors = { incidents: '', activity: '', usage: '', product: '', voices: '' }; state.reads = { incidents: null, activity: null, usage: null, product: null, voices: null }; state.explorer = null; state.plugin = null; state.voiceKind = 'all'; state.content = null; state.drawerSnapshot = null; state.drawerStale = false; state.notice = ''; $('#suspected').value = ''; $('#alternative-check').value = ''; $('#notebook-summary').textContent = ''; $('#import-preview').textContent = ''; $('#export-confirm').checked = false; $('#token').value = ''; $('#export-preview').textContent = ''; $('#detail').replaceChildren(); for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close(); render(); }
function loadDemo() { state.snapshot = makeDemo(state.scenario, { days: state.days, phase: state.phase }); state.activity = makeActivityDemo(state.snapshot);
  state.incidents = makeIncidentsDemo(state.snapshot, state.scenario === 'release' && state.phase === 2); }
function beginDemo() { disconnect(); loadDemo(); resetSiteReads(); }
/** Entering on request lands on the source control: the empty state's button and the palette are gone by then. */
function enterSample() { beginDemo(); $('#demo').focus(); }
/** In a sample the same control hands over to the scenario picker, so nothing reloads until the person picks. */
function chooseSample() { if (state.snapshot?.mode === 'demo') $('#scenario').focus(); else enterSample(); }
/** Leaving a sample is not a disconnect: a remembered token was not in use, so it stays. */
function exitSample() {
  disconnect();
  state.notice = `Sample closed. No data is loaded. Connect your live data, or try sample data again.${rememberedToken() ? ' Your saved read token is still on this browser.' : ''}`;
  render(); $('#demo').focus();
}
async function refresh(event) {
  if (!state.token) { if (state.snapshot?.mode === 'demo') { loadDemo(); render(); } return; }
  if (state.busy || document.hidden) return;
  clearTimeout(state.timer);
  const epoch = state.epoch, controller = new AbortController(); state.controller = controller; state.busy = true; render();
  const timeout = setTimeout(() => controller.abort(), READ_TIMEOUT_MS);
  try {
    const response = await requestPortfolio(fetch, { token: state.token, days: state.days, signal: controller.signal });
    if (epoch !== state.epoch) return;
    if (response.status === 401) { forgetToken(state.token); disconnect(); notify('Read token rejected. Private data and the saved token were cleared.'); return; }
    if (!response.ok) throw new Error('Collector unavailable');
    const data = await readLimitedJson(response);
    if (epoch !== state.epoch) return;
    assertPortfolio(data);
    if (data.window.days !== state.days) throw new Error('Unexpected portfolio window');
    state.snapshot = data; state.stale = false; state.error = '';
    readSite(readFor(state.view), Boolean(event));
  } catch { if (epoch === state.epoch) { state.stale = true; state.error = 'Could not read the collector. No demo data was substituted.'; notify(state.error); } }
  finally {
    clearTimeout(timeout);
    if (epoch === state.epoch) { state.busy = false; state.controller = null; render(); if (state.token && !document.hidden) state.timer = setTimeout(refresh, REFRESH_MS); }
  }
}
function preview(text, name, type = 'text/markdown') { state.export = { text, name, type }; $('#export-confirm').checked = false; $('#download-export').disabled = true; $('#export-preview').textContent = text; $('#export-warning').textContent = `${demoPrefix() || 'PRIVATE AGGREGATE EXPORT. '}Review the complete file below. Nothing is uploaded; sharing it later is your decision.`; showDialog('#export-dialog'); }
function fieldNote() { if (state.snapshot) preview(makeBrief(state.snapshot, signalSet(), state.stale, activityNow(), countsFailed()), `pulseboard-${state.snapshot.mode}-field-note.md`); }
function toggleGuides() { state.guidesHidden = !state.guidesHidden; try { localStorage.setItem('pulseboard.desk.guides', state.guidesHidden ? 'hidden' : 'shown'); } catch { /* In-memory setting works. */ } render(); }
function density() { document.body.dataset.density = document.body.dataset.density === 'compact' ? 'comfortable' : 'compact'; try { localStorage.setItem('pulseboard.desk.density', document.body.dataset.density); } catch { /* In-memory setting works. */ } render(); }
readSettings();
for (const close of document.querySelectorAll('.close-dialog')) close.addEventListener('click', () => close.closest('dialog').close());
$('#open-connect').addEventListener('click', () => showDialog('#connect-dialog'));
$('#connect').addEventListener('submit', event => {
  event.preventDefault(); const token = $('#token').value.trim(), remember = $('#remember').checked; if (token.length < 32 || token.length > 256) return;
  if (remember) { try { localStorage.setItem(TOKEN_KEY, token); } catch { notify('This browser blocks storage, so the token is kept for this tab only.'); } } else forgetToken();
  connectWith(token);
});
$('#disconnect').addEventListener('click', () => { if (state.snapshot?.mode === 'demo') { exitSample(); return; } const saved = Boolean(rememberedToken()); forgetToken(); disconnect(); if (saved) notify('Disconnected. The saved token was removed from this browser.'); }); $('#demo').addEventListener('click', chooseSample); $('#refresh').addEventListener('click', refresh);
$('#brief').addEventListener('click', fieldNote); $('#density').addEventListener('click', density); $('#guides').addEventListener('click', toggleGuides);
$('#search').addEventListener('input', event => { state.query = event.target.value.toLowerCase().trim(); render(); });
$('#scenario').addEventListener('change', event => { state.scenario = event.target.value; beginDemo(); });
$('#replay').addEventListener('input', event => { state.phase = Number(event.target.value); if (state.snapshot?.mode === 'demo') { loadDemo(); render(); } });
$('#window').addEventListener('change', event => { state.days = Number(event.target.value); if (state.token) { cancelRead(); refresh(); } else if (state.snapshot?.mode === 'demo') beginDemo(); });
$('#export-confirm').addEventListener('change', () => { $('#download-export').disabled = !$('#export-confirm').checked; });
$('#accept-import').addEventListener('click', () => { if (!state.pendingImport) return; state.imported[state.pendingImport.kind] = state.pendingImport; state.pendingImport = null; $('#import-preview').textContent = ''; $('#import-dialog').close(); render(); notify('Reviewed context kept in this tab only.'); });
$('#import-dialog').addEventListener('close', () => { state.pendingImport = null; $('#import-preview').textContent = ''; });
$('#export-dialog').addEventListener('close', () => { state.export = null; $('#export-preview').textContent = ''; $('#export-confirm').checked = false; $('#download-export').disabled = true; });
$('#notebook').addEventListener('submit', event => {
  event.preventDefault();
  try {
    const note = makeReleaseNote(state.pin, { suspected: $('#suspected').value, alternativeCheck: $('#alternative-check').value }), markdown = event.submitter?.value === 'md';
    $('#notebook-dialog').close();
    preview(markdown ? releaseNoteMarkdown(note) : JSON.stringify(note, null, 2), `pulseboard-${note.mode}-release-note.${markdown ? 'md' : 'json'}`, markdown ? 'text/markdown' : 'application/json');
    $('#export-warning').textContent = `${note.mode === 'demo' ? 'SYNTHETIC DEMO. ' : 'PRIVATE RELEASE NOTE. '}A lead, not proof. Review the complete file below. Nothing is uploaded.`;
  } catch (error) { notify(error.message); }
});
$('#download-export').addEventListener('click', () => {
  if (!state.export || !$('#export-confirm').checked) return;
  const { text, name, type } = state.export, url = URL.createObjectURL(new Blob([text], { type }));
  const link = e('a', { href: url, download: name }); document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000); $('#export-dialog').close(); notify('Reviewed file downloaded. Nothing was uploaded.');
});
const sampleCommand = button('Try sample data', () => { $('#palette').close(); chooseSample(); });
$('#command-list').replaceChildren(...Object.entries(views).map(([view, [title]]) => button(title, () => { $('#palette').close(); navigate(view); })),
  sampleCommand, button('Export a summary', () => { $('#palette').close(); fieldNote(); }), button('Toggle density', () => { $('#palette').close(); density(); }), button('Show or hide page guides', () => { $('#palette').close(); toggleGuides(); }));
$('#commands').addEventListener('click', () => showDialog('#palette'));
window.addEventListener('hashchange', () => { state.view = Object.hasOwn(views, location.hash.slice(1)) ? location.hash.slice(1) : 'overview'; readSite(readFor(state.view)); render(); $('#page-title').focus({ preventScroll: true }); });
document.addEventListener('keydown', event => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); showDialog('#palette'); return; }
  if (document.querySelector('dialog[open]') || /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName)) return;
  if (event.key === '/') { event.preventDefault(); $('#search').focus(); }
  if (!event.ctrlKey && !event.altKey && !event.metaKey && /^[1-7]$/.test(event.key)) navigate(Object.keys(views)[Number(event.key) - 1]);
});
document.addEventListener('visibilitychange', () => { if (document.hidden) { cancelRead(); render(); } else if (state.token) refresh(); });
// Leaving the page clears tab memory; a remembered token reconnects when the page comes back from the back/forward cache.
window.addEventListener('pagehide', disconnect);
// A ?demo= page returns to its scenario, never to live data.
window.addEventListener('pageshow', event => {
  if (!event.persisted) return;
  const saved = rememberedToken();
  if (Object.hasOwn(SCENARIOS, requestedDemo)) beginDemo(); else if (!state.token && saved) connectWith(saved);
});
state.view = Object.hasOwn(views, location.hash.slice(1)) ? location.hash.slice(1) : 'overview';
const requestedDemo = new URLSearchParams(location.search).get('demo');
const savedToken = rememberedToken();
if (Object.hasOwn(SCENARIOS, requestedDemo)) { state.scenario = requestedDemo; $('#scenario').value = requestedDemo; beginDemo(); } else if (savedToken) connectWith(savedToken); else render();
