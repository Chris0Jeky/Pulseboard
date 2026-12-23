import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDatabase } from '../src/sqlite.mjs';
import { projects } from '../src/projects.mjs';
import { handle, maintain } from '../src/worker.mjs';
import { validateStatBatch, statAdmission, statCountry, DIMENSIONS, DIMENSION_NAMES } from '../src/stat-contract.mjs';
import { DIMENSION_VALUES } from '../public/desk-usage.mjs';

const ALIBI_ORIGIN = projects.alibi.origin;
const day = () => new Date(Date.now()).toISOString().slice(0, 10);

function database(t) {
  const DB = openDatabase();
  DB.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  t.after(() => DB.close());
  return DB;
}

const statEnv = DB => ({ DB, COLLECT_ENABLED: 'true', COLLECT_PROJECTS: 'alibi', COLLECT_STAT_PROJECTS: 'alibi' });
const statRequest = (body, extra = {}) => new Request('https://collector.example/v1/collect-stat/alibi', {
  method: 'POST',
  headers: { Origin: ALIBI_ORIGIN, 'Content-Type': 'application/json', ...extra },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});
const count = (event = 'puzzle.started', route = 'puzzle', release = '0.11.6', n = 1) => ({ event, route, release, n });
const validBody = () => ({ v: 1, counts: [count(), count('puzzle.completed', 'puzzle', '0.11.6')] });

test('valid aggregation writes statistics with zero raw events', async t => {
  const DB = database(t);
  const response = await handle(statRequest(validBody()), statEnv(DB));
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { accepted: true, meaning: 'stat batch admitted; repeated requests count repeatedly' });
  assert.equal((await DB.prepare('SELECT COUNT(*) n FROM events').first()).n, 0);
  const rows = (await DB.prepare('SELECT project,day,event,route,release,n FROM statistics ORDER BY event').all()).results;
  assert.deepEqual(rows.map(row => ({ ...row })), [
    { project: 'alibi', day: day(), event: 'puzzle.completed', route: 'puzzle', release: '0.11.6', n: 1 },
    { project: 'alibi', day: day(), event: 'puzzle.started', route: 'puzzle', release: '0.11.6', n: 1 },
  ]);
  assert.equal((await DB.prepare('SELECT used FROM budget').first()).used, 2);
  assert.ok((await DB.prepare('SELECT received FROM statistics').first()).received > 0);
});

test("an agent's browser is answered but not counted, on all three routes", async t => {
  const DB = database(t), env = { ...statEnv(DB), COLLECT_PRODUCT_PROJECTS: 'alibi' };
  const pane = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Claude/19.56994.1 Chrome/156.0.8078.159 Safari/537.36 MSIX';
  const session = crypto.randomUUID();
  const bodies = {
    '/v1/collect-stat/alibi': validBody(),
    '/v1/product/alibi': { v: 1, session, release: '0.13.0', context: { device: 'desktop' }, events: [{ name: 'puzzle.completed', route: 'puzzle', seq: 1, ms: 5, props: {} }] },
    '/v1/collect/alibi': { events: [{ v: 1, id: crypto.randomUUID(), session, seq: 1, event: 'action.requested', route: 'puzzle', release: '0.11.6' }] },
  };
  const rows = async () => (await DB.prepare('SELECT (SELECT COUNT(*) FROM statistics)+(SELECT COUNT(*) FROM product_events)+(SELECT COUNT(*) FROM events) AS stored, (SELECT COUNT(*) FROM budget) AS budget').first());
  const send = (path, agent) => handle(new Request('https://collector.example' + path, { method: 'POST',
    headers: { Origin: ALIBI_ORIGIN, 'Content-Type': 'application/json', 'User-Agent': agent }, body: JSON.stringify(bodies[path]) }), env);
  for (const path of Object.keys(bodies)) {
    const response = await send(path, pane);
    assert.equal(response.status, 202, path);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), ALIBI_ORIGIN);
    assert.deepEqual(await response.json(), { accepted: false, reason: 'automated' });
  }
  assert.deepEqual({ ...await rows() }, { stored: 0, budget: 0 });
  // The same batches from the same browser without the app's name are counted, so the refusal is the name alone.
  for (const path of Object.keys(bodies)) assert.equal((await (await send(path, pane.replace(/Claude\S+ /, ''))).json()).accepted, true, path);
  assert.equal((await rows()).stored, 4);
  assert.equal((await (await send('/v1/collect-stat/alibi', pane.replace('Claude/', 'Jean-Claude/'))).json()).accepted, true);
});

