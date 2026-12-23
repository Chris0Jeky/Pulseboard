"""Desk interaction gate. Default uses real HTTP assets; --offline explicitly skips serving/CSP checks.
Install optional test dependency: python -m pip install playwright==1.62.0
Then: python -m playwright install chromium
Run a local collector first, or use --offline. No external product probes or collection are enabled.
"""
import argparse
import asyncio
import json
import os
import re
import subprocess
from pathlib import Path
from playwright.async_api import async_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
PUBLIC = ROOT / 'public'
TOKEN = os.environ.get('READ_TOKEN', 'desk-browser-test-only-' + '0' * 40)


def offline_html():
    html = (PUBLIC / 'index.html').read_text()
    source = '\n'.join((PUBLIC / name).read_text() for name in ['desk-dialog.mjs', 'desk-model.mjs', 'desk-product.mjs', 'desk-demo.mjs', 'desk-bridge.mjs', 'desk-operations.mjs', 'desk-network.mjs', 'desk-release.mjs', 'desk-incidents.mjs', 'desk-usage.mjs',
                                                      'desk-voices.mjs', 'products/alibi.mjs', 'products/index.mjs', 'dashboard.mjs'])
    # Preserve the new module's private scope in the legacy offline concatenation harness.
    handoff = re.sub(r'^import .*?;\n', '', (PUBLIC / 'desk-handoff-export.mjs').read_text(), flags=re.M)
    handoff = re.sub(r'\bexport (?=(?:async )?(?:const|function|class))', '', handoff)
    source = 'const {makeIdentifiedHandoff} = (() => {\n' + handoff + '\nreturn {makeIdentifiedHandoff}; })();\n' + source
    source = re.sub(r'^import .*?;\n', '', source, flags=re.M)
    source = re.sub(r'\bexport (?=(?:async )?(?:const|function|class))', '', source)
    html = html.replace('<script type="module" src="/desk-dialog.mjs"></script>', '')
    html = html.replace('<link rel="stylesheet" href="/dashboard.css">', '<style>' + (PUBLIC / 'dashboard.css').read_text() + '</style>')
    html = re.sub(r'<link rel="icon"[^>]+>', '', html)
    html = html.replace('<img src="/mark.svg" width="34" height="34" alt="">', (PUBLIC / 'mark.svg').read_text().replace('<svg ', '<svg width="34" height="34" '))
    return html.replace('<script type="module" src="/dashboard.mjs"></script>', '<script type="module">' + source + '</script>')


def fixture():
    code = "import {makeDemo} from './public/desk-demo.mjs'; const x=makeDemo('release'); x.mode='live'; console.log(JSON.stringify(x));"
    return json.loads(subprocess.check_output(['node', '--input-type=module', '-e', code], cwd=ROOT, text=True))


async def sample_mode_checks(page, offline):
    """Keyboard entry, change and exit of a sample. Starts and ends on the first-run state."""
    control, leave, picker = page.locator('#demo'), page.locator('#disconnect'), page.locator('#scenario')
    mode, message = page.locator('#mode'), page.locator('#message')
    # The empty state's button disappears on entry, so focus has to land on a control that stays.
    await page.locator('#view').get_by_role('button', name='Try sample data').press('Enter')
    await expect(mode).to_have_text('SYNTHETIC DEMO')
    await expect(message).to_contain_text('Sample data: Release wobble.')
    await expect(control).to_be_focused()
    await expect(control).to_have_text('Change sample \u2192')
    await expect(leave).to_have_text('Exit sample')
    # Change sample hands over to the picker; the person chooses, nothing reloads by itself.
    # The marked node would be replaced if the button rendered the sample again.
    await page.evaluate("document.querySelector('#view').firstElementChild.dataset.kept = 'yes'")
    await page.keyboard.press('Enter')
    await expect(picker).to_be_focused()
    assert await page.locator('#view > [data-kept=yes]').count() == 1, 'Change sample must not reload the sample'
    await page.keyboard.press('ArrowDown')
    await expect(message).to_contain_text('Sample data: Quiet portfolio.')
    await expect(picker).to_be_focused()
    # A mouse click must show where it went too.
    await control.click()
    await expect(picker).to_be_focused()
    await expect(picker).to_have_css('outline-style', 'solid')
    await page.keyboard.press('Control+k')
    await page.locator('#palette').get_by_role('button', name='Change sample', exact=True).press('Enter')
    await expect(picker).to_be_focused()
    await expect(message).to_contain_text('Sample data: Quiet portfolio.')

    await leave.press('Enter')
    await expect(mode).to_have_text('NOT CONNECTED')
    await expect(control).to_be_focused()
    await expect(message).to_contain_text('Sample closed. No data is loaded.')
    await expect(control).to_have_text('Try sample data \u2192')
    await expect(leave).to_be_hidden()
    await expect(page.locator('#demo-controls')).to_be_hidden()
    # The palette returns focus to where it was opened from; entering a sample has to move it on.
    await page.locator('#page-title').focus()
    await page.keyboard.press('Control+k')
    await page.locator('#palette').get_by_role('button', name='Try sample data', exact=True).press('Enter')
    await expect(control).to_be_focused()
    await leave.press('Enter')
    await expect(mode).to_have_text('NOT CONNECTED')
    if not offline:
        # Exit sample is not Disconnect: a remembered token was not in use, so it stays on the browser.
        await page.evaluate("token => localStorage.setItem('pulseboard.desk.token', token)", TOKEN)
        await control.press('Enter')
        await leave.press('Enter')
        await expect(message).to_contain_text('Your saved read token is still on this browser.')
        assert await page.evaluate("localStorage.getItem('pulseboard.desk.token')") == TOKEN
        await page.evaluate("localStorage.removeItem('pulseboard.desk.token')")


