"""Headless Chrome checks on a fresh SQLite host and two local test model IDs."""
import os
from pathlib import Path
from playwright.sync_api import expect, sync_playwright
from workbench_activity import review
from workbench_host import Workbench, local_host, open_pane, press, settled


def check_width(page, pane):
    settled(page)
    overflow = pane.locator('.rc-wrap').evaluate("""root => {
      const rect = root.getBoundingClientRect();
      const controls = root.querySelectorAll('select, input, button, summary, .rc-cell');
      return Math.max(root.scrollWidth - root.clientWidth, ...Array.from(controls, item => {
        const r = item.getBoundingClientRect();
        return r.width ? Math.max(0, rect.left-r.left, r.right-rect.right) : 0;
      }));
    }""")
    assert overflow < 2, f'Comparison controls extend past dialog by {overflow} pixels'


def pick_measure(pane, measure):
    picker = pane.locator('.rc-metric')
    button = pane.locator(f'[data-metric="{measure}"]')
    if picker.is_visible():
        picker.select_option(measure)
    else:
        press(button)
    expect(picker).to_have_value(measure)
    expect(button).to_have_attribute('aria-pressed', 'true')


def check_verdict_filters(page, pane, rows, zh):
    # Presentation-only variants of a live row. Host attribution and revocation
    # are exercised against stored goals in chat-acceptance-metrics.spec.ts.
    fixture = next(row for row in rows if row['failedTools'] == 0 and row.get('conditions'))
    mixed = {**fixture, 'mixedTools': 1, 'toolCount': 1,
             'tools': [dict(name='direct_read', count=1, failed=0, mixed=1, activeMs=7, measured=1)],
             'acceptance': dict(passed=1, failed=2, other=3)}
    supplied = [mixed if row == fixture else row for row in rows]
    page.route('**/api/chat/run-comparisons*', lambda route: route.fulfill(json={'rows': supplied}))
    press(pane.locator('.rc-settings button'))
    changed = pane.locator('.rc-sample[data-run="' + mixed['runId'] + '"]')
    expect(changed.locator('.rc-problems')).to_contain_text('1 批部分成功' if zh else 'Mixed batches · 1')
    outcome = pane.locator('.rc-index select')
    for match in ('mixed', 'unaccepted'):
        outcome.select_option(match)
        expect(pane.locator('.rc-sample')).to_have_count(1)
        expect(changed).to_be_visible()
    press(changed.locator('.rc-open'))
    expect(changed.locator('.rc-details')).to_contain_text('1 / 2 / 3')
    pick_measure(pane, 'acceptance')
    expect(pane.locator('.rc-plot')).to_contain_text('1 / 2')
    check_width(page, pane)
    outcome.select_option('noVerdict')
    expect(pane.locator('.rc-sample')).to_have_count(len(rows) - 1)
    outcome.select_option('failed')
    expect(changed).to_have_count(0)
    pane.locator('.rc-axis').select_option('tool')
    pick_measure(pane, 'calls')
    press(pane.locator('.rc-group').filter(has_text='direct_read'))
    expect(outcome.locator('option[value=noVerdict]')).to_have_count(0)
    outcome.select_option('mixed')
    expect(pane.locator('.rc-sample')).to_have_count(1)
    expect(changed).to_be_visible()
    expect(changed.locator('.rc-problems')).not_to_contain_text('2 项验收未通过' if zh else 'Failed reviews')
    check_width(page, pane)