test('repeated requests count repeatedly: no deduplication without identifiers', async t => {
  // At-most-once client delivery: the aggregate contract carries no identifiers,
  // so the collector cannot deduplicate; each admitted POST adds its counts again.
  const DB = database(t);
  const body = { v: 1, counts: [count()] };
  assert.equal((await handle(statRequest(body), statEnv(DB))).status, 202);
  assert.equal((await handle(statRequest(body), statEnv(DB))).status, 202);
  assert.equal((await DB.prepare('SELECT n FROM statistics').first()).n, 2);
  assert.equal((await DB.prepare('SELECT used FROM budget').first()).used, 2);
  assert.equal((await DB.prepare('SELECT COUNT(*) n FROM events').first()).n, 0);
});

test('forbidden identifiers and unknown fields fail the whole batch', async t => {
  const DB = database(t);
  const badBodies = [
    { v: 1, counts: [{ ...count(), id: crypto.randomUUID() }] },
    { v: 1, counts: [{ ...count(), session: crypto.randomUUID() }] },
    { v: 1, counts: [{ ...count(), puzzleId: 'p1' }] },
    { v: 1, counts: [{ ...count(), puzzle: 'p1' }] },
    { v: 1, counts: [{ ...count(), text: 'hello' }] },
    { v: 1, counts: [{ ...count(), url: 'https://example.test/' }] },
    { v: 1, counts: [{ ...count(), ip: '127.0.0.1' }] },
    { v: 1, counts: [{ ...count(), value: 1 }] },
    { v: 1, counts: [{ event: 'puzzle.started', route: 'puzzle', release: '0.11.6' }] },
    { v: 1, counts: [count()], token: 'secret' },
    { v: 1, counts: [count()], events: [] },
  ];
  for (const body of badBodies) {
    assert.equal((await handle(statRequest(body), statEnv(DB))).status, 400, JSON.stringify(body));
  }
  assert.equal((await DB.prepare('SELECT COUNT(*) n FROM statistics').first()).n, 0);
  assert.equal((await DB.prepare('SELECT COUNT(*) n FROM events').first()).n, 0);
  assert.equal((await DB.prepare('SELECT COUNT(*) n FROM budget').first()).n, 0);
  assert.equal(validateStatBatch({ v: 1, counts: [{ ...count(), session: 'x' }] }, projects.alibi), false);
});

test('registry rejection: unsupported event, route, release and non-1 n', async t => {
  const DB = database(t);
  const bad = [
    { v: 1, counts: [count('arbitrary.secret')] },
    { v: 1, counts: [count('puzzle.started', '/private/123')] },
    { v: 1, counts: [count('puzzle.started', 'puzzle', 'email@example.com')] },
    { v: 1, counts: [count('puzzle.started', 'puzzle', 'v0.11.7')] },
    { v: 1, counts: [count('puzzle.started', 'puzzle', '0.11')] },
    { v: 1, counts: [count('puzzle.started', 'puzzle', '0.11.6', 0)] },
    { v: 1, counts: [count('puzzle.started', 'puzzle', '0.11.6', 2)] },
    { v: 1, counts: [count('puzzle.started', 'puzzle', '0.11.6', 1.5)] },
    { v: 1, counts: [count('puzzle.started', 'puzzle', '0.11.6', '1')] },
    { v: 1, counts: [count('puzzle.started', 'puzzle', '0.11.6', NaN)] },
    { v: 1, counts: [] },
    { v: 1, counts: Array.from({ length: 21 }, () => count()) },
    { v: 2, counts: [count()] },
    { v: 1 },
    { counts: [count()] },
  ];
  for (const body of bad) {
    assert.equal((await handle(statRequest(body), statEnv(DB))).status, 400, JSON.stringify(body).slice(0, 120));
  }
  // Alibi closed vocabulary still admits a registered release.
  assert.equal((await handle(statRequest({ v: 1, counts: [count('puzzle.started', 'castle', '0.12.0')] }), statEnv(DB))).status, 202);
});

