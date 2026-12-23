import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const [route, ...rules] = read('../public/_headers').trimEnd().split('\n');
const served = rules.map(line => line.trim());
const script = read('../../.github/workflows/collector-canary.yml').split('- name: Desk page keeps its security headers\n')[1]
  .split('        run: |\n')[1].split('\n      - name:')[0].replace(/^ {10}/gm, '');
/** The real step with curl replaced by one fixed answer; the runner's shell is `bash -e`. */
const run = (lines, exit = 0, before = ['HTTP/2 200']) => spawnSync('bash', ['-e', '-c', `curl() { case " $* " in *' -fsS '*) ;; *) return 0 ;; esac; printf '%s\\r\\n' "$ANSWER"; return ${exit}; }\n${script}`],
  { encoding: 'utf8', env: { ...process.env, ORIGIN: 'https://desk.invalid', ANSWER: [...before, ...lines, ''].join('\r\n') } });

test('the canary passes on the headers the Desk ships and fails when one is lost, changed or never fetched', () => {
  assert.equal(route, '/*'); assert.ok(rules.every(line => line.startsWith('  ')), 'one rule, for every path');
  const ok = run(served); assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  for (const name of ['Content-Security-Policy', 'Cache-Control', 'X-Content-Type-Options']) {
    assert.ok(served.some(line => line.startsWith(name + ':')), name);
    assert.equal(run(served.filter(line => !line.startsWith(name + ':'))).status, 1, `${name} lost`);
    assert.equal(run(served.map(line => (line.startsWith(name + ':') ? 'x-' + line : line))).status, 1, `${name} only inside another name`);
  }
  assert.equal(run(served.map(line => line.replace("script-src 'self'", "script-src 'self'; script-src-elem 'unsafe-inline'"))).status, 1, 'policy extended');
  assert.equal(run(served.map(line => line.replace("; frame-ancestors 'none'", ''))).status, 1, 'policy shortened');
  assert.equal(run([...served, "content-security-policy: default-src 'none'"]).status, 1, 'a second policy');
  for (const status of ['HTTP/2 302', 'HTTP/2 204']) assert.equal(run(served, 0, [status]).status, 1, status);
  assert.equal(run([], 0, ['HTTP/2 103', ...served, '', 'HTTP/2 200']).status, 1, 'headers only on an interim answer');
  assert.equal(run(served, 0, ['HTTP/2 103', 'link: </x>', '', 'HTTP/1.1 200 OK']).status, 0, 'an interim answer before a good one');
  assert.notEqual(run(served, 22).status, 0, 'an error page that still carries the headers');
});
