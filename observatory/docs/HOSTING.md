# Cloudflare deployment

Live URL: https://pulseboard-observatory.commit-atlas.workers.dev

The hosted Desk serves its UI and authenticated aggregate API from one Worker with D1.
`COLLECT_ENABLED` is the global gate: nothing is admitted unless it is `"true"` and `COLLECT_PROJECTS` parses.
Then one list per channel admits collection: `COLLECT_PROJECTS` (legacy session events, Alibi only since 2026-09-10),
`COLLECT_STAT_PROJECTS` (aggregate counts) and `COLLECT_PRODUCT_PROJECTS` (product events); the last two list every
public host since usage plan v2 (receipt below). `COLLECT_VOICE_PROJECTS` admits the player-initiated Voices channel
(`VOICES.md`; `alibi` by owner decision q-30, live since 2026-09-27: schema 5 applied and Worker `415057c9` deployed). Publishing never activates a host integration by itself. Since 2026-09-10 a
`*/15 * * * *` cron is registered to probe the seven registered public origins (status, timing and a
content marker; never page content) and run retention; the handler is proven on the edge, but see the
receipts below for whether Cloudflare has actually invoked it. Synthetic demo data stays in the
browser. Follow ROLLOUT.md before turning collection on.

From `observatory/` (use `npm.cmd` / `npx.cmd` in Windows PowerShell):

```sh
npm ci
npm test
npm run deploy:check
npm run db:local
npm run dev:worker
```

Wrangler is pinned in the lockfile. The sharp override patches the image decoder used by its
local emulator; there is no image decoder in the deployed Worker. Reassess the override when
updating Wrangler. `.wrangler/` and `.dev.vars*` are ignored.

Deployment uses the existing authorized Cloudflare login and the D1 ID in `wrangler.jsonc`:

```sh
npx wrangler whoami
npx wrangler d1 execute pulseboard-observatory --remote --file schema.sql
npx wrangler secret put READ_TOKEN
npm run deploy
```

Use a unique random token of at least 32 characters and the secret command's secure prompt.
Never put a production token in a command argument, source file, URL or PR. The live read token
belongs in an operator-controlled secret store; the browser keeps it in tab memory, or in its local storage when the owner ticks Remember (HUMAN_TODO q-26).

