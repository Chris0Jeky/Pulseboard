import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDatabase } from '../src/sqlite.mjs';
import { projects } from '../src/projects.mjs';
import { validateEvent, validateBatch, readBounded, interval, monitorTransition, monitorState, STALE_AFTER } from '../src/contracts.mjs';
import worker, { handle, summary, maintain, probeAll } from '../src/worker.mjs';
const event = (extra = {}) => ({ v: 1, id: crypto.randomUUID(), session: crypto.randomUUID(), seq: 1,
  event: 'page.view', route: 'home', release: 'unattributed', ...extra });
function db() { const value = openDatabase(); value.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8')); return value; }
const request = (events, extra = {}) => new Request('https://collector.example/v1/collect/mdviewer', { method: 'POST', headers: { Origin: projects.mdviewer.origin, 'Content-Type': 'application/json', ...extra }, body: JSON.stringify({ events }) });
const env = DB => ({ DB, COLLECT_ENABLED: 'true', COLLECT_PROJECTS: 'mdviewer', READ_TOKEN: 'a'.repeat(64) });
const probeEnv = (DB, fetch) => ({ ...env(DB), ...Object.fromEntries(Object.values(projects)
  .filter(p => p.probe?.binding).map(p => [p.probe.binding, { fetch }])) });
const withDB = fn => async () => { const database = db(); try { await fn(database); } finally { database.close(); } };
test('closed contract accepts only the documented envelope', () => { assert.equal(validateEvent(event(), projects.mdviewer), true); });
test('Alibi 0.11.6 is admitted from the shared registry, an unregistered well-formed release too (q-28), and malformed releases still fail closed', () => {
  assert.equal(validateEvent(event({ release: '0.11.6' }), projects.alibi), true);
  assert.equal(validateEvent(event({ release: '0.11.7' }), projects.alibi), true);
  assert.equal(validateEvent(event({ release: 'v0.11.7' }), projects.alibi), false);
  assert.equal(validateEvent(event({ release: '0.11.7' }), projects.mdviewer), false);
});
for (const [name, extra] of Object.entries({ 'free text': { message: 'PRIVATE' }, url: { url: 'https://private.test/?token=SECRET' }, identity: { user: 'alice' }, route: { route: '/private/123' }, release: { release: 'email@example.com' }, event: { event: 'arbitrary.secret' }, version: { v: 2 }, uuid: { id: 'not-a-uuid' }, sequence: { seq: 0 }, value: { value: 1 }, infinity: { event: 'duration.ms', value: Infinity }, negative: { event: 'duration.ms', value: -1 } })) {
  test('rejects ' + name, () => assert.equal(validateEvent(event(extra), projects.mdviewer), false));
}
test('timing is bounded and explicitly named', () => { assert.equal(validateEvent(event({ event: 'duration.ms', value: 34.2 }), projects.mdviewer), true); });
test('batches are bounded and reject extra top-level fields', () => {
  assert.equal(validateBatch({ events: [] }, projects.mdviewer), false);
  assert.equal(validateBatch({ events: Array.from({ length: 21 }, () => event()) }, projects.mdviewer), false);
  assert.equal(validateBatch({ events: [event()], token: 'secret' }, projects.mdviewer), false);
});
test('bounded body reader also rejects chunked oversized bodies', async () => {
  const stream = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(17000)); c.close(); } });
  await assert.rejects(readBounded(new Request('https://x.test', { method: 'POST', body: stream, duplex: 'half' })));
});
test('reader rejects false content lengths and malformed JSON', async () => {
  await assert.rejects(readBounded(new Request('https://x.test', { method: 'POST', headers: { 'Content-Length': '90000' }, body: '{}' })));
  await assert.rejects(readBounded(new Request('https://x.test', { method: 'POST', body: '{broken' })));
});
test('empty instance is unknown rather than healthy', withDB(async DB => {
  const d = await summary(DB); assert.ok(d.projects.every(p => p.sessions === 0 && p.monitor.state === 'unknown'));
}));
test('collector disabled by default', withDB(async DB => { assert.equal((await handle(request([event()]), { DB })).status, 503); }));
test('the global switch alone admits nothing: a project must also be listed in COLLECT_PROJECTS', withDB(async DB => {
  for (const list of [undefined, '', 'alibi', ' alibi , commitatlas ']) {
    const r = await handle(request([event()]), { DB, COLLECT_ENABLED: 'true', COLLECT_PROJECTS: list });
    assert.equal(r.status, 503); assert.equal(r.headers.get('Access-Control-Allow-Origin'), projects.mdviewer.origin);
  }
  assert.equal((await handle(request([event()]), { DB, COLLECT_ENABLED: 'true', COLLECT_PROJECTS: 'alibi, mdviewer' })).status, 202);
  assert.equal((await DB.prepare('SELECT COUNT(*) n FROM events').first()).n, 1);
}));
test('valid batches persist and retries deduplicate IDs', withDB(async DB => {
  const e = event(); assert.equal((await handle(request([e]), env(DB))).status, 202);
  assert.equal((await handle(request([e]), env(DB))).status, 202);
  assert.equal((await DB.prepare('SELECT COUNT(*) n FROM events').first()).n, 1);
  assert.equal((await DB.prepare('SELECT used FROM budget').first()).used, 2);
}));
test('invalid event poisons the whole batch, with no persistence', withDB(async DB => {
  assert.equal((await handle(request([event(), event({ email: 'x@y.z' })]), env(DB))).status, 400);
  assert.equal((await DB.prepare('SELECT COUNT(*) n FROM events').first()).n, 0);
}));
test('origin, media type and method checks', withDB(async DB => {
  assert.equal((await handle(request([event()], { Origin: 'https://other.test' }), env(DB))).status, 403);
  assert.equal((await handle(request([event()], { 'Content-Type': 'text/plain' }), env(DB))).status, 415);
  assert.equal((await handle(new Request('https://x.test/v1/collect/mdviewer', { headers: { Origin: projects.mdviewer.origin } }), env(DB))).status, 405);
}));
test('preflight has exact origin and never grants credentials', withDB(async DB => {
  const r = await handle(new Request('https://x.test/v1/collect/mdviewer', { method: 'OPTIONS', headers: { Origin: projects.mdviewer.origin } }), env(DB));
  assert.equal(r.status, 204); assert.equal(r.headers.get('Access-Control-Allow-Origin'), projects.mdviewer.origin); assert.equal(r.headers.get('Access-Control-Allow-Credentials'), null);
}));
test('local-first Taskdeck collection is rejected even with a spoofed origin', withDB(async DB => {
  const r = new Request('https://x.test/v1/collect/taskdeck', { method: 'POST', headers: { Origin: 'https://taskdeck.example' } });
  assert.equal((await handle(r, env(DB))).status, 403);
}));
test('daily reservation and event insertion are atomic at the boundary', withDB(async DB => {
  await DB.prepare('INSERT INTO budget VALUES(?,?,?,?)').bind('mdviewer', new Date().toISOString().slice(0, 10), 999, 'old').run();
  assert.equal((await handle(request([event(), event()]), env(DB))).status, 429);
  assert.equal((await DB.prepare('SELECT COUNT(*) n FROM events').first()).n, 0);
  assert.equal((await DB.prepare('SELECT used FROM budget').first()).used, 999);
  assert.equal((await handle(request([event()]), env(DB))).status, 202);
  assert.equal((await handle(request([event()]), env(DB))).status, 429);
}));
// The first batch of a UTC day takes the INSERT branch, which had no limit guard at all.
test('the first batch of a day is refused when it alone exceeds the daily limit', withDB(async DB => {
  const original = projects.mdviewer.dailyLimit; projects.mdviewer.dailyLimit = 1;
  try {
    const refused = await handle(request([event(), event()]), env(DB));
    assert.equal(refused.status, 429); assert.equal(refused.headers.get('Retry-After'), '3600');
    assert.equal((await DB.prepare('SELECT COUNT(*) n FROM events').first()).n, 0);
    assert.equal((await DB.prepare('SELECT COUNT(*) n FROM budget').first()).n, 0);
    assert.equal((await handle(request([event()]), env(DB))).status, 202);
    assert.equal((await handle(request([event()]), env(DB))).status, 429);
    assert.equal((await DB.prepare('SELECT used FROM budget').first()).used, 1);
  } finally { projects.mdviewer.dailyLimit = original; }
}));
test('SQL batch rolls back partial work on failure', withDB(async DB => {
  await assert.rejects(DB.batch([DB.prepare('INSERT INTO budget VALUES(?,?,?,?)').bind('x', 'today', 1, 'y'), DB.prepare('SELECT * FROM nonexistent')]));
  assert.equal((await DB.prepare('SELECT COUNT(*) n FROM budget').first()).n, 0);
}));
test('summary requires a sufficiently long bearer secret', withDB(async DB => {
  const req = token => new Request('https://x.test/v1/summary', { headers: { Authorization: 'Bearer ' + token } });
  assert.equal((await handle(req('a'.repeat(64)), env(DB))).status, 200);
  assert.equal((await handle(req('wrong'), env(DB))).status, 401);
  assert.equal((await handle(req('tiny'), { DB, READ_TOKEN: 'tiny' })).status, 401);
}));
for (const name of ['SUMMARY_READ_TOKEN', 'SUMMARY_READ_TOKEN_DESKTOP']) test(name + ' opens the summary and no other read', withDB(async DB => {
  const narrow = 's'.repeat(40), both = { ...env(DB), [name]: narrow };
  const read = (path, token, e = both) => handle(new Request('https://x.test' + path, { headers: { Authorization: 'Bearer ' + token } }), e);
  assert.equal((await read('/v1/summary', narrow)).status, 200);
  assert.equal((await read('/v1/summary', both.READ_TOKEN)).status, 200);
  for (const path of ['/v1/portfolio', '/v1/statistics/alibi', '/v1/product/alibi', '/v1/product/alibi/events', '/v1/voices/alibi', '/v1/github-evidence?project=alibi', '/v1/watch/snapshot'])
    assert.notEqual((await read(path, narrow)).status, 200, path);
  assert.equal((await read('/v1/portfolio', narrow)).status, 401);
  assert.equal((await read('/v1/summary', narrow, env(DB))).status, 401);
  assert.equal((await read('/v1/summary', 'tiny', { ...env(DB), [name]: 'tiny' })).status, 401);
}));
test('each summary key is replaced without touching the other', withDB(async DB => {
  const laptop = 'l'.repeat(40), desktop = 'd'.repeat(40);
  const read = (token, keys) => handle(new Request('https://x.test/v1/summary', { headers: { Authorization: 'Bearer ' + token } }), { ...env(DB), ...keys });
  const status = async keys => [(await read(laptop, keys)).status, (await read(desktop, keys)).status];
  assert.deepEqual(await status({ SUMMARY_READ_TOKEN: laptop, SUMMARY_READ_TOKEN_DESKTOP: desktop }), [200, 200]);
  assert.deepEqual(await status({ SUMMARY_READ_TOKEN: laptop, SUMMARY_READ_TOKEN_DESKTOP: 'x'.repeat(40) }), [200, 401]);
  assert.deepEqual(await status({ SUMMARY_READ_TOKEN: 'x'.repeat(40), SUMMARY_READ_TOKEN_DESKTOP: desktop }), [401, 200]);
}));
test('the summary key workflow writes each computer to its own secret and has no default', () => {
  const text = readFileSync(new URL('../../.github/workflows/set-summary-key.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.deepEqual([...text.matchAll(/^ +(\w+)\) name=(\w+) ;;$/gm)].map(m => [m[1], m[2]]),
    [['laptop', 'SUMMARY_READ_TOKEN'], ['desktop', 'SUMMARY_READ_TOKEN_DESKTOP']]);
  assert.match(text, /secret put "\$name" --env=""/);
  assert.match(text, /options: \[laptop, desktop\]\n +required: true\n/);
  assert.doesNotMatch(text, /^ +default:/m);
});
test('funnel counts ordered sessions, not ratios of independent event totals', withDB(async DB => {
  const session = crypto.randomUUID();
  await handle(request([event({ session, seq: 1, event: 'action.completed' }), event({ session, seq: 2, event: 'action.requested' })]), env(DB));
  let s = (await summary(DB)).projects.find(p => p.id === 'mdviewer'); assert.equal(s.funnel.started, 1); assert.equal(s.funnel.completed, 0);
  await handle(request([event({ session, seq: 3, event: 'action.completed' })]), env(DB));
  s = (await summary(DB)).projects.find(p => p.id === 'mdviewer'); assert.equal(s.funnel.completed, 1); assert.equal(s.sessions, 1);
}));
test('retention removes old rows and keeps current records', withDB(async DB => {
  await handle(request([event()]), env(DB)); const now = Date.now();
  await DB.prepare('UPDATE events SET received=?').bind(now - 15 * 86400000).run();
  await handle(request([event()]), env(DB)); await maintain(env(DB), now);
  assert.equal((await DB.prepare('SELECT COUNT(*) n FROM events').first()).n, 1);
}));
test('retention also expires budget days and probe history, not just events', withDB(async DB => {
  const now = Date.now(), day = ms => new Date(ms).toISOString().slice(0, 10);
  const budget = (d, used) => DB.prepare('INSERT INTO budget VALUES(?,?,?,?)').bind('mdviewer', d, used, 'r' + used).run();
  const history = (checked) => DB.prepare('INSERT INTO probe_history VALUES(?,?,?,?)').bind('mdviewer', checked, 1, 5).run();
  await budget(day(now - 15 * 86400000), 1); await budget(day(now - 13 * 86400000), 2); await budget(day(now), 3);
  await history(now - 31 * 86400000); await history(now - 29 * 86400000); await history(now);
  await maintain(env(DB), now);
  assert.deepEqual((await DB.prepare('SELECT used FROM budget ORDER BY used').all()).results.map(r => r.used), [2, 3]);
  assert.equal((await DB.prepare('SELECT COUNT(*) n FROM probe_history').first()).n, 2);
}));
test('the scheduled handler probes with the injected transport and then runs maintenance', withDB(async DB => {
  const now = Date.now(), seen = [];
  const transport = async url => { seen.push(url); return new Response(Object.values(projects).find(p => p.probe?.url === url).probe.marker); };
  await DB.prepare('INSERT INTO probe_history VALUES(?,?,?,?)').bind('mdviewer', now - 31 * 86400000, 1, 5).run();
  await worker.scheduled(null, probeEnv(DB, transport), null, transport);
  assert.equal(seen.length, Object.values(projects).filter(p => p.probe).length);
  assert.equal((await DB.prepare('SELECT COUNT(*) n FROM probes').first()).n, seen.length);
  // maintain() ran after probeAll: the old history row is gone, the row this run wrote is not.
  const rows = (await DB.prepare('SELECT checked FROM probe_history').all()).results;
  assert.equal(rows.length, seen.length); assert.ok(rows.every(r => r.checked > now - 30 * 86400000));
}));
test('refusals a browser must be able to read carry CORS and a retry hint', withDB(async DB => {
  const disabled = await handle(request([event()]), { DB, COLLECT_ENABLED: 'false' });
  assert.equal(disabled.status, 503); assert.equal(disabled.headers.get('Access-Control-Allow-Origin'), projects.mdviewer.origin);
  assert.equal(disabled.headers.get('Vary'), 'Origin');
  await DB.prepare('INSERT INTO budget VALUES(?,?,?,?)').bind('mdviewer', new Date().toISOString().slice(0, 10), projects.mdviewer.dailyLimit, 'full').run();
  const overBudget = await handle(request([event()]), env(DB));
  assert.equal(overBudget.status, 429); assert.equal(overBudget.headers.get('Retry-After'), '3600');
  assert.equal(overBudget.headers.get('Access-Control-Allow-Origin'), projects.mdviewer.origin);
  // An unexpected server fault after the origin matched is readable too, instead of failing opaquely in the page.
  const broken = await handle(request([event()]), { DB: { prepare() { throw new Error('database'); } }, COLLECT_ENABLED: 'true', COLLECT_PROJECTS: 'mdviewer' });
  assert.equal(broken.status, 503); assert.equal(broken.headers.get('Access-Control-Allow-Origin'), projects.mdviewer.origin);
}));
test('liveness and readiness answer only GET and HEAD', withDB(async DB => {
  for (const path of ['/healthz', '/readyz']) {
    assert.equal((await handle(new Request('https://x.test' + path), env(DB))).status, 200);
    assert.equal((await handle(new Request('https://x.test' + path, { method: 'HEAD' }), env(DB))).status, 200);
    const refused = await handle(new Request('https://x.test' + path, { method: 'POST' }), env(DB));
    assert.equal(refused.status, 405); assert.equal(refused.headers.get('Allow'), 'GET, HEAD');
  }
}));
test('monitor debounces failures and recovery', () => {
  let s; s = monitorTransition(s, false, 1); assert.equal(s.state, 'unknown');
  s = monitorTransition(s, false, 2); s = monitorTransition(s, false, 3); assert.equal(s.state, 'down'); assert.equal(s.opened, 3);
  s = monitorTransition(s, true, 4); assert.equal(s.state, 'down');
  s = monitorTransition(s, true, 5); assert.equal(s.state, 'up'); assert.equal(s.opened, null);
});
test('real probe pipeline persists status and bounded content checks', withDB(async DB => {
  const transport = async url => new Response(Object.values(projects).find(p => p.probe?.url === url).probe.marker);
  await probeAll(probeEnv(DB, transport), transport, Date.now() - 1000); await probeAll(probeEnv(DB, transport), transport, Date.now());
  const s = await summary(DB); assert.equal(s.projects.filter(p => p.monitor.state === 'up').length, 7);
  const unexpected = async () => new Response('unexpected content');
  await probeAll(probeEnv(DB, unexpected), unexpected, Date.now() + 1);
  assert.ok((await DB.prepare('SELECT * FROM probes').all()).results.every(p => p.failures === 1));
}));
test('probes ask for a redirect mode workerd accepts and count a redirect as a failure', withDB(async DB => {
  // redirect: 'error' throws inside workerd before any request leaves (measured 2026-09-10), which read as every target down.
  const options = [];
  const transport = async (url, init) => { options.push(init); return new Response(null, { status: 301, headers: { Location: url + '?moved' } }); };
  await probeAll(probeEnv(DB, transport), transport, Date.now());
  assert.ok(options.length > 0 && options.every(o => o.redirect === 'manual'));
  assert.ok((await DB.prepare('SELECT * FROM probes').all()).results.every(p => p.status === 301 && p.failures === 1));
}));
test('a bound probe uses its binding, a missing binding is skipped, and direct probes use transport', withDB(async DB => {
  const bound = [], direct = [];
  const service = { fetch: async (url, init) => { bound.push([url, init.redirect]); return new Response('CommitAtlas'); } };
  const transport = async url => { direct.push(url); return new Response(Object.values(projects).find(p => p.probe?.url === url).probe.marker); };
  await probeAll({ ...env(DB), COMMITATLAS: service }, transport, Date.now());
  assert.deepEqual(bound, [[projects.commitatlas.probe.url, 'manual']]);
  assert.ok(!direct.includes(projects.alibi.probe.url) && !direct.includes(projects.commitatlas.probe.url));
  assert.equal(await DB.prepare('SELECT * FROM probes WHERE project=?').bind('alibi').first(), null);
  assert.equal((await DB.prepare('SELECT successes FROM probes WHERE project=?').bind('commitatlas').first()).successes, 1);
}));
test('the read model says which probes observe the application rather than its public edge', async () => {
  const { limitations } = await import('../src/portfolio.mjs');
  const bound = limitations();
  assert.ok(bound.at(-1).includes('CommitAtlas and Alibi') && bound.at(-1).includes('not that its public address'));
  const unbound = limitations({ x: { label: 'X', probe: { url: 'https://x.test/', marker: 'X' } } });
  assert.equal(unbound.length, bound.length - 1); assert.ok(!unbound.some(t => t.includes('service binding')));
  const summaryProvenance = (await summary({ prepare: () => ({ bind: () => ({ all: async () => ({ results: [] }) }), all: async () => ({ results: [] }) }) })).provenance;
  assert.ok(summaryProvenance.includes('service-bound probes observe the application'));
});
test('stale monitoring is not presented as up', withDB(async DB => {
  await DB.prepare('INSERT INTO probes VALUES(?,?,?,?,?,?,?,?)').bind('mdviewer', 'up', 0, 2, null, Date.now() - 3600000, 200, 30).run();
  assert.equal((await summary(DB)).projects[0].monitor.state, 'stale');
}));
// A clock skew or a hand-edited row must not let a reading that has not happened yet stand in for current state.
test('a future-dated reading is stale, up or down', withDB(async DB => {
  const insert = state => DB.prepare('INSERT OR REPLACE INTO probes VALUES(?,?,?,?,?,?,?,?)').bind('mdviewer', state, 0, 2, null, Date.now() + 3600000, 200, 30).run();
  await insert('up'); assert.equal((await summary(DB)).projects[0].monitor.state, 'stale');
  await insert('down'); assert.equal((await summary(DB)).projects[0].monitor.state, 'stale');
  assert.equal(monitorState({ state: 'up', checked: 1000 }, 1000), 'up');
  assert.equal(monitorState({ state: 'up', checked: 1001 }, 1000), 'stale');
  assert.equal(monitorState({ state: 'up', checked: -STALE_AFTER }, 1), 'stale');
  assert.equal(monitorState(null, 1000), 'unknown');
}));
test('Wilson interval has a defined zero-data state', () => { assert.equal(interval(0, 0), null); const [low, high] = interval(5, 10); assert.ok(low < .5 && high > .5); });
test('slow body reads have a deadline', async () => {
  const stream = new ReadableStream({ start() {} });
  await assert.rejects(readBounded(new Request('https://x.test', { method: 'POST', body: stream, duplex: 'half' }), 5), /timeout/);
});
test('readiness fails on an unmigrated database', async () => {
  const DB = openDatabase();
  try { assert.equal((await handle(new Request('https://x.test/readyz'), env(DB))).status, 503); } finally { DB.close(); }
});
test('readiness reports the schema version and fails on a partially migrated database', withDB(async DB => {
  const response = await handle(new Request('https://x.test/readyz'), env(DB));
  assert.equal(response.status, 200); assert.deepEqual(await response.json(), { ready: true, schema: 6,
    collection: { enabled: true, configured: ['mdviewer'], admitted: ['mdviewer'], invalid: [] },
    statistics: { configured: false, admitted: [] }, product: { configured: false, admitted: [] }, voices: { configured: false, admitted: [] },
    probes: { configured: ['mdviewer', 'developer-lens', 'idleharbor', 'portfolio', 'wealthlens'],
      unconfigured: ['commitatlas', 'alibi'].map(project => ({ project, reason: 'service_binding_unavailable' })) } });
  DB.exec('DROP TABLE probe_history');
  assert.equal((await handle(new Request('https://x.test/readyz'), env(DB))).status, 503);
}));
test('readiness fails when a column is missing or the recorded schema version is older', withDB(async DB => {
  DB.exec('ALTER TABLE probes DROP COLUMN duration');
  assert.equal((await handle(new Request('https://x.test/readyz'), env(DB))).status, 503);
  DB.exec('ALTER TABLE probes ADD COLUMN duration REAL NOT NULL DEFAULT 0');
  assert.equal((await handle(new Request('https://x.test/readyz'), env(DB))).status, 200);
  DB.exec('UPDATE schema_version SET version=0');
  assert.equal((await handle(new Request('https://x.test/readyz'), env(DB))).status, 503);
}));
