"""Verify background receipts, on-demand log pages and synthetic browser evidence on isolated hosts."""
import os
import re
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import expect, sync_playwright
from workbench_host import button, local_host, press, settled


def exercise(browser, f, width, en):
    mobile = width < 600
    lang = 'en' if en else 'zh'
    context = browser.new_context(viewport={'width': width, 'height': 740 if mobile else 960},
                                  locale='en-US' if en else 'zh-CN', is_mobile=mobile, has_touch=mobile,
                                  color_scheme='dark' if mobile else 'light',
                                  reduced_motion='reduce' if mobile else 'no-preference')
    try:
        name, value = f['cookie'].split('=', 1)
        context.add_cookies([dict(name=name, value=value, url=f['url'])])
        context.add_init_script("localStorage.setItem('roppo-workspace:interface', JSON.stringify({language:'"+lang+"'}))")
        page = context.new_page()
        page.set_default_timeout(8500)
        errors, requests, outputs = [], [], []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.on('request', lambda req: requests.append(urlparse(req.url)))
        page.on('response', lambda response: outputs.append(response)
                if urlparse(response.url).path.endswith('/workbench/jobs') and response.status == 200 else None)

        def isolate(route):
            url = route.request.url
            if '/icons/' in url:
                route.fulfill(status=204)
            elif url.startswith(f['url'] + '/'):
                route.continue_()
            else:
                route.abort()
        context.route('**/*', isolate)

        def capture(label):
            settled(page)
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
            for item in page.locator('.task-detail:visible, .rp-call-detail:visible').all():
                assert item.evaluate('node => node.scrollWidth <= node.clientWidth + 1')
            if folder := os.environ.get('JOB_SHOTS'):
                Path(folder).mkdir(parents=True, exist_ok=True)
                page.screenshot(path=Path(folder) / f'{label}-{lang}-{width}.png')

        page.goto(f['url']+'/chat#conversation/'+f['conversationId'])
        expect(page.get_by_text('Command submitted', exact=True).first).to_be_visible()
        page.locator('button.message-result').first.click()
        tasks = page.locator('.review-page[data-view=tasks]:not([hidden])')
        result = tasks.locator('.task-detail')
        link = result.locator('.task-links button').filter(has=page.locator('.rp-command-state'))
        expect(link).to_contain_text('In progress' if en else '进行中')
        expect(result).to_contain_text('Background jobs still running' if en else '仍有 1 项后台工作')
        capture('run')
        if mobile:
            link.tap()
        else:
            press(link)
        calls = page.locator('.review-page[data-view=calls]:not([hidden])')
        detail = calls.locator('.rp-call-detail')
        expect(detail.locator('.rp-command-state')).to_contain_text('In progress' if en else '进行中')
        assert any(parse_qs(r.query).get('call') == [f['callId']] for r in requests)
        assert not any(r.path.endswith('/workbench/jobs') for r in requests)
        Path(f['release']).touch()
        exit_code = 'Exit code 7' if en else '退出码 7'
        expect(detail.locator('.rp-command-state')).to_contain_text(exit_code, timeout=13000)
        expect(detail).to_contain_text('Tool returned' if en else '调用已返回')
        capture('exit')
        page.route('**/workbench/jobs?*', lambda route: route.fulfill(status=503, json={}), times=1)
        button(detail, 'Show output' if en else '查看命令输出').click()
        expect(detail).to_contain_text('Command output unavailable' if en else '暂时无法读取命令输出')
        button(detail, 'Refresh output' if en else '刷新输出').click()
        button(detail, 'Next output' if en else '下一段输出').click()
        expect(detail.locator('.rp-job-output pre')).to_contain_text('done')
        button(detail, 'Previous output' if en else '上一段输出').click()
        expect(button(detail, 'Next output' if en else '下一段输出')).to_be_visible()
        jobs = [parse_qs(r.query) for r in requests if r.path.endswith('/workbench/jobs')]
        assert jobs and all(q.get('jobId') == [f['jobId']] and q.get('callId') == [f['callId']] for q in jobs)
        assert outputs
        for output in outputs:
            record = output.json()
            assert set(record) == {'selected'}
            assert set(record['selected']) <= {'id', 'output', 'error', 'offset', 'nextOffset'}
        button(detail, 'Hide output' if en else '收起命令输出').click()
        expect(detail.locator('.rp-job-output')).to_have_count(0)
        if mobile:
            page.keyboard.press('Escape')
        rows = calls.locator('.rp-call-list .work-entry')
        rows.filter(has_text='Capture page' if en else '截取网页画面').click()
        expect(detail).to_contain_text('docs.example')
        expect(detail).not_to_contain_text('private')
        button(detail, 'View screenshot' if en else '查看截图').click()
        expect(detail.locator('.rp-capture img')).to_be_visible()
        assert detail.locator('.rp-capture img').evaluate('img => img.naturalWidth > 0')
        capture('capture')
        if mobile:
            page.keyboard.press('Escape')
        rows.filter(has_text='Search web' if en else '搜索网页').click()
        expect(detail).to_contain_text('Searches (2)' if en else '2 次搜索')
        expect(detail).to_contain_text('docs.example')
        capture('web')
        if mobile:
            page.keyboard.press('Escape')
        rows.filter(has_text='Read web pages' if en else '批量读取网页').click()
        detail.locator('.rp-page-receipts summary').click()
        expect(detail.locator('.rp-page-receipts li')).to_have_count(2)
        expect(detail).to_contain_text('HTTP 503')
        expect(detail).not_to_contain_text('0123456789abcdef')
        capture('batch')
        if mobile:
            page.keyboard.press('Escape')
        page.keyboard.press('Escape')
        expect(link).to_contain_text(exit_code)
        expect(result).not_to_contain_text('Background jobs still running' if en else '仍有 1 项后台工作')
        assert not errors, errors
        print('Passed', lang, width)
    finally:
        context.close()


if __name__ == '__main__':
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=os.environ.get('CHROME_PATH'))
        try:
            for viewport, english in ((1366, False), (390, True), (320, False), (1280, True)):
                with local_host(None, fixture='job-evidence') as fixture:
                    assert re.fullmatch(r'http://127\.0\.0\.1:\d+', fixture['url'])
                    exercise(browser, fixture, viewport, english)
        finally:
            browser.close()
