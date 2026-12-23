import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDatabase } from '../src/sqlite.mjs';
import { readActivity as readAny } from '../src/activity.mjs';
import { handle } from '../src/worker.mjs';
import { makeDemo } from '../public/desk-demo.mjs';
import { buildSignals, makeBrief } from '../public/desk-model.mjs';
import { requestActivity, assertActivity, activityReading, activityOutdated, makeActivityDemo, makeStatisticsDemo, usageReading } from '../public/desk-usage.mjs';

const now = Date.parse('2026-12-20T12:00:00Z'), TOKEN = 'r'.repeat(32);
const registry = { alibi: { origin: 'https://a.example' }, quiet: { origin: 'https://q.example' }, taskdeck: {} };
const readActivity = (db, options) => readAny(db, { versions: true, errorProjects: ['alibi'], ...options });
async function seeded(t, rows, errors = []) {
  const DB = openDatabase();
  DB.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  t.after(() => DB.close());
  for (const [project, day, event, route, release, n] of rows) await DB.prepare(`INSERT INTO statistics(project,day,event,route,release,n,received)
    VALUES (?,?,?,?,?,?,?)`).bind(project, day, event, route, release, n, now).run();
  for (const [project, day, release] of errors) await DB.prepare(`INSERT INTO product_events(project,received,day,session,seq,name,route,release,ms,props,redacted,country,region,browser,os,device)
    VALUES (?,?,?,NULL,0,'js.error','home',?,0,'{}',0,'unknown','unknown','unknown','unknown','unknown')`).bind(project, now, day, release).run();
  return DB;
}
const rows = [
  ['alibi', '2026-12-20', 'page.view', 'home', '0.12.0', 5], ['alibi', '2026-12-20', 'page.view', 'puzzle', '0.12.0', 7],
  ['alibi', '2026-12-18', 'page.view', 'home', '0.11.6', 3], ['alibi', '2026-12-18', 'puzzle.started', 'puzzle', '0.11.6', 2],
  ['alibi', '2026-12-18', 'app.ready', 'home', '0.11.6', 40], ['alibi', '2026-12-14', 'page.view', 'home', '0.11.6', 1],
  ['alibi', '2026-12-13', 'page.view', 'home', '0.11.6', 100], ['alibi', '2026-12-21', 'page.view', 'home', '0.12.0', 100],
  ['taskdeck', '2026-12-20', 'page.view', 'home', '1', 9],
];

test('one read sums every public site by day and event, inside the window only', async t => {
  const a = await readActivity(await seeded(t, rows), { days: 7, now, admittedProjects: ['alibi'], projects: registry });
  assert.equal(assertActivity(a, 7), a);
  assert.deepEqual(a.window, { startDay: '2026-12-14', endDay: '2026-12-20', days: 7, timezone: 'UTC', partialToday: true });
  assert.deepEqual(a.projects, [
    { id: 'alibi', admitted: true, events: [{ event: 'app.ready', n: 40 }, { event: 'page.view', n: 16 }, { event: 'puzzle.started', n: 2 }],
      daily: [{ day: '2026-12-14', n: 1, views: 1 }, { day: '2026-12-18', n: 45, views: 3 }, { day: '2026-12-20', n: 12, views: 12 }],
      versions: [{ release: '0.11.6', firstDay: '2026-12-14', lastDay: '2026-12-18', n: 46, views: 4, errors: 0 },
        { release: '0.12.0', firstDay: '2026-12-20', lastDay: '2026-12-20', n: 12, views: 12, errors: 0 }] },
    { id: 'quiet', admitted: false, events: [], daily: [], versions: [] }]);
  const r = activityReading(a, 'alibi');
  assert.deepEqual(r.views, [1, 0, 0, 0, 3, 0, 12]);
  assert.equal(r.pageViews, 16); assert.equal(r.lastDay, '2026-12-20');
  assert.deepEqual(r.action, { event: 'puzzle.started', n: 2 }, 'app.ready is not something a visitor did');
  assert.equal(activityReading(a, 'quiet'), null, 'a site the collector takes no counts from is unknown, not zero');
  assert.equal(activityReading({ ...a, projects: [{ id: 'quiet', admitted: true, events: [], daily: [], versions: [] }] }, 'quiet').pageViews, 0, 'measured, and nothing came');
  assert.equal(activityReading(a, 'taskdeck'), null, 'a site outside the read is unknown, not zero');
  await assert.rejects(readActivity(null, { days: 30, now }), RangeError);
});

