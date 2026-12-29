"""Exercise lost receipts, attachment recovery and a live host restart on loopback.

Build the workspace first. Set CHROME_PATH for a system Chromium browser.
Only the isolated workflow fixture started here is interrupted.
"""
import json
import os
import subprocess
import time
from contextlib import ExitStack, contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright

from workbench_host import Workbench, button, local_host, open_pane, press


@contextmanager
def workflow(root, port=0):
    # The second process must publish new readiness data for the same SQLite store.
    info = root / 'browser.json'
    info.unlink(missing_ok=True)
    env = dict(PATH=os.environ['PATH'], HOME=str(root), TMPDIR=str(root), CI='true', LANG='en_US.UTF-8',
               ROPPO_CHAT_PORT=str(port))
    with (root / 'host.log').open('ab') as log:
        host = subprocess.Popen(['node', '--import', 'tsx', 'tests/acceptance/chat-acceptance.ts', 'workflow', str(root)],
                                env=env, stdout=log, stderr=log)
    try:
        deadline = time.monotonic() + 45
        while host.poll() is None and time.monotonic() < deadline:
            try:
                data = json.loads(info.read_text())
            except (FileNotFoundError, json.JSONDecodeError):
                time.sleep(0.1)
                continue
            assert not data['native'] and urlsplit(data['base']).hostname == '127.0.0.1'
            yield data
            return
        raise RuntimeError('Isolated workflow host did not start')
    finally:
        # Simulate process loss while the original document still has an open SSE connection.
        if host.poll() is None:
            host.kill()
            host.wait(timeout=5)


def fault(route, code):
    route.fulfill(status=code, headers={'X-Workbench-Test': 'resilience'}, json={'code': 'fixture'})


def context_recovery(page, url):
    window = open_pane(page, '上下文用量').locator('.rpi-window')
    bar = window.get_by_role('progressbar', name='窗口用量')
    expect(bar).to_have_attribute('aria-valuenow', '137')
    expect(bar).to_have_attribute('aria-valuemax', '8192')
    expect(window).to_contain_text('1.7%')
    remaining = window.locator('.rpi-cell').filter(has_text='剩余窗口')
    expect(remaining).to_contain_text('8,055 tokens')
    remaining.hover()
    expect(bar.locator('i[data-muted]').first).to_be_attached()
    page.mouse.move(0, 0)
    expect(bar.locator('i[data-muted]')).to_have_count(0)

    # Keep a clearly labelled reading on a transient outage, but drop it on access loss.
    for code in (503, 403, 200):
        if code != 200:
            page.route(url, lambda route: fault(route, code), times=1)
        with page.expect_response(url) as result:
            press(button(window, '刷新上下文用量'))
        assert result.value.status == code
        if code == 200:
            expect(window.get_by_role('status')).to_have_count(0)
            expect(window).to_have_attribute('aria-label', '当前窗口')
        else:
            expect(window.get_by_role('status')).to_have_text('上下文数据未能更新，请刷新重试。')
        if code == 403:
            expect(bar).to_have_count(0)
            expect(remaining).to_have_count(0)
            expect(window).not_to_contain_text('137')
        else:
            expect(bar).to_have_attribute('aria-valuenow', '137')
            if code == 503:
                expect(window).to_have_attribute('aria-label', '最近一次测量')