test('wrong Origin is refused and unregistered or local-only ids are not found', async t => {
  const DB = database(t);
  assert.equal((await handle(statRequest(validBody(), { Origin: 'https://other.test' }), statEnv(DB))).status, 403);
  assert.equal((await DB.prepare('SELECT COUNT(*) n FROM statistics').first()).n, 0);
  // A registered public project answers only its own origin.
  const foreign = await handle(new Request('https://collector.example/v1/collect-stat/mdviewer', {
    method: 'POST', headers: { Origin: ALIBI_ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify(validBody()),
  }), statEnv(DB));
  assert.equal(foreign.status, 403);
  for (const id of ['taskdeck', 'other', 'ALIBI']) {
    const r = await handle(new Request('https://collector.example/v1/collect-stat/' + id, {
      method: 'POST', headers: { Origin: ALIBI_ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify(validBody()),
    }), statEnv(DB));
    assert.equal(r.status, 404, id);
  }
  const query = await handle(new Request('https://collector.example/v1/collect-stat/alibi?visitor=123', {
    method: 'POST', headers: { Origin: ALIBI_ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify(validBody()),
  }), statEnv(DB));
  assert.equal(query.status, 404, 'statistics endpoint refuses URL-carried values');
  assert.equal((await DB.prepare('SELECT COUNT(*) n FROM statistics').first()).n, 0);
});

test('preflight, media type, method and oversized body match the existing collect rules', async t => {
  const DB = database(t);
  const preflight = await handle(new Request('https://collector.example/v1/collect-stat/alibi', {
    method: 'OPTIONS', headers: { Origin: ALIBI_ORIGIN },
  }), statEnv(DB));
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), ALIBI_ORIGIN);
  assert.equal(preflight.headers.get('Access-Control-Allow-Credentials'), null);
  assert.equal((await handle(statRequest(validBody(), { 'Content-Type': 'text/plain' }), statEnv(DB))).status, 415);
  assert.equal((await handle(new Request('https://collector.example/v1/collect-stat/alibi', {
    headers: { Origin: ALIBI_ORIGIN },
  }), statEnv(DB))).status, 405);
  const stream = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(17000)); c.close(); } });
  const oversized = await handle(new Request('https://collector.example/v1/collect-stat/alibi', {
    method: 'POST', headers: { Origin: ALIBI_ORIGIN, 'Content-Type': 'application/json' }, body: stream, duplex: 'half',
  }), statEnv(DB));
  assert.equal(oversized.status, 400);
  assert.equal((await DB.prepare('SELECT COUNT(*) n FROM statistics').first()).n, 0);
});

