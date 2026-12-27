"""Exercise late read responses and interrupted chat subscriptions on a disposable local host."""
import os
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright
from workbench_host import Workbench, button, local_host, press


def unavailable(route):
    route.fulfill(status=503, headers={'X-Workbench-Test': 'sync'}, json={'code': 'configuration_restarting'})


def other_client(page, app, url, text):
    # This request bypasses page routing. Only the live stream tells the page about it.
    sent = page.request.post(url + '/messages', headers={'Origin': app.base},
                             data={'text': text, 'clientMessageId': str(uuid4())})
    assert sent.status == 202


def reconnect(app, url):
    with app.workspace(width=390) as page:
        statuses = []
        stream = url + '/events'
        page.on('response', lambda res: statuses.append(res.status) if res.url == stream else None)
        page.route(stream, unavailable, times=1)
        messages = page.locator('.conversation-stage__messages')
        field = page.locator('textarea.chat-composer-input')
        with page.expect_response(lambda res: res.url == stream and res.ok, timeout=8000):
            page.reload(wait_until='domcontentloaded')
            expect(messages).to_contain_text('已交付两版 notes.md')
            field.fill('网络恢复后保留草稿')
        text = '会话订阅恢复后收到的消息'
        other_client(page, app, url, text)
        expect(messages).to_contain_text(text, timeout=10000)
        expect(field).to_have_value('网络恢复后保留草稿')
        assert statuses == [503, 200], statuses


def initial_read(app, url):
    with app.workspace() as page:
        reads = []
        page.on('response', lambda res: reads.append(res.status) if res.url.startswith(url + '?') else None)
        page.route(url + '?*', unavailable, times=1)
        with page.expect_response(lambda res: res.url.startswith(url + '?') and res.status == 503):
            page.reload(wait_until='domcontentloaded')
        expect(page.locator('.conversation-stage__messages')).to_contain_text('已交付两版 notes.md', timeout=8000)
        assert reads[:2] == [503, 200]


def hold_snapshot(page, snapshot, trigger):
    waiting = []
    page.evaluate("delete document.documentElement.dataset.heldRead")

    def capture(route):
        waiting.append(route)
        page.evaluate("document.documentElement.dataset.heldRead = 'true'")

    page.route(snapshot, capture, times=1)
    trigger()
    expect(page.locator('html')).to_have_attribute('data-held-read', 'true')
    held = waiting.pop()
    earlier = held.fetch()
    assert earlier.ok
    return held, earlier


def receipt_order(app, url):
    with app.workspace() as page:
        posts = []
        page.on('request', lambda req: posts.append(req.url) if req.method == 'POST' and req.url.endswith('/messages') else None)
        page.route(url + '/messages', unavailable, times=1)
        field = page.locator('textarea.chat-composer-input')
        field.fill('待核对，禁止自动重发')
        snapshot = url + '?withPending=1&workspacePreview=1&toolCommands=1'
        with page.expect_response(snapshot):
            field.press('Enter')
        check = button(page, '核对送达')
        expect(check).to_be_enabled()
        draft = '保留这份独立草稿'
        field.fill(draft)
        page.route(snapshot, unavailable, times=1)
        with page.expect_response(lambda res: res.url == snapshot and res.status == 503):
            press(check)
        expect(check).to_be_enabled()
        expect(field).to_have_value(draft)

        # Return an older real HTTP response after a newer SSE-triggered snapshot.
        held, earlier = hold_snapshot(page, snapshot, lambda: press(check))
        text = '核对期间另一标签页发来的新消息'
        other_client(page, app, url, text)
        messages = page.locator('.conversation-stage__messages')
        expect(messages).to_contain_text(text)
        expect(messages).to_contain_text('已收到本地演示消息。')
        latest = app.api(page, 'direct').json()
        assert earlier.json()['conversation']['sequence'] < latest['conversation']['sequence']
        held.fulfill(response=earlier)
        expect(check).to_be_enabled()
        expect(field).to_have_value(draft)
        expect(messages).to_contain_text(text)

        # Reverse the race. A late SSE snapshot must not undo a successful
        # manual check, even briefly while another notification is queued.
        held, earlier = hold_snapshot(page, snapshot, lambda: other_client(page, app, url, '触发一次订阅读取'))
        text = '核对报告里已有的后续消息'
        other_client(page, app, url, text)
        press(check)
        expect(messages).to_contain_text(text)
        messages.evaluate("""(el,text) => {
            window.lostMessage = false;
            new MutationObserver(() => {
                if (!el.textContent.includes(text)) window.lostMessage = true;
            }).observe(el, {subtree:true, childList:true, characterData:true});
        }""", text)
        with page.expect_response(lambda res: res.url == snapshot and res.request is not held.request):
            held.fulfill(response=earlier)
        expect(check).to_be_enabled()
        assert not page.evaluate('() => window.lostMessage')

        # Moving away while a retry verifies delivery must not send to either chat.
        held, earlier = hold_snapshot(page, snapshot, lambda: press(button(page, '原样重试')))
        switch = '(id) => location.hash = "conversation/" + id'
        page.evaluate(switch, app.fixture['history'])
        expect(messages).to_contain_text('归档记录 136')
        expect(check).to_have_count(0)
        page.evaluate(switch, app.fixture['direct'])
        expect(messages).to_contain_text(text)
        held.fulfill(response=earlier)
        expect(check).to_be_enabled()
        expect(field).to_have_value(draft)
        assert posts == [url + '/messages']


def deleted(app):
    with app.workspace() as page:
        root = app.base + '/api/chat/conversations'
        created = page.request.post(root + '?mode=direct', headers={'Origin': app.base}, data={})
        assert created.ok
        cid = created.json()['id']
        url = root + '/' + cid
        with page.expect_response(lambda res: res.url.startswith(url + '?') and res.ok):
            page.evaluate('(id) => location.hash = "conversation/" + id', cid)
        page.evaluate('window.dispatchEvent(new Event("pagehide"))')
        assert page.request.delete(url, headers={'Origin': app.base}).ok
        missing = []

        def expected_missing(route):
            response = route.fetch()
            assert response.status == 404
            missing.append(response.status)
            route.fulfill(response=response, headers={**response.headers, 'X-Workbench-Test': 'sync'})

        page.route(url + '/events', expected_missing)
        page.route(url + '?*', expected_missing)
        with page.expect_response('**/workspace-bootstrap?recent=1'):
            page.evaluate('window.dispatchEvent(new Event("pageshow"))')
        page.wait_for_url(lambda address: cid not in address)
        assert missing == [404, 404]


if __name__ == '__main__':
    if not __debug__:
        raise SystemExit('Run with Python assertions enabled.')
    with local_host(None) as fixture, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv('CHROME_PATH'))
        try:
            app = Workbench(browser, fixture, None)
            endpoint = app.base + '/api/chat/conversations/' + fixture['direct']
            for exercise in (receipt_order, initial_read, reconnect):
                exercise(app, endpoint)
                print(exercise.__name__, 'passed', flush=True)
            deleted(app)
            print('deleted passed', flush=True)
        finally:
            browser.close()