def restart(root, context):
    with workflow(root) as fixture:
        base = fixture['base']
        name, value = fixture['cookie'].split('=', 1)
        context.add_cookies([dict(name=name, value=value, url=base)])
        page = context.new_page()
        page.set_default_timeout(15000)
        errors, posts = [], []
        page.on('pageerror', lambda exc: errors.append(type(exc).__name__))
        # The workflow model gates its first managed reply on a file in this disposable host.
        created = page.request.post(base + '/api/chat/conversations?mode=team', headers={'Origin': base}, data={})
        assert created.status == 201
        cid = created.json()['id']
        url = base + '/api/chat/conversations/' + cid
        page.on('request', lambda req: posts.append(req.url) if req.method == 'POST' and req.url.endswith('/messages') else None)
        page.goto(base + '/chat#conversation/' + cid, wait_until='domcontentloaded')
        field = page.locator('textarea.chat-composer-input')
        messages = page.locator('.conversation-stage__messages')
        text = 'Verify the message receipt'
        field.fill(text)
        expect(button(page, '发送消息')).to_be_enabled()
        with page.expect_response(url + '/messages') as sent:
            field.press('Enter')
        assert sent.value.status == 202
        expect(messages.get_by_text(text, exact=True)).to_have_count(1)
        with page.expect_response(url + '/events') as stream:
            page.reload(wait_until='domcontentloaded')
        assert stream.value.ok
        expect(messages.get_by_text(text, exact=True)).to_have_count(1)
        expect(button(page, '终止当前生成')).to_be_visible()
        (root / 'allow-send-feedback-reply').touch()
        expect(messages).to_contain_text('The first reply is ready.')
        context_recovery(page, url + '/context')
        draft = '保留在原标签页的未发草稿'
        field.fill(draft)
        page.evaluate('window.beforeRestart = true')

    # Keep the original page and cookie. An independent API request requires the
    # reconnected subscription to bring a new reply into this same document.
    with ExitStack() as services:
        with page.expect_response(url + '/events', timeout=60000) as stream:
            resumed = services.enter_context(workflow(root, urlsplit(base).port))
        assert resumed['base'] == base and stream.value.ok
        other = page.request.post(url + '/messages', headers={'Origin': base},
                                  data={'text': 'Table', 'clientMessageId': str(uuid4())})
        assert other.status == 202
        expect(messages).to_contain_text('Switched to table.')
        expect(messages.get_by_text(text, exact=True)).to_have_count(1)
        expect(field).to_have_value(draft)
        assert page.evaluate('window.beforeRestart === true')
        assert posts == [url + '/messages']
        field.fill('Keep going')
        expect(button(page, '发送消息')).to_be_enabled()
        field.press('Enter')
        expect(messages).to_contain_text('Still here.')
        assert posts == [url + '/messages'] * 2
        assert not errors, errors


def late_http(app):
    """A committed user message can precede its POST response by many seconds."""
    with app.workspace() as page:
        url = app.base + '/api/chat/conversations/' + app.fixture['direct']
        field = page.locator('textarea.chat-composer-input')
        messages = page.locator('.conversation-stage__messages')
        quotes = messages.get_by_title('引用此消息到输入框', exact=True)
        picker = page.locator('.conversation-stage__composer input[type=file]')
        waiting = []
        page.route(url + '/messages', lambda route: waiting.append(route))

        def hold(text):
            field.fill(text)
            expect(button(page, '发送消息')).to_be_enabled()
            with page.expect_request(url + '/messages'):
                field.press('Enter')
            return waiting.pop()

        press(quotes.last)
        picker.set_input_files({'name': 'first.txt', 'mimeType': 'text/plain', 'buffer': b'first'})
        expect(button(page, '移除附件 first.txt')).to_be_visible()
        text = '这一条已经送达但还没有收到请求响应'
        original = hold(text)
        first = original.request.post_data_json
        assert first['quote'] and len(first['attachments']) == 1
        draft = '只发送新的引用和附件'
        field.fill(draft)
        press(quotes.first)
        picker.set_input_files({'name': 'next.txt', 'mimeType': 'text/plain', 'buffer': b'next'})
        expect(button(page, '移除附件 next.txt')).to_be_visible()
        expect(button(page, '终止当前生成')).to_be_visible()
        accepted = original.fetch(max_retries=0)
        assert accepted.status == 202
        expect(messages.get_by_text(text, exact=True)).to_have_count(1)
        expect(messages).to_contain_text('已收到本地演示消息。')
        expect(button(page, '发送消息')).to_be_enabled()
        expect(button(page, '移除附件 first.txt')).to_have_count(0)
        expect(button(page, '移除附件 next.txt')).to_be_visible()
        expect(field).to_have_value(draft)

        # While a different request is waiting for admission, a late failure of
        # the first one cannot re-open its draft or redirect Stop to the wrong ID.
        next_send = hold(draft)
        second = next_send.request.post_data_json
        assert second['clientMessageId'] != first['clientMessageId'] and second['quote'] != first['quote']
        assert len(second['attachments']) == 1 and second['attachments'] != first['attachments']
        with page.expect_response(lambda res: res.url == url + '/messages' and res.status == 503):
            fault(original, 503)
        with page.expect_response(url + '/cancel') as stopped:
            press(button(page, '终止当前生成'))
        assert stopped.value.ok and stopped.value.request.post_data_json == {'clientMessageId': second['clientMessageId']}
        refused = next_send.fetch(max_retries=0)
        assert refused.status == 409 and refused.json()['code'] == 'message_cancelled'
        next_send.fulfill(response=refused, headers={**refused.headers, 'X-Workbench-Test': 'resilience'})
        expect(field).to_have_value(draft)
        expect(button(page, '移除附件 next.txt')).to_be_visible()
        expect(button(page, '原样重试')).to_have_count(0)
        assert not waiting
        stored = app.api(page, 'direct').json()['messages']
        assert [m['text'] for m in stored if m.get('clientMessageId') in {
            first['clientMessageId'], second['clientMessageId']}] == [text]


