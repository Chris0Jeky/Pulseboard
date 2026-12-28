/** Product view model: the pulseboard.product/1 summary, the raw-event explorer read and their closed contracts.
 *  Journeys and events are pseudonymous per-session records from opted-in browsers; the Desk renders them as text only.
 *
 *  ASSUMED SHAPES (USAGE_PLAN.md "Data model" 2 and 4; reconcile with src/ when the collector lands — every limit is a constant below):
 *
 *  GET /v1/product/<id>?days=1|7|14|30|90  →
 *  { schema: 'pulseboard.product/1', project, generatedAt: <ms>, mode?: 'demo',
 *    window: { startDay, endDay, days, timezone: 'UTC', partialToday: true },   // same window as pulseboard.statistics/4
 *    collectionAdmitted: <bool>, population: <text ≤120>, limitations: [<text ≤500>] ≤16,
 *    total: <int>,                                                           // events in the window
 *    totals: { names: [{ name, n }] ≤512, routes: [{ route, n }] ≤256, releases: [{ release, n }] ≤64, days: [{ day, n }],
 *              truncated: { names, routes, releases } },  // booleans; a list sums to total unless its flag is true (then ≤ total); days never truncate
 *    sessions: { n: <int>, medianEvents: <number|null>, medianDurationMs: <number|null> },  // null when n is 0
 *    journeys: [{ session: <uuid v4>, startedAt: <ms>, durationMs: <int>, steps: [name] 1..200, stepsTruncated: <bool> }] ≤100,  // newest first
 *    exits: [{ name, n }] ≤512, exitsTruncated: <bool>,                    // last step of each session; sums to sessions.n unless truncated (then ≤)
 *    vitals: [{ metric: LCP|INP|CLS|FCP|TTFB, route, p75: <number ≥0>, n: <int ≥1> }] ≤1280, vitalsTruncated: <bool>,  // p75 from raw values; CLS unitless, others ms
 *    errors: [{ kind: <text ≤64>, message: <text ≤160>, n: <int ≥1>, lastSeen: <ms> }] ≤100, errorsTruncated?: <bool> }  // lengths in JS string units
 *
 *  GET /v1/product/<id>/events?days=…&name=…&limit=1..5000  →
 *  { schema: 'pulseboard.product-events/1', project, generatedAt, mode?: 'demo', window: {…as above}, name, limit, truncated: <bool>,
 *    events: [{ received: <ms>, day, session: <uuid v4|null>, seq, name, route, release, ms, props: {…}, redacted: <int>,
 *               country, region, browser, os, device }] ≤limit, newest first, every name equal to the requested name }
 */
import { plain, requireValue, boundedString, list, exactKeys, unique } from './desk-bridge.mjs';
export const PRODUCT_SCHEMA = 'pulseboard.product/1';
export const PRODUCT_EVENTS_SCHEMA = 'pulseboard.product-events/1';
export const PRODUCT_MAX_BYTES = 4 * 1048576;
/** 5,000 events at up to 2 KiB of props each, plus their envelope. */
export const PRODUCT_EVENTS_MAX_BYTES = 12 * 1048576;
export const PRODUCT_EVENTS_LIMIT = 5000;
export const PRODUCT_WINDOWS = Object.freeze([1, 7, 14, 30, 90]);
/** Generation timestamps are nonnegative integer milliseconds whose UTC dates have four year digits. */
export const PRODUCT_MAX_TIMESTAMP = Date.parse('9999-12-31T23:59:59.999Z');
export const VITAL_METRICS = Object.freeze(['LCP', 'INP', 'CLS', 'FCP', 'TTFB']);
/** web.dev "good" and "poor" boundaries for the 75th percentile. INP from the SDK is an approximation. */
export const VITAL_THRESHOLDS = Object.freeze({ LCP: [2500, 4000], INP: [200, 500], CLS: [0.1, 0.25], FCP: [1800, 3000], TTFB: [800, 1800] });
export const EVENT_NAME = /^[a-z][a-z0-9_.:-]{0,63}$/;
const ROUTE = /^[a-z0-9._-]{1,48}$/, RELEASE = /^[0-9A-Za-z.+-]{1,32}$/, PROJECT_ID = /^[a-z0-9-]{1,64}$/;
const SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const PROP_KEY = /^[A-Za-z0-9_.-]{1,48}$/, UTC_DAY = /^\d{4}-\d\d-\d\d$/;
const LIMITS = { names: 512, routes: 256, releases: 64, journeys: 100, steps: 200, exits: 512, vitals: 5 * 256, errors: 100 };
const DEVICES = ['mobile', 'tablet', 'desktop', 'unknown'];
const whole = (value, min = 0, max = Number.MAX_SAFE_INTEGER) => { requireValue(Number.isSafeInteger(value) && value >= min && value <= max, 'Invalid product integer'); return value; };
const matching = (value, pattern) => { requireValue(typeof value === 'string' && pattern.test(value), 'Invalid product value'); return value; };
const utcDay = value => { requireValue(typeof value === 'string' && UTC_DAY.test(value) && new Date(value + 'T00:00:00Z').toISOString().startsWith(value), 'Invalid UTC day'); return value; };
const medianOrNull = value => requireValue(value === null || (Number.isFinite(value) && value >= 0), 'Invalid median');
const tally = rows => rows.reduce((s, r) => s + r.n, 0);

