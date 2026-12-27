"""Cross-chat activity search against a disposable host with model and file fixtures."""
import os
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright, expect

from workbench_activity import review
from workbench_host import Workbench, button, local_host, press


def open_search(page, text):
    if page.viewport_size['width'] < 600:
        page.locator('button.sidebar-edge-toggle[data-side="left"]').tap()
    page.locator('.sidebar-search__toggle[aria-controls]').click()
    local = page.locator('#workspace-assistant-search')
    expect(local).to_be_focused()
    local.fill(text)
    local.press('Enter')
    view = review(page, 'search')
    expect(view.get_by_role('searchbox')).to_be_focused()
    expect(view.get_by_role('searchbox')).to_have_value(text)
    return view


def inspect(app, width, lang):
    with app.workspace('history', width=width, lang=lang) as page:
        writes = []
        requests = []
        def observe(request):
            path = urlparse(request.url).path
            if path.endswith('/work-search'):
                assert request.method == 'POST' and not urlparse(request.url).query
                requests.append(request.post_data_json)
            elif request.method == 'POST' and path.endswith(('/messages', '/steer', '/approvals', '/checkpoints')):
                writes.append(path)
        page.on('request', observe)
        original = page.url
        view = open_search(page, 'missing.md')
        keyword = view.get_by_role('searchbox')
        rows = view.locator('.record-hit')
        expect(rows).to_have_count(1)
        expect(rows.first).to_contain_text('missing.md')
        expect(rows.first).to_contain_text('失败' if lang == 'zh' else 'Failed')
        assert page.url == original and requests == [{'q': 'missing.md', 'view': 'all'}]
        view.get_by_role('combobox').select_option(app.fixture['history'])
        expect(view.locator('.record-empty')).to_be_visible()
        view.get_by_role('combobox').select_option('')
        expect(rows).to_have_count(1)
        keyword.press('ArrowDown')
        expect(rows.first).to_be_focused()
        rows.first.press('Enter')
        detail = review(page, 'calls').locator('.rp-call-detail')
        expect(detail).to_contain_text('missing.md')
        expect(detail).to_contain_text('文件或目录不可用' if lang == 'zh' else 'File or directory unavailable')
        assert page.url == original
        app.frame(page, 'search-call')
        page.keyboard.press('Escape')
        if width < 600 and page.locator('.review-page[data-view=calls]:not([hidden])').count():
            page.keyboard.press('Escape')
        expect(keyword).to_have_value('missing.md')
        expect(rows.first).to_be_focused()
        assert len(requests) == 3
        with page.expect_response('**/work-search'):
            keyword.fill('目录不可用' if lang == 'zh' else 'directory unavailable')
        expect(rows.first).to_contain_text('missing.md')
        keyword.fill('notes.md')
        expect(view.locator('[data-kind=patch]')).to_have_count(2)
        expect(view.locator('[data-kind=delivery]')).to_have_count(3)
        expect(view.locator('[data-kind=patch]').first).to_contain_text('+2')
        expect(view.locator('[data-kind=patch]').last).to_contain_text('+1')
        app.frame(page, 'search-versions')
        press(button(view, '交付' if lang == 'zh' else 'Deliveries'))
        expect(rows).to_have_count(3)
        view.get_by_role('combobox').select_option(app.fixture['direct'])
        expect(rows).to_have_count(2)
        source = app.api(page, 'direct').json()
        ids = [file['id'] for m in source['messages'] for file in m.get('deliveries', [])]
        assert len(ids) == 2
        for n, row in enumerate((rows.first, rows.last)):
            press(row)
            download = review(page, 'evidence').locator('.evidence-download')
            expect(download).to_be_attached()
            assert download.get_attribute('href').endswith('/deliveries/' + ids[1-n])
            page.keyboard.press('Escape')
            expect(row).to_be_focused()
            expect(keyword).to_have_value('notes.md')
        press(button(view, '文件' if lang == 'zh' else 'Files'))
        patches = view.locator('[data-kind=patch]')
        expect(patches).to_have_count(2)
        press(patches.last)
        changes = page.locator('.rp-changes')
        expect(changes).to_contain_text('REVISION-A')
        expect(changes).not_to_contain_text('REVISION-C')
        assert app.fixture['direct'] in page.url and not writes
        app.frame(page, 'search-to-first-patch')
        print('Cross-chat links passed', width, lang, flush=True)


def search_failures(app):
    """Hold an obsolete reply. The active request, paging and permission loss must win."""
    with app.workspace(width=1365) as page:
        url = app.base + '/api/chat/work-search'
        attempts, held = [], []
        def receive(route):
            data = route.request.post_data_json
            attempts.append(data)
            if data.get('q') == 'slow':
                held.append(route)
                return
            base = {'conversationId': app.fixture['direct'], 'conversation': '查找测试',
                    'runId': app.fixture['run'], 'at': 5000, 'kind': 'call', 'name': 'direct_read',
                    'outcome': 'completed'}
            def row(name):
                return dict(base, callId=name, subject=name)
            if data.get('before') == 'more':
                return route.fulfill(json={'items': [row('first'), row('second')], 'next': 'withdrawn'})
            if data.get('before') == 'withdrawn':
                return route.fulfill(status=403, headers={'X-Workbench-Test': 'search'}, json={'code': 'denied'})
            if data.get('q') == 'new':
                return route.fulfill(json={'items': [row('first')], 'next': 'more'})
            return route.fulfill(json={'items': [row('recent')]})
        page.route(url, receive)
        field = page.locator('textarea.chat-composer-input')
        field.fill('已有的草稿')
        field.press('Control+k')
        expect(page.locator('.work-search')).to_have_count(0)
        assert not attempts
        button(page, '任务中心').focus()
        page.keyboard.press('Control+k')
        view = review(page, 'search')
        rows = view.locator('.record-hit')
        expect(rows).to_have_count(1)
        expect(rows.first).to_contain_text('recent')
        keyword = view.get_by_role('searchbox')
        with page.expect_request(url):
            keyword.fill('slow')
        keyword.fill('new')
        expect(rows.first).to_contain_text('first')
        held.pop().fulfill(json={'items': []})
        expect(rows).to_have_count(1)
        press(view.locator('.record-more'))
        expect(rows).to_have_count(2)
        expect(rows.last).to_contain_text('second')
        expect(rows.last).to_be_focused()
        press(view.locator('.record-more'))
        expect(view.get_by_role('alert')).to_be_visible()
        expect(rows).to_have_count(0)
        press(button(view, '重试'))
        expect(rows.first).to_contain_text('first')
        assert attempts[-1] == {'view':'all','q':'new'}
        page.keyboard.press('Escape')
        expect(page.locator('.work-search')).to_have_count(0)
        expect(field).to_have_value('已有的草稿')
        expect(button(page, '任务中心')).to_be_focused()
        print('Search cancellation, keyboard focus, paging and withdrawn records passed', flush=True)


def main():
    out = os.getenv('CHAT_SCREENSHOTS')
    with local_host(None) as fixture, sync_playwright() as pw:
        with pw.chromium.launch(executable_path=os.getenv('CHROME_PATH')) as browser:
            app = Workbench(browser, fixture, Path(out) if out else None)
            search_failures(app)
            for width, lang in [(1470, 'zh'), (320, 'en'), (390, 'zh'), (1365, 'en')]:
                inspect(app, width, lang)


if __name__ == '__main__':
    main()