def late_return(app):
    with app.workspace() as page:
        url = app.base + '/api/chat/conversations/' + app.fixture['direct'] + '/messages'
        field = page.locator('textarea.chat-composer-input')
        messages = page.locator('.conversation-stage__messages')
        posts, held = [], []
        page.on('request', lambda req: posts.append(req.url) if req.method == 'POST' and req.url.endswith('/messages') else None)
        page.route(url, lambda route: held.append(route), times=1)
        text = '这条消息也被另一个客户端提交过'
        field.fill(text)
        with page.expect_request(url):
            field.press('Enter')
        request = held.pop()
        field.fill('原会话的下一条')

        # Same text, same author and a completed run are insufficient without the exact request ID.
        replies = messages.get_by_text('已收到本地演示消息。', exact=True)
        before = replies.count()
        other = page.request.post(url, headers={'Origin': app.base},
                                  data={'text': text, 'clientMessageId': str(uuid4())})
        assert other.status == 202
        expect(messages.get_by_text(text, exact=True)).to_have_count(1)
        expect(replies).to_have_count(before + 1)
        expect(button(page, '终止当前生成')).to_be_visible()
        press(button(page, '长会话检查点'))
        expect(messages).to_contain_text('归档记录 136')
        expect(field).to_have_value('')
        field.fill('另一个会话的草稿')
        accepted = request.fetch(max_retries=0)
        assert accepted.status == 202
        page.evaluate('(id) => location.hash = "conversation/" + id', app.fixture['direct'])
        expect(messages.get_by_text(text, exact=True)).to_have_count(2)
        expect(field).to_have_value('原会话的下一条')
        expect(button(page, '发送消息')).to_be_enabled()

        press(button(page, '长会话检查点'))
        expect(messages).to_contain_text('归档记录 136')
        with page.expect_response(url):
            request.fulfill(response=accepted)
        expect(field).to_have_value('另一个会话的草稿')
        expect(button(page, '发送消息')).to_be_enabled()
        assert posts == [url]