function productRequest(fetcher, path, token, signal) {
  if (typeof fetcher !== 'function') throw new TypeError('fetcher');
  return fetcher(path, { headers: { authorization: `Bearer ${token}` }, cache: 'no-store', credentials: 'omit', redirect: 'error', signal });
}
export function requestProduct(fetcher, { project, token, days, signal }) {
  requireValue(typeof project === 'string' && PROJECT_ID.test(project) && PRODUCT_WINDOWS.includes(days), 'Invalid product request');
  return productRequest(fetcher, `/v1/product/${project}?days=${days}`, token, signal);
}
export function requestProductEvents(fetcher, { project, token, days, name, limit = 1000, signal }) {
  requireValue(typeof project === 'string' && PROJECT_ID.test(project) && PRODUCT_WINDOWS.includes(days) && typeof name === 'string' && EVENT_NAME.test(name)
    && Number.isSafeInteger(limit) && limit >= 1 && limit <= PRODUCT_EVENTS_LIMIT, 'Invalid product events request');
  return productRequest(fetcher, `/v1/product/${project}/events?days=${days}&name=${encodeURIComponent(name)}&limit=${limit}`, token, signal);
}

function productWindow(w, days, generatedDay) {
  exactKeys(w, ['startDay', 'endDay', 'days', 'timezone', 'partialToday']);
  requireValue(PRODUCT_WINDOWS.includes(days) && w.days === days && w.timezone === 'UTC' && w.partialToday === true, 'Invalid product window');
  utcDay(w.startDay); utcDay(w.endDay);
  requireValue(w.endDay === generatedDay && Date.parse(w.endDay) - Date.parse(w.startDay) === (days - 1) * 86400000, 'Invalid product window');
}
function productHeader(input, schema, days, project, keys) {
  requireValue(plain(input) && input.schema === schema && input.project === project, 'Unexpected product contract');
  // Closed: an unexpected field (a people-shaped one included) is refused, not ignored. Only the sandbox adds mode.
  exactKeys(input, [...keys, ...(input.mode === 'demo' ? ['mode'] : [])]);
  const generatedDay = new Date(whole(input.generatedAt, 0, PRODUCT_MAX_TIMESTAMP)).toISOString().slice(0, 10);
  productWindow(input.window, days, generatedDay);
}

