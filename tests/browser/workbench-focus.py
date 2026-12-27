"""Check focus after nested workbench views and after closing the native dialog.

Run after building the workspace. Use --browser webkit or --browser firefox for
other Playwright engines. The fixture and browser context are always disposable.
"""
import argparse
import os

from playwright.sync_api import expect, sync_playwright

from workbench_activity import review
from workbench_host import Workbench, button, local_host, open_pane, press, settled


def activate(target, mode):
    if mode == 'tap':
        target.tap()
    elif mode == 'keyboard':
        press(target)
    else:
        if mode == 'unfocused':
            # Exercise WebKit's pointer behavior even on Chromium-only CI.
            # Only this button's next mouse press skips native focus.
            target.evaluate("""button => button.addEventListener('mousedown',
                event => event.preventDefault(), {once:true})""")
        target.click()


def commit_before_input(field, value):
    """Firefox can expose the committed DOM value before the final input event."""
    field.focus()
    field.evaluate("""el => {
        el.dispatchEvent(new CompositionEvent('compositionstart', {bubbles: true}))
        el.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'Enter', isComposing: true, bubbles: true, cancelable: true
        }))
    }""")
    expect(field).to_be_focused()
    field.evaluate("""(el, text) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
        setter.call(el, text)
        el.dispatchEvent(new CompositionEvent('compositionend', {data: text, bubbles: true}))
    }""", value)
    # Leave a render opportunity between the two events. A controlled field
    # must not put its old value back before the browser delivers input.
    field.evaluate("""(el, text) => el.dispatchEvent(new InputEvent('input', {
        data: text, inputType: 'insertCompositionText', bubbles: true
    }))""", value)
    assert field.input_value() == value, 'Committed search text was reset before input'


def timeline(app, width, mode):
    with app.workspace(width=width) as page:
        panel = open_pane(page, '协作时间线')
        group = panel.locator('button.rp-branch__block[data-partial]')
        group.scroll_into_view_if_needed()
        settled(page)
        activate(group, mode)
        calls = review(page, 'calls')
        search = calls.get_by_label('搜索调用')
        if mode == 'unfocused':
            commit_before_input(search, '读取文件')
            commit_before_input(search, 'missing.md')
        else:
            search.fill('missing.md')
        rows = calls.locator('.rp-call-list .work-entry')
        expect(rows).to_have_count(1)
        # Escape belongs to a populated search field before the enclosing dialog.
        page.keyboard.press('Escape')
        expect(search).to_have_value('')
        expect(rows).to_have_count(3)
        search.fill('missing.md')
        expect(rows).to_have_count(1)
        activate(rows.first, 'tap' if width < 600 else 'keyboard')
        expect(calls.locator('.rp-call-detail')).to_contain_text('missing.md')
        if width < 600:
            page.locator('.review-header').get_by_title('返回').tap()
            expect(search).to_have_value('missing.md')
            expect(rows).to_have_count(1)
            expect(rows.first).to_be_focused()
            page.locator('.review-header').get_by_title('关闭').tap()
        else:
            page.keyboard.press('Escape')
        expect(page.locator('dialog.review-window')).to_have_count(0)
        expect(group).to_be_focused()


def records(app, width, mode):
    with app.workspace('history', width=width) as page:
        if width < 600:
            button(page, '展开左侧栏').tap()
        launcher = page.locator('.sidebar-search__tasks')
        activate(launcher, mode)
        review(page, 'tasks')
        find = page.locator('.review-header').get_by_title('查找工作记录')
        activate(find, mode)
        search = review(page, 'search')
        keyword = search.get_by_role('searchbox')
        expect(keyword).to_be_focused()
        if mode == 'unfocused':
            commit_before_input(keyword, '文件版本')
            commit_before_input(keyword, 'notes.md')
        else:
            keyword.fill('notes.md')
        activate(button(search, '交付'), mode)
        rows = search.locator('.record-hit')
        expect(rows).to_have_count(3)
        if mode == 'unfocused':
            keyword.focus()
            # Some IMEs label their acceptance key with legacy 229 only.
            accepted = keyword.evaluate("""el => {
                const key = new KeyboardEvent('keydown', {key: 'Enter', bubbles: true, cancelable: true})
                Object.defineProperty(key, 'keyCode', {value: 229})
                return el.dispatchEvent(key)
            }""")
            assert accepted, 'IME confirmation should not open a result'
            expect(keyword).to_be_focused()
        middle = rows.nth(1)
        activate(middle, mode)
        expect(review(page, 'evidence').locator('.evidence-download')).to_be_visible()
        back = page.locator('.review-header').get_by_title('返回')
        if width < 600:
            back.tap()
        else:
            page.keyboard.press('Escape')
        expect(middle).to_be_focused()
        expect(keyword).to_have_value('notes.md')
        page.keyboard.press('ArrowDown')
        expect(rows.last).to_be_focused()
        page.keyboard.press('Home')
        expect(rows.first).to_be_focused()
        page.keyboard.press('ArrowUp')
        expect(keyword).to_be_focused()
        activate(button(search, '全部'), mode)
        keyword.fill('missing.md')
        expect(rows).to_have_count(1)
        activate(rows.first, mode)
        expect(review(page, 'calls').locator('.rp-call-detail')).to_contain_text('missing.md')
        if width < 600:
            back.tap()
            expect(review(page, 'calls').locator('.rp-call-list')).to_be_visible()
        activate(back, mode)
        expect(rows.first).to_be_focused()
        expect(keyword).to_have_value('missing.md')
        activate(back, mode)
        expect(find).to_be_focused()
        compare = page.locator('.review-compare')
        activate(compare, mode)
        expect(review(page, 'comparison').locator('.rc-settings')).to_be_visible()
        page.keyboard.press('Escape')
        expect(compare).to_be_focused()
        page.keyboard.press('Escape')
        expect(page.locator('dialog.review-window')).to_have_count(0)
        expect(launcher).to_be_focused()


def exercise(app):
    for width, mode in [(1470, 'click'), (1470, 'keyboard'), (390, 'tap'), (1470, 'unfocused')]:
        for scenario in (timeline, records):
            scenario(app, width, mode)
            print(scenario.__name__, width, mode, 'passed', flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--browser', choices=['chromium', 'webkit', 'firefox'], default='chromium')
    parser.add_argument('--executable-path')
    args = parser.parse_args()
    if not __debug__:
        parser.error('Run with Python assertions enabled.')
    executable = args.executable_path or (os.getenv('CHROME_PATH') if args.browser == 'chromium' else None)
    with local_host(None) as fixture, sync_playwright() as pw:
        browser = getattr(pw, args.browser).launch(executable_path=executable)
        try:
            exercise(Workbench(browser, fixture, None))
        finally:
            browser.close()
