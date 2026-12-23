import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDatabase } from '../src/sqlite.mjs';
import { readIncidents } from '../src/incidents.mjs';
import { monitorTransition } from '../src/contracts.mjs';
import { handle } from '../src/worker.mjs';
import { assertIncidents, howLong, makeIncidentsDemo } from '../public/desk-incidents.mjs';
import { makeDemo } from '../public/desk-demo.mjs';

const TICK = 15 * 60_000, now = Date.parse('2026-12-20T12:00:00Z');
const projects = { a: { probe: {} }, b: { probe: {} }, local: {} };
/** `history` is one character per 15-minute tick, the newest last: 1 passed, 0 failed, . did not run. */
async function read(t, histories, options = {}) {
  const DB = openDatabase(); t.after(() => DB.close());
  DB.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  for (const [id, history] of Object.entries(histories)) for (const [i, c] of [...history].entries())
    if (c !== '.') await DB.prepare('INSERT INTO probe_history VALUES(?,?,?,?)').bind(id, at(history, i), Number(c), 1).run();
  const r = assertIncidents(await readIncidents(DB, { now, projects, ...options }));
  // These histories are hours long, so the days before them are a gap of their own; one test below looks at it.
  return { ...r, gaps: r.gaps.filter(g => g.from !== r.window.start), before: r.gaps.filter(g => g.from === r.window.start) };
}
const at = (history, i) => now - (history.length - 1 - i) * TICK;

test('an outage carries its last good check, first failure, third failure and the first of two passes', async t => {
  const h = '1110000011', r = await read(t, { a: h, b: '1111111111' });
  assert.deepEqual(r.incidents, [{ project: 'a', lastGood: at(h, 2), firstBad: at(h, 3), noticed: at(h, 5), failed: 5, lastBad: at(h, 7), back: at(h, 8), confirmed: at(h, 9), unwatched: 0 }]);
  assert.deepEqual(r.gaps, []); assert.equal(r.omitted, 0);
  assert.deepEqual(r.sites.map(s => [s.id, s.checks, s.brief]), [['a', 10, 0], ['b', 10, 0]], 'a local project has no checks to report');
});

test('one pass inside an outage does not end it, and short failures are counted without becoming an outage', async t => {
  const h = '1001000101101', r = await read(t, { a: h });
  assert.equal(r.incidents.length, 1);
  assert.deepEqual([r.incidents[0].firstBad, r.incidents[0].failed, r.incidents[0].back], [at(h, 4), 4, at(h, 9)]);
  assert.equal(r.sites[0].brief, 3);
});

test('an outage still running has no end, and one older than the records has no last good check', async t => {
  const r = await read(t, { a: '000' });
  assert.deepEqual([r.incidents[0].lastGood, r.incidents[0].back, r.incidents[0].confirmed], [null, null, null]);
});

test('missed checks are reported as nobody watching, never as passes, for the sites they touch', async t => {
  const h = '11......11', all = await read(t, { a: h, b: h });
  assert.deepEqual(all.gaps, [{ from: at(h, 1), to: at(h, 8), sites: ['a', 'b'] }]); assert.equal(all.sites[0].checks, 4);
  assert.deepEqual((await read(t, { a: '1.1' })).gaps, [], 'one missed check is schedule jitter');
  assert.deepEqual((await read(t, { a: '11....', b: '111111' })).gaps, [{ from: at('11....', 1), to: null, sites: ['a'] }], 'a schedule that stopped has not ended');
  assert.deepEqual((await read(t, {})).sites.map(s => [s.checks, s.lastCheck]), [[0, null], [0, null]]);
});

test('the days before a site was first checked are unwatched, and so is a site with no checks at all', async t => {
  const r = await read(t, { a: '111' }), start = now - 30 * 86400000;
  assert.deepEqual(r.before, [{ from: start, to: at('111', 0), sites: ['a'] }, { from: start, to: null, sites: ['b'] }]);
});