export function assertProduct(input, days, project) {
  productHeader(input, PRODUCT_SCHEMA, days, project, ['schema', 'project', 'generatedAt', 'window', 'collectionAdmitted', 'population', 'limitations',
    'total', 'totals', 'sessions', 'journeys', 'exits', 'exitsTruncated', 'vitals', 'vitalsTruncated', 'errors', ...(Object.hasOwn(input, 'errorsTruncated') ? ['errorsTruncated'] : [])]);
  requireValue(!Object.hasOwn(input, 'errorsTruncated') || typeof input.errorsTruncated === 'boolean', 'Invalid error truncation flag');
  requireValue(typeof input.exitsTruncated === 'boolean' && typeof input.vitalsTruncated === 'boolean', 'Invalid truncation flag');
  requireValue(typeof input.collectionAdmitted === 'boolean', 'Invalid admission flag');
  boundedString(input.population, 120);
  list(input.limitations, 16).forEach(text => boundedString(text, 500));
  whole(input.total);
  const { window: w, totals: t } = input;
  exactKeys(t, ['names', 'routes', 'releases', 'days', 'truncated']);
  exactKeys(t.truncated, ['names', 'routes', 'releases']);
  requireValue(Object.values(t.truncated).every(flag => typeof flag === 'boolean'), 'Invalid truncation flag');
  const rows = (value, max, key, check) => { list(value, max).forEach(r => { exactKeys(r, [key, 'n']); check(r[key]); whole(r.n, 1); }); unique(value.map(r => r[key])); };
  rows(t.names, LIMITS.names, 'name', v => matching(v, EVENT_NAME));
  rows(t.routes, LIMITS.routes, 'route', v => matching(v, ROUTE));
  rows(t.releases, LIMITS.releases, 'release', v => matching(v, RELEASE));
  rows(t.days, days, 'day', v => requireValue(utcDay(v) >= w.startDay && v <= w.endDay, 'Day outside window'));
  // A capped list may fall short of the total, never exceed it; days are never capped.
  requireValue(['names', 'routes', 'releases'].every(k => t.truncated[k] ? tally(t[k]) <= input.total : tally(t[k]) === input.total)
    && tally(t.days) === input.total, 'Product totals disagree');
  const s = input.sessions;
  exactKeys(s, ['n', 'medianEvents', 'medianDurationMs']);
  whole(s.n); medianOrNull(s.medianEvents); medianOrNull(s.medianDurationMs);
  requireValue(s.n > 0 || (s.medianEvents === null && s.medianDurationMs === null), 'Median without sessions');
  list(input.journeys, LIMITS.journeys).forEach(j => {
    exactKeys(j, ['session', 'startedAt', 'durationMs', 'steps', 'stepsTruncated']);
    requireValue(typeof j.stepsTruncated === 'boolean', 'Invalid step truncation flag');
    matching(j.session, SESSION); whole(j.startedAt); whole(j.durationMs);
    requireValue(list(j.steps, LIMITS.steps).length > 0, 'Empty journey'); j.steps.forEach(step => matching(step, EVENT_NAME));
  });
  unique(input.journeys.map(j => j.session));
  requireValue(input.journeys.length <= s.n, 'More journeys than sessions');
  rows(input.exits, LIMITS.exits, 'name', v => matching(v, EVENT_NAME));
  // Capped exits may fall short of the session count, never exceed it.
  requireValue(input.exitsTruncated ? tally(input.exits) <= s.n : tally(input.exits) === s.n, 'Exits disagree with sessions');
  list(input.vitals, LIMITS.vitals).forEach(v => {
    exactKeys(v, ['metric', 'route', 'p75', 'n']);
    requireValue(VITAL_METRICS.includes(v.metric) && Number.isFinite(v.p75) && v.p75 >= 0, 'Invalid vital'); matching(v.route, ROUTE); whole(v.n, 1);
  });
  unique(input.vitals.map(v => `${v.metric}|${v.route}`));
  list(input.errors, LIMITS.errors).forEach(x => {
    exactKeys(x, ['kind', 'message', 'n', 'lastSeen']);
    boundedString(x.kind, 64); boundedString(x.message, 160); whole(x.n, 1); whole(x.lastSeen);
  });
  // NUL cannot appear in either field (boundedString refuses control characters), so kinds and messages holding '|' cannot collide.
  unique(input.errors.map(x => `${x.kind}\u0000${x.message}`));
  return input;
}

/** Bounded props as the collector stores them: depth 4, 32 keys per object, 256-character strings (300 tolerated: redaction can
 *  lengthen a string before the collector's cut), 32-item arrays, finite numbers. */
export function assertProps(value, depth = 0) {
  if (value === null || typeof value === 'boolean') return;
  if (typeof value === 'number') return requireValue(Number.isFinite(value), 'Invalid prop number');
  if (typeof value === 'string') return requireValue(value.length <= 300, 'Prop string too long');
  requireValue(depth < 4, 'Props nested too deeply');
  if (Array.isArray(value)) { list(value, 32).forEach(item => assertProps(item, depth + 1)); return; }
  requireValue(plain(value) && Object.keys(value).length <= 32, 'Invalid props object');
  for (const [key, item] of Object.entries(value)) { matching(key, PROP_KEY); assertProps(item, depth + 1); }
}

export function assertProductEvents(input, days, project, name) {
  productHeader(input, PRODUCT_EVENTS_SCHEMA, days, project, ['schema', 'project', 'generatedAt', 'window', 'name', 'limit', 'truncated', 'events']);
  requireValue(input.name === name && typeof input.truncated === 'boolean', 'Unexpected events read');
  whole(input.limit, 1, PRODUCT_EVENTS_LIMIT);
  const w = input.window;
  let previous = Infinity;
  list(input.events, input.limit).forEach(x => {
    exactKeys(x, ['received', 'day', 'session', 'seq', 'name', 'route', 'release', 'ms', 'props', 'redacted', 'country', 'region', 'browser', 'os', 'device']);
    requireValue(x.name === name && whole(x.received) <= previous, 'Events out of order or name');
    previous = x.received;
    requireValue(utcDay(x.day) >= w.startDay && x.day <= w.endDay && new Date(x.received).toISOString().startsWith(x.day), 'Event outside window');
    requireValue(x.session === null || SESSION.test(x.session), 'Invalid session');
    whole(x.seq, 1, 1_000_000); whole(x.ms, 0, 86_400_000); whole(x.redacted);
    matching(x.route, ROUTE); matching(x.release, RELEASE);
    requireValue(plain(x.props), 'Props must be an object'); assertProps(x.props);
    for (const key of ['country', 'region', 'browser', 'os']) boundedString(x[key], 16);
    requireValue(DEVICES.includes(x.device), 'Invalid device');
  });
  return input;
}

