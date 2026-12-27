"""Follow a real local detached job from cross-chat search without fetching logs."""
import os
import re
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import expect, sync_playwright
from workbench_activity import review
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
        page.set_default_timeout(9000)
        errors, requests, results = [], [], []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.on('request', lambda req: requests.append(urlparse(req.url)))
        page.on('response', lambda res: results.append(res) if res.url.endswith('/work-search') else None)

        def isolate(route):
            if '/icons/' in route.request.url:
                route.fulfill(status=204)
            elif route.request.url.startswith(f['url'] + '/'):
                route.continue_()
            else:
                route.abort()
        context.route('**/*', isolate)
        page.goto(f['url']+'/chat#conversation/'+f['conversationId'])
        expect(page.get_by_text('Command submitted', exact=True).first).to_be_visible()
        if mobile:
            page.locator('button.sidebar-edge-toggle[data-side="left"]').tap()
        page.locator('.sidebar-search__toggle[aria-controls]').click()
        field = page.locator('#workspace-assistant-search')
        field.fill('workspace_shell')
        field.press('Enter')
        view = review(page, 'search')
        row = view.locator('.record-hit')
        returned = 'Tool returned' if en else '调用已返回'
        exit_code = 'Exit code 7' if en else '退出码 7'

        def screen(label):
            settled(page)
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
            assert row.evaluate('node => node.scrollWidth <= node.clientWidth + 1')
            if folder := os.environ.get('JOB_SHOTS'):
                Path(folder).mkdir(parents=True, exist_ok=True)
                page.screenshot(path=Path(folder) / f'{label}-{lang}-{width}.png')

        expect(row).to_have_count(1)
        expect(row).to_contain_text(returned)
        expect(row.locator('.record-command')).to_contain_text('In progress' if en else '进行中')
        expect(row).not_to_contain_text('Succeeded' if en else '成功')
        screen('running')
        row.tap() if mobile else press(row)
        detail = review(page, 'calls').locator('.rp-call-detail')
        expect(detail.locator('.rp-command-state')).to_contain_text('In progress' if en else '进行中')
        Path(f['release']).touch()
        expect(detail.locator('.rp-command-state')).to_contain_text(exit_code, timeout=13000)
        page.keyboard.press('Escape')
        if mobile and page.locator('.review-page[data-view=calls]:not([hidden])').count():
            page.keyboard.press('Escape')
        expect(row.locator('.record-command')).to_contain_text(exit_code)
        expect(row).to_contain_text(returned)
        press(button(view, 'Issues' if en else '异常'))
        expect(row).to_have_count(1)
        keyword = view.get_by_role('searchbox')
        with page.expect_response('**/work-search'):
            keyword.fill('background exit code 7' if en else '后台命令 退出码 7')
        expect(row).to_contain_text(returned)
        expect(row.locator('.record-command')).to_contain_text('Failed' if en else '失败')
        screen('failed')
        assert results[-1].request.post_data_json['view'] == 'issues'
        for result in results:
            assert result.status == 200
            for hit in result.json()['items']:
                assert hit['callId'] == f['callId'] and hit['outcome'] == 'completed'
                assert set(hit['command']) <= {'state', 'background', 'exitCode'}
                assert f['jobId'] not in str(hit) and 'while [' not in str(hit)
        assert results[-1].json()['items'][0]['command'] == {'state':'failed','background':True,'exitCode':7}
        press(row)
        expect(review(page, 'calls').locator('.rp-command-state')).to_contain_text(exit_code)
        calls = [parse_qs(r.query)['call'] for r in requests if r.path.endswith('/calls') and 'call' in parse_qs(r.query)]
        assert len(calls) >= 2 and all(ids == [f['callId']] for ids in calls)
        assert not any(r.path.endswith('/workbench/jobs') for r in requests)
        assert not errors, errors
        print('Passed', lang, width, flush=True)
    finally:
        context.close()


if __name__ == '__main__':
    with sync_playwright() as p:
        with p.chromium.launch(executable_path=os.environ.get('CHROME_PATH')) as browser:
            for width, en in ((1366, False), (320, True), (390, False), (1280, True)):
                with local_host(None, fixture='job-evidence') as fixture:
                    assert re.fullmatch(r'http://127\.0\.0\.1:\d+', fixture['url'])
                    exercise(browser, fixture, width, en)
