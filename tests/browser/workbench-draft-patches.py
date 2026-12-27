"""Review recorded line movement in a draft. Uses only the built UI and a disposable host."""
import os
import time
import uuid
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright

from workbench_host import Workbench, button, inspect_links, local_host
from workbench_patch_ranges import number


def another_edit(app, page):
    # Issue a second local turn and approve its single fixture edit outside the
    # composer under test. Running it through the host exercises real updates.
    url = app.base + '/api/chat/conversations/' + app.fixture['direct']

    def post(path, data):
        reply = page.request.post(url + path, headers={'Origin': app.base}, data=data)
        assert reply.ok, (path, reply.status)

    post('/messages', {'text': '调整行号并复核', 'clientMessageId': str(uuid.uuid4())})
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        pending = [r for r in app.api(page, 'direct').json()['approvals'] if r['state'] == 'pending']
        if pending:
            item, = pending
            post('/approvals', {'id': item['id'], 'value': 'accept'})
            return
        page.wait_for_timeout(100)
    raise AssertionError('The scripted edit did not reach approval')


def prepare(page, phone=False):
    reads, writes = [], []

    def received(request):
        path = urlparse(request.url).path
        if path.endswith('/reference'):
            reads.append(request.url)
        if request.method == 'POST' and path.endswith(('/messages', '/steer', '/approvals')):
            writes.append(request.post_data_json)

    page.on('request', received)
    field = page.locator('textarea.chat-composer-input')
    field.fill('我的批注')
    opener = button(page.locator('.rp-inline-changes').last, 'View full changes' if phone else '查看完整改动')
    opener.tap() if phone else opener.click()
    pane = page.locator('#workspace-right-inspector .rp-changes')
    expect(pane).to_contain_text('REVISION-B')
    if phone:
        button(pane, 'Select lines').tap()
        number(pane, 9).tap()
        number(pane, 11).tap()
        button(pane, 'Comment on selected lines').tap()
    else:
        number(pane, 10).click()
    expect(field).to_be_focused()
    field.press_sequentially(' Preserve these words.')
    original = field.input_value()
    full = inspect_links(field, en=phone)
    assert 'REVISION-B' not in full and full.endswith(' Preserve these words.')
    assert not reads and not writes
    return field, original, page.locator('.draft-patch'), pane, reads, writes


def exercise(app):
    with app.workspace() as page, app.workspace(width=320, lang='en') as phone:
        field, original, notice, pane, reads, writes = prepare(page)
        mobile, text, banner, overlay, checks, sends = prepare(phone, phone=True)
        held = []
        phone.route('**/reference?*', lambda route: held.append(route), times=1)
        another_edit(app, page)
        expect(notice).to_contain_text('查看第 11 行', timeout=20_000)
        expect(banner).to_contain_text('Checking quote', timeout=20_000)
        # Leave during verification. Neither a late answer nor a stale button
        # may target the other conversation. Revisit to check the original.
        phone.evaluate('(id) => location.hash = "conversation/" + id', app.fixture['history'])
        expect(phone.get_by_text('归档记录 136', exact=True).last).to_be_visible()
        mobile.fill('Another conversation')
        held.pop().continue_()
        expect(banner).to_have_count(0)
        expect(mobile).to_have_value('Another conversation')
        phone.evaluate('(id) => location.hash = "conversation/" + id', app.fixture['direct'])
        expect(banner).to_contain_text('Lines 10–12', timeout=20_000)
        expect(banner.locator('bdi')).to_have_text('notes.md')
        expect(banner.locator('bdi')).to_be_visible()
        expect(field).to_have_value(original)
        expect(mobile).to_have_value(text)
        assert len(reads) == 1 and len(checks) == 2 and not writes and not sends
        app.frame(page, 'draft-moved')
        app.frame(phone, 'draft-moved')
        button(notice, '查看第 11 行').click()
        expect(number(pane, 11)).to_be_focused()
        expect(pane.locator('.rp-change-file__body')).to_contain_text('REVISION-D')
        expect(field).to_have_value(original)
        button(banner, 'Lines 10–12').tap()
        expect(number(overlay, 10)).to_be_focused()
        expect(overlay.locator('[data-quoted]')).to_have_text(['10', '11', '12'])
        expect(mobile).to_have_value(text)
        app.frame(phone, 'draft-follow')
        update = button(pane, '更新草稿引用')
        expect(update).to_be_visible()
        # Duplicating the same quote makes replacement ambiguous. This does
        # not change the rest of the draft or start a second check.
        original = inspect_links(field, leave_open=True)
        field.fill(original + '\n' + original)
        expect(update).to_have_count(0)
        field.fill(original)
        expect(update).to_be_visible()
        assert len(reads) == 1
        # Changes to the user's own prose must survive, even after opening the diff.
        field.fill('前言\n' + original)
        updated = field.input_value()
        button(pane, '返回引用').click()
        expect(number(pane, 10)).to_be_focused()
        expect(update).to_have_count(0)
        expect(field).to_have_value(updated)
        button(pane, '查看对应行').click()
        expect(number(pane, 11)).to_be_focused()
        update.focus()
        page.keyboard.press('Enter')
        expect(field).to_be_focused()
        expect(notice).to_have_count(0)
        latest = app.api(page, 'direct', '/patches?path=notes.md').json()['items'][0]['id']
        modified = field.input_value()
        assert '#patch/' + latest + '/edit/h1/next/11)' in modified
        assert modified.startswith('前言\n我的批注') and modified.endswith(' Preserve these words.')
        assert modified.count('#patch/') == 1 and 'REVISION-D' not in modified
        button(overlay, 'Update draft quote').tap()
        expect(mobile).to_be_focused()
        expect(banner).to_have_count(0)
        assert '#patch/' + latest + '/edit/h1/next/10-12)' in inspect_links(mobile, en=True)
        assert not writes and not sends
        assert len([r for r in app.api(page, 'approval').json()['approvals'] if r['state'] == 'pending']) == 1
        print('Moved draft references verified', flush=True)


if __name__ == '__main__':
    with local_host(None, '--draft-patches') as fixture, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv('CHROME_PATH'))
        try:
            path = Path(os.environ['CHAT_SCREENSHOTS']) if os.getenv('CHAT_SCREENSHOTS') else None
            exercise(Workbench(browser, fixture, path))
        finally:
            browser.close()
