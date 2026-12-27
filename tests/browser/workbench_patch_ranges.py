"""After build:workspace, run python tests/browser/workbench_patch_ranges.py on a loopback fixture."""
import argparse
import os
import re
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright
from workbench_host import Workbench, button, inspect_links, local_host, press, settled


def number(pane, line, side='next', hunk=0):
    return pane.locator(f'[data-hunk="{hunk}"] button[data-side="{side}"][data-line="{line}"]')


def patch_ranges(app: Workbench):
    with app.workspace() as page:
        sent = []
        page.on('request', lambda req: sent.append(req.url) if req.method == 'POST' and
                urlparse(req.url).path.endswith(('/messages', '/approvals', '/steer')) else None)
        latest, first = app.api(page, 'direct', '/patches?path=notes.md').json()['items']
        # Seed a historical net link without posting anything. The first
        # revision is real, as are all version, trace and diff requests.
        def with_quote(route):
            response = route.fetch()
            data = response.json()
            user = next(m for m in data['messages'] if m['role'] == 'user')
            user['text'] = '[旧范围](#patch/' + first['id'] + '/net/h1/next/2-4)'
            route.fulfill(response=response, json=data)

        url = app.base + '/api/chat/conversations/' + app.fixture['direct']
        page.route(re.compile(re.escape(url) + r'\?withPending.*'), with_quote)
        page.route('**/reference?*', lambda route: route.fulfill(status=503, headers={'X-Workbench-Test': '1'}), times=1)
        page.reload(wait_until='domcontentloaded')
        expect(button(page, '旧范围')).to_be_visible()


        composer = page.locator('textarea.chat-composer-input')
        composer.fill('保留草稿')
        press(page.locator('.rp-inline-changes').last.get_by_title('查看完整改动'))
        pane = page.locator('#workspace-right-inspector .rp-changes')
        selected = pane.locator('button[data-line][aria-pressed=true]')
        expect(pane).to_contain_text('REVISION-B')
        # In unified view the old line 10 separates lines 9 and 10 on the new side.
        start = number(pane, 9)
        start.focus()
        page.keyboard.press('Shift+ArrowDown')
        page.keyboard.press('Shift+ArrowDown')
        expect(selected).to_have_text(['9', '10', '11'])
        expect(number(pane, 11)).to_be_focused()
        page.keyboard.press('Escape')
        expect(start).to_be_focused()
        expect(composer).to_have_value('保留草稿')

        press(button(pane, '切换分栏对比视图'))
        settled(page)
        for line in [11, 8]:
            bounds = number(pane, line, 'old').bounding_box()
            page.mouse.move(bounds['x'] + bounds['width'] / 2, bounds['y'] + bounds['height'] / 2, steps=6)
            if line == 11:
                page.mouse.down()
        page.mouse.up()
        expect(selected).to_have_text(['8', '9', '10', '11'])
        app.frame(page, 'range-original')
        press(button(pane, '批注所选行'))
        expect(composer).to_be_focused()
        draft = inspect_links(composer)
        assert draft.startswith('保留草稿\n') and '原文第 8–11 行' in draft
        assert '#patch/' + latest['id'] + '/edit/h1/old/8-11)' in draft
        assert 'line-8' not in draft and 'REVISION-B' not in draft

        press(button(page, '旧范围'))
        quoted = pane.locator('button[data-quoted]')
        expect(quoted).to_have_text(['2', '3', '4'])
        expect(number(pane, 2)).to_be_focused()
        expect(pane).not_to_contain_text('REVISION-C')
        press(button(pane, '重试核对'))
        expect(button(pane, '查看对应范围')).to_be_focused()
        page.keyboard.press('Enter')
        expect(pane).to_contain_text('REVISION-C')
        expect(quoted).to_have_text(['2', '3', '4'])
        expect(number(pane, 2)).to_be_focused()
        press(button(pane, '返回引用'))
        expect(number(pane, 2)).to_be_focused()
        expect(pane).not_to_contain_text('REVISION-C')
        assert inspect_links(composer) == draft
        assert not sent

    with app.workspace(width=320, lang='en') as page:
        button(page.locator('.rp-inline-changes').last, 'View full changes').tap()
        pane = page.locator('#workspace-right-inspector .rp-changes')
        button(pane, 'Select lines').tap()
        number(pane, 12).tap()
        number(pane, 47, hunk=1).tap()
        expect(pane).to_contain_text('Stay within the same hunk')
        number(pane, 9, 'old').tap()
        expect(pane).to_contain_text('Pick an updated line number')
        expect(button(pane, 'Comment on selected lines')).to_have_count(0)
        number(pane, 9).tap()
        expect(pane).to_contain_text('Updated lines 9–12')
        app.frame(page, 'range-touch')
        button(pane, 'Comment on selected lines').tap()
        expect(pane).not_to_be_visible()
        composer = page.locator('textarea.chat-composer-input')
        expect(composer).to_be_focused()
        assert '/edit/h1/next/9-12)' in inspect_links(composer, en=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path, nargs='?', help='existing isolated workbench fixture')
    parser.add_argument('--screenshots', type=Path, help='private screenshot folder')
    args = parser.parse_args()
    if not __debug__:
        parser.error('Run with Python assertions enabled')
    with local_host(args.directory) as fixture, sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=os.getenv('CHROME_PATH'))
        try:
            patch_ranges(Workbench(browser, fixture, args.screenshots))
            print('Patch ranges passed')
        finally:
            browser.close()