/** good / needs-improvement / poor at the web.dev boundaries; a value on the "good" boundary is good. */
export function vitalRating(metric, p75) {
  const [good, poor] = VITAL_THRESHOLDS[metric] ?? [];
  if (good === undefined || !Number.isFinite(p75)) return 'unknown';
  return p75 <= good ? 'good' : p75 <= poor ? 'needs-improvement' : 'poor';
}

/** Nearest-rank quantile over raw values; never a mean of quantiles. */
export function rankQuantile(sorted, q) { return sorted.length ? sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)] : null; }

function visitProps(value, prefix, leaf) {
  if (Array.isArray(value)) { for (const item of value) visitProps(item, `${prefix}[]`, leaf); return; }
  if (plain(value)) { for (const [key, item] of Object.entries(value)) visitProps(item, prefix ? `${prefix}.${key}` : key, leaf); return; }
  leaf(prefix, value);
}
/** The top n rows by count, value as tie-break: a linear pass keeps only candidates, then only those are sorted. */
function topValues(counts, n) {
  const byCount = (a, b) => b.n - a.n || (a.value < b.value ? -1 : a.value > b.value ? 1 : 0);
  if (counts.size <= n) return [...counts].map(([value, c]) => ({ value, n: c })).sort(byCount);
  const floor = [...counts.values()].sort((a, b) => b - a)[n - 1];
  return [...counts].filter(([, c]) => c >= floor).map(([value, c]) => ({ value, n: c })).sort(byCount).slice(0, n);
}
/** Per dotted key: how many events carry it; strings, booleans and nulls as top values; numbers as min / median / p90 / max and a histogram.
 *  Computed in the browser from the rows already read; nothing leaves the tab. */
export function propertyBreakdown(events, { top = 10, bins = 10 } = {}) {
  const keys = new Map();
  let eventIndex = 0;
  const record = (key, value) => {
    let entry = keys.get(key);
    if (!entry) { entry = { key, present: 0, lastEvent: -1, numbers: [], others: new Map() }; keys.set(key, entry); }
    // One presence per input row, even when arrays contribute several leaves at this path.
    if (entry.lastEvent !== eventIndex) { entry.present++; entry.lastEvent = eventIndex; }
    if (typeof value === 'number') entry.numbers.push(value);
    else { const label = String(value); entry.others.set(label, (entry.others.get(label) ?? 0) + 1); }
  };
  for (const event of events) { visitProps(event.props ?? {}, '', record); eventIndex++; }
  return [...keys.values()].sort((a, b) => b.present - a.present || a.key.localeCompare(b.key)).map(({ key, present, numbers, others }) => {
    const kind = numbers.length && others.size ? 'mixed' : numbers.length ? 'number' : [...others.keys()].every(v => v === 'true' || v === 'false') ? 'boolean' : 'string';
    const result = { key, kind, present, values: topValues(others, top), otherValues: Math.max(0, others.size - top), numeric: null };
    if (numbers.length) {
      const sorted = numbers.sort((a, b) => a - b), min = sorted[0], max = sorted.at(-1), count = Math.min(bins, new Set(sorted).size);
      // max - min overflows to Infinity for extreme spans (-1e308 and 1e308): everything then goes in one bin.
      const span = max - min, bucketCount = Number.isFinite(span) ? count : 1, width = Number.isFinite(span) ? span / Math.max(1, count) : 0, histogram = Array.from({ length: bucketCount }, (_, i) => ({ lo: min + i * width, hi: i === bucketCount - 1 ? max : min + (i + 1) * width, n: 0 }));
      for (const v of sorted) histogram[width ? Math.min(bucketCount - 1, Math.floor((v - min) / width)) : 0].n++;
      result.numeric = { n: sorted.length, min, median: rankQuantile(sorted, 0.5), p90: rankQuantile(sorted, 0.9), max, histogram };
    }
    return result;
  });
}

/** Missing metadata from an older collector is unknown, never proof that the raw error rollup was complete. */
export function errorCoverage(input) {
  const state = input.errorsTruncated === false ? 'complete' : input.errorsTruncated === true ? 'partial' : 'unknown';
  return { state, countHeading: state === 'complete' ? 'Count' : 'Count (at least)',
    tag: state === 'complete' ? 'GROUPED BY KIND AND MESSAGE' : state === 'partial' ? 'PARTIAL ERROR ROLLUP' : 'ERROR COVERAGE UNKNOWN',
    notice: state === 'complete' ? null : state === 'partial'
      ? 'Error rollup is incomplete: counts and last-seen timestamps are lower bounds; groups may be missing and ranking is incomplete.'
      : 'Error coverage was not reported by this collector. Counts and last-seen timestamps may be lower bounds; groups and ranking may be incomplete.' };
}
