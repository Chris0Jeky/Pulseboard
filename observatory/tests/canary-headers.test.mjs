import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const served = read('../public/_headers').split('\n').filter(line => /^\s+\S/.test(line)).map(line => line.trim());
const script = read('../../.github/workflows/collector-canary.yml').split('- name: Desk page keeps its security headers\n')[1]
  .split('        run: |\n')[1].split('\n      - name:')[0].replace(/^ {10}/gm, '');
/** The real step with curl replaced by one fixed answer; the runner's shell is `bash -e`. */
const run = (lines, exit = 0) => spawnSync('bash', ['-e', '-c', `curl() { printf '%s\\r\\n' "$ANSWER"; return ${exit}; }\n${script}`],
  { encoding: 'utf8', env: { ...process.env, ORIGIN: 'https://desk.invalid', ANSWER: ['HTTP/2 200', ...lines, ''].join('\r\n') } });

test('the canary passes on the headers the Desk ships and fails when one is lost, changed or never fetched', () => {
  const ok = run(served); assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  for (const name of ['Content-Security-Policy', 'Cache-Control', 'X-Content-Type-Options']) {
    assert.ok(served.some(line => line.startsWith(name + ':')), name);
    assert.equal(run(served.filter(line => !line.startsWith(name + ':'))).status, 1, `${name} lost`);
    assert.equal(run(served.map(line => (line.startsWith(name + ':') ? 'x-' + line : line))).status, 1, `${name} only inside another name`);
  }
  assert.equal(run(served.map(line => line.replace("script-src 'self'", "script-src 'self'; script-src-elem 'unsafe-inline'"))).status, 1, 'policy extended');
  assert.equal(run(served.map(line => line.replace("; frame-ancestors 'none'", ''))).status, 1, 'policy shortened');
  assert.notEqual(run(served, 22).status, 0, 'an error page that still carries the headers');
});
