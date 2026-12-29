"""Exercise the on-demand source disclosure with the isolated workbench and synthetic evidence."""
import os
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import expect, sync_playwright
from workbench_host import Workbench, button, local_host, settled


def exercise(app, width, lang):
    mobile = width < 600
    en = lang == 'en'
    run = app.fixture['run']
    reply = 'reply:direct:' + run
    calls = []
    version = 'f43f78deab563fc985567eff'
    with app.workspace(width=width, lang=lang) as page:
        def detail(route):
            response = route.fetch()
            body = response.json()
            if body.get('runId') == run:
                assert body['reply']['id'] == reply
                body['hasSources'] = True
            route.fulfill(response=response, json=body)

        def sources(route):
            assert route.request.method == 'GET'
            assert parse_qs(urlparse(route.request.url).query) == dict(run=[run], reply=[reply])
            calls.append(route.request.url)
            if len(calls) == 2:
                return route.fulfill(status=503, headers={'x-workbench-test': 'retry'}, json={})
            data = dict(runId=run, replyId=reply, experience=[], memories=[])
            if len(calls) in (1, 5):
                data['experience'] = [dict(method='Check every total against the signed manifest' if en else '逐项核对清单与签收单的合计数',
                    origin='saved_method', version=version, offered=True, inspected=True, compared=False, choice='use', executions=2),
                    dict(method='Keep totals separate' if en else '分别列出各组的合计数', messageId=reply,
                         origin='unverified_report', offered=True, inspected=False, compared=False, choice='reject', executions=0)]
                data['memories'] = [dict(kind='rule', revision=8, messageId='user:'+run)]
            elif len(calls) == 3:
                data['skill'] = dict(name='Weekly review', loaded=True)
            else:
                data.update(runId='wrong', skill=dict(name='Different turn', loaded=True))
            route.fulfill(json=data)

        page.route('**/work-detail?*', detail)
        page.route('**/run-sources?*', sources)
        if mobile:
            page.locator('.sidebar-edge-toggle[data-side=left]').tap()
        page.locator('.sidebar-search__tasks').click()
        center = page.locator('.review-page[data-view=tasks]:not([hidden])')
        center.locator('button.task-row[data-kind=run]').filter(has_text='核对清单并交付两版记录').click()
        area = center.locator('details.run-sources')
        toggle = area.locator('summary')
        expect(toggle).to_have_text('Sources for this turn' if en else '本轮依据')
        toggle.scroll_into_view_if_needed()
        settled(page)
        assert not calls
        if mobile:
            # An opaque native tap overlay briefly hides the disclosure label.
            expect(toggle).to_have_css('-webkit-tap-highlight-color', 'rgba(0, 0, 0, 0)')
        toggle.tap() if mobile else toggle.press('Enter')
        expect(area.locator('code')).to_have_text(version)
        expect(area).to_contain_text('Marked for use' if en else '助理标记采用')
        expect(area).to_contain_text('Assistant report, unverified' if en else '助理记录，未经独立核实')
        expect(button(area, 'View original message' if en else '查看原消息')).to_be_visible()
        area.scroll_into_view_if_needed()
        app.frame(page, 'turn-sources')
        assert area.evaluate('e => e.scrollWidth <= e.clientWidth')
        duration = toggle.locator('svg').evaluate('e => getComputedStyle(e).transitionDuration')
        assert (duration == '0s') == mobile
        toggle.press('Space')
        expect(area.locator('li')).to_have_count(0)
        toggle.press('Enter')
        button(area, 'Refresh' if en else '刷新').click()
        expect(area).to_contain_text('Weekly review')
        expect(area).to_contain_text('Version not recorded' if en else '版本未记录')
        expect(area.locator('code')).to_have_count(0)
        toggle.click()
        expect(area.locator('li')).to_have_count(0)
        toggle.click()
        expect(area).to_contain_text('No verifiable records' if en else '暂无可核对的依据')
        expect(area).not_to_contain_text('Different turn')
        assert len(calls) == 4
        toggle.click()
        expect(area.get_by_role('status')).to_have_count(0)
        toggle.click()
        link = ('View source of suggestion' if en else '查看经验来源') if mobile else (
            'View original message' if en else '查看原消息')
        button(area, link).click()
        expect(page.locator('dialog.review-window')).to_have_count(0)
        expect(page.get_by_text('核对清单并交付两版记录', exact=True).last).to_be_visible()


if __name__ == '__main__':
    with local_host(None) as fixture, sync_playwright() as p:
        browser = p.chromium.launch(executable_path=os.environ.get('CHROME_PATH'))
        try:
            shots = os.environ.get('TASK_CALL_SHOTS')
            app = Workbench(browser, fixture, Path(shots) if shots else None)
            for size in (1470, 390, 320):
                for locale in ('zh', 'en'):
                    exercise(app, size, locale)
                    print('Passed', size, locale)
        finally:
            browser.close()