test('disabled switch and registry rejection both fail closed with CORS', async t => {
  const DB = database(t);
  assert.deepEqual(statAdmission({ COLLECT_STAT_PROJECTS: 'alibi' }), ['alibi']);
  assert.deepEqual(statAdmission({ COLLECT_STAT_PROJECTS: 'alibi,mdviewer' }), ['alibi', 'mdviewer']);
  for (const value of [undefined, '', 'Alibi', ' alibi', 'alibi ', 'mdviewer', 'alibi,alibi', 'alibi,', ',alibi',
    'alibi, mdviewer', 'alibi,other', 'alibi,taskdeck', 'alibi,MDVIEWER', 'alibi;mdviewer']) {
    const env = { DB, COLLECT_ENABLED: 'true', COLLECT_PROJECTS: 'alibi', ...(value === undefined ? {} : { COLLECT_STAT_PROJECTS: value }) };
    const r = await handle(statRequest(validBody()), env);
    assert.equal(r.status, 503, String(value));
    assert.equal(r.headers.get('Access-Control-Allow-Origin'), ALIBI_ORIGIN);
  }
  // The global switch and a valid session policy still gate statistics; COLLECT_PROJECTS membership does not.
  for (const env of [
    { DB, COLLECT_ENABLED: 'false', COLLECT_PROJECTS: 'alibi', COLLECT_STAT_PROJECTS: 'alibi' },
    { DB, COLLECT_PROJECTS: 'alibi', COLLECT_STAT_PROJECTS: 'alibi' },
    { DB, COLLECT_ENABLED: 'true', COLLECT_PROJECTS: 'alibi,Alibi', COLLECT_STAT_PROJECTS: 'alibi' },
  ]) {
    const r = await handle(statRequest(validBody()), env);
    assert.equal(r.status, 503);
    assert.equal(r.headers.get('Access-Control-Allow-Origin'), ALIBI_ORIGIN);
  }
  assert.equal((await DB.prepare('SELECT COUNT(*) n FROM statistics').first()).n, 0);
});

test('budget failure writes no aggregate and the boundary stays atomic', async t => {
  const DB = database(t);
  await DB.prepare('INSERT INTO budget VALUES(?,?,?,?)').bind('alibi', day(), 999, 'old').run();
  assert.equal((await handle(statRequest({ v: 1, counts: [count(), count('puzzle.completed')] }), statEnv(DB))).status, 429);
  assert.equal((await DB.prepare('SELECT COUNT(*) n FROM statistics').first()).n, 0);
  assert.equal((await DB.prepare('SELECT used FROM budget').first()).used, 999);
  assert.equal((await handle(statRequest({ v: 1, counts: [count()] }), statEnv(DB))).status, 202);
  assert.equal((await handle(statRequest({ v: 1, counts: [count()] }), statEnv(DB))).status, 429);
  assert.equal((await DB.prepare('SELECT n FROM statistics').first()).n, 1);
});

test('the first stat batch of a day is refused when it alone exceeds the daily limit', async t => {
  const DB = database(t);
  const original = projects.alibi.dailyLimit;
  projects.alibi.dailyLimit = 1;
  try {
    const refused = await handle(statRequest({ v: 1, counts: [count(), count('puzzle.completed')] }), statEnv(DB));
    assert.equal(refused.status, 429);
    assert.equal(refused.headers.get('Retry-After'), '3600');
    assert.equal((await DB.prepare('SELECT COUNT(*) n FROM statistics').first()).n, 0);
    assert.equal((await DB.prepare('SELECT COUNT(*) n FROM budget').first()).n, 0);
    assert.equal((await handle(statRequest({ v: 1, counts: [count()] }), statEnv(DB))).status, 202);
  } finally {
    projects.alibi.dailyLimit = original;
  }
});

