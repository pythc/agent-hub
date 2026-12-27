"""Exercise same-name devices, sessions and repeated grants after build:workspace.

Starts three test hosts on loopback. Uses only their disposable accounts,
fixed model and local HTTP clients. Optional CHROME_PATH and CHAT_SCREENSHOTS.
"""
from contextlib import ExitStack
from importlib.util import module_from_spec, spec_from_file_location
import os
from pathlib import Path
import tempfile
import time

from playwright.sync_api import expect, sync_playwright

spec = spec_from_file_location('station', Path(__file__).with_name('remote-station.py'))
station = module_from_spec(spec)
spec.loader.exec_module(station)
button = station.button


class Controller(station.Station):
    """Hold a real HTTP acknowledgement until the operator has left that device."""
    delay = None
    held = None

    def route(self, route):
        req = route.request
        if req.url == self.fixture['url'] + station.API and req.method == 'POST':
            action = req.post_data_json['action']
            # The original scenario deliberately drops the second pairing and
            # first send. Here, the operator pairs two different hosts.
            if action == self.delay:
                self.delay = None
                self.calls.append(action)
                self.held = route, route.fetch()
                return
            if action in ('pair', 'send'):
                self.calls.append(action)
                return route.continue_()
        super().route(route)

    def defer(self, action, trigger):
        self.delay = action
        trigger.click()
        until = time.monotonic() + 14
        while not self.held:
            assert time.monotonic() < until
            self.page.wait_for_timeout(20)
        assert self.held[1].ok
        return self.held[1].json()

    def release(self):
        route, response = self.held
        self.held = None
        route.fulfill(response=response)


def header(page, name):
    return button(page.locator('.station-header'), name)


def chat(page, target, name='direct'):
    short = target.fixture[name][:6]
    page.locator('.station-item').filter(has_text=short).click()
    expect(page.locator('.station-identity strong')).to_contain_text(short)


def directory(page):
    header(page, '返回').click()
    page.locator('.station-item').first.wait_for()
    header(page, '返回').click()
    return page.locator('.station .station-item')


def safety(side):
    side.page.locator('.settings-nav button').filter(has_text='安全与边界').click()
    side.page.locator('.settings-approval').wait_for()


def policy(page, label):
    group = page.locator('.settings-approval')
    group.get_by_role('button').filter(has_text=label).click()
    expect(group.get_by_role('button', pressed=True).locator('strong')).to_have_text(label)


def network(page, enabled):
    toggle = page.get_by_role('switch', name='允许任务联网')
    with page.expect_response(lambda r: r.url.endswith('/settings') and r.request.method == 'POST') as result:
        toggle.click()
    assert result.value.ok
    expect(toggle).to_be_checked(checked=enabled)


