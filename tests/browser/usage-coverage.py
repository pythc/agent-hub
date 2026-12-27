"""Usage presentation. Real loopback ledger plus response-only edge cases."""
import os
from datetime import date, timedelta
from pathlib import Path
from playwright.sync_api import expect, sync_playwright
from workbench_host import Workbench, button, local_host, press, settled


def open_usage(page, zh, retry=False):
    choice = button(page.locator('.conversation-sidebar__dock'), '通用设置' if zh else 'Settings')
    if not choice.is_visible():
        page.locator('button.sidebar-edge-toggle[data-side="left"]').click()
    choice.click()
    dialog = page.locator('.settings-dialog')
    button(dialog.locator('.settings-nav'), '用量' if zh else 'Usage').click()
    if retry:
        error = dialog.locator('.settings-notice')
        expect(error).to_contain_text('请稍后重试' if zh else 'Could not load usage')
        press(button(error, '重试' if zh else 'Retry'))
    view = dialog.locator('.settings-usage')
    expect(view.locator('[data-usage-level]')).to_have_count(365)
    settled(page)
    return view


def check_width(page, view):
    settled(page)
    issues = view.evaluate("""root => {
      const bounds = root.getBoundingClientRect();
      return [root, ...root.querySelectorAll('.usage-months,.usage-model-info,.usage-model-count,button')]
       .filter(el => el.scrollWidth - el.clientWidth > 1 || el.getBoundingClientRect().right > bounds.right + 1)
       .map(el => [el.className, el.textContent.substring(0,40), el.scrollWidth, el.clientWidth]);
    }""")
    assert not issues, issues


def sample(view, model):
    return view.locator('.usage-model-info').filter(has_text=model).locator('.usage-model-count')


def current_connections(route):
    response = route.fetch()
    settings = response.json()
    settings['current']['config']['backends'].update({
        'plan': dict(kind='openai-responses', label='Plan',
                     subscription=dict(provider='chatgpt', account='fixture',
                                       owner=dict(source='fixture', actor='fixture'), backgroundAuthorized=False)),
        'local': dict(kind='openai-chat', label='OpenCode', baseUrl='opencode://local'),
        'remote': dict(kind='openai-chat', label='Hosted', baseUrl='https://example.invalid/v1'),
    })
    route.fulfill(response=response, json=settings)


def variants(data, kind):
    # The host's step-to-day aggregation has its own usage-statistics.spec.ts.
    days = data['overview']['activity']
    for i, day in enumerate(days):
        if kind == 'mixed':
            # End on a Sunday with a single week spanning two years.
            day['date'] = (date(2027, 1, 3) - timedelta(days=len(days) - 1 - i)).isoformat()
        day.update(tokens=None, calls=0, incompleteCalls=0)
    rows = data['overview']['breakdown'] = {}
    full = dict(total='complete', input='complete', output='complete', cached='complete')
    missing = {key: 'missing' for key in full}

    def put(index, name, coverage, total=None, cached=0, backend='fixture'):
        day = days[index]
        day.update(calls=1, tokens=total, incompleteCalls=int(total is None))
        row = dict(model=name, backend=backend, calls=1, purpose='direct',
                   total=total, cached=cached, input=(total or 0) - cached, output=0, unsplit=0)
        if coverage is not None:
            row.update(coverage=coverage)
        rows[day['date']] = [row]

    put(-1, 'legacy' if kind == 'legacy' else 'missing', None if kind == 'legacy' else missing,
        8 if kind == 'legacy' else None)
    if kind == 'mixed':
        put(-2, 'zero', full, 0, backend='remote')
        put(-3, 'unknown-cache', dict(full, cached='missing'), 11, backend='local')
        put(-4, 'mixed-' + 'version/' * 10, full, 20000, 4000, backend='plan')
        put(-5, 'mixed-' + 'version/' * 10, dict(full, cached='missing'), 5000, backend='plan')
    return data


