import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import { waitForDeskReady } from './wait-desk-ready.mjs';

const ready = JSON.stringify({ ready: true, collection: { enabled: false } });
const defaults = { intervalMs: 10, requestMs: 500, timeoutMs: 800, alive: () => true };

async function withFixture(t, respond) {
  const server = createServer(respond);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return 'http://127.0.0.1:' + server.address().port;
}

test('requires real ready data, waits past 503 and wrong data', async t => {
  let requests = 0;
  const origin = await withFixture(t, (req, res) => {
    assert.equal(req.url, '/readyz');
    requests += 1;
    if (requests === 1) res.writeHead(503).end('not ready');
    else if (requests === 2) res.end(JSON.stringify({ ready: true, collection: { enabled: true } }));
    else if (requests === 3) res.end('not JSON');
    else res.end(ready);
  });
  await waitForDeskReady(origin, process.pid, { ...defaults, timeoutMs: 5_000 });
  assert.equal(requests, 4);
});

test('a living server that never finishes HTTP reaches a bounded deadline', async t => {
  let requests = 0;
  const origin = await withFixture(t, (_req, _res) => { requests += 1; });
  await assert.rejects(waitForDeskReady(origin, process.pid, { ...defaults, requestMs: 100 }), /deadline/);
  assert.ok(requests > 0);
});

test('does not probe if the process has already exited', async () => {
  // The validated loopback address need not serve anything: liveness wins.
  await assert.rejects(waitForDeskReady('http://127.0.0.1:1', process.pid, {
    ...defaults, alive: () => false,
  }), /server exited/);
});

test('a server exit after a nominal success is also a failure', async t => {
  let live = true;
  const origin = await withFixture(t, (_req, res) => {
    live = false;
    res.end(ready);
  });
  await assert.rejects(waitForDeskReady(origin, process.pid, {
    ...defaults, alive: () => live,
  }), /server exited/);
});

test('refuses non-loopback and credential-bearing origins without requesting them', async () => {
  for (const origin of ['https://example.invalid:8080', 'http://user@127.0.0.1:8788']) {
    await assert.rejects(waitForDeskReady(origin, process.pid), /loopback HTTP origin/);
  }
});


test('never follows a readiness redirect, even to another route on the same host', async t => {
  let redirected = false;
  const origin = await withFixture(t, (req, res) => {
    if (req.url === '/elsewhere') {
      redirected = true;
      res.end(ready);
    } else {
      res.writeHead(302, { Location: '/elsewhere' }).end();
    }
  });
  await assert.rejects(waitForDeskReady(origin, process.pid, { ...defaults, timeoutMs: 250 }), /deadline/);
  assert.equal(redirected, false);
});


test('the hosted real-server step fails closed before any browser script', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/desk-browser.yml', import.meta.url), 'utf8');
  const step = workflow.split('- name: Exercise the real local server and deterministic failure scenarios')[1]?.split('- name: Prove generated SDK')[0];
  assert.ok(step);
  assert.match(step, /shell: bash/);
  const failClosed = step.indexOf('set -euo pipefail');
  const gate = step.indexOf('node tests/wait-desk-ready.mjs http://127.0.0.1:8788 "$server"');
  const firstBrowser = step.indexOf('python tests/desk-browser.py');
  assert.ok(failClosed >= 0 && gate > failClosed && firstBrowser > gate);
  assert.match(step, /trap 'kill "\$server" 2>\/dev\/null \|\| true' EXIT/);
});