test('migrations are idempotent (0006 refuses a re-run) and readiness tracks version 6', async t => {
  const DB = database(t);
  const ready = await handle(new Request('https://collector.example/readyz'), statEnv(DB));
  assert.equal(ready.status, 200);
  assert.equal((await ready.json()).schema, 6);
  assert.equal((await DB.prepare('SELECT version FROM schema_version WHERE id=1').first()).version, 6);
  const dimensionColumns = (await DB.prepare("SELECT name FROM pragma_table_info('statistics_dimensions') ORDER BY cid").all()).results.map(r => r.name);
  assert.deepEqual(dimensionColumns, ['project', 'day', 'dimension', 'value', 'n'], 'no timestamp finer than the day');
  const withoutRowid = (await DB.prepare("SELECT sql FROM sqlite_master WHERE name='statistics_dimensions'").first()).sql;
  assert.match(withoutRowid, /WITHOUT ROWID/, 'storage order is key order, not arrival order');
  assert.throws(() => DB.exec('SELECT rowid FROM statistics_dimensions'));
  const columns = (await DB.prepare("SELECT name FROM pragma_table_info('statistics') ORDER BY cid").all()).results.map(r => r.name);
  assert.deepEqual(columns, ['project', 'day', 'event', 'route', 'release', 'n', 'received']);

  // An unmigrated v1 database (no statistics, product or voice tables, version 1) is not ready.
  DB.exec('DROP TABLE voice_survey');
  DB.exec('DROP TABLE voice_feedback');
  DB.exec('DROP TABLE product_events');
  DB.exec('DROP TABLE statistics_dimensions');
  DB.exec('DROP TABLE statistics');
  DB.exec('UPDATE schema_version SET version=1');
  assert.equal((await handle(new Request('https://collector.example/readyz'), statEnv(DB))).status, 503);

  // The migration file heals it idempotently and preserves historical events.
  await DB.prepare('INSERT INTO events VALUES(?,?,?,?,?,?,?,?,?)')
    .bind('alibi', crypto.randomUUID(), Date.now(), crypto.randomUUID(), 1, 'page.view', 'home', 'unattributed', null).run();
  const migration = readFileSync(new URL('../migrations/0002-alibi-statistics.sql', import.meta.url), 'utf8');
  DB.exec(migration);
  DB.exec(migration);
  assert.equal((await DB.prepare('SELECT version FROM schema_version WHERE id=1').first()).version, 2);
  assert.equal((await handle(new Request('https://collector.example/readyz'), statEnv(DB))).status, 503, 'schema 2 is not ready for a schema 3 Worker');
  const migration3 = readFileSync(new URL('../migrations/0003-statistics-dimensions.sql', import.meta.url), 'utf8');
  DB.exec(migration3);
  DB.exec(migration3);
  assert.equal((await DB.prepare('SELECT version FROM schema_version WHERE id=1').first()).version, 3);
  assert.equal((await handle(new Request('https://collector.example/readyz'), statEnv(DB))).status, 503, 'schema 3 is not ready for a schema 4 Worker');
  const migration4 = readFileSync(new URL('../migrations/0004-product-events.sql', import.meta.url), 'utf8');
  DB.exec(migration4);
  DB.exec(migration4);
  assert.equal((await DB.prepare('SELECT version FROM schema_version WHERE id=1').first()).version, 4);
  assert.equal((await handle(new Request('https://collector.example/readyz'), statEnv(DB))).status, 503, 'schema 4 is not ready for a schema 5 Worker');
  const migration5 = readFileSync(new URL('../migrations/0005-voices.sql', import.meta.url), 'utf8');
  DB.exec(migration5);
  DB.exec(migration5);
  assert.equal((await DB.prepare('SELECT version FROM schema_version WHERE id=1').first()).version, 5);
  assert.equal((await handle(new Request('https://collector.example/readyz'), statEnv(DB))).status, 503, 'schema 5 is not ready for a schema 6 Worker');
  const migration6 = readFileSync(new URL('../migrations/0006-voice-revision.sql', import.meta.url), 'utf8');
  DB.exec(migration6);
  assert.throws(() => DB.exec(migration6), /duplicate column/, 'a re-run of 0006 fails and changes nothing');
  assert.equal((await DB.prepare('SELECT version FROM schema_version WHERE id=1').first()).version, 6);
  assert.equal((await DB.prepare('SELECT COUNT(*) n FROM events').first()).n, 1);
  assert.equal((await handle(new Request('https://collector.example/readyz'), statEnv(DB))).status, 200);
  DB.exec(migration);
  DB.exec(migration3);
  DB.exec(migration4);
  DB.exec(migration5);
  assert.equal((await DB.prepare('SELECT version FROM schema_version WHERE id=1').first()).version, 6,
    'an old migration cannot downgrade a newer schema marker');
  // The documented rollback markers are exact: each moves one version down and nothing else.
  DB.exec('UPDATE schema_version SET version=5 WHERE id=1 AND version=6');
  assert.equal((await DB.prepare('SELECT version FROM schema_version WHERE id=1').first()).version, 5);
  DB.exec('UPDATE schema_version SET version=4 WHERE id=1 AND version=5');
  assert.equal((await DB.prepare('SELECT version FROM schema_version WHERE id=1').first()).version, 4);
  DB.exec('UPDATE schema_version SET version=3 WHERE id=1 AND version=4');
  assert.equal((await DB.prepare('SELECT version FROM schema_version WHERE id=1').first()).version, 3);
});

