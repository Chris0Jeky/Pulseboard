"""The usage notice as each site's visitor sees it: short on a phone, one line on a desktop, same words and choices.

Serves each generated SDK on a stand-in for the site's own page. Every request is answered here; nothing leaves the machine.
"""
import argparse
import asyncio
import json
import subprocess
from pathlib import Path
from urllib.parse import urlsplit

from playwright.async_api import async_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
SOURCE = """
import { buildSdk } from './adapters/build-sdk.mjs';
import { projects } from './src/projects.mjs';
const out = {};
for (const [id, project] of Object.entries(projects)) {
  try { out[id] = { origin: project.origin, label: project.label, sdk: buildSdk(id) }; } catch { /* Not a public site. */ }
}
process.stdout.write(JSON.stringify(out));
"""
WORDS = ('Beta — thanks for helping test {}. We collect usage and diagnostics to improve it; '
         'no names, emails or IPs.')  # Owner decision q-19: the wording is not ours to shorten.
# Width of the screen -> the tallest the notice may be. Before SDK 3.3.2: 100 px at 320 and up to 118 at 375.
LIMITS = {320: 98, 375: 84, 1280: 48}
# True when any line of the notice's words touches a button, or a button leaves the screen.
CLASH = '''bar => {
  const range = document.createRange(); range.selectNodeContents(bar.querySelector('p'));
  const buttons = [...bar.querySelectorAll('button')].map(b => b.getBoundingClientRect());
  return buttons.some(b => b.right > innerWidth || b.left < 0) || [...range.getClientRects()].some(t => t.right > innerWidth
    || buttons.some(b => t.left < b.right && t.right > b.left && t.top < b.bottom && t.bottom > b.top));
}'''
DOUBLE = '''bar => [bar, ...bar.querySelectorAll('*')].map(n => [n, parseFloat(getComputedStyle(n).fontSize)])
  .forEach(([n, size]) => { n.style.fontSize = size * 2 + 'px'; })'''


async def site(browser, name, entry, shots):
    heights = {}
    for width, limit in LIMITS.items():
        context = await browser.new_context(viewport={'width': width, 'height': 667})
        sent = []

        async def answer(route):
            url = route.request.url
            if urlsplit(url).netloc == urlsplit(entry['origin']).netloc:
                body = '<!doctype html><html lang="en"><body style="margin:0"><div data-pulseboard-bar style="min-height:2.5rem"></div><h1>Site</h1><script src="/sdk.js"></script>'
                script = url.endswith('/sdk.js')
                return await route.fulfill(body=entry['sdk'] if script else body, content_type='text/javascript' if script else 'text/html; charset=utf-8')
            sent.append(url)
            await route.fulfill(status=202, json={}, headers={'access-control-allow-origin': '*', 'access-control-allow-headers': '*'})

        await context.route('**/*', answer)
        page = await context.new_page()
        await page.goto(entry['origin'] + '/')
        bar = page.get_by_role('region', name='Beta notice for ' + entry['label'])
        await expect(bar).to_be_visible()
        assert await bar.locator('p').inner_text() == WORDS.format(entry['label'])
        choose, ok = bar.get_by_role('button', name='Choose'), bar.get_by_role('button', name='OK')
        heights[width] = (await bar.bounding_box())['height']
        assert heights[width] <= limit, f"{name} at {width}: {heights[width]} px, limit {limit}"
        assert await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), f'{name} at {width}: sideways scroll'
        for narrow in (width, 200):
            await page.set_viewport_size({'width': narrow, 'height': 667})
            assert not await bar.evaluate(CLASH), f'{name} at {narrow}: words and buttons clash'
        await page.set_viewport_size({'width': width, 'height': 667})
        a, b, text = [await item.bounding_box() for item in (choose, ok, bar.locator('p'))]
        for box in (a, b):
            assert box['height'] >= 28 and box['width'] >= 44, f'{name} at {width}: button {box}'
            assert box['x'] >= text['x'] + text['width'], f'{name} at {width}: button over the text'
        assert b['x'] >= a['x'] + a['width'] or b['y'] >= a['y'] + a['height'], f'{name} at {width}: buttons overlap'
        if shots:
            await page.screenshot(path=str(shots / f'{name}-{width}.png'))
        if width == 320:  # Text at twice its size, as a phone's own text setting can make it.
            big = await context.new_page()
            await big.goto(entry['origin'] + '/')
            large = big.get_by_role('region', name='Beta notice for ' + entry['label'])
            await large.evaluate(DOUBLE)
            for narrow in (375, 320, 200):
                await big.set_viewport_size({'width': narrow, 'height': 667})
                assert not await large.evaluate(CLASH), f'{name} at {narrow}, large text: words and buttons clash'
            if shots:
                await big.screenshot(path=str(shots / f'{name}-200-large.png'))
            await big.close()
        await choose.click()
        await expect(bar.get_by_role('checkbox')).to_have_count(3)
        switches, whole = await bar.get_by_role('group').bounding_box(), await bar.bounding_box()
        assert switches['width'] >= whole['width'] - 30 and switches['y'] >= b['y'] + b['height'], f'{name} at {width}: switches misplaced'
        if shots and width == 375:
            await page.screenshot(path=str(shots / f'{name}-{width}-open.png'))
        await ok.click()
        await expect(bar).to_have_count(0)
        await expect(page.get_by_role('button', name='Beta: privacy choices for ' + entry['label'])).to_be_focused()
        await context.close()
    return name, heights


async def run(args):
    sites = json.loads(subprocess.check_output(['node', '--input-type=module', '-e', SOURCE], cwd=ROOT).decode())
    assert len(sites) >= 7, list(sites)
    if args.output:
        args.output.mkdir(parents=True, exist_ok=True)
    async with async_playwright() as p:
        # The SDK stays quiet when navigator.webdriver is true, so automation is hidden for this stand-in page only.
        browser = await p.chromium.launch(executable_path=args.chromium, args=['--disable-blink-features=AutomationControlled'])
        for name, entry in sites.items():
            print(*await site(browser, name, entry, args.output))
        await browser.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, help='Folder for screenshots')
    parser.add_argument('--chromium', help='Optional existing Chromium executable for local testing')
    asyncio.run(run(parser.parse_args()))