def switching(browser, operator, first, second):
    a, b = operator.page, first.page
    local = a.locator('textarea.chat-composer-input').first
    remote = a.locator('.station textarea')
    send = button(a, '发送到远端')
    # Give both sessions on B the same title. They remain distinct by ID.
    for name in ('direct', 'approval'):
        base = first.fixture['url']
        changed = b.request.patch(base + '/api/chat/conversations/' + first.fixture[name],
                                  data={'title': '整理待办'}, headers={'origin': base})
        assert changed.ok
    local.fill('本机草稿')
    station.devices(a)
    station.pair(first, operator)
    original, = first.ledger('grants')
    expect(a.locator('.station-identity strong')).to_contain_text(first.fixture['direct'][:6])
    remote.fill('第一台设备的草稿')
    header(a, '返回').click()
    expect(a.locator('.station-item strong bdi')).to_have_text(['整理待办', '整理待办'])
    chat(a, first, 'approval')
    expect(remote).to_have_value('')
    remote.fill('另一份草稿')
    expect(send).to_be_disabled()
    header(a, '管理设备').click()
    station.pair(second, operator)
    other, = second.ledger('grants')
    assert other['fingerprint'] != original['fingerprint']
    expect(remote).to_have_value('')
    message = '只发往第二台设备'
    remote.fill(message)
    ack = operator.defer('send', send)
    assert ack['state'] == 'accepted' and ack['id'] == other['id']
    expect(remote).not_to_be_editable()
    items = directory(a)
    expect(items.locator('strong bdi')).to_have_text(['工作室主机', '工作室主机'])
    original_item = items.filter(has_text=original['id'][:8])
    expect(original_item).to_contain_text(original['fingerprint'][-6:])
    original_item.click()
    chat(a, first)
    operator.release()
    expect(remote).to_have_value('第一台设备的草稿')
    expect(local).to_have_value('本机草稿')
    assert not first.ledger('received') and len(second.ledger('received')) == 1
    header(a, '返回').click()
    chat(a, first, 'approval')
    expect(remote).to_have_value('另一份草稿')
    directory(a).filter(has_text=other['id'][:8]).click()
    chat(a, second)
    expect(remote).to_have_value(message)
    expect(send).to_be_disabled()
    button(a, '核对操作结果').click()
    expect(remote).to_have_value('')
    expect(a.locator('.station-transcript article').filter(has_text=message)).to_have_count(1)
    assert operator.calls.count('receipt') == operator.calls.count('send') == 1

    # A late view must not replace the new destination or its draft.
    assert operator.defer('view', header(a, '刷新'))['conversation']['id'] == second.fixture['direct']
    directory(a).filter(has_text=original['id'][:8]).click()
    chat(a, first)
    operator.release()
    expect(remote).to_have_value('第一台设备的草稿')
    expect(a.locator('.station-transcript')).not_to_contain_text(message)
    safety(first)
    policy(b, '无需审批')
    header(a, '刷新').click()
    expect(send).to_be_disabled()
    expect(a.locator('.station-composer')).to_contain_text('请先在远端切换')
    remote.press('Enter')
    assert operator.calls.count('send') == 1
    policy(b, '请求批准')
    header(a, '刷新').click()
    expect(send).to_be_enabled()
    policy(b, '无需审批')
    send.click()
    expect(a.locator('.station-composer')).to_contain_text('请先在远端切换')
    refused, = first.ledger('received')
    assert refused['state'] == 'rejected' and refused['issue'] == 'peer_approval_required'
    policy(b, '请求批准')
    header(a, '刷新').click()
    expect(send).to_be_enabled()
    expect(remote).to_have_value('第一台设备的草稿')

    settings = Controller(browser, operator.fixture, False)
    safety(settings)
    for side in (settings, first):
        network(side.page, False)
        header(a, '刷新').click()
        expect(a.locator('.station-problem')).to_contain_text('允许沙盒访问外网')
        expect(remote).not_to_be_visible()
        network(side.page, True)
        header(a, '刷新').click()
        expect(remote).to_have_value('第一台设备的草稿')
        expect(send).to_be_enabled()
    settings.context.close()
    assert not settings.errors and not settings.external
    assert operator.calls.count('send') == 2
    expect(local).to_have_value('本机草稿')
    operator.assert_private(message)
    return original