test('an outage that spans a silence says how much of it nobody watched', async t => {
  const h = '10........0011', [x] = (await read(t, { a: h })).incidents;
  assert.deepEqual([x.firstBad, x.noticed, x.back, x.unwatched], [at(h, 1), at(h, 11), at(h, 12), at(h, 10) - at(h, 1)]);
  const after = '1000.....11'; assert.equal((await read(t, { a: after })).incidents[0].unwatched, at(after, 9) - at(after, 3));
  assert.equal((await read(t, { a: '11.....00011' })).incidents[0].unwatched, 0, 'a silence before the first failure is not part of it');
});

test('the journal opens and closes exactly when the monitor did, for any sequence', async t => {
  let seed = 7; const rand = () => (seed = seed * 48271 % 2147483647) / 2147483647;
  for (let round = 0; round < 40; round++) {
    const bias = rand(), h = Array.from({ length: 60 }, () => rand() < .06 ? '.' : rand() < bias ? '0' : '1').join('');
    const expected = []; let p = null;
    [...h].forEach((c, i) => { if (c === '.') return;
      const next = monitorTransition(p, c === '1', at(h, i));
      if (next.opened && !p?.opened) expected.push([next.opened, null]);
      if (!next.opened && p?.opened) expected.at(-1)[1] = at(h, i);
      p = next; });
    const r = await read(t, { a: h });
    assert.deepEqual(r.incidents.map(x => [x.noticed, x.confirmed]).reverse(), expected, h);
    assert.equal(r.sites[0].checks, [...h].filter(c => c !== '.').length);
    assert.equal(r.sites[0].brief + r.incidents.reduce((n, x) => n + x.failed, 0), [...h].filter(c => c === '0').length, h);
  }
});

test('the route needs the read token and answers in the contract the Desk checks', async t => {
  const DB = openDatabase(); t.after(() => DB.close());
  DB.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  const TOKEN = 'r'.repeat(32), get = headers => handle(new Request('https://desk.example/v1/incidents', { headers }), { DB, READ_TOKEN: TOKEN });
  assert.equal((await get({})).status, 401);
  const response = await get({ authorization: `Bearer ${TOKEN}` });
  assert.equal(response.status, 200); assert.equal(assertIncidents(await response.json()).incidents.length, 0);
});

test('the sample journal is valid in every scenario and agrees with the sample site states', () => {
  for (const scenario of ['release', 'blind', 'quiet', 'pressure']) for (const phase of [0, 1, 2]) {
    const s = makeDemo(scenario, { phase }), j = assertIncidents(makeIncidentsDemo(s, scenario === 'release' && phase === 2));
    assert.deepEqual(j.incidents.filter(x => x.back === null).map(x => x.project), s.projects.filter(p => p.monitor.state === 'down').map(p => p.id));
    assert.equal(j.gaps.length > 0, s.projects.some(p => p.probeExpected && s.generatedAt - p.monitor.checked > 45 * 60_000));
  }
});

test('a journal whose times run backwards or that names an unknown site is refused', () => {
  const good = makeIncidentsDemo(makeDemo('release', { phase: 1 })), broken = change => { const j = structuredClone(good); change(j); return () => assertIncidents(j); };
  assert.throws(broken(j => { j.incidents[0].noticed = j.incidents[0].firstBad - 1; }));
  assert.throws(broken(j => { j.incidents[0].project = 'elsewhere'; }));
  assert.throws(broken(j => { j.incidents[1].confirmed = null; }));
  assert.throws(broken(j => { j.extra = 1; }));
});

test('durations read in plain units', () => {
  assert.deepEqual([0, 45, 60, 135, 1440, 1500, 1441].map(m => howLong(m * 60_000)), ['1 min', '45 min', '1 h', '2 h 15 min', '1 d', '1 d 1 h', '1 d']);
});
