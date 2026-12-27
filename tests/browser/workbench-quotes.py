"""Exercise quoting and returning to the original on an isolated workbench host."""
import os
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from workbench_host import Workbench, button, local_host, press, settled


def compose(app, width, lang):
    """Quoting from either side must keep typed text and the current draft's identity."""
    with app.workspace(width=width, lang=lang) as page:
        touch = width < 600
        draft = '请解释这一处，保留我已有的文字。'
        posted = []
        page.on('request', lambda r: posted.append(r.url) if r.method == 'POST' and r.url.endswith('/messages') else None)
        field = page.locator('textarea.chat-composer-input')
        field.fill(draft)
        user = page.locator('.user-bubble').first
        user.scroll_into_view_if_needed()
        settled(page)
        label = '引用此消息到输入框' if lang == 'zh' else 'Quote this message'
        remove = button(page, '取消引用' if lang == 'zh' else 'Remove quote')
        quote = button(user, label)
        if touch:
            bounds, box = quote.bounding_box(), user.bounding_box()
            assert 0 <= bounds['x'] and bounds['x'] + bounds['width'] <= box['x']
            assert bounds['width'] >= 32
            app.frame(page, 'quote-touch')
            quote.tap()
        else:
            user.locator('.copy-button').focus()
            page.keyboard.press('Tab')
            expect(quote).to_be_focused()
            expect(quote).to_have_css('outline-style', 'solid')
            expect(quote.locator('..')).to_have_css('opacity', '1')
            page.keyboard.press('Enter')
        expect(field).to_be_focused()
        expect(field).to_have_value(draft)
        self_quote = page.locator('.conversation-stage__composer').get_by_text(
            '引用 · 你' if lang == 'zh' else 'Quote · You', exact=True)
        expect(self_quote).to_be_visible()
        expect(page.locator('.composer-quote')).to_have_css('opacity', '1')
        app.frame(page, 'quote-self')
        page.evaluate('(id) => location.hash = "conversation/" + id', app.fixture['history'])
        expect(page.get_by_text('归档记录 136', exact=True)).to_be_visible()
        expect(remove).to_have_count(0)
        expect(field).to_have_value('')
        page.evaluate('(id) => location.hash = "conversation/" + id', app.fixture['direct'])
        expect(self_quote).to_be_visible()
        remove.tap() if touch else press(remove)
        expect(field).to_be_focused()
        expect(field).to_have_value(draft)
        expect(remove).to_have_count(0)

        reply = button(page.locator('.message-actions'), label).last
        reply.tap() if touch else press(reply)
        expect(field).to_be_focused()
        expect(page.locator('.conversation-stage__composer')).to_contain_text('已交付两版 notes.md')
        expect(field).to_have_value(draft)
        expect(self_quote).to_have_count(0)
        expect(page.locator('.composer-quote')).to_have_css('opacity', '1')
        app.frame(page, 'quote-assistant')
        assert not posted


def return_to_history(app):
    """Quote a much earlier row, send once, reload, then jump to its exact original."""
    with app.workspace('history', width=390) as page:
        original = page.locator('[data-workspace-anchor="review-point-3"]')
        pane = page.locator('[data-chat-scroll]')
        for _ in range(6):
            if original.count():
                break
            before = page.locator('[data-workspace-anchor]').count()
            pane.evaluate('el => el.scrollTop = 0')
            expect(page.locator('[data-workspace-anchor]').nth(before)).to_be_attached()
            settled(page)
        expect(original).to_be_attached()
        button(original, '引用此消息到输入框').tap()
        field = page.locator('textarea.chat-composer-input')
        expect(field).to_be_focused()
        field.fill('请核对这条旧记录。')
        with page.expect_request('**/messages') as sending:
            button(page, '发送消息').tap()
        assert sending.value.post_data_json['quote'] == {'messageId': 'review-point-3'}
        expect(page.get_by_text('已收到本地演示消息。', exact=True)).to_be_visible()
        page.reload(wait_until='domcontentloaded')
        link = page.get_by_title('定位原消息', exact=True)
        expect(link).to_contain_text('归档记录 003')
        expect(link).to_contain_text('引用 · 你')
        expect(original).to_have_count(0)
        app.frame(page, 'quote-sent')
        field.fill('未发送的下一条')
        with page.expect_request('**?around=review-point-3*'):
            link.tap()
        expect(original).to_be_focused()
        expect(original).to_be_in_viewport()
        expect(original.locator('.user-bubble')).to_have_css('outline-style', 'solid')
        expect(field).to_have_value('未发送的下一条')
        app.frame(page, 'quote-origin')


def main():
    output = os.getenv('CHAT_SCREENSHOTS')
    with local_host(None) as fixture, sync_playwright() as pw:
        with pw.chromium.launch(executable_path=os.getenv('CHROME_PATH')) as browser:
            app = Workbench(browser, fixture, Path(output) if output else None)
            for width, lang in [(320, 'zh'), (390, 'en'), (1470, 'zh'), (1470, 'en')]:
                compose(app, width, lang)
            return_to_history(app)
    print('Quote controls, focus, isolated drafts and cross-page original lookup passed.')


if __name__ == '__main__':
    main()
