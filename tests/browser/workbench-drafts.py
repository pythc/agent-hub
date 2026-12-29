"""Exercise draft and receipt recovery against a disposable loopback host.

Run npm run build:workspace first. Set CHROME_PATH for a system browser.
Network faults are injected in one isolated browser context at a time.
"""
import argparse
import os
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from workbench_host import Workbench, button, local_host, press


def fault(route, status=503):
    route.fulfill(status=status, headers={'X-Workbench-Test': 'drafts'},
                  json={'code': 'simulated', 'error': '演示拒绝' if status == 422 else '演示网络故障'})


def change(app, page, key):
    page.evaluate('(id) => location.hash = "conversation/" + id', app.fixture[key])
    label = '归档记录 136' if key == 'history' else '已交付两版 notes.md。未找到 missing.md，请确认文件名。'
    expect(page.get_by_text(label, exact=True).last).to_be_visible()


def attach(page):
    picker = page.locator('.conversation-stage__composer input[type=file]')
    picker.set_input_files({'name': 'brief.txt', 'mimeType': 'text/plain', 'buffer': b'local fixture brief'})
    expect(button(page, '移除附件 brief.txt')).to_be_visible()


def rejected(app, url, width, lang):
    with app.workspace(width=width, lang=lang) as page:
        field = page.locator('textarea.chat-composer-input')
        waiting = []
        page.route(url + '/messages', lambda route: waiting.append(route))
        old, new = '  请保留这条很长的原始消息 ' + 'XYZ' * 48, '下一条新消息'
        field.fill(old)
        expect(button(page, 'Send' if lang == 'en' else '发送消息')).to_be_enabled()
        with page.expect_request(url + '/messages'):
            field.press('Enter')
        field.fill(new)
        fault(waiting.pop(), 422)
        preview = page.locator('.draft-preview')
        expect(preview).to_contain_text(old)
        expect(field).to_have_value(new)
        change(app, page, 'history')
        expect(preview).to_have_count(0)
        change(app, page, 'direct')
        press(preview)
        expect(page.locator('.draft-original')).to_contain_text(old)
        app.frame(page, 'draft-rejected')
        press(button(page, 'Prepend to draft' if lang == 'en' else '插入草稿开头'))
        expect(field).to_have_value(old + '\n\n' + new)
        expect(field).to_be_focused()
        expect(button(page, 'Send' if lang == 'en' else '发送消息')).to_be_enabled()
        with page.expect_request(url + '/messages'):
            field.press('Enter')
        fault(waiting.pop(), 422)
        expect(field).to_have_value(old + '\n\n' + new)
        expect(preview).to_have_count(0)


def hydrate(app, url):
    with app.workspace() as page:
        field = page.locator('textarea.chat-composer-input')
        text = '请分析附件'
        field.fill(text)
        attach(page)
        change(app, page, 'history')
        reads, posts = [], []
        page.route(url + '/attachments', lambda route: reads.append(route), times=1)

        def capture(route):
            posts.append(route.request.post_data_json)
            fault(route, 422)

        page.route(url + '/messages', capture)
        with page.expect_request(url + '/attachments'):
            change(app, page, 'direct')
        expect(field).to_have_value(text)
        expect(button(page, '发送消息')).to_be_disabled()
        field.press('Enter')
        expect(page.get_by_text('正在恢复附件…')).to_be_visible()
        app.frame(page, 'draft-hydrating')
        fault(reads.pop())
        expect(page.get_by_text('附件列表未同步')).to_be_visible()
        expect(button(page, '发送消息')).to_be_disabled()
        expect(field).to_have_value(text)
        assert not posts
        app.frame(page, 'draft-read-error')
        press(button(page, '重试'))
        expect(button(page, '发送消息')).to_be_enabled()
        with page.expect_response(url + '/messages'):
            field.press('Enter')
        expect(field).to_have_value(text)
        assert len(posts) == 1 and len(posts[0]['attachments']) == 1
        button(page, '移除附件 brief.txt').click()
        expect(button(page, '移除附件 brief.txt')).to_have_count(0)
        change(app, page, 'history')
        page.route(url + '/attachments', lambda route: fault(route), times=1)
        change(app, page, 'direct')
        press(button(page, '不带附件继续'))
        expect(button(page, '发送消息')).to_be_enabled()
        assert len(posts) == 1


def unknown(app, url):
    with app.workspace(width=390) as page:
        field = page.locator('textarea.chat-composer-input')
        field.fill('请按原请求重新发送')
        attach(page)
        bodies = []

        def drop_first(route):
            bodies.append(route.request.post_data)
            if len(bodies) == 1:
                fault(route)
            else:
                route.continue_()

        page.route(url + '/messages', drop_first)
        field.press('Enter')
        retry = button(page, '原样重试')
        expect(retry).to_be_visible()
        expect(field).to_have_value('')
        field.fill('不能覆盖我的新草稿')
        change(app, page, 'history')
        expect(retry).to_have_count(0)
        change(app, page, 'direct')
        expect(retry).to_be_visible()
        expect(button(page, '移除附件 brief.txt')).to_have_count(0)
        page.locator('.draft-preview').tap()
        expect(page.locator('.draft-original')).to_contain_text('原请求包含 1 个附件')
        app.frame(page, 'draft-unconfirmed')
        button(page, '核对送达').tap()
        expect(page.get_by_text('暂未确认送达，可稍后再核对。')).to_be_visible()
        assert len(bodies) == 1
        check = url + '?withPending=1&workspacePreview=1&toolCommands=1'
        page.route(check, lambda route: fault(route), times=1)
        with page.expect_response(check):
            retry.tap()
        expect(retry).to_be_enabled()
        assert len(bodies) == 1
        waiting = []
        page.route(check, lambda route: waiting.append(route), times=1)
        with page.expect_request(check):
            retry.tap()
        change(app, page, 'history')
        waiting.pop().continue_()
        change(app, page, 'direct')
        expect(retry).to_be_enabled()
        assert len(bodies) == 1
        with page.expect_response(url + '/messages') as accepted:
            retry.tap()
        assert accepted.value.ok
        expect(retry).to_have_count(0)
        expect(field).to_have_value('不能覆盖我的新草稿')
        assert len(bodies) == 2 and bodies[0] == bodies[1]
        expect(page.get_by_text('已收到本地演示消息。', exact=True).last).to_be_visible()