test('aggregate retention removes old counts without touching in-window counts', async t => {
  const DB = database(t);
  const now = Date.UTC(2026, 8, 25, 12);
  // Aggregates keep AGGREGATE_RETENTION_DAYS (14) while the old notice is deployed: 2026-09-25 minus 14 days is 2026-09-11.
  for (const statDay of ['2026-09-10', '2026-09-11', '2026-09-12', '2026-09-25']) {
    await DB.prepare('INSERT INTO statistics VALUES(?,?,?,?,?,?,?)')
      .bind('alibi', statDay, 'page.view', 'home', '0.11.6', 1, now).run();
  }
  await maintain({ DB }, now);
  const remaining = (await DB.prepare('SELECT day FROM statistics ORDER BY day').all()).results.map(row => row.day);
  assert.deepEqual(remaining, ['2026-09-12', '2026-09-25']);
});

test('legacy collect, summary and portfolio behavior is unchanged', async t => {
  const DB = database(t);
  const env = { DB, COLLECT_ENABLED: 'true', COLLECT_PROJECTS: 'alibi,mdviewer', COLLECT_STAT_PROJECTS: 'alibi', READ_TOKEN: 'r'.repeat(64) };
  const legacy = { v: 1, id: crypto.randomUUID(), session: crypto.randomUUID(), seq: 1, event: 'page.view', route: 'home', release: 'unattributed' };
  const collected = await handle(new Request('https://collector.example/v1/collect/mdviewer', {
    method: 'POST', headers: { Origin: projects.mdviewer.origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ events: [legacy] }),
  }), env);
  assert.equal(collected.status, 202);
  assert.equal((await DB.prepare('SELECT COUNT(*) n FROM events').first()).n, 1);
  assert.equal((await DB.prepare('SELECT COUNT(*) n FROM statistics').first()).n, 0);

  // The new aggregate table is not surfaced in the Desk read models in this slice.
  const summary = await (await handle(new Request('https://collector.example/v1/summary', {
    headers: { Authorization: 'Bearer ' + 'r'.repeat(64) },
  }), env)).json();
  assert.ok(!('statistics' in summary));
  const portfolio = await (await handle(new Request('https://collector.example/v1/portfolio?days=7', {
    headers: { Authorization: 'Bearer ' + 'r'.repeat(64) },
  }), env)).json();
  assert.equal(portfolio.schema, 'pulseboard.portfolio/2');
  assert.ok(!('statistics' in portfolio));
});