def scenario(app, width, lang):
    zh = lang == 'zh'
    with app.workspace(width=width, lang=lang) as page:
        rows = page.request.get(app.base + '/api/chat/run-comparisons').json()['rows']
        sample = next(r for r in rows if r.get('conditions'))
        repeated = [r for r in rows if r.get('conditions') == sample['conditions']]
        assert len(repeated) == 6 and len(set(r['models'][0] for r in repeated)) == 2
        assert next(r for r in rows if r['runId'] == app.fixture['run'])['deliveries'] == 2
        writes = []
        page.on('request', lambda r: writes.append(r.method) if '/api/chat/run-comparisons' in r.url and r.method != 'GET' else None)
        if width >= 700 and zh:
            press(page.locator('.sidebar-search__tasks'))
            review(page, 'tasks')
            press(page.locator('.review-compare'))
        else:
            screen = open_pane(page, '上下文用量' if zh else 'Context usage')
            press(screen.locator('.rpi-history'))
            pane = review(page, 'comparison')
            expect(pane.locator('.rc-sample')).to_have_count(1)
            pane.locator('.rc-settings select').first.select_option('all')
        pane = review(page, 'comparison')
        expect(pane.locator('.rc-sample')).to_have_count(6)
        expect(pane.locator('.rc-group')).to_have_count(2)
        check_width(page, pane)
        app.frame(page, 'run-compare')
        press(pane.locator('.rc-help summary'))
        expect(pane.locator('.rc-help')).to_contain_text('含后台任务' if zh else 'including background tasks')
        check_width(page, pane)
        press(pane.locator('.rc-help summary'))
        pick_measure(pane, 'acceptance')
        expect(pane.locator('.rc-group').first).to_contain_text('—')
        outcomes = pane.locator('.rc-index select')
        outcomes.select_option('noVerdict')
        expect(pane.locator('.rc-sample')).to_have_count(6)
        outcomes.select_option('unaccepted')
        expect(pane.locator('.rc-sample')).to_have_count(0)
        press(pane.locator('.rc-message button'))
        expect(pane.locator('.rc-sample')).to_have_count(6)
        for measure in ['result', 'calls', 'retry', 'delivery', 'usage']:
            pick_measure(pane, measure)
            check_width(page, pane)
        press(pane.locator('.rp-price summary'))
        fields = pane.locator('.rp-price input')
        for field, value in zip([fields.nth(i) for i in range(3)], ['3', '1', '12']):
            field.fill(value)
        expect(pane.locator('.rc-group').first).to_contain_text('$')
        check_width(page, pane)
        app.frame(page, 'run-usage')
        for group in ['version', 'date', 'tool']:
            pane.locator('.rc-axis').select_option(group)
            check_width(page, pane)
        expect(pane.locator('.rc-group')).to_have_count(1)
        press(pane.locator('.rc-group'))
        expect(pane.locator('.rc-sample')).to_have_count(1)
        press(pane.locator('.rc-open'))
        expect(pane.locator('.rc-details')).to_contain_text('direct_read')
        app.frame(page, 'run-tool')
        press(pane.locator('[data-open="calls"]'))
        review(page, 'calls')
        page.keyboard.press('Escape')
        pane = review(page, 'comparison')
        expect(pane.locator('[data-open="calls"]')).to_be_focused()
        press(pane.locator('[data-open="task"]'))
        active = review(page, 'tasks')
        expect(active.locator('.task-detail')).to_contain_text('缺失的文件')
        page.keyboard.press('Escape')
        if page.locator('.task-center:visible').count():
            page.keyboard.press('Escape')
        pane = review(page, 'comparison')
        expect(pane.locator('[data-open="task"]')).to_be_focused()
        pane.locator('.rc-filters > select').select_option('mixed')
        pane.locator('.rc-axis').select_option('model')
        expect(pane.locator('.rc-sample')).to_have_count(len(rows))
        pane.locator('.rc-search input').fill('fixture-alpha')
        # A newly created chat can inherit the most recently selected model.
        matching = {r['runId'] for r in rows if 'fixture-alpha' in r.get('models', [])}
        expect(pane.locator('.rc-sample')).to_have_count(len(matching))
        assert set(pane.locator('.rc-sample').evaluate_all('(rows) => rows.map(row=>row.dataset.run)')) == matching
        check_width(page, pane)
        pane.locator('.rc-search input').fill('never-match')
        expect(pane.locator('.rc-sample')).to_have_count(0)
        press(pane.locator('.rc-message button'))
        expect(pane.locator('.rc-sample')).to_have_count(len(rows))
        check_verdict_filters(page, pane, rows, zh)
        assert writes == []
        print(f'Comparison {width} {lang} passed', flush=True)


with local_host(None, '--comparison') as fixture, sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.getenv('CHROME_PATH'))
    try:
        workbench = Workbench(browser, fixture, Path(os.environ['CHAT_SCREENSHOTS']) if os.getenv('CHAT_SCREENSHOTS') else None)
        for size, language in [(1470, 'zh'), (390, 'zh'), (840, 'en'), (320, 'en')]:
            scenario(workbench, size, language)
    finally:
        browser.close()
