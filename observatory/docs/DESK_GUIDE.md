# Desk guide

## A five-minute tour

Run `npm start` from `observatory/` on Node 22.16+. Nothing needs installing for the
Desk runtime. Open the printed local address and choose **Try sample data**.

Start with **Release wobble**. Open Alibi and inspect its routes and
its **By version** table: the failure share changed between versions, and the UI will
not call that causal. Switch the replay to Before or Recovery and watch the
invented incident change. **Missing readings** makes freshness the problem;
**Quiet portfolio** separates no usage evidence from failed availability;
**Event pressure** shows admission limits. Demo allowance values are invented
configuration, not the live registry's current limits.

The overview shows how many site checks pass, what needs a look, page views per
UTC day and which measured sites sent no counts. Page views come from the
aggregate counts every public site sends, re-read at most every five minutes, or
at once with Refresh. A count that was never read, or that the collector does not
take, shows as a dash, never as zero. When a later read fails the previous counts
stay, marked with their read time.
Search filters the project register and signal views, not those portfolio totals.
The project register can be sorted by name, attention or page views. A site name
opens its details, with a button to its Usage page. Small screens scroll the table internally.
The charts also expose their daily counts as an accessible table.

The **Releases** view (`3`) lists every site's versions from the same counts read: first
and last day inside the window, page views, browser errors, and errors per 100 views once a
version has 20 views. A site that sends no version name gets one row, since its versions
cannot be told apart. Errors come from visitors who allow diagnostics, page views from
visitors who allow counts.

Below the alerts, **What broke in the last 30 days** lists past outages: the first failed
check, when the third failure in a row made the Desk notice, when checks passed again, and
how long that was. Times are only as exact as the 15-minute check. Stretches without any
check are listed too, since an outage could have been missed then. It is a record to look
back on and sends nothing.

In the Signal inbox, open evidence before marking an observation reviewed.
Acknowledgements last seven days and snoozes one hour, on this browser only.
Changed evidence resurfaces because review keys include an evidence fingerprint.
This is not a shared incident-management system. Clear the site's local storage
to reset these preferences; that also removes a remembered read token. Snapshots are never stored there.

The **Usage** view (`5`) shows how a site is used: page views, starts,
completions, hints, errors, a day-by-day chart, route, event and release mixes, and
twelve separate dimensions (country, region, device, browser, operating system,
colour scheme, source, referrer host, new or returning, campaign, language and UTC
hour of receipt). Open-valued lists show their ten largest rows and fold the rest
into "All others" for display only; a literal `other` row is the collector's own
cap and is shown as it arrives. Usage and Product share a site picker and their own
window (24 hours, 7, 14, 30 or 90 days); the portfolio window is hidden there. The
view reads the aggregate statistics endpoint only while it is open, so the
30-second portfolio poll costs one extra read per refresh on this view (the
Overview adds its own counts read, at most every five minutes). Its "questions worth asking" are leads computed from independent
counts, never per-player rates. Its coverage table shows, for every registered
site, what is measured today; a site marked "not measured" needs an owner decision
(notice review plus a host adapter), not a code change.

The **Product** view (`6`) reads `pulseboard.product/1` for the chosen site:
event names, events by day, the latest 100 journeys as step chips with their
durations, the last step before a session ended, web vitals as p75 per route with
web.dev colouring (INP is approximate in this SDK) and errors grouped by kind and
message. The **Explorer** reads raw events for one name only when you click
**Read events**: each property (nested keys dotted, array items as `key[]`) shows
how many events carry it, the top values for text and booleans, and min, median,
p90, max and a histogram for numbers. The newest 50 events are listed with their
properties as plain JSON text. A session is one browser tab, never a person.

A site with a **product panel** gets its own section above the explorer. Alibi's
reads the puzzle events on demand and shows, per puzzle, starts, completions,
failures, completions per start, solve time median and p90, and hint requests,
plus where people give up: a started puzzle with no completion in the same
session. To add a panel for another site, write `public/products/<id>.mjs`
exporting `{ title, names, compute(events), render(model, ui) }`: `names` are the
event names it reads, `compute` is a pure function over raw events (test it with
`node --test`), and `render` builds nodes only through the helpers in `ui`
(`e`, `table`, `panel`, `count`, `percent`), which write text, never markup.
Register it in `public/products/index.mjs`, list the file in `src/assets.mjs`, add
it to the module list in `tests/desk-browser.py`, and keep the asset budget test green.
Demo mode (`?demo=release` or **Try sample data**) fills both views and the Alibi
panel with seeded synthetic data that never leaves the tab.

The **Voices** view (`7`) reads `pulseboard.voices/1` ([VOICES.md](VOICES.md)) for the chosen site and window:
only what players chose to send. Feedback lists the newest 500 messages with a kind filter; each shows its day,
kind, screen, puzzle, release, device, country, browser and OS, and how many links, addresses or phone-number-like
runs the collector removed. Text is rendered as text, newlines kept. Each survey shows its respondents (installations,
not people), a bar per answer with `n`, and its newest comments without any author. Puzzle ratings are tabled by
family, by tier (every rating) and by puzzle (the 500 most rated). **Content** reads the puzzle events on demand and
sets, per family and tier, starts, completions, completions per start, median solve time and hints per completion
beside the ratings. Demo mode fills the view with invented Voices, including a markup payload shown as plain text.