test('several admitted projects count separately and stay inside their own origin, vocabulary and budget', async t => {
  const DB = database(t);
  const env = { DB, COLLECT_ENABLED: 'true', COLLECT_PROJECTS: 'alibi,mdviewer', COLLECT_STAT_PROJECTS: 'alibi,mdviewer', READ_TOKEN: 'r'.repeat(32) };
  const post = (id, body, origin = projects[id].origin) => handle(new Request('https://collector.example/v1/collect-stat/' + id, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }), env);
  const md = { v: 1, counts: [count('export.print_requested', 'editor', 'unattributed'), count('page.view', 'home', 'unattributed')] };
  assert.equal((await post('mdviewer', md)).status, 202);
  assert.equal((await post('alibi', validBody())).status, 202);
  // Another project's vocabulary is refused whole.
  assert.equal((await post('mdviewer', validBody())).status, 400);
  const rows = (await DB.prepare('SELECT project,SUM(n) n FROM statistics GROUP BY project ORDER BY project').all()).results;
  assert.deepEqual(rows.map(r => [r.project, r.n]), [['alibi', 2], ['mdviewer', 2]]);
  const budgets = (await DB.prepare('SELECT project,used FROM budget ORDER BY project').all()).results;
  assert.deepEqual(budgets.map(r => [r.project, r.used]), [['alibi', 2], ['mdviewer', 2]]);
  // Statistics admission does not open the identifier-bearing session route, and needs no COLLECT_PROJECTS entry.
  const countsOnly = { ...env, COLLECT_PROJECTS: '' };
  const session = await handle(new Request('https://collector.example/v1/collect/mdviewer', {
    method: 'POST', headers: { Origin: projects.mdviewer.origin, 'Content-Type': 'application/json' }, body: '{}',
  }), countsOnly);
  assert.equal(session.status, 503);
  assert.equal((await post('mdviewer', md, undefined)).status, 202);
  assert.equal((await handle(new Request('https://collector.example/v1/collect-stat/mdviewer', {
    method: 'POST', headers: { Origin: projects.mdviewer.origin, 'Content-Type': 'application/json' }, body: JSON.stringify(md),
  }), countsOnly)).status, 202);
  assert.equal((await DB.prepare('SELECT COUNT(*) n FROM events').first()).n, 0);
  // Admitted for session events but not for statistics: disabled, nothing written.
  const partial = { ...env, COLLECT_PROJECTS: 'alibi,mdviewer,commitatlas' };
  const ca = await handle(new Request('https://collector.example/v1/collect-stat/commitatlas', {
    method: 'POST', headers: { Origin: projects.commitatlas.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ v: 1, counts: [count('page.view', 'home', 'unattributed')] }),
  }), partial);
  assert.equal(ca.status, 503);
  // The reader returns one project's rows and its own admission state.
  const read = async id => handle(new Request('https://desk.test/v1/statistics/' + id + '?days=1', { headers: { authorization: 'Bearer ' + env.READ_TOKEN } }), partial);
  const mdStats = await (await read('mdviewer')).json();
  assert.equal(mdStats.project, 'mdviewer');
  assert.equal(mdStats.total, 6);
  assert.equal(mdStats.collectionAdmitted, true);
  const caStats = await (await read('commitatlas')).json();
  assert.equal(caStats.total, 0);
  assert.equal(caStats.collectionAdmitted, false, 'collection admitted without the statistics switch is not statistics admission');
  for (const id of ['taskdeck', 'other']) assert.equal((await read(id)).status, 404, id);
});

const withCountry = (request, country) => { Object.defineProperty(request, 'cf', { value: country === undefined ? undefined : { country } }); return request; };
const dimensionTotals = async DB => Object.fromEntries((await DB.prepare('SELECT dimension,value,n FROM statistics_dimensions ORDER BY dimension,value').all())
  .results.map(r => [`${r.dimension}:${r.value}`, r.n]));