def lost_receipt(app):
    with app.workspace(width=390) as page:
        url = app.base + '/api/chat/conversations/' + app.fixture['direct']
        field = page.locator('textarea.chat-composer-input')
        messages = page.locator('.conversation-stage__messages')
        earlier = app.api(page, 'direct', '?withPending=1&workspacePreview=1&toolCommands=1')
        attempts = []

        # Lose the reply *after* a real commit. Until the explicit retry reaches
        # the server, even a manual check sees the earlier, equally real snapshot.
        def submit(route):
            response = route.fetch(max_retries=0)
            assert response.status == 202
            attempts.append((route.request.post_data, response.json()['duplicate']))
            if len(attempts) == 1:
                route.abort()
            else:
                route.fulfill(response=response)

        page.route(url + '?*', lambda route: route.fulfill(response=earlier) if len(attempts) < 2 else route.continue_())
        page.route(url + '/messages', submit)
        text = '请核对这一条的送达情况'
        field.fill(text)
        field.press('Enter')
        retry = button(page, '原样重试')
        expect(retry).to_be_visible()
        expect(messages.get_by_text(text, exact=True)).to_have_count(0)
        assert len(attempts) == 1
        field.fill('另一份未发内容')
        retry.tap()
        expect(messages.get_by_text(text, exact=True)).to_have_count(1)
        expect(messages).to_contain_text('已收到本地演示消息。')
        expect(retry).to_have_count(0)
        expect(field).to_have_value('另一份未发内容')
        body = attempts[0][0]
        assert attempts == [(body, False), (body, True)]
        accepted = [m for m in app.api(page, 'direct').json()['messages'] if m['text'] == text]
        assert len(accepted) == 1 and accepted[0]['clientMessageId'] == json.loads(body)['clientMessageId']
        app.frame(page, 'duplicate-confirmed')


def file_only(app):
    with app.workspace(width=390) as page:
        url = app.base + '/api/chat/conversations/' + app.fixture['direct'] + '/messages'
        field = page.locator('textarea.chat-composer-input')
        field.evaluate("""box => {
            const data = new DataTransfer();
            data.items.add(new File(['draft attachment'], 'send-proof.txt', {type:'text/plain'}));
            box.dispatchEvent(new ClipboardEvent('paste', {clipboardData:data, bubbles:true, cancelable:true}));
        }""")
        file = button(page, '移除附件 send-proof.txt')
        expect(file).to_be_visible()
        page.route(url, lambda route: fault(route, 409), times=1)
        text = '保留未提交的原文'
        field.fill(text)
        with page.expect_response(url) as rejected:
            field.press('Enter')
        assert rejected.value.status == 409
        expect(field).to_have_value(text)
        expect(field).to_be_focused()
        expect(file).to_be_visible()
        expect(button(page, '原样重试')).to_have_count(0)
        messages = page.locator('.conversation-stage__messages')
        expect(messages.get_by_text(text, exact=True)).to_have_count(0)

        field.fill('')
        expect(button(page, '发送消息')).to_be_enabled()
        with page.expect_response(url) as sent:
            field.press('Enter')
        assert sent.value.status == 202
        files = sent.value.request.post_data_json['attachments']
        assert len(files) == 1 and files == rejected.value.request.post_data_json['attachments']
        link = messages.locator('.user-message-attachments a[title="send-proof.txt"]')
        expect(link).to_have_count(1)
        page.reload(wait_until='domcontentloaded')
        expect(link).to_have_count(1)
        expect(file).to_have_count(0)
        assert not app.api(page, 'direct', '/attachments').json()['attachments']
        href = link.evaluate('a => a.href')
        assert href.startswith(app.base + '/api/chat/')
        saved = page.request.get(href)
        assert saved.ok and saved.body() == b'draft attachment'


if __name__ == '__main__':
    if not __debug__:
        raise SystemExit('Run with Python assertions enabled.')
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv('CHROME_PATH'))
        try:
            with TemporaryDirectory(prefix='roppo-restart-') as tmp:
                context = browser.new_context(viewport={'width': 1365, 'height': 850}, locale='zh-CN')
                try:
                    restart(Path(tmp), context)
                    print('Reload, context recovery and live host restart passed', flush=True)
                finally:
                    context.close()
            with local_host(None) as fixture:
                app = Workbench(browser, fixture, None)
                for exercise in (lost_receipt, file_only, late_return, late_http):
                    exercise(app)
                    print(exercise.__name__, 'passed', flush=True)
        finally:
            browser.close()
