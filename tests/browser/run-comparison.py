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
        for i in [1, 2, 4, 3]:
            press(pane.locator('.rc-measures button').nth(i))
            check_width(page, pane)
        press(pane.locator('.rp-price summary'))
        fields = pane.locator('.rp-price input')
        for field, value in zip([fields.nth(i) for i in range(3)], ['3', '1', '12']):
            field.fill(value)
        expect(pane.locator('.rc-group').first).to_contain_text('$')
        check_width(page, pane)
        app.frame(page, 'run-usage')
        for group in ['version', 'date', 'tool']:
            pane.locator('.rc-search select').select_option(group)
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
        pane.locator('.rc-search select').select_option('model')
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