test('a v2 batch records per-dimension totals, never crossed with events', async t => {
  const DB = database(t);
  const context = { device: 'mobile', source: 'github', visit: 'new' };
  assert.equal((await handle(withCountry(statRequest({ v: 2, context, counts: [count(), count('puzzle.completed')] }), 'MD'), statEnv(DB))).status, 202);
  assert.equal((await handle(withCountry(statRequest({ v: 1, counts: [count()] }), 'T1'), statEnv(DB))).status, 202);
  const totals = await dimensionTotals(DB), hour = new Date().toISOString().slice(11, 13);
  // The hour is the receipt hour; both requests may straddle an hour boundary, so only its sum is pinned.
  assert.equal(Object.entries(totals).filter(([key]) => key.startsWith('hour:')).reduce((sum, [, n]) => sum + n, 0), 3);
  assert.ok(totals['hour:' + hour] >= 1);
  assert.deepEqual(Object.fromEntries(Object.entries(totals).filter(([key]) => !key.startsWith('hour:'))), {
    'country:MD': 2, 'country:unknown': 1, 'device:mobile': 2, 'device:unknown': 1,
    'source:github': 2, 'source:unknown': 1, 'visit:new': 2, 'visit:unknown': 1,
    'region:unknown': 3, 'browser:unknown': 3, 'os:unknown': 3, 'language:unknown': 3,
    'scheme:unknown': 3, 'referrer:unknown': 3, 'campaign:unknown': 3,
  });
  // The statistics rows carry no dimension, and the dimension rows carry no event.
  const statColumns = (await DB.prepare("SELECT name FROM pragma_table_info('statistics')").all()).results.map(r => r.name);
  assert.ok(!statColumns.some(name => [...DIMENSION_NAMES, 'dimension'].includes(name)));
  const reading = await (await handle(new Request('https://desk.test/v1/statistics/alibi?days=1', { headers: { authorization: 'Bearer ' + 'r'.repeat(32) } }),
    { ...statEnv(DB), READ_TOKEN: 'r'.repeat(32) })).json();
  assert.deepEqual(reading.dimensions.country, [{ value: 'MD', n: 2 }, { value: 'unknown', n: 1 }]);
  assert.deepEqual(reading.dimensions.visit, [{ value: 'new', n: 2 }, { value: 'unknown', n: 1 }]);
});

test('a malformed context refuses the whole batch and writes nothing', async t => {
  const DB = database(t);
  const good = { device: 'desktop', source: 'direct', visit: 'returning' };
  for (const body of [
    { v: 2, counts: [count()] },
    { v: 2, context: { ...good, device: 'phone' }, counts: [count()] },
    { v: 2, context: { ...good, country: 'GB' }, counts: [count()] },
    { v: 2, context: { device: 'desktop', source: 'direct' }, counts: [count()] },
    { v: 2, context: { ...good, source: 'https://news.example/' }, counts: [count()] },
    { v: 1, context: good, counts: [count()] },
    { v: 3, context: good, counts: [count()] },
    { v: 4, context: good, counts: [count()] },
  ]) assert.equal((await handle(statRequest(body), statEnv(DB))).status, 400, JSON.stringify(body));
  assert.equal((await DB.prepare('SELECT COUNT(*) n FROM statistics_dimensions').first()).n, 0);
  assert.equal((await DB.prepare('SELECT COUNT(*) n FROM statistics').first()).n, 0);
});

test('a refused budget writes no dimension rows, and retention removes old ones', async t => {
  const DB = database(t);
  await DB.prepare('INSERT INTO budget VALUES(?,?,?,?)').bind('alibi', day(), 1000, 'full').run();
  const context = { device: 'tablet', source: 'search', visit: 'returning' };
  assert.equal((await handle(withCountry(statRequest({ v: 2, context, counts: [count()] }), 'GB'), statEnv(DB))).status, 429);
  assert.equal((await DB.prepare('SELECT COUNT(*) n FROM statistics_dimensions').first()).n, 0);
  const now = Date.UTC(2026, 8, 25, 12);
  for (const d of ['2026-09-11', '2026-09-12']) await DB.prepare('INSERT INTO statistics_dimensions VALUES(?,?,?,?,?)').bind('alibi', d, 'country', 'GB', 1).run();
  await maintain({ DB }, now);
  assert.deepEqual((await DB.prepare('SELECT day FROM statistics_dimensions').all()).results.map(r => r.day), ['2026-09-12']);
});

test('edge country codes are normalised and the Desk mirrors the closed vocabularies', () => {
  assert.equal(statCountry({ cf: { country: 'GB' } }), 'GB');
  for (const request of [{}, { cf: {} }, { cf: { country: 'T1' } }, { cf: { country: 'XX' } }, { cf: { country: 'gb' } }, { cf: { country: 'GBR' } }, null])
    assert.equal(statCountry(request), 'unknown', JSON.stringify(request));
  assert.deepEqual(JSON.parse(JSON.stringify(DIMENSIONS)), DIMENSION_VALUES);
});
