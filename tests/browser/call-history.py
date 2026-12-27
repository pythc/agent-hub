"""Verify full-scope search on an isolated 205-call loopback fixture after build:workspace."""
import os
from pathlib import Path
from urllib.parse import parse_qs, quote, urlparse

from playwright.sync_api import expect, sync_playwright
from workbench_host import button, local_host, open_pane, settled


def exercise(browser, f, en, width):
    narrow = width < 600
    language = 'en' if en else 'zh'
    context = browser.new_context(viewport={'width': width, 'height': 568 if width == 320 else 844 if narrow else 960},
                                  locale='en-US' if en else 'zh-CN', timezone_id='America/New_York',
                                  is_mobile=narrow, has_touch=narrow, color_scheme='dark' if narrow else 'light',
                                  reduced_motion='reduce' if narrow else 'no-preference')
    try:
        name, value = f['cookie'].split('=', 1)
        context.add_cookies([dict(name=name, value=value, url=f['url'])])
        context.add_init_script("localStorage.setItem('roppo-workspace:interface', JSON.stringify({language:'"+language+"'}))")
        page = context.new_page()
        page.set_default_timeout(9000)
        errors, requests = [], []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('request', lambda r: requests.append(r) if urlparse(r.url).path.endswith('/calls') else None)
        page.goto(f['url']+'/chat#conversation/'+f['conversationId'])
        expect(page.get_by_text('Archive ready', exact=True).first).to_be_visible()
        inspector = open_pane(page, 'Context usage' if en else '上下文用量')
        inspector.locator('button.rpi-issues').click()
        calls = page.locator('.review-page[data-view=calls]:not([hidden])')
        rows = calls.locator('.rp-call-list .work-entry')
        query = calls.locator('.work-search input')
        toggle = calls.locator('.rp-call-tools button').last
        refresh = calls.locator('.rp-call-tools button').first
        filters = calls.locator('.rp-call-filters')
        actor = filters.locator('select').nth(1)
        start, end = filters.locator('input').first, filters.locator('input').last
        clear = calls.locator('.rp-call-applied button')
        more = calls.locator('.rp-call-more')

        def ready(n):
            expect(rows).to_have_count(n)
            expect(calls.locator('.rp-call-list')).to_have_attribute('aria-busy', 'false')
            expect(rows).to_have_count(n)

        def screen(label):
            settled(page)
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
            assert calls.evaluate("""el => [...el.querySelectorAll('.work-list, .rp-call-filters, .rp-call-list, .work-reader')]
                                  .every(x => x.scrollWidth <= x.clientWidth + 1)""")
            if filters.is_visible():
                assert filters.evaluate('el => el.scrollHeight <= el.clientHeight + 1'), label
            if folder := os.environ.get('TASK_CALL_SHOTS'):
                Path(folder).mkdir(parents=True, exist_ok=True)
                page.screenshot(path=Path(folder)/f'{label}-{language}-{width}.png')

        clear.click()
        ready(100)
        expect(rows.first).to_contain_text('file-105.md')
        toggle.click()
        expect(actor.locator('option')).to_have_count(4)
        expect(actor).not_to_contain_text('internal-actor')
        actor.select_option('worker:archive-editor')
        ready(1)
        expect(rows.first).to_contain_text('初稿.md')
        screen('actor')
        clear.click()
        ready(100)
        start.fill('2025-11-02T01:30')
        end.fill('2025-11-02T01:30')
        ready(2)
        expect(rows.first).to_contain_text('archive-editor')
        expect(rows.last).to_contain_text('inspector')
        assert len(set(rows.locator('time').all_text_contents())) == 2
        screen('fold')
        clear.click()
        start.fill('2025-03-09T02:30')
        expect(filters.get_by_role('alert')).to_be_visible()
        ready(0)
        screen('gap')
        clear.click()
        toggle.click()
        ready(100)
        query.focus()
        query.dispatch_event('compositionstart')
        before = len(requests)
        query.fill('初稿')
        page.wait_for_timeout(360)
        assert len(requests) == before, 'IME composition triggered a query'
        query.dispatch_event('compositionend')
        ready(2)
        expect(rows.last).to_contain_text('inspector')
        query.press('ArrowDown')
        expect(rows.first).to_be_focused()
        rows.first.press('Enter')
        expect(calls.locator('.rp-call-detail')).to_contain_text('archive-editor')
        screen('early')
        if narrow:
            page.keyboard.press('Escape')
            expect(rows.first).to_be_focused()
        query.focus()
        query.press('Escape')
        expect(query).to_have_value('')
        ready(100)
        before = len(requests)
        query.press_sequentially('archive-editor', delay=10)
        ready(1)
        assert sum(1 for r in requests[before:] if r.method == 'POST' and r.post_data_json.get('term')) == 1
        query.fill('not-a-visible-target')
        ready(0)
        screen('no-results')
        query.fill('archive/private/初稿.md')
        calls.locator('.work-list-empty button').click()
        ready(2)
        expect(query).to_have_value('初稿.md')
        query.fill('Edit file' if en else '编辑文件')
        query.press('ArrowDown')
        ready(1)
        expect(rows.first).to_be_focused()
        expect(rows.first).to_contain_text('初稿.md')
        rows.first.click()
        calls.locator('.rp-call-tool button').click()
        ready(1)
        expect(rows.first.locator('.rp-call-origin')).to_be_visible()
        expect(calls.locator('.rp-call-overview').first).to_contain_text('Retry history is unknown' if en else '无法确认是否重试')
        screen('related')
        page.keyboard.press('Escape')
        if narrow:
            expect(calls.locator('.rp-call-detail')).to_be_visible()
            page.keyboard.press('Escape')
        expect(query).to_have_value('Edit file' if en else '编辑文件')
        ready(1)
        query.fill('file-')
        ready(100)
        expect(rows.first).to_contain_text('file-1.md')
        more.click()
        ready(200)
        more.click()
        ready(203)
        expect(rows.last).to_contain_text('file-204.md')
        with page.expect_response(lambda response: response.request.method == 'POST' and
                                  'after=' in response.url and response.request.post_data_json.get('term') == 'file-'):
            refresh.click()
        ready(203)
        assert len(set(rows.all_inner_texts())) == 203
        screen('refreshed')
        rows.last.click()
        calls.locator('.rp-call-tool button').click()
        ready(1)
        expect(rows.first).to_contain_text('file-204.md')
        page.keyboard.press('Escape')
        ready(203)
        expect(calls.locator('.rp-call-detail h2')).to_contain_text('file-204.md')
        if narrow:
            page.keyboard.press('Escape')
            expect(rows.last).to_be_focused()
        expect(query).to_have_value('file-')
        # A withdrawn owner check must never fallback to the unfiltered list.
        def revoke(route):
            if route.request.method == 'POST':
                route.fulfill(status=403, json={'code':'unavailable'})
            else:
                route.continue_()
        page.route('**/calls*', revoke)
        before = len(requests)
        query.fill('lost-scope')
        expect(calls.locator('.rp-call-list [role=alert]')).to_be_visible()
        ready(0)
        expect(calls.locator('.rp-call-detail')).to_have_count(0)
        assert not any(r.method=='GET' for r in requests[before:])
        page.unroute('**/calls*', revoke)
        calls.locator('.rp-call-list [role=alert] button').click()
        expect(calls.locator('.work-list-empty small')).to_be_visible()
        def previous_host(route):
            if route.request.method == 'POST':
                route.fulfill(status=404, json={'code':'not_found'})
            else:
                route.continue_()
        page.route('**/calls*', previous_host)
        before = len(requests)
        query.fill('old-client')
        expect(calls.locator('.rp-call-list [role=alert]')).to_contain_text(
            'host version' if en else '当前主机版本')
        assert not any(r.method=='GET' for r in requests[before:])
        page.unroute('**/calls*', previous_host)
        query.fill('')
        ready(100)
        if width != 320:
            button(page.locator('dialog.review-window'), 'Close' if en else '关闭').click()
            expect(page.locator('dialog.review-window')).to_have_count(0)
            timeline = open_pane(page, 'Team timeline' if en else '协作时间线')
            before = len(requests)
            # A historical bar can lie outside the initial time window.
            # The visible group link carries the same explicit call IDs.
            group = timeline.locator('button.rp-branch__call-link').filter(has_text='205')
            expect(group).to_have_count(1)
            group.click()
            ready(100)
            query.fill('file-204.md')
            ready(1)
            expect(rows.first).to_contain_text('file-204.md')
            pages = [parse_qs(urlparse(r.url).query) for r in requests[before:] if 'call=' not in r.url]
            assert pages and all(q.get('ids') for q in pages)
            assert {i for q in pages for i in q['ids'][0].split(',')} == set(f['ids'])
            assert all(r.method == 'GET' for r in requests[before:])
            screen('group')
        assert not errors, errors
        assert all('archive-editor' not in r.url and 'file-' not in r.url and 'not-a-visible-target' not in r.url
                   for r in requests)
        assert all(parse_qs(urlparse(r.url).query).get('run') == [f['run']] for r in requests if 'call=' not in r.url)
        print('Passed', language, width)
    finally:
        context.close()


