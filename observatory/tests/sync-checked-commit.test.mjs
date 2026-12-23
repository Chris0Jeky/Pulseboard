// SPDX-License-Identifier: GPL-3.0-only
/** Issue #19: an automatic site sync may publish and merge only what the site's own check looked at. The real workflow
 *  steps run here against throwaway git repositories, with gh, jq, node and sleep replaced by shell functions. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, existsSync, rmSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

// From plain PowerShell `bash` can be WSL, which does not receive these variables; Git Bash sets MSYSTEM.
const options = { skip: process.platform === 'win32' && !process.env.MSYSTEM && 'needs Git Bash' };
const workflow = readFileSync(new URL('../../.github/workflows/sync-sites.yml', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const step = name => {
  const text = workflow.split(`      - name: ${name}\n`)[1];
  assert.ok(text, `the workflow still has the step "${name}"`);
  return text.split('        run: |\n')[1].split(/\n(?! {10}|\n)/)[0].replace(/^ {10}/gm, '').replace(/\$\{\{ matrix\.(\w+) \}\}/g, '');
};
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8' }).trim();
const commit = (cwd, path, text) => { mkdirSync(dirname(join(cwd, path)), { recursive: true }); writeFileSync(join(cwd, path), text); git(cwd, 'add', '-A'); git(cwd, 'commit', '-qm', path); return git(cwd, 'rev-parse', 'HEAD'); };

/** A site on GitHub (`origin`), and a workspace whose `site` folder is a job's fresh clone of it. */
function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'pulseboard-sync-')); t.after(() => rmSync(root, { recursive: true, force: true }));
  const origin = join(root, 'origin'); mkdirSync(origin); git(origin, 'init', '-q', '-b', 'main');
  commit(origin, 'observatory/check.local.mjs', 'export const pinned = 1;\n');
  commit(origin, 'observatory.lock.json', '{"installs":{"public/pulse.js":{},"docs/pulse.js":{}}}\n');
  commit(origin, 'docs/pulse.js', 'current\n');
  commit(origin, 'public/pulse.js', 'old\n');
  return { root, origin, clone: () => { rmSync(join(root, 'site'), { recursive: true, force: true }); git(root, 'clone', '-q', origin, 'site'); } };
}
function run(root, script, fakes, env = {}) {
  const result = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', `${fakes}\n${script}`], { cwd: root, encoding: 'utf8', timeout: 20000,
    env: { ...process.env, REPO: 'Chris0Jeky/Site', GITHUB_STEP_SUMMARY: 'summary.md', GITHUB_OUTPUT: join(root, 'output.txt').replaceAll('\\', '/'), ...env } });
  return { status: result.status, text: result.stdout + result.stderr };
}

test('publish stops without an answer when the site moved after prepare checked it', options, t => {
  const { root, origin, clone } = workspace(t);
  clone();
  const moves = `node() { echo "{}"; git -C site -c user.name=t -c user.email=t@example.invalid commit -q --allow-empty -m 'by site code'; }`;
  const prepared = run(root, step('Sync and run the site check (no secrets in this job)'), moves, { GITHUB_STEP_SUMMARY: join(root, 'summary.md').replaceAll('\\', '/') });
  assert.equal(prepared.status, 0, prepared.text);
  assert.equal(readFileSync(join(root, 'out/base.txt'), 'utf8').trim(), git(origin, 'rev-parse', 'HEAD'));
  const publish = () => { clone(); return run(root, step('Rebuild from data only (no site code runs here)'), 'jq() { echo "reached the report" >&2; exit 9; }'); };
  const same = publish(); assert.match(same.text, /reached the report/, 'the same commit goes on to the report');
  commit(origin, 'observatory/check.local.mjs', 'export const pinned = 2;\n');
  const moved = publish();
  assert.equal(moved.status, 0, moved.text); assert.match(moved.text, /Site moved during the sync/); assert.doesNotMatch(moved.text, /reached the report/);
  assert.equal(existsSync(join(root, 'output.txt')), false, 'no output, so every later step is skipped');
  writeFileSync(join(root, 'out/base.txt'), 'main\n'); assert.equal(publish().status, 1, 'a name is not a commit');
});