Hosts collect through the Pulseboard SDK: one script built per project with
`npm run build:sdk`, a Beta bar with three consent categories, and a small API for
routes, counts and product events. [SDK.md](SDK.md) is the host integration guide
(script tag, CSP, API, categories, exactly what is sent and how to test).

Prepare a field note or a task handoff. Read the exact file, acknowledge the
sharing boundary, then download. No GitHub issue, Taskdeck card or agent action is
created automatically. An agent receiving a handoff must review scope, validate
its evidence against current state and propose work before applying anything.

## Keyboard and connection behaviour

`Ctrl/Cmd+K` opens the command palette. `1` through `7` switch views outside text
inputs and dialogs. `/` focuses search. Escape closes the active native dialog.
The density button switches between comfortable and compact spacing.

**Connect live data** reads the same origin's API. No arbitrary URL or proxy field is
accepted. The password input is cleared when connection starts. With **Remember on this browser** ticked (the
default, owner decision 2026-09-27, HUMAN_TODO q-26) the token is also kept in this browser's local storage, so
opening the desk later connects by itself; untick it to keep the token in tab memory only. Disconnect and any 401
remove the saved token. The token never goes into a URL, an export or a file. Refresh occurs every 30 seconds, pauses in hidden tabs, and
has a ten-second timeout. A failed read preserves a stale last-good snapshot.
A 401, Disconnect, Exit sample or pagehide clears the in-memory token, snapshot, imports and previews; only a 401 or Disconnect
also removes the remembered token.
A delayed response cannot revive a disconnected session.

While a sample is open, the source bar offers **Change sample** and **Exit sample** in place of **Try sample
data** and **Disconnect**. **Change sample** (also in the command palette) moves focus to the scenario picker;
nothing changes until you pick. **Exit sample** returns to the first-run state and focuses **Try sample data**.
It is not a disconnect, so a remembered read token stays on the browser and the status line says so.

Local startup does not run external probes. Hosted cron deployment and collection
activation require the existing rollout checklist. Browser events are still
client-reported; the consent model is the SDK's (`SDK.md`: counts default-on, diagnostics and journeys default-on
outside the EEA). Sessions are per tab and are not unique people. Only attributed
release labels can be compared. The live registry initially allows `unattributed`;
add explicit release labels on both the collector and SDK side before expecting
real release comparisons.

## Tests

```bash
cd observatory
npm test
```

This includes the existing kit suite, 24 evidence-model/API tests and 14 bridge,
response-contract and asset-budget tests. The browser gate has one optional test
dependency, isolated from the runtime:

```bash
python -m venv .browser-venv
# Activate the venv using your shell's normal command.
python -m pip install playwright==1.62.0
python -m playwright install chromium
```

In one terminal, set `READ_TOKEN` to a test-only value of at least 32 characters and
run `npm start`. In the test terminal, set the same `READ_TOKEN` and run:

```bash
python tests/desk-browser.py --origin http://127.0.0.1:8788 --screenshots .data/screenshots
```

The gate first loads real HTTP assets and connects to the real local SQLite API.
It then injects deterministic response failures to exercise 503, malformed bodies,
401 and late-response races. It also checks previews, imports, keyboard actions,
replay and responsive widths. It does not generate real production traffic.

For an environment that blocks browser navigation to localhost:

```bash
python tests/desk-browser.py --offline
```

That mode inlines the same modules and styles. It checks rendering and interaction
but explicitly skips real serving, CSP and the initial real API connection.
`--chromium /path/to/chromium` selects an existing browser when needed. The GitHub
Desk browser workflow uses the real HTTP mode with collection disabled. Before running
any browser script, its startup gate requires a live local server and an HTTP readiness
response that explicitly confirms collection is disabled. Requests are individually bounded
and startup fails after 30 seconds rather than proceeding with an unready server. The
readiness tests use loopback fixtures only.

## Known limits

No hosted D1 deployment or production traffic is certified by the local tests.
Imports are manually reviewed, unverified files held in one tab. Project identities
from imported catalogues are not silently fuzzy-matched to telemetry projects.
There is no cross-tab incident sync, automatic retry backoff escalation, persistent
snapshot history or live trace viewer in this version. The registered `puzzle.solve`
operation is a bounded named-operation measure, separate from generic paired flow.
Its retry count means a start after a failed or unfinished attempt in the same
session, route, release and window, not any later puzzle after success and not proof
that the same puzzle was retried. Open attempts and unmatched terminals are missing
evidence, not verified failures or successes; #73 tracks remaining host qualification
and explicit orphan-terminal reporting.

See [Named-operation measurement notes](NAMED_OPERATIONS.md) for the contract and
historical retry-count comparability limits.