def committed(app, url, delay_receipt=False):
    with app.workspace() as page:
        field = page.locator('textarea.chat-composer-input')
        text = '延迟确认也只执行一次' if delay_receipt else '丢失回执也只执行一次'
        field.fill(text)
        attach(page)
        posts = []
        retry_clicked = None

        def hide_receipt(route):
            if retry_clicked and retry_clicked.evaluate('clicked => clicked()'):
                route.continue_()
                return
            res = route.fetch()
            view = res.json()
            for message in view['messages']:
                if message['text'] == text:
                    message.pop('clientMessageId', None)
            route.fulfill(response=res, json=view)

        if delay_receipt:
            page.route(url + '?withPending=1&workspacePreview=1&toolCommands=1', hide_receipt)

        def lose_response(route):
            posts.append(route.request.post_data_json)
            response = route.fetch(max_retries=0)
            assert response.ok
            fault(route)

        page.route(url + '/messages', lose_response)
        with page.expect_response(url + '/messages'):
            field.press('Enter')
        expect(page.get_by_text(text, exact=True).last).to_be_visible()
        expect(field).to_have_value('')
        change(app, page, 'history')
        with page.expect_response(url + '/attachments'):
            change(app, page, 'direct')
        expect(page.get_by_text(text, exact=True).last).to_be_visible()
        if delay_receipt:
            # Background refreshes must not reveal the receipt and remove Retry
            # between Playwright focusing the button and actually pressing Enter.
            retry = button(page, '原样重试')
            expect(retry).to_be_visible()
            retry_clicked = retry.evaluate_handle("""el => {
                let clicked = false;
                el.addEventListener('click', () => { clicked = true; }, {once: true});
                return () => clicked;
            }""")
            press(retry)
            assert retry_clicked.evaluate('clicked => clicked()')
        expect(button(page, '原样重试')).to_have_count(0)
        expect(field).to_have_value('')
        field.press('Enter')
        app.frame(page, 'draft-verified' if delay_receipt else 'draft-confirmed')
        messages = app.api(page, 'direct').json()['messages']
        accepted = [m for m in messages if m.get('text') == text]
        assert len(posts) == len(accepted) == 1
        assert accepted[0]['clientMessageId'] == posts[0]['clientMessageId']
        assert accepted[0]['attachments'][0]['id'] == posts[0]['attachments'][0]


def first_model(app, send_early=False):
    with app.workspace() as page:
        field = page.locator('textarea.chat-composer-input')

        def empty(route):
            # Mask the fixture's seeded chats only at bootstrap. Choosing a
            # model still creates a genuine new Direct conversation on the host.
            res = route.fetch()
            route.fulfill(response=res, json={**res.json(), 'conversations': [], 'preferredId': None, 'roppoRooms': False})

        page.route('**/workspace-bootstrap?recent=1', empty)
        with page.expect_response('**/workspace-bootstrap?recent=1'):
            page.goto(app.base + '/chat')
        page.locator('button[title^="模型连接"]').wait_for()
        text = '刚进入空白工作区'
        field.fill(text)
        page.locator('button[title^="模型连接"]').click()
        page.locator('.roppo-model-picker__current').click()
        if send_early:
            waiting, extra = [], []
            page.route(app.base + '/api/chat/direct-models', lambda route: waiting.append(route), times=1)
            page.on('request', lambda req: extra.append(req) if req.url.endswith('/conversations?mode=direct') else None)
            with page.expect_request(app.base + '/api/chat/direct-models'):
                page.locator('.roppo-model-picker__option').first.click()
            field.press('Enter')
            model = waiting.pop()
            response = model.fetch()
            target = response.json()['id']
            with page.expect_response(app.base + '/api/chat/conversations/' + target + '/messages') as sent:
                model.fulfill(response=response)
            assert sent.value.ok and not extra
            page.wait_for_url('**/chat#conversation/' + target)
            expect(field).to_have_value('')
            expect(page.get_by_text(text, exact=True).last).to_be_visible()
            return
        with page.expect_response(lambda r: r.url.endswith('/direct-models') and r.request.method == 'POST') as post:
            page.locator('.roppo-model-picker__option').first.click()
        assert post.value.ok
        page.wait_for_url('**/chat#conversation/' + post.value.json()['id'])
        expect(field).to_have_value(text)
        app.frame(page, 'draft-after-model')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--screenshots', type=Path)
    args = parser.parse_args()
    if not __debug__:
        parser.error('Run with Python assertions enabled')
    with sync_playwright() as playwright, local_host(None) as fixture:
        browser = playwright.chromium.launch(executable_path=os.getenv('CHROME_PATH'))
        try:
            app = Workbench(browser, fixture, args.screenshots)
            url = app.base + '/api/chat/conversations/' + fixture['direct']
            rejected(app, url, 1470, 'zh')
            rejected(app, url, 390, 'en')
            hydrate(app, url)
            unknown(app, url)
            committed(app, url)
            committed(app, url, delay_receipt=True)
            first_model(app)
            first_model(app, send_early=True)
            print('Passed draft recovery, attachment hydration, receipt checks, explicit retry and first model selection.')
        finally:
            browser.close()