async def run(args):
    results = []
    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch(headless=True, executable_path=args.chromium or None)
        context = await browser.new_context(viewport={'width': 1440, 'height': 1100}, reduced_motion='reduce')
        # Recorded in the page so a violation survives every later navigation and is read back at the end.
        await context.add_init_script("window.__cspViolations = [];"
                                      "document.addEventListener('securitypolicyviolation',"
                                      " e => window.__cspViolations.push(e.violatedDirective + ' :: ' + e.blockedURI));")
        page = await context.new_page()
        errors, requests, console_errors = [], [], []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.on('request', lambda request: requests.append(request.url))
        page.on('console', lambda message: console_errors.append(message.text) if message.type == 'error' else None)
        if args.offline:
            await page.set_content(offline_html(), wait_until='load')
        else:
            await page.goto(args.origin, wait_until='networkidle')
        await expect(page.locator('#mode')).to_have_text('NOT CONNECTED')
        await expect(page.locator('#view').get_by_role('button', name='Try sample data')).to_be_visible()
        await expect(page.locator('#view').get_by_role('button', name='Connect live data')).to_be_visible()
        assert not any('/v1/' in url for url in requests), 'Opening the desk must not read private data'
        results.append('empty onramp makes no API request')
        await sample_mode_checks(page, args.offline)
        assert not any('/v1/' in url for url in requests), 'Entering and leaving a sample must not read the collector'
        results.append('keyboard entry, change and exit of a sample: labels, status message and focus')
        if not args.offline:
            # This one connection uses the real HTTP server and SQLite, before fault injection below.
            await page.locator('#open-connect').click()
            await page.locator('#token').fill(TOKEN)
            await page.locator('#connect button[type=submit]').click()
            await expect(page.locator('#mode')).to_have_text('CONNECTED')
            await expect(page.locator('#message')).to_contain_text('collection disabled')
            # Remember is ticked by default: the token survives a reload and the desk reconnects by itself.
            assert await page.evaluate("localStorage.getItem('pulseboard.desk.token')") == TOKEN
            await page.reload(wait_until='networkidle')
            await expect(page.locator('#mode')).to_have_text('CONNECTED')
            assert TOKEN not in page.url
            # Positive control: the recorder below can only prove an absence of /v1/ reads if it sees a real one here.
            assert any('/v1/portfolio' in url for url in requests), 'Request recording missed the authenticated read'
            assert not any('/v1/github-evidence' in url for url in requests), 'GitHub evidence must not join the poll'
            await page.locator('.project-name button').filter(has_text='Alibi').click()
            await page.get_by_role('button', name='Read workflow evidence').click()
            # Alibi is mapped, but this runner has no GITHUB_EVIDENCE_TOKEN: the real route answers no-token,
            # every mapped item reads unconfigured and nothing is requested from GitHub.
            await expect(page.locator('#github-evidence')).to_contain_text('NO-TOKEN')
            await expect(page.locator('#github-evidence')).to_contain_text('unconfigured · no-server-token')
            assert any('/v1/github-evidence?project=alibi' in url for url in requests)
            assert not any('api.github.com' in url for url in requests)
            await page.keyboard.press('Escape')
            # The Voices view reads the real route and passes the Desk's closed contract; this runner admits no voices.
            await page.locator('[data-view=voices]').click()
            await expect(page.locator('#page-title')).to_have_text('Voices')
            await expect(page.locator('#view')).to_contain_text('No feedback in this window.')
            await expect(page.locator('#view')).to_contain_text('not admitted for Voices')
            assert any('/v1/voices/alibi?days=7' in url for url in requests), 'The Voices view must read its own route'
            await page.locator('[data-view=overview]').click()
            await page.locator('#disconnect').click()
            assert await page.evaluate("localStorage.getItem('pulseboard.desk.token')") is None
            results.append('real HTTP assets, protected API and SQLite connection; remembered token reconnects and Disconnect forgets it; the Voices read')
        demo_mark = len(requests)
        await page.locator('#demo').click()
        await expect(page.locator('#mode')).to_have_text('SYNTHETIC DEMO')
        await expect(page.locator('#view .guide')).to_have_count(1)
        await page.get_by_role('button', name='Hide all guides').click()
        await expect(page.locator('#view .guide')).to_have_count(0)
        await page.locator('#guides').click()
        await expect(page.locator('#view .guide')).to_have_count(1)
        await page.locator('#search').fill('Alibi')
        assert await page.locator('.project-name').count() == 1
        await page.locator('#search').fill('')
        await page.locator('.project-name button').filter(has_text='Alibi').click()
        await expect(page.locator('#detail-dialog')).to_be_visible()
        await expect(page.locator('#detail')).to_contain_text('Started and finished')
        await expect(page.locator('#github-evidence')).to_contain_text('Not read')
        await page.get_by_role('button', name='Read workflow evidence').click()
        await expect(page.locator('#github-evidence')).to_contain_text('SYNTHETIC')
        await expect(page.locator('#github-evidence .notice')).to_contain_text('Temporal proximity, not a cause.')
        await page.get_by_role('button', name='Pin to release notebook').click()
        await expect(page.locator('#notebook-dialog')).to_be_visible()
        await page.locator('#suspected').fill('The deploy may have caused the probe failures.')
        await page.locator('#notebook button[value=md]').click()
        # Both fields are required: the browser keeps the notebook open instead of writing a half note.
        await expect(page.locator('#notebook-dialog')).to_be_visible()
        await page.locator('#alternative-check').fill('Check the hosting status page and the probe target first.')
        await page.locator('#notebook button[value=md]').click()
        await expect(page.locator('#export-preview')).to_contain_text('a lead, not proof')
        await expect(page.locator('#export-warning')).to_contain_text('SYNTHETIC DEMO.')
        await page.keyboard.press('Escape')
        results.append('demo, search, evidence drawer and synthetic GitHub notebook')
        await page.locator('[data-view=releases]').click()
        await expect(page.locator('#page-title')).to_have_text('Releases')
        await expect(page.locator('#view table')).to_contain_text('0.12.0')
        await expect(page.locator('#view')).to_contain_text('counts arrive without a version name')
        await page.locator('#search').fill('zzz')
        await expect(page.locator('#view')).to_contain_text('No matching project')
        await page.locator('#search').fill('')
        await page.locator('[data-view=overview]').click()
        await expect(page.locator('#page-title')).to_have_text('Overview')
        await page.locator('#replay').fill('0')
        assert await page.locator('#view .state-chip.down').count() == 0
        await page.locator('#replay').fill('1')
        assert await page.locator('#view .state-chip.down').count() == 1
        await page.locator('[data-view=signals]').click()
        await expect(page.locator('.incidents tbody tr').first).to_contain_text('Alibi')
        results.append('versions per site and incident replay')
        # Number keys switch views only outside form controls; the replay slider still has focus here.
        await page.locator('#page-title').focus()
        await page.keyboard.press('5')
        await expect(page.locator('#page-title')).to_have_text('Usage')
        await page.locator('#usage-window').select_option('90')
        await expect(page.locator('#view')).to_contain_text('Hour of day')
        await expect(page.locator('#view')).to_contain_text('Referrer host')
        await page.locator('#page-title').focus()
        await page.keyboard.press('6')
        await expect(page.locator('#page-title')).to_have_text('Product')
        await expect(page.locator('#view')).to_contain_text('SYNTHETIC')
        await expect(page.locator('#view')).to_contain_text('INP (approximate)')
        assert await page.locator('.journey').count() > 0
        await page.locator('.product-plugin').get_by_role('button', name='Read events').click()
        await expect(page.locator('.product-plugin')).to_contain_text('Where people give up')
        await expect(page.locator('.product-plugin')).to_contain_text('castle-')
        await page.locator('#explorer-name').select_option('puzzle.completed')
        await page.locator('.panel', has=page.locator('#explorer-name')).get_by_role('button', name='Read events').click()
        await expect(page.locator('#view')).to_contain_text('Recent events')
        await expect(page.locator('#view .props-json').first).to_contain_text('"seconds"')
        await page.set_viewport_size({'width': 390, 'height': 900})
        assert await page.evaluate('document.documentElement.scrollWidth') <= 390, 'The product view must not scroll the page sideways'
        await page.set_viewport_size({'width': 1440, 'height': 1100})
        await page.locator('#usage-project').select_option('mdviewer')
        await expect(page.locator('#view')).not_to_contain_text('Where people give up')
        await page.locator('#usage-project').select_option('alibi')
        await page.locator('#usage-window').select_option('7')
        await page.locator('#page-title').focus()
        await page.keyboard.press('7')
        await expect(page.locator('#page-title')).to_have_text('Voices')
        await expect(page.locator('#view')).to_contain_text('SYNTHETIC')
        feedback = page.locator('.voice-list').first
        # Player text is a text node: the sandbox's markup payload shows literally and creates no element.
        await expect(feedback).to_contain_text('<img src=x onerror=alert(1)>')
        assert await page.locator('#view img').count() == 0
        assert await feedback.locator('.voice-text').first.evaluate("n => getComputedStyle(n).whiteSpace") == 'pre-wrap'
        everything = await feedback.locator('.voice-item').count()
        await page.locator('#voice-kind').select_option('bug')
        bugs = await page.locator('.voice-list').first.locator('.voice-item').count()
        assert 0 < bugs < everything, (bugs, everything)
        await page.locator('#voice-kind').select_option('all')
        assert await page.locator('.voice-list').first.locator('.voice-item').count() == everything
        await expect(page.locator('#view')).to_contain_text('Survey · alibi-taste-1')
        assert await page.locator('.voice-survey meter.share-meter').count() >= 40, 'every survey option has a bar'
        await expect(page.locator('#view')).to_contain_text('By family')
        await expect(page.locator('#view')).to_contain_text('More like this')
        await page.get_by_role('button', name='Read puzzle events').click()
        content = page.locator('.product-plugin', has_text='Content: what players play')
        await expect(content).to_contain_text('Completions per start')
        await expect(content).to_contain_text('binary')
        # Keyboard: the scrolling regions take focus so their content is reachable without a pointer.
        await page.locator('.voice-list').first.focus()
        await expect(page.locator('.voice-list').first).to_be_focused()
        await page.set_viewport_size({'width': 390, 'height': 900})
        assert await page.evaluate('document.documentElement.scrollWidth') <= 390, 'The Voices view must not scroll the page sideways'
        await page.set_viewport_size({'width': 1440, 'height': 1100})
        await page.locator('#usage-project').select_option('mdviewer')
        await expect(page.locator('#view')).to_contain_text('No feedback in this window.')
        await expect(page.locator('#view')).not_to_contain_text('By family')
        await page.locator('#usage-project').select_option('alibi')
        await page.locator('[data-view=overview]').click()
        assert not any('/v1/' in url for url in requests[demo_mark:]), 'Replay and demo interaction must not read or write the collector'
        results.append('synthetic usage dimensions, product view, Alibi panel and explorer write nothing to the collector')
        results.append('synthetic Voices: kind filter, markup as text, survey bars, ratings tables, content demand, keyboard focus and a 390 px layout')
        await page.locator('[data-view=signals]').click()
        await expect(page.locator('#page-title')).to_have_text('Alerts')
        before = await page.locator('.signal').count()
        await page.get_by_role('button', name='Review', exact=True).first.click()
        assert await page.locator('.signal').count() == before - 1
        await page.locator('[data-view=overview]').click()
        await expect(page.locator('#page-title')).to_have_text('Overview')
        await page.locator('#brief').click()
        await expect(page.locator('#export-preview')).to_contain_text('SYNTHETIC DEMO')
        await expect(page.locator('#download-export')).to_be_disabled()
        previewed = await page.locator('#export-preview').text_content()
        await page.locator('#export-confirm').check()
        async with page.expect_download() as download_info:
            await page.locator('#download-export').click()
        download = await download_info.value
        assert 'demo-field-note' in download.suggested_filename
        # The reviewed bytes are the downloaded bytes: the preview is the file, not a summary of it.
        assert Path(await download.path()).read_text(encoding='utf-8') == previewed
        await expect(page.locator('#export-preview')).to_have_text('')
        results.append('downloaded file is byte-identical to the reviewed preview')
        await page.keyboard.press('Control+k')
        await expect(page.locator('#palette')).to_be_visible()
        await page.keyboard.press('Escape')
        await page.locator('#page-title').focus()
        await page.keyboard.press('/')
        await expect(page.locator('#search')).to_be_focused()
        await page.locator('[data-view=connections]').click()
        await expect(page.locator('#page-title')).to_have_text('Connections')
        # The payload sits in a projected field the desk renders (ci.workflow), so the markup assertion is not vacuous.
        payload = '<img src=x onerror=alert(1)>'
        catalog = {'version': 2, 'generator': 'CommitAtlas', 'source': 'github-public-rest', 'user': 'example-builder',
                   'generatedAt': '2026-09-10T12:00:00Z', 'projects': [{'repo': 'example-project', 'label': 'Example project',
                   'lifecycle': 'active', 'ci': {'state': 'passing', 'workflow': payload}, 'stars': 1, 'forks': 0, 'openIssuesAndPullRequests': 3,
                   'description': 'PRIVATE_SENTINEL', 'actions': [{'url': 'https://never-fetch.invalid'}]}]}
        await page.locator('#import-commitatlas').set_input_files({'name': 'projects.json', 'mimeType': 'application/json', 'buffer': json.dumps(catalog).encode()})
        await expect(page.locator('#import-dialog')).to_be_visible()
        assert 'PRIVATE_SENTINEL' not in await page.locator('#import-preview').text_content()
        assert 'never-fetch' not in await page.locator('#import-preview').text_content()
        await page.locator('#accept-import').click()
        await expect(page.locator('#view')).to_contain_text('example-builder/example-project')
        assert payload in await page.locator('#view').text_content(), 'The rendered field must show the payload as literal text'
        assert await page.locator('#view img').count() == 0
        results.append('tab-local native catalogue projection renders injected markup as inert text')
        await page.locator('input[name=public-project][value=alibi]').check()
        # A refresh re-renders this view exactly as the background poll does; the selection must survive it.
        await page.locator('#refresh').click()
        await expect(page.locator('input[name=public-project][value=alibi]')).to_be_checked()
        await page.get_by_role('button', name='Preview public pulse', exact=True).click()
        packet = json.loads(await page.locator('#export-preview').text_content())
        assert len(packet['projects']) == 1 and packet['sourceMode'] == 'demo'
        assert 'PRIVATE_SENTINEL' not in json.dumps(packet) and 'sessions' not in json.dumps(packet)
        warning = await page.locator('#export-warning').text_content()
        assert warning.startswith('SYNTHETIC DEMO.'), warning
        await page.keyboard.press('Escape')
        results.append('selected public projection excludes usage and keeps the synthetic marking')
        await page.locator('#disconnect').click()
        assert 'example-builder' not in await page.locator('#view').text_content()
        # Deterministic response fault injection. This does not claim real production failures.
        await page.evaluate('''fixture => {
          window.deskTestFixture = fixture; window.deskTestStatus = 200; window.deskTestDelay = 0; window.deskTestBad = false; window.deskTestCalls = 0;
          window.fetch = async (_url, init = {}) => { const code = window.deskTestStatus, delay = window.deskTestDelay;
            window.deskTestCalls += 1;
            const payload = window.deskTestBad ? {schema:'bad'} : structuredClone(window.deskTestFixture);
            await new Promise((resolve, reject) => {
              const timer = setTimeout(resolve, delay);
              if (window.deskTestIgnoreAbort) return;
              init.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new DOMException('Aborted', 'AbortError')); }, {once:true});
            });
            return new Response(JSON.stringify(payload), {status:code, headers:{'Content-Type':'application/json'}});
          };
        }''', fixture())
        await page.locator('#open-connect').click()
        await page.locator('#token').fill(TOKEN)
        await page.locator('#connect button[type=submit]').click()
        await expect(page.locator('#mode')).to_have_text('CONNECTED')
        await expect(page.locator('#disconnect')).to_have_text('Disconnect')
        await expect(page.locator('#demo')).to_have_text('Try sample data \u2192')
        assert await page.locator('#token').input_value() == ''
        await page.locator('[data-view=overview]').click()
        await expect(page.locator('#page-title')).to_have_text('Overview')
        # The stub answers every read with the portfolio, so the counts read is refused: a dash, never a zero.
        views = page.locator('.stat').filter(has=page.get_by_text('Page views', exact=True))
        await expect(views).to_contain_text('Unexpected activity contract')
        await expect(views.locator('.stat-value')).to_have_text('\u2014')
        await page.evaluate('''() => { const portfolio = window.fetch; window.fetch = async (url, init) => {
          if (!String(url).startsWith('/v1/activity')) return portfolio(url, init);
          const today = Date.now(), day = back => new Date(today - back * 86400000).toISOString().slice(0, 10);
          return Response.json({ schema: 'pulseboard.activity/1', generatedAt: today, window: { startDay: day(6), endDay: day(0), days: 7, timezone: 'UTC', partialToday: true },
            projects: window.deskTestUncounted ? [{ id: 'alibi', admitted: false, events: [], daily: [], versions: [] }] : [{ id: 'alibi', admitted: true, events: [{ event: 'page.view', n: 1234 }, { event: 'puzzle.started', n: 7 }], daily: [{ day: day(0), n: 1241, views: 1234 }],
                versions: [{ release: '0.9.9', firstDay: day(0), lastDay: day(0), n: 11, views: 10, errors: 0 }, { release: '0.24.0', firstDay: day(0), lastDay: day(0), n: 1230, views: 1224, errors: 306 }] },
              { id: 'mdviewer', admitted: true, events: [], daily: [], versions: [] }] });
        }; }''')
        # A collector that takes no counts answers with empty, unadmitted sites: unknown, so still a dash.
        await page.evaluate('window.deskTestUncounted = true')
        await page.locator('#refresh').click()
        await expect(views).to_contain_text('takes counts from no site yet')
        await expect(views.locator('.stat-value')).to_have_text('\u2014')
        await expect(page.locator('.project-name').filter(has_text='Alibi')).to_contain_text('Counts not admitted')
        await page.evaluate('window.deskTestUncounted = false')
        await page.locator('#refresh').click()
        await expect(views.locator('.stat-value')).to_have_text('1,234')
        await expect(page.locator('.stats-grid')).to_contain_text('Nothing from MDviewer')
        await page.locator('.project-name button').filter(has_text='Alibi').click()
        await expect(page.locator('#detail')).to_contain_text('puzzle.started \u00b7 7')
        await page.keyboard.press('Escape')
        await page.locator('[data-view=releases]').click()
        await expect(page.locator('#view tbody tr').first).to_contain_text('0.24.0')
        await expect(page.locator('#view tbody tr').first.locator('td').last).to_have_text('25.0')
        await expect(page.locator('#view')).to_contain_text('MDviewer: nothing counted in this window')
        await expect(page.locator('#view tbody tr').nth(1)).to_contain_text('Too few views')
        await page.locator('[data-view=overview]').click()
        results.append('Overview shows live counts, names a silent site and shows a refused read as a dash')
        # The stub answers the journal with the portfolio first: a refused read says so and never reads as a quiet month.
        await page.locator('[data-view=signals]').click()
        journal = page.locator('.panel').filter(has=page.get_by_role('heading', name='What broke in the last 30 days'))
        await expect(journal).to_contain_text('Unexpected incident contract')
        await expect(journal).not_to_contain_text('No site failed')
        await page.evaluate('''() => { const others = window.fetch; window.deskTestJournal = 0; window.fetch = async (url, init) => {
          if (String(url) !== '/v1/incidents') return others(url, init);
          window.deskTestJournal++;
          const end = Date.now(), at = hours => end - hours * 3600000;
          return Response.json({ schema: 'pulseboard.incidents/1', rule: 'site-check/1', generatedAt: end, window: { start: end - 30 * 86400000, end, days: 30, timezone: 'UTC' },
            sites: ['alibi', 'mdviewer'].map(id => ({ id, checks: 90, firstCheck: at(700), lastCheck: end, brief: id === 'alibi' ? 0 : 2 })),
            incidents: [{ project: 'alibi', lastGood: at(50.25), firstBad: at(50), noticed: at(49.5), failed: 6, lastBad: at(48), back: at(47.75), confirmed: at(47.5), unwatched: 0 },
              { project: 'alibi', lastGood: null, firstBad: at(700), noticed: at(600), failed: 3, lastBad: at(599.5), back: null, confirmed: null, unwatched: 99 * 3600000 }],
            gaps: [{ from: at(30), to: at(20), sites: ['alibi', 'mdviewer'] }], omitted: 0 });
        }; }''')
        await page.locator('#refresh').click()
        rows = journal.locator('tbody tr')
        await expect(rows).to_have_count(2)
        await expect(rows.first).to_contain_text('2 h 15 min')
        for text in ['or earlier, before the records', 'Passed once, needs two in a row', 'At least 4 d 4 h so far', '4 d 3 h of it without checks']:
            await expect(rows.nth(1)).to_contain_text(text)
        await page.locator('#search').fill('mdviewer')
        await expect(journal).to_contain_text('The sites shown did not fail three checks in a row in the stored checks')
        await page.locator('#search').fill('')
        await expect(journal).to_contain_text('MDviewer 2')
        await expect(journal).to_contain_text('all sites')
        # The kept copy is shown again without another read until it is old, asked for, or an outage starts or ends.
        await page.locator('[data-view=overview]').click()
        await page.locator('[data-view=signals]').click()
        await expect(rows).to_have_count(2)
        assert await page.evaluate('window.deskTestJournal') == 1
        await page.locator('[data-view=overview]').click()
        results.append('past outages: a refused read is not a quiet month, and the journal is kept between visits')
        await page.evaluate('window.deskTestStatus = 503')
        await page.locator('#refresh').click()
        await expect(page.locator('#mode')).to_have_text('STALE SNAPSHOT')
        await expect(views).to_contain_text('the latest read failed')
        assert await page.locator('#view .state-chip.up').count() == 0
        # A failed refresh must not launder a last-known failure into an unremarkable "stale probe" chip.
        assert await page.locator('#view .state-chip.down').count() == 1
        await expect(page.locator('#view .state-chip.down')).to_contain_text('last known')
        assert await page.locator('#view .state-chip.down.last-known').count() == 1
        assert await page.locator('#view .state-chip.stale').count() > 0
        await expect(page.locator('#view')).to_contain_text('Alibi')
        await page.locator('[data-view=signals]').click()
        await expect(page.locator('#view')).to_contain_text('The latest refresh failed')
        await expect(page.locator('#view')).to_contain_text('last-known')
        await page.locator('[data-view=overview]').click()
        await page.set_viewport_size({'width': 390, 'height': 900})
        assert await page.evaluate('document.documentElement.scrollWidth') <= 390
        await page.set_viewport_size({'width': 1440, 'height': 1100})
        results.append('failed refresh qualifies inbox evidence and visually marks the last-known failure')

        await page.evaluate('window.deskTestStatus = 200; window.deskTestBad = false; window.deskTestDelay = 0')
        await page.locator('#refresh').click()
        await expect(page.locator('#mode')).to_have_text('CONNECTED')
        calls_before_hide = await page.evaluate('window.deskTestCalls')
        emulation = await page.evaluate('''() => {
          let hidden = false;
          Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
          Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => hidden ? 'hidden' : 'visible' });
          window.deskTestSetVisibility = value => {
            hidden = Boolean(value);
            document.dispatchEvent(new Event('visibilitychange'));
            return { hidden: document.hidden, state: document.visibilityState };
          };
          return window.deskTestSetVisibility(true);
        }''')
        assert emulation == {'hidden': True, 'state': 'hidden'}
        await page.evaluate("document.querySelector('#refresh').click()")
        await page.wait_for_timeout(150)
        assert await page.evaluate('window.deskTestCalls') == calls_before_hide
        visible = await page.evaluate('window.deskTestSetVisibility(false)')
        assert visible == {'hidden': False, 'state': 'visible'}
        resumed = calls_before_hide
        for _ in range(40):
            resumed = await page.evaluate('window.deskTestCalls')
            if resumed > calls_before_hide:
                break
            await page.wait_for_timeout(50)
        assert resumed > calls_before_hide
        await expect(page.locator('#refresh')).to_be_enabled()
        results.append('hidden visibility suppresses reads and becoming visible resumes one')

        await page.evaluate('window.deskTestDelay = 11000')
        loop = asyncio.get_running_loop()
        started = loop.time()
        await page.locator('#refresh').click()
        await expect(page.locator('#mode')).to_have_text('STALE SNAPSHOT', timeout=12500)
        elapsed = loop.time() - started
        assert 9 <= elapsed < 12.5, elapsed
        await page.evaluate('window.deskTestDelay = 0')
        await page.locator('#refresh').click()
        await expect(page.locator('#mode')).to_have_text('CONNECTED')
        results.append('hung reads abort at the ten-second boundary')

        await page.evaluate('window.deskTestStatus = 200; window.deskTestBad = true')
        await page.locator('#refresh').click()
        await expect(page.locator('#mode')).to_have_text('STALE SNAPSHOT')
        await expect(page.locator('#view')).to_contain_text('Alibi')
        await page.evaluate('window.deskTestBad = false; window.deskTestStatus = 401')
        await page.locator('#refresh').click()
        await expect(page.locator('#mode')).to_have_text('NOT CONNECTED')
        assert await page.locator('.project-name').count() == 0
        if not args.offline:
            assert await page.evaluate("localStorage.getItem('pulseboard.desk.token')") is None, 'A 401 must remove the saved token'
        results.append('malformed payload preserves evidence; 401 clears private state and the saved token')
        await page.evaluate('window.deskTestStatus = 200; window.deskTestDelay = 300')
        await page.locator('#open-connect').click()
        await page.locator('#token').fill(TOKEN)
        await page.locator('#connect button[type=submit]').click()
        await page.locator('#disconnect').click()
        await page.wait_for_timeout(450)
        await expect(page.locator('#mode')).to_have_text('NOT CONNECTED')
        results.append('late responses cannot reconnect a disconnected desk')
        # A transport that answers although it was aborted: only the desk's own epoch check can drop these.
        await page.evaluate('window.deskTestIgnoreAbort = true')
        for status in [200, 401]:
            await page.evaluate('status => { window.deskTestStatus = status; }', status)
            await page.locator('#open-connect').click()
            await page.locator('#token').fill(TOKEN)
            await page.locator('#connect button[type=submit]').click()
            await page.locator('#demo').click()
            await expect(page.locator('#mode')).to_have_text('SYNTHETIC DEMO')
            if not args.offline:
                await page.evaluate("token => localStorage.setItem('pulseboard.desk.token', token)", TOKEN)
            await page.wait_for_timeout(450)
            # Another view and back draws again: a dropped answer must not be waiting in memory either.
            for view, title in [('signals', 'Alerts'), ('overview', 'Overview')]:
                await page.locator(f'[data-view={view}]').click()
                await expect(page.locator('#page-title')).to_have_text(title)
            await expect(page.locator('#mode')).to_have_text('SYNTHETIC DEMO')
            await expect(page.locator('#message')).to_contain_text('Sample data: ')
            if not args.offline:
                assert await page.evaluate("localStorage.getItem('pulseboard.desk.token')") == TOKEN, 'A late answer must not touch the saved token'
                await page.evaluate("localStorage.removeItem('pulseboard.desk.token')")
            await page.locator('#disconnect').click()
            await expect(page.locator('#mode')).to_have_text('NOT CONNECTED')
        await page.evaluate('window.deskTestIgnoreAbort = false; window.deskTestStatus = 200')
        results.append('late answers of a dropped connection cannot replace a sample or remove the saved token')
        if not args.offline:
            stored = await page.evaluate('JSON.stringify({...localStorage})')
            assert TOKEN not in stored and 'PRIVATE_SENTINEL' not in stored
            assert not any('never-fetch.invalid' in url for url in requests)
            results.append('Disconnect leaves no token or imported payload in storage; import URLs never fetched')
        await page.locator('#demo').click()
        await page.locator('[data-view=overview]').click()
        await expect(page.locator('#page-title')).to_have_text('Overview')
        if args.screenshots:
            args.screenshots.mkdir(parents=True, exist_ok=True)
            await page.screenshot(path=str(args.screenshots / 'desk-desktop.png'), full_page=True)
        for width in [390, 768, 1440]:
            await page.set_viewport_size({'width': width, 'height': 900})
            assert await page.evaluate('document.documentElement.scrollWidth') <= width
        await page.set_viewport_size({'width': 390, 'height': 844})
        if args.screenshots:
            await page.screenshot(path=str(args.screenshots / 'desk-mobile.png'), full_page=True)
        await page.evaluate("window.dispatchEvent(new PageTransitionEvent('pagehide'))")
        await expect(page.locator('#mode')).to_have_text('NOT CONNECTED')
        results.append('responsive widths, reduced-motion mode and pagehide cleanup')
        assert not errors, errors
        violations = [] if args.offline else await page.evaluate('window.__cspViolations || []')
        assert not violations, violations
        assert not console_errors, console_errors
        results.append('no console error in the whole session' if args.offline else 'no CSP violation or console error in the whole session')
        print(json.dumps({'transport': 'offline inlined assets / mocked failures' if args.offline else 'HTTP assets / real initial API / mocked failure scenarios',
                          'passed': len(results), 'checks': results, 'pageErrors': errors, 'cspViolations': violations, 'consoleErrors': console_errors}, indent=2))
        await browser.close()

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--offline', action='store_true')
    parser.add_argument('--origin', default='http://127.0.0.1:8788')
    parser.add_argument('--chromium', default=os.environ.get('PULSEBOARD_CHROMIUM'))
    parser.add_argument('--screenshots', type=Path)
    asyncio.run(run(parser.parse_args()))