test('the activity route needs the read token, a known window and a valid configuration', async t => {
  const DB = await seeded(t, []), env = { DB, COLLECT_ENABLED: 'true', COLLECT_PROJECTS: 'alibi', COLLECT_STAT_PROJECTS: 'alibi,mdviewer', READ_TOKEN: TOKEN };
  const get = (query, token = TOKEN, e = env) => handle(new Request(`https://desk.example/v1/activity${query}`, { headers: { authorization: `Bearer ${token}` } }), e);
  assert.equal((await get('?days=7', 'x'.repeat(32))).status, 401);
  assert.equal((await get('?days=30')).status, 400);
  assert.equal((await get('?days=7', TOKEN, { ...env, COLLECT_PROJECTS: 'nope' })).status, 503);
  const response = await get('?days=14'), body = await response.json();
  assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.ok(body.projects.every(p => !Object.hasOwn(p, 'versions')), 'a Desk tab opened before versions existed keeps its shape');
  assertActivity(await (await get('?days=14&versions=1')).json(), 14);
  assert.equal((await get('?days=14&versions=2')).status, 400);
  const today = new Date().toISOString().slice(0, 10);
  await DB.prepare("INSERT INTO statistics(project,day,event,route,release,n,received) VALUES ('alibi',?,'page.view','home','1.0.0',5,1),('mdviewer',?,'page.view','home','unattributed',5,1)").bind(today, today).run();
  const live = await (await get('?days=7&versions=1', TOKEN, { ...env, COLLECT_PRODUCT_PROJECTS: 'alibi' })).json();
  assert.deepEqual(['alibi', 'mdviewer'].map(id => live.projects.find(p => p.id === id).versions[0].errors), [0, null], 'zero only where the collector takes errors');
  assert.deepEqual(body.projects.filter(p => p.admitted).map(p => p.id).sort(), ['alibi', 'mdviewer']);
  assert.ok((await (await get('?days=14', TOKEN, { ...env, COLLECT_ENABLED: 'false' })).json()).projects.every(p => !p.admitted), 'collection off admits nobody');
});

test('versions past the row limit fold into one, and errors stay with their version', async t => {
  const many = Array.from({ length: 70 }, (_, i) => ['alibi', '2026-12-20', 'page.view', 'home', `1.0.${i}`, i + 1]);
  const a = await readActivity(await seeded(t, many, [...Array(4).fill(['alibi', '2026-12-19', '1.0.69']), ['alibi', '2026-12-20', '1.0.0'], ['alibi', '2026-12-13', '1.0.69']]), { days: 7, now, admittedProjects: ['alibi'], projects: registry });
  const { versions } = assertActivity(a, 7).projects[0], of = release => versions.find(v => v.release === release);
  assert.equal(versions.length, 64);
  assert.deepEqual(of('1.0.69'), { release: '1.0.69', firstDay: '2026-12-19', lastDay: '2026-12-20', n: 70, views: 70, errors: 4 });
  assert.deepEqual(of('other'), { release: 'other', firstDay: '2026-12-20', lastDay: '2026-12-20', n: 28, views: 28, errors: 1 });
});

test('browser errors are read from product events: a version without counts keeps its row, and unread is not zero', async t => {
  const DB = await seeded(t, [['alibi', '2026-12-20', 'page.view', 'home', '1.0.0', 30], ['quiet', '2026-12-20', 'page.view', 'home', '1', 2]], [['alibi', '2026-12-20', '1.0.1']]);
  const a = assertActivity(await readActivity(DB, { days: 7, now, admittedProjects: ['alibi', 'quiet'], projects: registry }), 7), of = id => a.projects.find(p => p.id === id).versions;
  assert.deepEqual(of('alibi').map(v => [v.release, v.views, v.errors]), [['1.0.0', 30, 0], ['1.0.1', 0, 1]]);
  assert.equal(of('quiet')[0].errors, null);
  const off = await readActivity(DB, { days: 7, now, errorProjects: [], projects: registry });
  assert.deepEqual(off.projects[0].versions.map(v => v.errors), [null, 1], 'one old error does not make the other versions measured');
});

test('the Desk refuses an activity read whose shape, window or totals are wrong', async t => {
  const good = await readActivity(await seeded(t, rows), { days: 7, now, admittedProjects: ['alibi'], projects: registry });
  const changes = [a => { a.schema = 'pulseboard.activity/2'; }, a => { a.extra = 1; }, a => { a.window.startDay = '2026-12-13'; },
    a => { a.projects[0].daily[0].n = 2; }, a => { a.projects[0].events[1].n = 15; a.projects[0].events[0].n = 41; }, a => { a.projects[0].daily[0].day = '2026-12-13'; },
    a => { a.projects[1].id = 'alibi'; }, a => { a.projects[0].daily[1].views = -1; }, a => { a.projects[0].events[0].event = '<b>'; }, a => { a.projects[0].admitted = 1; },
    a => { a.projects[0].versions.pop(); }, a => { a.projects[0].versions[0].errors = -1; }, a => { a.projects[0].versions[0].firstDay = '2026-12-19'; }, a => { a.projects[0].versions[0].release = '<b>'; }];
  changes.forEach((change, i) => { const copy = structuredClone(good); change(copy); assert.throws(() => assertActivity(copy, 7), TypeError, `change ${i}`); });
  assert.throws(() => assertActivity(good, 14), TypeError);
  let call; requestActivity((url, init) => { call = { url, init }; }, { token: TOKEN, days: 14, signal: null });
  assert.equal(call.url, '/v1/activity?days=14&versions=1');
  assert.deepEqual([call.init.headers.authorization, call.init.cache, call.init.credentials, call.init.redirect], [`Bearer ${TOKEN}`, 'no-store', 'omit', 'error']);
});

