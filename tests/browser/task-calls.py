"""Exercise real task-to-tool links with a fresh loopback host after build:workspace."""
import os
import re
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import expect, sync_playwright
from workbench_host import button, local_host, open_pane, settled


def exercise(browser, f, width, en):
    mobile = width < 600
    context = browser.new_context(viewport={'width': width, 'height': 856 if mobile else 960},
                                  locale='en-US' if en else 'zh-CN', is_mobile=mobile, has_touch=mobile,
                                  color_scheme='dark' if mobile else 'light',
                                  reduced_motion='reduce' if mobile else 'no-preference')
    try:
        name, value = f['cookie'].split('=', 1)
        context.add_cookies([dict(name=name, value=value, url=f['url'])])
        lang = 'en' if en else 'zh'
        context.add_init_script("localStorage.setItem('roppo-workspace:interface', JSON.stringify({language:'"+lang+"'}))")
        page = context.new_page()
        page.set_default_timeout(9000)
        errors, requests = [], []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.on('request', lambda req: requests.append(urlparse(req.url))
                if urlparse(req.url).path.endswith('/calls') else None)

        def screen(label):
            settled(page)
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
            if folder := os.environ.get('TASK_CALL_SHOTS'):
                Path(folder).mkdir(parents=True, exist_ok=True)
                page.screenshot(path=Path(folder) / f'{label}-{lang}-{width}.png')

        page.goto(f['url'] + '/chat#conversation/' + f['active'])
        if mobile:
            page.locator('.sidebar-edge-toggle[data-side=left]').tap()
        page.locator('.sidebar-search__tasks').click()
        tasks = page.locator('.review-page[data-view=tasks]:not([hidden])')
        tasks.locator('button.task-row[data-kind=task]').filter(has_text='Cross-turn audit').click()
        detail = tasks.locator('.task-detail')
        title = 'Related calls' if en else '查看相关调用'
        link = detail.locator('.task-links button').filter(has_text=title)
        expect(link).to_have_text(title + ' · 2')
        expect(detail).to_contain_text('without a turn ID' if en else '旧工具记录缺少轮次信息')
        screen('task')
        link.click()
        active = page.locator('.review-page[data-view=calls]:not([hidden])')
        rows = active.locator('.rp-call-list .work-entry')
        expect(active.locator('.work-list-head h3')).to_have_text('This task' if en else '本任务调用')
        expect(rows).to_have_count(2)
        expect(rows.first).to_contain_text('first.md')
        expect(rows.last).to_contain_text('next.md')
        screen('task-calls')
        rows.last.click()
        expect(active.locator('.rp-call-detail h2')).to_contain_text('next.md')
        screen('task-call-record')
        active.locator('.rp-call-tool button').click()
        expect(rows).to_have_count(1)
        expect(rows.first).to_contain_text('next.md')
        active.locator('.rp-call-applied button').click()
        expect(rows).to_have_count(2)
        active.locator('.rp-call-tools button').first.click()
        expect(rows).to_have_count(2)
        page.keyboard.press('Escape')
        expect(link).to_be_visible()
        assert requests and all(p.path == '/api/chat/conversations/' + f['conversationId'] + '/calls' for p in requests)
        queries = [parse_qs(p.query) for p in requests]
        assert all(q.get('task') == [f['task']] for q in queries), queries
        exact = [q['call'][0] for q in queries if 'call' in q]
        assert f['related'][1] in exact and set(exact) <= set(f['related'])

        # The failure predates the newest two pages. Exercise both summary
        # links, related calls, full-history filter reset and cursor direction.
        page.goto(f['url'] + '/chat#conversation/' + f['long'])
        page.reload()
        expect(page.get_by_text('Audit complete', exact=True).first).to_be_visible()
        requests.clear()
        if mobile:
            page.locator('.sidebar-edge-toggle[data-side=left]').tap()
        page.locator('.sidebar-search__tasks').click()
        tasks.locator('button.task-row[data-kind=run]').filter(has_text='Investigate first failure').click()
        detail.locator('.task-attention').click()
        expect(rows).to_have_count(1)
        expect(rows.first).to_contain_text('retry.md')
        expect(rows.first).to_contain_text('Failed' if en else '失败')
        screen('first-failure')
        rows.first.click()
        expect(active.locator('.rp-call-detail h2')).to_contain_text('retry.md')
        active.locator('.rp-call-tool button').click()
        expect(rows).to_have_count(3)
        expect(rows.last).to_contain_text('Succeeded' if en else '成功')
        expect(active.locator('.rp-call-overview').first).to_contain_text('Retry history is unknown' if en else '无法确认是否重试')
        screen('same-target')
        active.locator('.rp-call-applied button').click()
        expect(rows).to_have_count(100)
        expect(active.locator('.rp-call-more')).to_have_text('Load earlier calls' if en else '加载更早的调用')
        active.locator('.rp-call-tools button').last.click()
        state = active.locator('.rp-call-filters select').first
        state.select_option('completed')
        more = active.locator('.rp-call-more')
        expect(more).to_have_text('Load more' if en else '加载更多')
        more.click()
        expect(rows).to_have_count(200)
        more.click()
        expect(rows).to_have_count(204)
        state.select_option('failed')
        expect(rows).to_have_count(1)
        expect(rows.first).to_contain_text('retry.md')
        button(page.locator('dialog.review-window'), 'Close' if en else '关闭').click()
        expect(page.locator('dialog.review-window')).to_have_count(0)
        inspector = open_pane(page, 'Context usage' if en else '上下文用量')
        inspector.locator('button.rpi-issues').click()
        expect(rows).to_have_count(1)
        expect(rows.first).to_contain_text('retry.md')
        queries = [parse_qs(p.query) for p in requests]
        assert sum(q.get('status') == ['attention'] for q in queries) >= 2, queries
        assert any(q.get('related') == [f['failed']] for q in queries), queries
        assert any(q.get('status') == ['completed'] and 'after' in q for q in queries), queries
        assert all(q.get('run') == [f['run']] for q in queries if 'call' not in q), queries
        assert not errors, errors
        print('Passed', lang, width)
    finally:
        context.close()


if __name__ == '__main__':
    with local_host(None, fixture='task-calls') as fixture, sync_playwright() as p:
        assert re.fullmatch(r'http://127\.0\.0\.1:\d+', fixture['url'])
        browser = p.chromium.launch(executable_path=os.environ.get('CHROME_PATH'))
        try:
            for language in (False, True):
                for viewport in (1470, 390):
                    exercise(browser, fixture, viewport, language)
        finally:
            browser.close()