def task_search(playwright):
    with local_host(None, fixture='task-calls') as f:
        client = playwright.request.new_context(extra_http_headers={'Cookie':f['cookie'],'Origin':f['url']})
        try:
            base = f['url']+'/api/chat/conversations/'+f['conversationId']+'/calls'
            url = base+'?task='+quote(f['task'])
            found = client.post(url, data={'term':'.md'})
            assert found.status == 200 and 'no-store' in found.headers['cache-control']
            assert [c['id'] for c in found.json()['calls']] == f['related']
            assert client.post(url, data={'term':'outside-task'}).json()['calls'] == []
            assert client.post(url+'&after='+f['unrelated'][0], data={'term':'.md'}).status == 404
            assert client.post(url+'&call='+f['related'][0], data={'term':'.md'}).status == 400
            assert client.get(base+'?term=invalid').status == 400
            bad = client.post(url, data={'do-not-echo-this-input':'invalid'})
            assert bad.status == 400 and 'do-not-echo-this-input' not in bad.text()
            large = client.post(url, data={'term':'x'*(65*1024)})
            assert large.status == 400 and len(large.text()) < 300
            print('Passed task boundary and POST limits')
        finally:
            client.dispose()


if __name__ == '__main__':
    with local_host(None, fixture='call-history') as fixture, sync_playwright() as p:
        task_search(p)
        browser = p.chromium.launch(executable_path=os.environ.get('CHROME_PATH'))
        try:
            for language in (False, True):
                for viewport in (1470, 390, 320):
                    exercise(browser, fixture, language, viewport)
        finally:
            browser.close()