For the schema-2 Alibi statistics producer, migrate the existing D1 database
with `npx wrangler d1 execute pulseboard-observatory --remote --file migrations/0002-alibi-statistics.sql`
before deploying a Worker that requires schema 2. For schema 3 (per-dimension totals, #103), run
`npx wrangler d1 execute pulseboard-observatory --remote --file migrations/0003-statistics-dimensions.sql`
before deploying; it only adds `statistics_dimensions`. Rolling back to a schema-2 Worker needs
`UPDATE schema_version SET version=2 WHERE id=1 AND version=3` after the deploy, and the table stays. The migration creates only an
aggregate table and preserves historical session event rows. For schema 4 (product events, collector v4), run
`npx wrangler d1 execute pulseboard-observatory --remote --file migrations/0004-product-events.sql`
before deploying; it only adds `product_events` and its three indexes. Rolling back to a schema-3
Worker needs `UPDATE schema_version SET version=3 WHERE id=1 AND version=4` after the deploy; the
table stays, and nothing writes to it while `COLLECT_PRODUCT_PROJECTS` is empty (it was empty at schema 4's first deploy;
`wrangler.jsonc` holds the current list). For schema 5 (Voices, `VOICES.md`), run
`npx wrangler d1 execute pulseboard-observatory --remote --file migrations/0005-voices.sql`
before deploying; it only adds `voice_feedback`, `voice_survey` and their two `day` indexes. Then deploy, confirm
`/readyz` reports schema 5 and `voices: { configured: true, admitted: ["alibi"] }`, and only then release the Alibi
client that sends Voices. Rolling back to a schema-4 Worker needs
`UPDATE schema_version SET version=4 WHERE id=1 AND version=5` after the deploy; the tables stay and nothing writes to
them. To stop intake without a schema change, empty `COLLECT_VOICE_PROJECTS` and redeploy. For schema 6 (survey edit revision, #218),
run `npx wrangler d1 execute pulseboard-observatory --remote --file migrations/0006-voice-revision.sql` before
deploying; it only adds the nullable `voice_survey.revision` column, and a second run fails on that column without
changing anything. Rolling back to a schema-5 Worker needs `UPDATE schema_version SET version=5 WHERE id=1 AND version=6`
after the deploy. The #112 statistics cleanup (`STATISTICS_PRECISION.md`) accepts schema 5 or 6, so it can run before or after
this migration.
Aggregate retention stays 14 days (`AGGREGATE_RETENTION_DAYS` in `src/statistics.mjs`) until no deployed
host shows the old 14-day statistics notice; raising it to 400 is its own reviewed change. Deploy the schema-4 Worker only together with a Desk that accepts
`pulseboard.statistics/4`: the Desk and the Worker ship from the same build, and a Desk that still
validates `/3` refuses the Usage read. Confirm `/readyz`
returns the schema the deployed Worker expects (2 for the 0002 build, 3 since #103, 4 since collector v4, 5 since Voices, 6 since #218). The `/v1/collect-stat/<id>` route is
disabled for every id not listed in `COLLECT_STAT_PROJECTS` (an exact comma list since #102; it was exactly `alibi` before). Production now
admits that project following issue #89's browser, notice and opt-out checks;
the deployment and first accepted payload are recorded below. Alibi's client
deployment is a separate release step.
If the Worker must be rolled back to a schema-1 build, first remove
`COLLECT_STAT_PROJECTS`, stop the statistics consumer, and deploy the prior
Worker. Its old readiness check expects version 1, so run
`UPDATE schema_version SET version=1 WHERE id=1 AND version IN (2,3)` against this D1
database as the final rollback step and confirm `/readyz` returns 200. Leave
the additive `statistics` table in place for forward recovery; do not drop it
or delete historical event rows. The rollback was exercised on scratch D1 and
the disposable preview Worker on 2026-09-25; production rollback was not exercised.

## 2026-09-25: Alibi aggregate producer preview

Scratch D1 was migrated from schema 1 to 2 without dropping historical events.
Preview Worker version `c0ff3f29-c167-4424-b6c4-73685b9743dc` ran with
`COLLECT_STAT_PROJECTS=alibi`; `/readyz` returned 200/schema 2 and unauthenticated
`/v1/portfolio` returned 401. One synthetic two-count Alibi POST returned 202;
scratch D1 held exactly one aggregate row with `n=2`. An identifier-bearing
payload returned 400 and a foreign Origin returned 403. No real player event
was sent. The preview's aggregate budget-exhaustion path was not exercised;
local SQLite tests cover both sides of that transaction.

For rollback proof, the scratch schema marker was set to 1. The new Worker
reported 503 readiness as expected. The previous main Worker was deployed to
the preview as version `8388a892-4d5e-433d-9b96-c8a48fb119c6`; its readiness
returned 200/schema 1 and the new route returned 404. The two aggregate counts
and seven pre-existing raw event rows were still present in scratch D1. The
preview Worker was then deleted (`/healthz` 404), and the additive migration
restored scratch's schema marker to 2. The live production Worker and D1 were
not changed by this proof.

Production cutover later on 2026-09-25: PR #90 merged as `717a0580aa97c69c1657215ab5880a9f1520d3ee`.
The additive migration moved production D1 from schema 1 to 2 before Worker
version `6c521e83-3907-4e94-885e-c46cff517d17` was deployed. Actual HTTPS
`/healthz` and `/readyz` returned 200 (schema 2), unauthenticated
`/v1/portfolio` returned 401, and a synthetic statistics POST returned 503.
`COLLECT_STAT_PROJECTS` was unset at this cutover; the Alibi player still used
explicit opt-in. No public default or production statistics collection was activated then.

The aggregate reader and 14-UTC-date retention fix were deployed from merged
`main` on 2026-09-25 as Worker version
`76ab45a7-fe14-4156-b608-08770c0d3992`. A production Wrangler dry run
passed; live `/healthz` and `/readyz` returned 200 and unauthenticated
`/v1/statistics/alibi` returned 401. `COLLECT_STAT_PROJECTS` was still unset
at that deployment, so the public default and statistics admission were off. The aggregate
read model is separate from the legacy opt-in portfolio.

The production statistics admission switch was deployed later on 2026-09-25
from merged `main` as Worker version `51871cc3-75ef-40e8-80b8-3e4bb0336cb0`,
with `COLLECT_STAT_PROJECTS=alibi`. Actual hosted responses were `/healthz`
200, `/readyz` 200 with schema 2, and unauthenticated
`/v1/statistics/alibi` 401. An identifier-bearing aggregate POST returned 400,
a wrong-Origin POST returned 403, and one valid Alibi aggregate POST returned
202. That last admission inserted one **synthetic QA** count for
`page.view` / `home` / `unattributed` / `n=1` in the production statistics
table; it is not a player visit. The Alibi default-on client was not yet
deployed at this collector checkpoint.

The consumer subsequently deployed as [Alibi 0.12.0](https://github.com/Chris0Jeky/Alibi/releases/tag/v0.12.0)
from merge commit `0ebe3541837561a3f12da373ccfe266dc6a2260e`, Cloudflare
Worker version `8edf7ab7-a92e-4963-be7a-d1bebcd68fe8`. A disposable hosted
Chromium visit saw the notice open with Usage sharing on, received 202 for one
aggregate-only `page.view` / `home` / `0.12.0` / `n=1`, persisted an explicit
off choice, and sent no additional count after navigation. This added a second
synthetic QA count to production statistics. The separate Sites fallback runs
the same Alibi release but does not collect. The Alibi receipt PR records both
origins' HTTP and offline/save acceptance. Alibi's physical-device checks
remain open; the statistical-purpose exception and international applicability
remain subject to the product-specific review described in `ENGINEERING.md`.

## Site sync

`.github/workflows/sync-sites.yml` keeps each site's installed SDK copy in step with `main` (owner decision
2026-09-27, HUMAN_TODO q-29). It runs after a `main` push that changes the SDK, `src/projects.mjs`, the
builders or the host checker, daily at 06:41 UTC, and on demand. For each site in its matrix it runs
`observatory/adapters/sync-hosts.mjs`, which rebuilds every install listed in the site's `observatory.lock.json`,
updates the lock's hashes and SDK version, refreshes a *generated* `observatory/check.mjs` only when the new one
passes there (hand-written checkers are never touched), and runs the site's own check.

It runs as two jobs per site. `prepare` has no secrets and is the only place the site's own code runs; it hands on
only two booleans (did the site check pass, did a refreshed generated checker pass) and the commit they are about,
which `publish` only compares. `publish` holds `SITES_TOKEN`,
runs no site code and trusts no file from `prepare`: it rebuilds every byte itself with `sync-hosts.mjs --no-run` on a
fresh clone, reading the site's lock as data and refusing dot-folders and symlinked paths. It finds a person's
commits on the sync branch through the compare API (author and committer) and pushes with a lease, so it never
replaces their work. A forged boolean can at most auto-merge Pulseboard-generated files, and only when every check on
the site passes.

- Changes go to one `pulseboard/sdk-sync` pull request per site. It merges itself (merge commit) after the
  three-minute floor when the diff stays inside the lock's files, the site check passes and every GitHub Actions
  run on its head succeeds (or does not apply). Otherwise it is titled `[needs a person]` and stays open with the reason.
- The site check answers for one commit, which `prepare` hands on with its report. If the site has moved by the time
  `publish` clones it, nothing is published and the run says so; the next run checks the new commit. If it moves while
  its CI runs, the merge stops when the lock, the site's checker or a synced file changed, and on a site where no
  CI check passed whatever changed (#19). A move in the seconds between that look and the merge itself is not caught.
- A site whose check reads its built output is marked `build: true` in the prepare matrix (Alibi): the job writes
  the synced files, runs `npm ci` and `npm run build` there, and then runs the check.
- Every site's checker reads the SDK version from its lock (major 3 only) since 2026-09-27 (Alibi #414 and the
  matching pull requests in the other sites), so a minor or patch SDK release needs no edit in any site; a new
  major reaches every site as a `[needs a person]` pull request.
- A site that requires resolved conversations (MDviewer) keeps a sync pull request open while any review thread,
  a bot's included, is unresolved; a person or agent triages it and merges.
- It needs the `SITES_TOKEN` secret; without it every publish job skips with a notice. Since 2026-09-27 the token
  covers all of the owner's repositories (owner's choice, HUMAN_TODO q-29), so adding a site means adding its
  repository to both matrices in the workflow. A run that ends `skipped` or `neutral` on the site (a workflow that
  does not apply to the pull request) does not block the merge; any other non-success does.

## Automatic deploys

`.github/workflows/deploy-observatory.yml` deploys the production Worker after every push to `main` that touches
`observatory/` (merges included), and on demand from the Actions tab. It runs `npm ci` and `npm test`, checks the
production schema, runs `npx wrangler deploy --env=""`, then checks `/readyz` with `scripts/check-readyz.mjs`;
the run summary names the new version.

- It needs the `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` repository secrets. The account id was set on
  2026-09-27; the owner set the token the same day (HUMAN_TODO q-27). Without both, the job skips with a notice.
- It deploys only what the head of `main` holds in `observatory/`: a manual run from another branch, or a run whose
  commit `main` has since changed inside `observatory/`, skips (the newer commit has its own run). A run that `main`
  moved past with unrelated commits still deploys, because its observatory files are the same.
- Before deploying it reads `schema_version` from production D1 and stops unless it equals `SCHEMA_VERSION` in
  `src/worker.mjs`. After a schema change, apply the migration by hand first, then re-run the workflow. Security
  Watch tables (`watch/schema.sql`) are not versioned this way; apply them by hand before turning Watch on.
- Post-deploy acceptance requires `ready: true`, the exported `SCHEMA_VERSION`, and the `collection.enabled` value,
  configured fields and admitted lists matching the Worker's interpretation of the top-level production `vars`
  in `wrangler.jsonc` (not preview), no invalid collection ids, and no unconfigured probes. Only the exact string
  `"true"` enables collection; otherwise all admitted lists are empty, even when configured lists remain set.
  Omitted channel vars are unconfigured/empty. Lists compare as sets. The CLI also accepts a saved JSON file:
  `node scripts/check-readyz.mjs readyz.json` from `observatory/`, or reads JSON from stdin without an argument.
  If acceptance fails after retries, the job reports the problems in an error annotation and the step summary;
  roll back with `npx wrangler rollback` (see the rollback limits in the usage plan v2 receipt below).
- Admission lists in `wrangler.jsonc` still change only by owner decision; the workflow deploys whatever `main` holds.

## Backup and restore

**Not rehearsed on production yet** (written 2026-12-23; the machine that wrote it has no Wrangler login). The export,
load and count steps were run against a local database only. Write each drill's date and both rows of counts here.

D1 Time Travel is the backup: always on, nothing to set up, and it goes back 7 days on Workers Free or 30 on Paid.
It rewinds the same database in place; it cannot open a copy. All commands run from `observatory/`.

**If data is lost or damaged:**

1. Note the time just before the damage, in UTC, and look up that point. This changes nothing:
   `npx wrangler d1 time-travel info pulseboard-observatory --timestamp="2026-12-23T08:00:00Z"`
2. Restore it. Everything written after that point is lost, and reads fail while it runs, so get the owner's yes first:
   `npx wrangler d1 time-travel restore pulseboard-observatory --timestamp="2026-12-23T08:00:00Z"`
3. Keep the bookmark it prints: restoring to that bookmark undoes the restore.
4. Check that `/readyz` answers 200 with the schema the Worker expects. A restore to before a migration also rewinds
   the schema, so apply that migration again. Retention runs on the next 15-minute tick.

**Drill, every 90 days, about ten minutes.** Production is only read, but an export blocks other requests while it
runs, so pick a quiet hour. The file holds players' written feedback: keep it outside the repository and any synced
folder, and delete it at the end.

1. Count production's rows. Use `--command` as written: with `--remote --file`, Wrangler runs an import, which takes the
   database offline and prints no rows.

   ```sh
   npx wrangler d1 execute pulseboard-observatory --remote --env="" --command "SELECT (SELECT version FROM schema_version WHERE id=1) AS schema, (SELECT COUNT(*) FROM events) AS events, (SELECT COUNT(*) FROM statistics) AS statistics, (SELECT COUNT(*) FROM statistics_dimensions) AS dimensions, (SELECT COUNT(*) FROM product_events) AS product_events, (SELECT COUNT(*) FROM voice_feedback) AS feedback, (SELECT COUNT(*) FROM voice_survey) AS surveys, (SELECT COUNT(*) FROM probe_history) AS probe_history"
   ```
2. `npx wrangler d1 export pulseboard-observatory --remote --env="" --output <temp folder>/pulseboard.sql`
3. `npx wrangler d1 execute pulseboard-observatory --local --persist-to <temp folder>/restored --file <temp folder>/pulseboard.sql`
4. Run the command from step 1 on the copy: replace `--remote --env=""` with `--local --persist-to <temp folder>/restored`.
5. Compare the two rows. `schema` must match; the counts may differ only by what arrived between steps 1 and 2.
6. Rehearse the rewind on the scratch database, never on production: add `--env preview` and use
   `pulseboard-observatory-scratch` in the restore commands above, after writing one row you expect to disappear.
7. Delete the temp folder.

**Worker rollback** is separate: `npx wrangler rollback` puts back the previous Worker and its files but never touches
D1. It has not been exercised on production either; the schema limits are in the usage plan v2 receipt below.

## Summary keys: a narrow key for each estate console

Each computer that runs the estate console has its own optional Worker secret of at least 32 characters:
`SUMMARY_READ_TOKEN` for the laptop, `SUMMARY_READ_TOKEN_DESKTOP` for the desktop. Each opens `GET /v1/summary` (site
checks, page views and the Desk's alerts) and nothing else; every other read still needs `READ_TOKEN`, which none of the
steps below read or change. Replacing or revoking one leaves the other working. A third computer needs a name in
`SUMMARY_KEYS` (`src/worker.mjs`), in the workflow below and in the console's program.

One program makes, replaces and revokes them: `pulseboard-key` in the estate-console repository, run on the computer and
under the Windows account the console runs as. It picks the secret by the computer's name and refuses a computer it does not
know. It needs `gh` signed in with write access to this repository, and no Cloudflare sign-in. It never prints the value.
A console from before there was a key per computer cannot say whose key to set, so GitHub refuses its run and the Worker is unchanged:
update the console first.

- **Make or replace:** `py -3 -m estate_console pulseboard-key make`. It makes a random value in memory, pipes it to the
  repository secret with this computer's name for it and starts the "Set summary key" workflow
  (`.github/workflows/set-summary-key.yml`, by hand and on `main` only), which pipes it to the Worker. Once the Worker
  answers 200 on `/v1/summary` and 401 on `/v1/portfolio`, it stores the value in the Windows vault. The old key stops
  working at the switch.
- **The repository secret does not stay.** The program deletes it when it ends, also after a failure, so the value lives
  only in the Worker and the vault. The workflow alone therefore fails with "No summary key" and changes nothing.
- **Revoke:** `py -3 -m estate_console pulseboard-key revoke`. The Worker gets a random value that nobody keeps, and the
  vault entry goes. With a Cloudflare sign-in, `npx wrangler secret delete <name> --env=""` does the same for the
  Worker.
- **After `npx wrangler rollback`:** an older Worker version brings back the secret it had, so a replaced or revoked key
  can work again. Wrangler refuses to change a secret while the latest version is not the deployed one (error 10215), so
  first merge a fix or a revert into `main`, which deploys by itself, then run `make` or `revoke` once more on each
  computer whose key changed since the restored version. Until both are done the old key opens the summary. Starting
  "Deploy observatory" by hand deploys the head of `main` and so undoes the rollback: only once `main` is good. Not
  rehearsed.

## Read token: rotate, copy, recover

The read token is the password to the hosted Desk's private data. The owner lets agents rotate it
(2026-09-26). It was last rotated on 2026-09-26 from Kraspyon; every copy saved before then no longer
works. Two scripts in `observatory/scripts/` do everything, in Windows PowerShell 5.1 or later:

1. **Rotate** (new token, old ones stop working):
   `powershell -NoProfile -ExecutionPolicy Bypass -File observatory\scripts\rotate-read-token.ps1`.
   It needs Node and a Wrangler login (`cd observatory; npx.cmd wrangler whoami`; if not logged in, run
   `npx.cmd wrangler login`; in PowerShell use `npx.cmd`, because the `npx.ps1` shim can be blocked). It generates a random token, saves it encrypted for your Windows user at
   `%LOCALAPPDATA%\Pulseboard\read-token.dpapi` (the old file is kept as `.previous`), pipes it to
   `npx wrangler secret put READ_TOKEN --env=""`, and checks that the hosted Worker answers 200 with
   the new token and 401 without one. It never prints the token.
2. **Copy** (to paste into the Desk's **Connect data**):
   `powershell -NoProfile -ExecutionPolicy Bypass -File observatory\scripts\copy-read-token.ps1`.
   It clears the clipboard when you press Enter or after two minutes (Windows clipboard history, Win+V,
   keeps its own copy if you have it turned on).

Another machine: a DPAPI file only opens for the Windows user that wrote it, so it cannot be copied.
Either rotate on the new machine (logging the others out), or keep the token in a password manager
and paste it from there. On Linux or macOS, generate the token into a file only you can read, save
it in your password manager, then install it from that file, then delete the file:
`umask 077; openssl rand -base64 32 | tr -d '=+/' > ~/.pulseboard-token`, copy it into the password
manager, `npx wrangler secret put READ_TOKEN --env="" < ~/.pulseboard-token`, `rm ~/.pulseboard-token`.
A lost token is not a problem: rotate again.

## Verified 2026-09-10

- Worker version `9191b425-38a6-4174-8b97-7674188b9d20`; startup 7 ms, upload 23.34 KiB.
- D1 schema 1, remote database 65,536 bytes, zero events and zero probes after browser checks.
- 125 unit tests; 13 browser checks against both localhost and the hosted HTTPS URL, zero
  CSP violations, page errors or console errors. Initial authenticated reads use the real D1
  database; later failure scenarios are mocked by the gate.
- Wrangler dry run and local/remote schema application passed. Dependency audit: zero findings.
- Local workerd starts successfully through `src/entry.mjs` (default handler only); `/`,
  `/healthz` and `/readyz` return 200, and unauthenticated `/v1/portfolio` returns 401.
  The same API statuses were verified on the hosted Worker. Python urllib's default user agent
  was refused by Cloudflare's edge (1010); Node fetch and Chromium reach the service successfully.
- Shared harness audit and static Codex adapter checks pass. The full doctor has one environmental
  failure: its bare `codex` command resolves an unsigned PowerShell shim; `codex.cmd --version`
  succeeds (0.153.4). Runtime `/hooks` trust is not proven by these checks.
  Follow-ups: [doctor Windows shim](https://github.com/Chris0Jeky/agent-harness/issues/276) and
  [canonical estate/map reconciliation](https://github.com/Chris0Jeky/claude-config/issues/211).

## Verified 2026-09-10, later the same day: probes and the admission gate

- Running the scheduled handler on local workerd (`npx wrangler dev --test-scheduled`, `GET /__scheduled`)
  first showed every probe with status 0 after about a millisecond: Workers' fetch rejects
  `redirect: 'error'` before sending anything. With `redirect: 'manual'` all seven targets returned
  200 with their markers (80–680 ms), reached `up` on the second tick, and the seeded event, budget
  and probe-history rows older than their windows were deleted while the tick's own rows survived.
  A unit test now pins the redirect mode; `npm test` is 128 passing with the service-binding and limitations tests below.
- Preview Worker `pulseboard-observatory-preview` (versions `c16b877b…` then `f7d1fd4c…` with every
  `dailyLimit` set to 1 for that deploy only) against scratch D1 `pulseboard-observatory-scratch`
  (`75c78861-b347-4b03-8a02-7cd9a9e13bb0`), collection on, no cron. `tests/hosted-admission.mjs`
  results: mdviewer one event → 202, identical batch again → 202 with one `events` row and `used` 2;
  commitatlas two events on a fresh day → 429 with `Retry-After: 3600`, no `budget` row and no
  events; alibi one event → 202 then 429; mdviewer over budget → 429. So `INSERT … RETURNING` inside
  `batch()` behaves on hosted D1 as it does on `node:sqlite` for both the insert and the
  `ON CONFLICT` branch. The preview Worker was deleted afterwards; the scratch database stays for
  the next run.
- Deployed routes `/`, `/dashboard.mjs` carry the CSP, `Cache-Control: no-store`,
  `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff` and
  `Cross-Origin-Resource-Policy: same-origin`; `/healthz` carries the JSON subset.
- Production Worker version `a400ed3d…` deployed with the cron trigger and the redirect fix. Triggering
  the handler on the edge (`wrangler dev --remote --test-scheduled`) then showed a second hosted-only
  fault: `commit-atlas` and `alibi-after-hours-preview` answered 404 `error code: 1042`, because a
  Worker cannot fetch another Worker on the same account through its public hostname. Those two
  probes now go through service bindings (`wrangler.jsonc` `services`, `probe.binding` in the
  registry); version `36240a08-5e20-4aa9-9add-02c55b149ba6` carries that, and an edge-triggered run
  returned 200 with markers for all seven targets (16–380 ms). The two bound readings prove the
  application answers, not its public edge; the canary below owns that path.
- **No unattended cron tick was observed.** Between the first cron deploy (14:43Z) and 16:00Z the
  `*/15` schedule should have fired five times; `probe_history` gained rows only from the two
  edge-triggered runs, and a `wrangler tail` connected across 15:45Z saw no invocation. A throwaway
  Worker with a `* * * * *` schedule writing to the scratch database (`pulseboard-cron-debug`,
  deleted afterwards) wrote nothing in fifteen minutes either, so the fault is not this Worker's shape.
  Cloudflare's status page explains it: incident
  [sjs8s0q2x4hw](https://www.cloudflarestatus.com/incidents/sjs8s0q2x4hw), "Workers Cron Triggers
  degraded", open since 2026-09-09 19:17Z: "Cron Triggers may not execute or may be delayed …
  updates to Cron Triggers may take some time to take effect." The cron stays registered and needs
  no change; confirming the first unattended tick once the incident resolves is tracked as an agent
  follow-up. Until then the Desk shows every probe as `unknown` or `stale` and the GitHub canary is the
  only unattended monitor. **Superseded 2026-09-26:** unattended ticks run (receipt below, #43 closed).
- `.github/workflows/collector-canary.yml` checks `/healthz`, `/readyz`, the closed
  `/v1/portfolio` and the Desk page's security headers from GitHub's runners at :07 and :37 each
  hour; a red run is the only
  out-of-band signal today.

## Activation 2026-09-10: Alibi pilot

Owner decision (HUMAN_TODO q-7): "pilot Alibi, notice approved"; the account was confirmed on the
free plan (q-6) and GitHub failure notifications are on (q-8). Version
`1f8553ae…` deployed the top-level `COLLECT_ENABLED: "true"`; the review of Pulseboard#45 pointed out that
the global switch alone would admit forged events for every registered origin, so the Worker now also
requires the project id in `COLLECT_PROJECTS` (`"alibi"`): version `a40b5c40-670b-47f4-a33f-b21e2c47c662`
carries that, and a POST with the registered `Origin` of mdviewer or commitatlas answered 503 while Alibi's
answered 400 for an empty batch (route open, contract enforced).
`/v1/collect/alibi` still answers 403 without the registered `Origin` and 204 to Alibi's preflight; every
other host artifact keeps an empty endpoint, so only Alibi can send once its PR (Chris0Jeky/Alibi#83)
ships with the endpoint and the collector origin in its CSP.
The player-facing consent text is the adapter's own: "Usage sharing" / "Optional: share a small set
of action counts with pulseboard-observatory.commit-atlas.workers.dev. No document text, filenames,
form values or browsing history is sent. Raw events expire after 14 days. Your choice lasts 90 days on
this browser." Receipts, 2026-09-10 18:00–18:11Z, Alibi 0.11.1 (Chris0Jeky/Alibi#83, Worker version `38a1ca89…`):

- The hosted page carries the collector origin in its CSP `connect-src`; the adapter ships as a
  separate online-only asset (`assets/observatory.cedd32490510.js`, byte-identical to the lock) loaded
  after the page's `load` event, so Alibi's initial-JavaScript and offline-shell budgets are untouched.
- Real browser: ticking **Usage sharing** produced the first admitted event, `page.view` / `home` /
  `unattributed`, at 18:03:56Z; `budget.used` 1. The first POST took 5.4 s on a cold path and hit the
  adapter's 5 s abort, so the client counted a failure while the collector had admitted the row
  (#32 item 7). A reload sent a second `page.view` in about 1 s: collector total 2, two distinct
  page sessions, `used` 2. Unticking stored `allow: false`; a further reload made no collect request
  and the total stayed at 2. Every other registered project still answers 503.
- The Desk therefore shows Alibi with two opted-in page sessions and every probe still `unknown`
  or `stale` until Cloudflare's cron incident clears (#43). (Resolved: see the 2026-09-26 cron receipt.)

Check `/healthz` and `/readyz`, confirm unauthenticated `/v1/portfolio` returns 401, then use
the Desk's Connect control with the read token. Run `tests/desk-browser.py --origin <url>` with
`READ_TOKEN` in the process environment to prove HTTPS assets, CSP and interactions. That gate
also uses mocked failure scenarios; it does not prove live collection admission, which is what
the preview run above did. Collection is on for the projects in `COLLECT_PROJECTS` only (q-7 decided Alibi).

This deployment uses only Workers and D1, with no paid-plan upgrade. Free-plan limits and
account-wide usage still apply; consult the official [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/)
and [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) before activation.
The OAuth token used here cannot read account subscriptions (403), so account plan identity
and spending notifications require the owner's dashboard check.

## GitHub evidence token (q-9, decided 2026-09-22)

The owner chose Alibi as the first mapped project and approved a token. The mapping ships in
`src/github-map.mjs` (revision 2: repository `1360756863`, workflow `352677495` = `.github/workflows/check.yml`
on `main`, the latest 5 releases, no deployment environment). Creating the token and setting the secret are
owner actions; no agent holds either.

1. Create a fine-grained personal access token: resource owner `Chris0Jeky`, repository access "Only select
   repositories" with `Alibi` alone, permissions **Actions: read** and **Contents: read** (Metadata: read is
   added automatically), and a short expiry (90 days or less). Nothing else.
2. Local Desk: export `GITHUB_EVIDENCE_TOKEN` in the foreground shell before `node src/local.mjs`. The banner
   says whether the connector was built; the token is never printed.
3. Hosted Desk: the Worker deployed on 2026-09-10 predates `/v1/github-evidence`, so deploy current `main`
   first (`npx wrangler deploy --dry-run`, then `npx wrangler deploy`), then run
   `npx wrangler secret put GITHUB_EVIDENCE_TOKEN` and paste the token at the prompt (never on the command
   line). Rotate with the same command; remove with `npx wrangler secret delete GITHUB_EVIDENCE_TOKEN`.
4. Check: open the Alibi dossier, press **Read workflow evidence**. Expect the `check.yml` row as `passing`,
   `failing` or `pending` with a run id and head SHA, and releases as `observed`. If every item reads
   `unavailable/network` on the hosted Worker only, the edge rejected the fetch option set: record it in #20
   and remove the secret; it can never read as a false pass.

### First live reading, 2026-09-23

- Worker version `1d071326-6c6d-4594-83a8-c5ea2d5865bb` deployed from `main` at `93b73ed` (previous
  `a40b5c40…`, per `wrangler deployments list`). Schema and bindings unchanged; `/healthz` and `/readyz` 200,
  `/v1/portfolio` and `/v1/github-evidence` 401 without the read token.
- `GITHUB_EVIDENCE_TOKEN` set by the owner (fine-grained, `Chris0Jeky/Alibi` only, Actions and Contents read).
- Authenticated `GET /v1/github-evidence?project=alibi`: `configuration: ready`, repository `observed`;
  `check.yml` on `main` `passing` (run 35794927343, attempt 1, head `9a35ff1`); releases `observed`
  (v0.11.4, v0.11.3, v0.11.2, v0.11.1, v0.11.0). No item read `unavailable/network`, so the edge accepts
  the fetch option set.
- The same portfolio read showed Alibi admitted with its probe `up` but zero events over 7 days: live Alibi
  serves 0.11.5 and its served artifact (`assets/observatory.742e8aa3bb5e.js`) lists `0.11.5`, so the client sent
  `release: "0.11.5"`, which the closed release allowlist did not list: every consented event from the current
  release was rejected. #71 added `0.11.5`; Worker version `d76f3d16-6a34-4b8c-bca1-ba47009b5701` deployed it from `main` at
  `60e7880` the same day (`/healthz`, `/readyz` 200; `/v1/portfolio` 401 unauthenticated). A consented
  production event from 0.11.5 has not been observed yet.

### `puzzle.failed` admitted, 2026-09-23 (q-11)

- #63 merged as `f53420b`: Alibi registers `puzzle.failed` and the named operation `puzzle.solve` v1.
- Admission gate on a preview Worker (`pulseboard-observatory-preview`, scratch D1, version `3554a37b…`): one Alibi
  batch with the registered `Origin`, release `0.11.5`, route `puzzle` and `puzzle.started`, `hint.requested`,
  `puzzle.failed`, `puzzle.started`, `puzzle.completed` → 202; an unregistered event name → 400 `contract`; an
  unregistered release → 400 `contract`. The preview was deleted afterwards (`/healthz` 404).
- Production Worker version `eda4e81d-70f2-4731-95ce-f8be1362315f` deployed from `f53420b`; bindings unchanged
  (`COLLECT_ENABLED` `"true"`, `COLLECT_PROJECTS` `"alibi"`). `/healthz`, `/readyz` 200; `/v1/portfolio` 401
  unauthenticated and 200 with the read token, where Alibi carries `puzzle.solve` v1 with zero attempts, so the
  operation query runs on the production database. Rollback goes to `d76f3d16…`.
- Alibi's host artifact was regenerated with `puzzle.failed` and journey hooks (Chris0Jeky/Alibi#183, merged
  `a3b48da`) and deployed to `alibi-after-hours-preview` as Worker version `3d83bc77…`: the served
  `assets/observatory.1e4e10824d07.js` lists `puzzle.failed` and `0.11.5`, and 291/291 public files match the
  build. No consented production journey event has been observed yet.

### Usage view deployed, 2026-09-26

- #100 merged as `2bd2bcd`: statistics reader schema 2 (route, release and per-day event totals) and the Desk's Usage view.
- Production Worker version `5bb0321e-a80a-47ab-bba1-06cd57318fa2` deployed from `2bd2bcd` on Kraspyon. Bindings and schema are unchanged (`COLLECT_ENABLED` `"true"`, `COLLECT_PROJECTS` and `COLLECT_STAT_PROJECTS` `"alibi"`, D1 schema 2). `/healthz` and `/readyz` return 200, `/desk-usage.mjs` 200, and `/v1/statistics/alibi` 401 unauthenticated. Rollback goes to `51871cc3…`.
- Not verified at the time: an authenticated hosted read, because this machine's token copy was stale. Closed on 2026-09-26: after the rotation below, `/v1/statistics/alibi?days=14` returned 200 with schema 3 and 4 counts.
- #110 merged as `934f29f` (per-project statistics routes; statistics admission separated from `COLLECT_PROJECTS`) and deployed as Worker version `bffba8a7-d066-46a8-887a-bf1c916f2648`. Bindings are unchanged. `/readyz` returns 200 with `"statistics":{"configured":true,"admitted":["alibi"]}`, and `/v1/statistics/alibi` and `/v1/statistics/mdviewer` both return 401 unauthenticated. Rollback goes to `5bb0321e…`.

### Schema 3 dimension gate on preview, 2026-09-26 (#103)

- Scratch D1 `pulseboard-observatory-scratch` went from schema 2 to 3 with `migrations/0002-alibi-statistics.sql` (no-op) and then `0003-statistics-dimensions.sql`.
- Preview Worker `a50d8201-df7a-4b2e-a2f7-456988df34b1` from `feat/usage-dimensions`. `/readyz` returned 200, schema 3.
- Alibi-origin requests: a v2 batch with context `desktop/direct/new` and two counts returned 202; a v1 batch with one count (the live embed's shape) returned 202; a v2 batch with `device: phone` returned 400.
- Scratch rows afterwards: `country GB 3`, taken from Cloudflare's edge country with no IP read; `device desktop 2 / unknown 1`, `source direct 2 / unknown 1`, `visit new 2 / unknown 1`. Every dimension sums to the three admitted counts.
- The preview Worker was deleted afterwards (`/healthz` 404). Production D1 is not migrated yet; that happens at deploy time, after merge.

### Schema 3 in production, 2026-09-26 (#111)

- #111 merged as `38164bf`. Production D1 was migrated with `migrations/0003-statistics-dimensions.sql` (additive, and `statistics_dimensions` is `WITHOUT ROWID`, confirmed in `sqlite_master`). Worker version `9a9fcfac-4d4c-4ca2-9d5c-e14264a2088b` was deployed from `38164bf` right after. `/healthz` and `/readyz` return 200, schema 3, statistics admitted `["alibi"]`.
- At deploy time, production `statistics` held 3 rows and 4 counts, including earlier QA counts. The live Alibi embed still posts v1 batches, so its device, source and visit read `unknown` until slice 3 (#104). The country is recorded from the edge from now on.
- Rollback: check out `859adb2` (the #109 merge: schema 2, and it admits Alibi 0.13.0), run `npx wrangler deploy` from `observatory/`, then `UPDATE schema_version SET version=2 WHERE id=1 AND version=3`. The table stays. Do not roll back to `bffba8a7…`: it was built before #109, so it rejects every Alibi 0.13.0 batch with a 400 `contract` response.

### Unattended cron ticks confirmed, 2026-09-26 (#43)

- Read-only query on production D1 (`npx wrangler d1 execute pulseboard-observatory --remote --command`
  grouping `probe_history` by project) at about 20:20Z: 1,538 rows for each of the seven origins, first
  2026-09-10 15:18:32Z, last 2026-09-26 20:15:31Z. That is about 96 ticks a day, which is what `*/15`
  produces, so the scheduled handler runs without manual triggers. Probe history keeps 30 days, so the
  count stops rising once retention catches up. #43 is closed.

### Alibi 0.14.1 registered and Alibi product events admitted in config, 2026-09-26 (deployed, see below)

- `src/alibi-releases.mjs` lists `0.14.1` after `0.14.0`, which was already registered. 0.14.1 is the
  first Alibi release on SDK 3.1 (`observatory/pulseboard.js`, Chris0Jeky/Alibi#391). Rebuilt from the
  registering commit with `node adapters/build-sdk.mjs alibi <root> observatory/pulseboard.js 0.14.1`,
  the artifact's SHA-256 is `902e40ecc209bcf88dc9d8faec2c8002791a5d1f677bdadcdb3bc250144d3446`. That
  matches the lock in #391.
- Production `COLLECT_PRODUCT_PROJECTS` becomes `portfolio,alibi,commitatlas,idleharbor` and
  `COLLECT_STAT_PROJECTS` becomes `alibi,portfolio,commitatlas,idleharbor` (owner decisions q-13, q-20, q-21).
  CommitAtlas and IdleHarbor are admitted because their SDK 3.1 installs merged and published
  (Chris0Jeky/CommitAtlas#247, deployed by its Deploy workflow; Chris0Jeky/IdleHarbor#88 on GitHub Pages).
  The preview environment still admits none.
- History: at the time of writing, neither change was live until the Worker was deployed. Both went live in Worker
  `2b1f13f8` (receipt below), before Alibi 0.14.1 was published.

### Usage plan v2 in production, 2026-09-26 to 27 (#115 to #135)

Every Worker below was deployed from `main` on Kraspyon with `npx wrangler deploy` after `npm test` passed; each
later version supersedes the previous one. Rollback limits: going back to the previous row is safe only within
schema 4 (from `0c76dd15` on). Rolling back past `1b81b7fa` returns to schema 3 and needs the `schema_version`
reset above. Never roll back below `2b1f13f8` once Alibi 0.14.1 is live: older Workers do not register 0.14.1 and
return 400 `contract` for every 0.14.1 batch.

| Worker | From | What went live |
|---|---|---|
| `1b81b7fa` | #117 | Schema 4 (`migrations/0004-product-events.sql` applied to production D1 first), collect-stat v3, `/v1/product`, `/v1/consent`, reads `statistics/4` and `product/1` |
| `0c76dd15` | #125 | Exits and vitals caps with truncation flags (with the matching Desk) |
| `6735ac3b` | #39 | Security Watch code, `WATCH_ENABLED` false; `watch/schema.sql` applied to production D1 so the cron cleanup finds its tables |
| `33a26c29` | #129 | Referrer platform allowlist enforced on the server |
| `4c49ed57` | #128 | Portfolio admitted to counts and product events |
| `2b1f13f8` | #132 | Alibi 0.14.1 registered; Alibi, CommitAtlas, IdleHarbor admitted to product events; CommitAtlas, IdleHarbor to counts |
| `ce5a2d00` | #133 | Campaign allowlist enforced on the server (no project registers campaigns yet, so every tag reads `other`) |
| `10669420` | #135 | Developer Lens and WealthLens admitted |
| `dbe69053` | #136 | MDviewer admitted |
| `909648c8` | #140, #141 | Desk clarity pass: readable type and colours, page guides, plain labels (UI only; no data or contract change) |
| `2f95ea1b` | #142 | Plain-language alerts; the session-pilot note no longer tells the owner to admit sites already measured (UI only) |
| `d2601f1c` | #144, #145 | Plain Connections page and site details; the Desk remembers the read token on the browser (HUMAN_TODO q-26) |
| `4115316c` | #147 | Outcome counts labelled finished or failed (UI only); the last manual deploy |
| `6900768e` | #146 | First automatic deploy (Actions run 36282730847): schema 4 checked, `/readyz` ready. Later deploys are in the Actions history, not this table |

- `/readyz` after `10669420`: 200, schema 4, statistics and product both admitting `alibi, portfolio, commitatlas,
  idleharbor, developer-lens, wealthlens`. `COLLECT_PROJECTS` (legacy session events) stays `alibi`.
- Live Portfolio check (in-app browser, a real visit, no bar choice made): SDK 3.1.0 served, `/v1/consent/portfolio`
  answered `other`, and production D1 then held `page.view/home` 1 and a QA `contact.requested/home` 1 (sent by
  hand from the console), dimensions `country GB`, `region GB-ENG`, `browser chrome`, `os windows`,
  `referrer none`, `campaign none`, and product events `page.view` 1 and `web.vital` 2. These are QA rows.
- Host installs (all reviewed, artifacts reproduced byte for byte from Pulseboard `main`): CV_and_Portfolio #5, #6, #7;
  CommitAtlas #247, #248 (deploys through its own workflow); IdleHarbor #88, #89; developer-lens #378, #379;
  wealthlens-hq #633, #634; MDviewer #105, #107; Alibi #391 (0.14.1). All sites except Alibi run SDK 3.2.0.
  Alibi 0.14.1 pins 3.1.0; its next release moves to 3.2 and needs a registered release
  (no longer since q-28: a Worker with the release pattern admits any well-formed Alibi version).
- MDviewer is admitted by #136, which adds this receipt; the collector refused its data until #136's deploy.