test('counts from before UTC midnight are never shown as today', async t => {
  const a = await readActivity(await seeded(t, rows), { days: 1, now: Date.parse('2026-12-20T23:59:00Z'), projects: registry });
  assert.equal(activityOutdated(a, { generatedAt: Date.parse('2026-12-20T23:59:59Z') }), false);
  assert.equal(activityOutdated(a, { generatedAt: Date.parse('2026-12-21T00:00:01Z') }), true);
  assert.equal(activityOutdated(a, { generatedAt: Date.parse('2026-12-19T23:59:59Z') }), false, 'counts read just after the snapshot are newer, not outdated');
  assert.equal(activityOutdated(null, null), false);
});

test('sample activity is valid and agrees with the sample Usage page', () => {
  for (const scenario of ['release', 'quiet', 'blind', 'pressure']) for (const days of [1, 7, 14]) assertActivity(makeActivityDemo(makeDemo(scenario, { now, days })), days);
  const s = makeDemo('release', { now }), a = makeActivityDemo(s);
  assert.equal(activityReading(a, 'alibi').pageViews, usageReading(makeStatisticsDemo(7, now, 'alibi')).views);
  assert.ok(makeActivityDemo(makeDemo('quiet', { now })).projects.every(p => p.daily.length === 0));
});

test('a site that sends only counts raises no session-event alert, and the export states its page views', () => {
  const s = makeDemo('quiet', { now }), rules = buildSignals(s, now).map(x => x.rule);
  assert.equal(rules.some(rule => rule.endsWith('.no_evidence') || rule === 'collection.not_admitted'), false, rules.join());
  const a = makeActivityDemo(makeDemo('release', { now })), views = a.projects.reduce((n, p) => n + activityReading(a, p.id).pageViews, 0);
  assert.match(makeBrief(s, [], false, a), new RegExp(`${views} page views counted, not verified people`));
  assert.match(makeBrief(s, []), /No page-view counts for this window/);
});

test('the summary carries the Desk\'s own alerts and page views, and null for a site that is not measured', async t => {
  const at = Date.now(), today = new Date(at).toISOString().slice(0, 10);
  const DB = await seeded(t, [['alibi', today, 'page.view', 'home', '1', 5], ['alibi', today, 'app.ready', 'home', '1', 9]]);
  const probe = (project, state, checked) => DB.prepare(`INSERT INTO probes(project,state,successes,failures,checked,status,duration)
    VALUES (?,?,0,3,?,200,9)`).bind(project, state, checked).run();
  await probe('alibi', 'down', at); await probe('mdviewer', 'up', at - 3 * 3600_000);
  const env = { DB, READ_TOKEN: TOKEN, COLLECT_ENABLED: 'true', COLLECT_STAT_PROJECTS: 'alibi,wealthlens' };
  const get = extra => handle(new Request('https://desk.test/v1/summary', { headers: { Authorization: `Bearer ${TOKEN}` } }), { ...env, ...extra });
  const body = await (await get()).json(), site = id => body.projects.find(p => p.id === id);
  assert.deepEqual([site('alibi').views, site('alibi').lastCounted], [5, today]);
  assert.deepEqual([site('wealthlens').views, site('wealthlens').lastCounted], [0, null], 'measured, and nothing came');
  assert.equal(site('mdviewer').views, null, 'not measured is not zero');
  assert.deepEqual(body.attention.map(a => [a.project, a.rule, a.severity]), [['alibi', 'monitor.down', 'critical'], ['mdviewer', 'monitor.stale', 'warning']]);
  assert.deepEqual(Object.keys(body.attention[0]), ['project', 'label', 'rule', 'severity', 'title', 'detail', 'next']);
  const off = await (await get({ COLLECT_ENABLED: 'false' })).json();
  assert.deepEqual(['alibi', 'wealthlens'].map(id => off.projects.find(p => p.id === id).views), [5, null], 'kept counts stay readable; none taken is unknown');
});