def repeat_grant(browser, operator, target, original):
    # A second pairing of the same two computers does not replace the first.
    b = target.page
    b.locator('.settings-nav button').filter(has_text='设备连接').click()
    phone = Controller(browser, operator.fixture, True)
    a = phone.page
    a.set_viewport_size({'width': 320, 'height': 568})
    station.pair(target, phone)
    new, = [grant for grant in target.ledger('grants') if grant['id'] != original['id']]
    assert new['fingerprint'] == original['fingerprint']
    short = new['id'][:8]
    remote = a.locator('.station textarea')
    expect(remote).to_have_value('')
    expect(a.locator('.station-composer')).to_contain_text(short)
    remote.fill('多行内容\n' * 10)
    a.locator('.station-identity').press('Enter')
    info = a.locator('.station-identity-info')
    for text in (short, new['fingerprint'], target.fixture['direct'][:6]):
        expect(info).to_contain_text(text)
    for width, height in ((320, 568), (390, 408)):
        a.set_viewport_size({'width': width, 'height': height})
        expect(button(a, '发送到远端')).to_be_in_viewport(ratio=1)
        assert a.locator('.station').evaluate('el => el.scrollWidth <= el.clientWidth')
        station.capture(a, 'station-expanded-' + str(width))
    a.set_viewport_size({'width': 320, 'height': 568})
    pairs = directory(a)
    button(b.locator('.station-settings'), '返回设备列表').click()
    grants = b.locator('.station-pairs button').filter(has_text='外出笔记本')
    for row in (original, new):
        expect(pairs.filter(has_text=row['id'][:8])).to_contain_text(row['fingerprint'][-6:])
        expect(grants.filter(has_text=row['id'][:8])).to_contain_text(row['controllerFingerprint'][-6:])
    station.capture(a, 'station-repeated-grants')
    station.capture(b, 'station-repeated-incoming')
    pairs.filter(has_text=short).tap()
    chat(a, target)
    grants.filter(has_text=short).click()
    button(b, '撤销授权').click()
    notice = b.locator('.station-actions .station-notice')
    expect(notice).to_contain_text(short)
    expect(notice).to_contain_text('其他有效授权')
    station.capture(b, 'station-scope')
    button(b, '确认撤销').click()
    b.locator('.station-links button').first.wait_for()
    header(a, '刷新').click()
    expect(a.locator('.station-problem')).to_contain_text('撤销')
    expect(remote).not_to_be_visible()
    # The original connection remains usable, retaining only its own draft.
    header(operator.page, '刷新').click()
    expect(operator.page.locator('.station textarea')).to_have_value('第一台设备的草稿')
    button(operator.page, '发送到远端').click()
    expect(operator.page.locator('.station textarea')).to_have_value('')
    accepted, = [row for row in target.ledger('received') if row['state'] == 'accepted']
    assert accepted['id'] == original['id'] and 'send' not in phone.calls
    assert not phone.external and not phone.errors

    en = Controller(browser, operator.fixture, True, settings=False, english=True)
    page = en.page
    page.set_viewport_size({'width': 320, 'height': 568})
    page.locator('button.sidebar-edge-toggle[data-side="left"]').click()
    button(page, 'Settings').click()
    button(page.locator('.settings-nav'), 'Devices').click()
    message = page.locator('.station-actions .station-notice')
    rows = page.locator('.station-pairs button')
    rows.filter(has_text='Grant ' + original['id'][:8]).click()
    button(page, 'Remove connection').click()
    expect(message).to_contain_text('Revoke this grant on the other device')
    expect(button(page, 'Confirm removal')).to_be_in_viewport(ratio=1)
    station.capture(page, 'station-remove-active-en')
    button(page, 'Cancel').click()
    button(page.locator('.station-settings'), 'Back to devices').click()
    rows.filter(has_text='Grant ' + short).click()
    button(page, 'Remove connection').click()
    expect(message).not_to_contain_text('Revoke this grant')
    expect(message).to_contain_text(short)
    expect(message).to_contain_text('Other connections')
    expect(button(page, 'Confirm removal')).to_be_in_viewport(ratio=1)
    station.capture(page, 'station-remove-en')
    button(page, 'Confirm removal').click()
    expect(page.locator('.station-pairs')).not_to_contain_text(short)
    expect(page.locator('.station-pairs')).to_contain_text(original['id'][:8])
    assert en.calls.count('forget') == 1
    assert not en.external and not en.errors


if __name__ == '__main__':
    expect.set_options(timeout=14000)
    with tempfile.TemporaryDirectory(prefix='station-switch-') as root, ExitStack() as setup:
        hosts = [setup.enter_context(station.host(Path(root) / name)) for name in ('A', 'B', 'C')]
        pw = setup.enter_context(sync_playwright())
        browser = pw.chromium.launch(executable_path=os.getenv('CHROME_PATH'))
        setup.callback(browser.close)
        operator = Controller(browser, hosts[0], False, settings=False)
        first, second = (station.Station(browser, host, False) for host in hosts[1:])
        original = switching(browser, operator, first, second)
        print('Device switching and policy changes passed', flush=True)
        repeat_grant(browser, operator, first, original)
        assert all(not side.errors and not side.external for side in (operator, first, second))
        print('Repeat pairing, scoped revocation and local removal passed')