/** Pushes a sync commit on the current base, lets `during` change the site while its checks run, then runs the merge step. */
function merge(t, { ci, during = () => {}, refusals = 0, state = 'OPEN', target = 'main', atMerge = ':' }) {
  const { root, origin, clone } = workspace(t);
  clone(); const site = join(root, 'site');
  git(site, 'switch', '-qc', 'pulseboard/sdk-sync'); const head = commit(site, 'public/pulse.js', 'new\n');
  for (const [key, value] of [['user.name', 'bot'], ['user.email', 'bot@example.invalid'], ['commit.gpgsign', 'false'], ['core.autocrlf', 'false']]) git(site, 'config', key, value);
  git(site, 'push', '-q', 'origin', 'pulseboard/sdk-sync');
  writeFileSync(join(root, 'changed.txt'), 'public/pulse.js\n');
  during(origin);
  const checks = ci === 'skipped' ? 'case "$*" in *bucket*) echo 0 ;; esac' : ci ? 'case "$*" in *bucket*) echo 1 ;; esac' : 'echo "no checks reported on the branch"; return 1';
  const result = run(root, step('Merge when every check succeeds'), `sleep() { :; }\njq() { printf '%s\\n' public/pulse.js docs/pulse.js; }
    gh() { case "$1 $2" in "pr checks") ${checks} ;; "pr view") case "$*" in *"--json state,baseRefName"*) echo ${state} ${target} ;; *) echo "$HEAD" ;; esac ;; "pr merge") echo try >> ../tries.txt; [ "$(wc -l < ../tries.txt)" -gt ${refusals} ] || { ${atMerge}; return 1; }; echo done > ../merged.txt ;; esac; }
    node() { :; }
    trap '[ ! -e ../merged.txt ] || echo MERGED' EXIT`, { NUMBER: '7', HEAD: head, BASE: 'main', BRANCH: 'pulseboard/sdk-sync', SDK: '3.0.0', GITHUB_SHA: 'a'.repeat(40) });
  return { ...result, origin, head };
}

test('an unmoved site merges, with or without its own CI', options, t => {
  for (const ci of [true, 'skipped', false]) { const r = merge(t, { ci }); assert.equal(r.status, 0, r.text); assert.match(r.text, /MERGED/); }
});

test('a change to the site checker, the lock or a synced file while checks run stops the merge, even with green CI', options, t => {
  for (const path of ['observatory/check.local.mjs', 'observatory/check.mjs', 'observatory.lock.json', 'public/pulse.js', 'docs/pulse.js']) {
    const r = merge(t, { ci: true, during: origin => commit(origin, path, 'changed\n') });
    assert.equal(r.status, 1, path); assert.match(r.text, /Base changed a synced file/); assert.doesNotMatch(r.text, /MERGED/);
  }
});

test('making a synced file executable counts as a change to it', options, t => {
  const r = merge(t, { ci: true, during: origin => { git(origin, 'update-index', '--chmod=+x', 'docs/pulse.js'); git(origin, 'commit', '-qm', 'mode'); } });
  assert.equal(r.status, 1); assert.match(r.text, /Base changed a synced file/);
});

test('an unrelated change to the site merges on green CI, and stops a site whose new base nothing checked', options, t => {
  const during = origin => commit(origin, 'README.md', 'hello\n');
  const checked = merge(t, { ci: true, during }); assert.equal(checked.status, 0, checked.text); assert.match(checked.text, /MERGED/);
  for (const ci of ['skipped', false]) {
    const unchecked = merge(t, { ci, during }); assert.equal(unchecked.status, 1); assert.match(unchecked.text, /Base moved without site CI/); assert.doesNotMatch(unchecked.text, /MERGED/);
  }
});

test('a site that refuses a branch behind its base gets the same bytes replayed on the new base', options, t => {
  const during = origin => commit(origin, 'README.md', 'hello\n');
  const r = merge(t, { ci: true, during, refusals: 1 });
  assert.equal(r.status, 0, r.text); assert.match(r.text, /Base moved/); assert.match(r.text, /MERGED/);
  assert.equal(git(r.origin, 'rev-parse', 'pulseboard/sdk-sync~1'), git(r.origin, 'rev-parse', 'main'), 'the pushed branch now sits on the new base');
  assert.equal(git(r.origin, 'show', 'pulseboard/sdk-sync:public/pulse.js'), 'new');
  const overtaken = merge(t, { ci: true, refusals: 1, atMerge: "echo later > ../origin/public/pulse.js; git -C ../origin -c user.name=t -c user.email=t@example.invalid commit -qam later" });
  assert.equal(overtaken.status, 1); assert.match(overtaken.text, /Base changed a synced file/); assert.equal(git(overtaken.origin, 'show', 'main:public/pulse.js'), 'later');
  // The base moves only as the merge is refused, so the replay happens and then finds no CI for the new base.
  const atMerge = 'git -C ../origin -c user.name=t -c user.email=t@example.invalid commit -q --allow-empty -m later';
  const stuck = merge(t, { ci: false, atMerge, refusals: 1 });
  assert.equal(stuck.status, 1); assert.match(stuck.text, /No site CI after replay/); assert.doesNotMatch(stuck.text, /MERGED/);
});

test('a pull request a person pointed at another branch is not merged', options, t => {
  const r = merge(t, { ci: true, target: 'release' }); assert.equal(r.status, 1); assert.match(r.text, /Pull request retargeted/); assert.doesNotMatch(r.text, /MERGED/);
});

test('a pull request a person merged during the wait is a finished sync, not a failure', options, t => {
  const r = merge(t, { ci: true, state: 'MERGED', during: origin => commit(origin, 'public/pulse.js', 'new\n') });
  assert.equal(r.status, 0, r.text); assert.doesNotMatch(r.text, /MERGED|::error/);
});