def scenario(app, width, lang, kind):
    zh = lang == 'zh'
    with app.workspace(width=width, lang=lang) as page:
        if kind == 'mixed':
            page.route('**/configuration', current_connections)
        if kind != 'real':
            def replace(route):
                response = route.fetch()
                route.fulfill(response=response, json=variants(response.json(), kind))
            page.route('**/api/usage-statistics?*', replace)
        if kind in ('mixed', 'empty'):
            def context(route):
                raw = route.fetch()
                row = raw.json()
                row.update(inputTokens=10, cachedInputTokens=0 if kind == 'mixed' else None)
                route.fulfill(response=raw, json=row)
            page.route('**/conversations/' + app.fixture['direct'] + '/context', context)
            with page.expect_response('**/conversations/' + app.fixture['direct'] + '/context'):
                page.reload(wait_until='domcontentloaded')
        if kind == 'legacy':
            page.route('**/api/usage-statistics?*', lambda route: route.fulfill(
                status=503, headers={'x-workbench-test': '1'}, json={'code': 'usage_statistics_unavailable'}), times=1)
        usage = open_usage(page, zh, retry=kind == 'legacy')
        if kind in ('mixed', 'empty'):
            label = '缓存命中 ' if zh else 'Cache hits '
            state = '0' if kind == 'mixed' else '未上报' if zh else 'Not reported'
            expect(usage.locator('.usage-context')).to_contain_text(label + state)
        check_width(page, usage)
        if kind == 'real':
            expect(sample(usage, 'workbench-fixture')).to_contain_text('其中缓存' if zh else 'Cached')
            expect(usage.locator('.usage-coverage-note')).to_have_count(0)
        elif kind == 'legacy':
            expect(sample(usage, 'legacy')).to_contain_text('缓存 —' if zh else 'Cached —')
            expect(usage).to_contain_text('旧版记录' if zh else 'Older records')
        else:
            absent = '未上报' if zh else 'Not reported'
            expect(sample(usage, 'missing')).to_contain_text(absent)
            if kind == 'empty':
                expect(usage.locator('.usage-summary')).to_contain_text(absent)
                expect(usage.locator(':scope > div').last).to_contain_text(absent)
            else:
                expect(usage.locator('.usage-summary > div').nth(3)).to_contain_text('—')
                app.frame(page, 'usage-mixed')
                rows = usage.locator('.usage-model-name')
                expect(rows.filter(has_text='Plan')).to_contain_text('订阅' if zh else 'Subscription')
                expect(rows.filter(has_text='OpenCode')).to_contain_text('CLI')
                expect(rows.filter(has_text='Hosted')).to_contain_text('API')
                expect(usage).to_contain_text('当前设置' if zh else 'current settings')
                expect(sample(usage, 'zero')).to_contain_text('缓存 0' if zh else 'Cached 0')
                expect(sample(usage, 'unknown-cache')).to_contain_text('缓存 —' if zh else 'Cached —')
                expect(sample(usage, 'mixed-')).to_contain_text('4.0K（部分）' if zh else '4.0K (partial)')
                usage.locator('.usage-model-info').first.scroll_into_view_if_needed()
                app.frame(page, 'usage-breakdown')
                columns = usage.locator('.usage-day')
                expect(columns.nth(-1)).to_have_attribute('data-empty', 'missing')
                expect(columns.nth(-2)).to_have_attribute('data-empty', 'complete')
                columns.last.focus()
                page.keyboard.press('ArrowLeft')
                expect(columns.nth(-2)).to_be_focused()
                page.keyboard.press('Enter')
                expect(usage.locator('.usage-day-reading')).to_contain_text('0 tokens')
                expect(usage.locator('.usage-model-info')).to_have_count(1)
                if width < 600:
                    columns.nth(-3).tap()
                else:
                    press(columns.nth(-3))
                expect(usage.locator('.usage-day-reading')).to_contain_text('缓存 —' if zh else 'Cached —')
                expect(columns.nth(-3)).to_have_attribute('aria-pressed', 'true')
                check_width(page, usage)
                app.frame(page, 'usage-selected')
                press(button(usage, '近 30 天' if zh else '30 days'))
                expect(columns).to_have_count(30)
                columns.last.focus()
                page.keyboard.press('Home')
                expect(columns.first).to_be_focused()
                page.keyboard.press('End')
                expect(columns.last).to_be_focused()
                press(button(usage, '调用次数' if zh else 'Calls'))
                press(columns.nth(-1))
                expect(usage.locator('.usage-day-reading')).to_contain_text('1 次调用' if zh else '1 call')
                press(button(usage, '每周' if zh else 'Weekly'))
                weeks = usage.locator('div[title*=" – "]')
                expect(weeks).to_have_count(16)
                expect(weeks.last).to_have_attribute('title', '2026-12-28 – 2027-01-03 · ' +
                    ('2.5 万（部分） tokens' if zh else '25.0K (partial) tokens'))
                check_width(page, usage)
                press(button(usage, '累计' if zh else 'Cumulative'))
                expect(usage).to_contain_text('当前总计' if zh else 'Total')
        check_width(page, usage)
        print('Usage', kind, width, lang, 'passed', flush=True)


with local_host(None) as fixture, sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.getenv('CHROME_PATH'))
    try:
        app = Workbench(browser, fixture, Path(os.environ['CHAT_SCREENSHOTS']) if os.getenv('CHAT_SCREENSHOTS') else None)
        for width, lang in [(1470, 'zh'), (320, 'en')]:
            for value in ['real', 'mixed', 'empty', 'legacy']:
                scenario(app, width, lang, value)
        scenario(app, 390, 'zh', 'mixed')
        scenario(app, 840, 'en', 'mixed')
    finally:
        browser.close()
