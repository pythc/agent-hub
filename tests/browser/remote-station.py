"""Two real loopback Roppo hosts, independent accounts, signed approvals and a fixture model.

Build the workspace UI first. Run with Python Playwright and optional CHROME_PATH
and CHAT_SCREENSHOTS. Never takes a host address, password or invitation as input.
Use --browser firefox to check Firefox's handling of the no-referrer policy.
Pass --approval to check the original assistant permission, or --approval lost for a dropped receipt.
"""
import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
API = '/api/settings/roppo-peers'
REMOTE_MESSAGE = '请确认收到这条远程验收消息。'


@contextmanager
def host(root, *options):
    home, temp = root / 'home', root / 'tmp'
    home.mkdir(parents=True, mode=0o700)
    temp.mkdir(mode=0o700)
    env = dict(PATH=os.environ['PATH'], LANG='en_US.UTF-8', CI='true', HOME=str(home), TMPDIR=str(temp))
    run = root / 'run'
    process = subprocess.Popen(
        ['node', '--import', 'tsx', 'tests/fixtures/workbench-review.ts', '--peers', *options, str(run)],
        cwd=ROOT, env=env, stdout=subprocess.DEVNULL,
    )
    try:
        started = time.monotonic()
        info = run / 'fixture.json'
        while not info.exists():
            if process.poll() is not None:
                raise RuntimeError('Workbench host exited before setup')
            if time.monotonic() - started > 100:
                raise RuntimeError('Timed out waiting for workbench host')
            time.sleep(.1)
        fixture = json.loads(info.read_text())
        assert urlsplit(fixture['url']).hostname == '127.0.0.1'
        yield fixture
    finally:
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=15)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


def capture(page, name):
    if 'CHAT_SCREENSHOTS' not in os.environ:
        return
    folder = Path(os.environ['CHAT_SCREENSHOTS'])
    folder.mkdir(exist_ok=True, parents=True, mode=0o700)
    page.evaluate("() => Promise.allSettled(document.getAnimations().filter(a => "
                  "a.effect.getTiming().iterations !== Infinity).map(a => a.finished))")
    page.screenshot(path=folder / (name + '.png'),
                    mask=[page.locator('.station-verify strong, .station-invitation, input[type=password]')])


def button(page, name):
    return page.get_by_role('button', name=name, exact=True)


def devices(page, mobile=False):
    if mobile:
        page.locator('button.sidebar-edge-toggle[data-side="left"]').click()
    page.locator('button[title="通用设置"]').click()
    page.locator('.settings-nav button').filter(has_text='设备连接').click()
    page.locator('.station-links button').first.wait_for()


class Station:
    def __init__(self, browser, fixture, mobile, *, settings=True, english=False):
        self.fixture = fixture
        self.mobile = mobile
        self.english = english
        self.calls = []
        self.views = []
        self.dropped = False
        self.pair_dropped = False
        self.external = False
        self.errors = []
        self.context = browser.new_context(
            viewport={'width': 390 if mobile else 1440, 'height': 844 if mobile else 940},
            locale='en-US' if english else 'zh-CN',
            color_scheme='dark' if mobile else 'light', is_mobile=mobile, has_touch=mobile,
            reduced_motion='reduce' if mobile else 'no-preference',
        )
        name, value = fixture['cookie'].split('=', 1)
        self.context.add_cookies([dict(name=name, value=value, url=fixture['url'])])
        if english:
            self.context.add_init_script("localStorage.setItem('roppo-workspace:interface', JSON.stringify({language:'en'}))")
        page = self.page = self.context.new_page()
        page.set_default_timeout(14000)
        page.on('pageerror', lambda err: self.errors.append(type(err).__name__))
        page.route('**/*', self.route)
        page.goto(fixture['url'] + '/chat#conversation/' + fixture['direct'])
        expect(page.locator('html')).to_have_attribute('lang', 'en' if english else 'zh-CN')
        assert not self.calls
        if settings:
            devices(page, mobile)
            assert self.calls and set(self.calls) == {'inventory'}

    def activate(self, control):
        expect(control).to_be_visible()
        if self.mobile:
            control.tap()
        else:
            control.press('Enter')

    def ledger(self, key):
        response = self.page.request.get(self.fixture['url'] + API)
        assert response.ok
        return response.json()[key]

    def route(self, route):
        req = route.request
        if not req.url.startswith(self.fixture['url'] + '/'):
            self.external = True
            return route.abort()
        if urlsplit(req.url).path == API:
            action = 'inventory' if req.method == 'GET' else req.post_data_json['action']
            self.calls.append(action)
            if action == 'view':
                self.views.append(req.post_data_json['conversation'])
            if action == 'pair' and self.calls.count('pair') == 2:
                response = route.fetch()
                self.pair_dropped = response.status == 200 and response.json()['state'] == 'pending'
                return route.abort('failed')
            if action == 'send' and not self.dropped:
                # Discard a *real accepted* response. The only permissible retry is receipt lookup.
                response = route.fetch()
                self.dropped = response.status == 200 and response.json()['state'] == 'accepted'
                return route.abort('failed')
        route.continue_()

    def assert_private(self, value):
        persisted = self.page.evaluate("""needle => [location.href, JSON.stringify(localStorage),
            JSON.stringify(sessionStorage)].some(source => source.includes(needle))""", value)
        assert not persisted, 'A remote secret or message was persisted in the browser'


def pair(target, operator, read_only=False, *, assistant=False):
    b, a = target.page, operator.page
    pick = b.locator('.station-links button').filter(has_text='共享本机会话')
    pick.click()
    b.locator('.station-settings .device-field input').first.fill('工作室主机')
    for session in (['direct'] if read_only else ['direct', 'approval']):
        b.locator('.station-chats label').filter(has_text=target.fixture[session][:6]).click()
    assert b.locator('.station-settings input[role=switch]:checked').count() == 0
    if read_only:
        b.get_by_role('switch', name='查看历史消息').click()
    else:
        b.get_by_role('switch', name='发送消息').click()
        expect(b.locator('.station-notice')).to_contain_text('请先备份')
        b.get_by_role('switch', name='允许对方助理访问').click()
        if not assistant:
            for label in ('访问工作区文件', '停止任务'):
                b.get_by_role('switch', name=label).click()
            capture(b, 'station-permissions')
    with b.expect_response(lambda r: r.url == target.fixture['url'] + API and r.request.method == 'POST') as invite:
        button(b, '生成配对码').click()
    response = invite.value
    assert response.request.header_value('origin') == target.fixture['url'], 'Invitation lost its local Origin'
    assert not response.request.header_value('referer'), 'Invitation disclosed the current page URL'
    assert response.ok, ('Invitation failed', response.status)
    button(b, '手动复制').click()
    invitation = b.locator('.station-invitation').input_value()
    assert invitation
    target.assert_private(invitation)
    button(b, '隐藏配对码').click()
    a.locator('.station-links button').filter(has_text='连接远程 Roppo').click()
    code = a.locator('.station-settings input[type=password]')
    code.wait_for()
    try:
        code.fill(invitation)
    except Exception:
        raise RuntimeError('Could not fill invitation') from None
    contacts = operator.calls.count('pair')
    button(a, '查看授权').click()
    expect(a.locator('.station-settings .station-facts')).to_contain_text('含历史消息' if read_only else '仅新消息')
    a.locator('.station-settings .device-field input').first.fill('外出笔记本')
    a.locator('input[placeholder="1024 – 65535"]').fill(str(urlsplit(target.fixture['url']).port))
    if not read_only:
        access = a.get_by_role('switch', name='允许本机助理访问')
        expect(access).not_to_be_checked()
        if assistant:
            access.click()
            expect(access).to_be_checked()
        else:
            capture(a, 'station-preview')
    assert operator.calls.count('pair') == contacts
    assert b.locator('.station-verify').count() == 0
    button(a, '请求配对').click()
    if read_only:
        button(a, '查看配对状态').click()
        assert operator.pair_dropped
    a.locator('.station-verify strong').wait_for()
    b.locator('.station-verify strong').wait_for()
    challenge = a.locator('.station-verify strong').inner_text()
    assert re.fullmatch(r'\d{6}', challenge) and b.locator('.station-verify strong').inner_text() == challenge
    assert not b.locator('.station-invitation').count()
    assert not button(a, '打开远程会话').count()
    operator.assert_private(invitation)
    target.assert_private(invitation)
    if not read_only and not assistant:
        capture(b, 'station-verify')
    button(b, '数字一致，允许配对').click()
    b.locator('.station-pair-state [data-state=active]').wait_for()
    if assistant:
        # The approval must open the right thread without a previous manual selection.
        button(a, '打开远程会话').wait_for()
        a.reload()
        a.locator('.conversation-stage__messages').get_by_text('核对清单并交付两版记录', exact=True).wait_for()
        return
    button(a, '打开远程会话').click()
    expect(a.locator('.station .station-item')).to_have_count(1 if read_only else 2)
    for excluded in ('history', 'edges'):
        assert not a.locator('.station .station-item').filter(has_text=target.fixture[excluded][:6]).count()
    a.locator('.station .station-item').filter(has_text=target.fixture['direct'][:6]).click()
    a.locator('.station-transcript').wait_for()
    a.locator('.station-identity').click()
    expect(a.locator('.station-identity-info')).to_contain_text('外出笔记本')
    expect(a.locator('.station-identity-info')).to_contain_text('工作室主机')
    expect(a.locator('.station-identity-info')).not_to_contain_text('允许助理访问')
    a.locator('.station-identity').click()


def revoke(target, operator, operation=None):
    b, a = target.page, operator.page
    button(b, '撤销授权').click()
    button(b, '确认撤销').click()
    b.locator('.station-links button').first.wait_for()
    a.locator('.station-header button[aria-label=刷新]').click()
    expect(a.locator('.station-problem')).to_contain_text('撤销')
    assert not a.locator('.station-transcript, .station textarea').count()
    a.locator('.station-header button[aria-label=管理设备]').click()
    a.locator('.station-pairs button').filter(has_text='工作室主机').click()
    history = a.locator('.station-history:not(.station-archive)')
    expect(history).to_have_count(1 if operation else 0)
    if operation:
        history.locator('summary').press('Enter')
        expect(history).to_contain_text('授权不可用')
        expect(history.locator('.station-operation code')).to_have_count(2)
        expect(history.locator('.station-operation code').filter(has_text=operation)).to_be_visible()
        expect(history.locator('.station-receipt-form, .station-verify-row')).to_have_count(0)
        button(a.locator('.station-settings'), '返回设备列表').press('Enter')
        a.locator('.station-pairs button').filter(has_text='工作室主机').click()
    button(a, '移除连接').click()
    button(a, '确认移除').click()
    a.locator('.station-links button').first.wait_for()
    expect(a.locator('.station-pairs')).to_have_count(0)


def open_approval(side, ticket, receipt, *, lost=False):
    """Follow one original approval, never an independently selected remote conversation."""
    page, english = side.page, side.english
    if side.mobile:
        page.locator('button.sidebar-edge-toggle[data-side="left"]').tap()
        page.locator('.sidebar-search__tasks').tap()
    center = page.locator('dialog[open] .task-center')
    side.activate(button(center, 'Approvals' if english else '审批记录'))
    state = 'Received by peer' if english else '远端已接收'
    row = center.locator('button.task-row[data-kind=decision]').filter(has_text='结果待核实' if lost else state)
    with page.expect_response('**/work-detail?kind=decision*') as response:
        side.activate(row)
    record = response.value.json()
    assert record['request']['id'] == ticket
    assert all(record['peer'][key] == receipt[key] for key in ('operationId', 'id', 'conversation', 'action', 'agent'))
    detail = center.locator('.task-detail')
    expected = '工作室主机 · 核对清单并交付两版记录'
    expect(row.locator('.task-row-title')).to_have_text(expected)
    expect(detail.locator('h3')).to_have_text(expected)
    expect(detail.locator('.task-peer-id code')).to_have_text(receipt['operationId'])
    # Follow both directions inside one dialog. Loading the two details
    # must not open, refresh or write to a remote conversation.
    call_id = record['peerCallId']
    before = list(side.calls)
    side.activate(button(detail, 'Open linked call' if english else '查看对应调用'))
    call = page.locator('.review-page:not([hidden]) .rp-call-detail')
    expect(call).to_be_visible()
    expect(call.locator('.rp-call-ids code').first).to_have_text(call_id)
    expect(call.locator('.rp-call-facts').first).to_contain_text('结果待核实' if lost else state)
    expect(call).not_to_contain_text(REMOTE_MESSAGE)
    capture(page, 'station-call-en' if english else 'station-call-zh')
    with page.expect_response('**/work-detail?kind=decision*') as response:
        side.activate(button(call, 'Approval and receipt' if english else '查看审批与回执'))
    assert response.value.json()['request']['id'] == ticket
    expect(page.locator('dialog[open]')).to_have_count(1)
    center = page.locator('.review-page:not([hidden]) .task-center')
    detail = center.locator('.task-detail')
    expect(detail.locator('.task-peer-id code')).to_have_text(receipt['operationId'])
    assert side.calls == before
    facts = detail.locator('.task-facts dd')
    if lost:
        assert record['peer']['state'] == 'unknown'
        expect(facts).to_have_text(['已同意', '结果待核实'])
        capture(page, 'station-approval-unknown')
        with page.expect_request(lambda r: r.method == 'POST' and urlsplit(r.url).path == API) as lookup:
            button(detail, '核对远端回执').click()
        assert lookup.value.post_data_json == dict(action='receipt', id=receipt['id'], operationId=receipt['operationId'])
    else:
        assert record['peer']['state'] == 'accepted'
    expect(facts).to_have_text(['Approved' if english else '已同意', state])
    expect(detail.locator('.task-actions')).to_have_count(0)
    assert detail.evaluate('e => e.scrollWidth <= e.clientWidth + 1')
    assert not side.views
    capture(page, 'station-approval-en' if english else 'station-approval-zh')
    side.activate(button(detail, 'Open remote chats' if english else '打开远程会话'))
    expect(center).not_to_be_visible()
    panel = page.locator('#workspace-right-inspector .station')
    expect(panel.locator('.station-header')).to_contain_text('工作室主机')
    expect(panel.locator('.station-header')).to_contain_text('核对清单并交付两版记录')
    transcript = panel.locator('.station-transcript')
    expect(transcript).to_be_visible()
    expect(transcript.locator('article[data-role=user] .user-bubble')).to_have_text(REMOTE_MESSAGE)
    expect(transcript.locator('.station-sender')).to_have_text(('Remote assistant' if english else '远程助理') + ' · 外出笔记本')
    expect(transcript.locator('article[data-role=assistant]')).to_contain_text('已收到本地演示消息。')
    expect(transcript).not_to_contain_text('已交付两版')
    assert set(side.views) == {receipt['conversation']}
    capture(page, 'station-linked-en' if english else 'station-linked-zh')


def exercise_approval(browser, target, operator, *, lost):
    pair(target, operator, assistant=True)
    a, b = operator.page, target.page
    a.locator('textarea.chat-composer-input').fill('请让工作室主机的 Roppo 确认收到验收消息。')
    button(a, '发送消息').click()
    a.get_by_text('发送到远程 Roppo', exact=True).first.wait_for()
    a.locator('.sidebar-search__tasks').click()
    center = a.locator('dialog[open] .task-center')
    center.locator('.task-find select').first.select_option(operator.fixture['direct'])
    row = center.locator('button.task-row[data-kind=request]')
    expect(row).to_have_count(1)
    with a.expect_response('**/work-detail?kind=request*') as pending:
        row.click()
    request = pending.value.json()['request']
    assert request['facts']['tool'] == 'roppo_remote' and request['state'] == 'pending' and not request['automatic']
    detail = center.locator('.task-detail')
    for fact in ('工作室主机', target.fixture['direct'], REMOTE_MESSAGE):
        expect(detail.locator('.task-proposal')).to_contain_text(fact)
    expect(detail.locator('.task-peer-id')).to_have_count(0)
    assert not target.ledger('received') and not operator.ledger('receipts')
    capture(a, 'station-pending-zh')
    button(detail, '允许一次').click()
    expect(center).to_contain_text('已同意本次操作。')

    b.keyboard.press('Escape')
    expect(b.locator('.peer-sender')).to_have_text('远程助理 · 外出笔记本')
    expect(b.locator('.user-bubble').last).to_have_text(REMOTE_MESSAGE)
    expect(b.locator('.conversation-stage__messages')).to_contain_text('已收到本地演示消息。')
    capture(b, 'station-received-zh')
    receipt, = target.ledger('received')
    assert receipt['action'] == 'send' and receipt['agent'] and receipt['state'] == 'accepted'
    assert receipt['conversation'] == target.fixture['direct'] and receipt['runId']
    open_approval(operator, request['id'], receipt, lost=lost)
    assert operator.calls.count('receipt') == int(lost)
    saved, = operator.ledger('receipts')
    assert all(saved[key] == value for key, value in receipt.items() if key != 'at')
    phone = Station(browser, operator.fixture, True, settings=False, english=True)
    open_approval(phone, request['id'], receipt)

    devices(b)
    b.locator('.station-pairs button').filter(has_text='外出笔记本').click()
    button(b, '撤销授权').click()
    button(b, '确认撤销').click()
    b.locator('.station-links button').first.wait_for()
    for side, refresh, notice in ((operator, '刷新', '撤销'), (phone, 'Refresh', re.compile('revoked', re.I))):
        side.activate(button(side.page.locator('.station-header'), refresh))
        # Another tab may already have refreshed the host's local grant state.
        expect(side.page.locator('.station')).to_contain_text(notice)
        expect(side.page.locator('.station-transcript, .station textarea')).to_have_count(0)
        assert 'send' not in side.calls and 'stop' not in side.calls
    capture(phone.page, 'station-revoked-en')
    assert target.ledger('received') == [receipt]
    for side in (target, operator, phone):
        assert not side.errors and not side.external
        assert side.page.evaluate('document.documentElement.scrollWidth <= innerWidth')


def exercise(target, operator):
    pair(target, operator)
    a = operator.page
    expect(a.locator('.station-transcript')).to_contain_text('只显示配对后发起的任务')
    assert not a.locator('.station-transcript article').count()
    composer = a.locator('.station textarea')
    send = button(a, '发送到远端')
    composer.fill('x' * 12001)
    expect(composer).to_have_attribute('aria-invalid', 'true')
    expect(send).to_be_disabled()
    text = '验证远程任务仅接收一次。'
    composer.fill(text)
    send.click()
    button(a, '核对操作结果').wait_for()
    assert operator.dropped
    expect(send).to_be_disabled()
    capture(a, 'station-receipt')
    a.locator('.station-header button[aria-label=返回]').click()
    a.locator('.station .station-item').filter(has_text=target.fixture['direct'][:6]).click()
    expect(composer).to_have_value(text)
    expect(send).to_be_disabled()
    # The inspector's exit animation may retain a hidden DOM subtree. Drop the thread and its polling immediately.
    toggle = a.locator('button.sidebar-edge-toggle[data-side=right]')
    toggle.click()
    a.locator('.station').wait_for(state='detached')
    toggle.click()
    expect(composer).to_have_value(text)
    expect(send).to_be_disabled()
    button(a, '核对操作结果').click()
    expect(composer).to_have_value('')
    expect(a.locator('.station-transcript')).to_contain_text('已收到本地演示消息。', timeout=22000)
    expect(a.locator('.station-transcript article').filter(has_text=text)).to_have_count(1)
    expect(a.locator('.station-sender')).to_have_text('远程操作员 · 外出笔记本')
    expect(a.locator('.station-transcript')).not_to_contain_text('[Remote operator')
    assert operator.calls.count('send') == operator.calls.count('receipt') == 1
    operator.assert_private(text)
    capture(a, 'station-thread')

    # A manually requested check uses the exact original ID, even after a
    # message is visible. It must never submit the message a second time.
    history = a.locator('.station-run-history')
    history.press('Enter')
    ledger = a.locator('.station-ledger')
    operation = ledger.locator('.station-operation code').first.inner_text()
    lookup = ledger.get_by_role('textbox', name='操作 ID')
    lookup.fill(operation + 'x')
    lookup.press('Enter')
    expect(lookup).to_have_attribute('aria-invalid', 'true')
    assert operator.calls.count('receipt') == 1
    lookup.fill(operation)
    lookup.press('Enter')
    expect(ledger.get_by_role('status')).to_contain_text('已接收')
    expect(ledger.get_by_role('status')).to_contain_text('手动')
    operator.assert_private(operation)
    assert operator.calls.count('receipt') == 2 and operator.calls.count('send') == 1
    capture(a, 'station-operation')
    lookup.press('Escape')
    expect(lookup).to_have_value('')
    lookup.press('Escape')
    expect(history).to_be_focused()
    history.press('Enter')
    expect(ledger).to_be_focused()
    identity = a.locator('.station-identity')
    identity.press('Enter')
    expect(identity).to_have_attribute('aria-expanded', 'true')
    identity.press('Escape')
    expect(identity).to_have_attribute('aria-expanded', 'false')
    identity.press('Escape')
    expect(history).to_be_focused()
    # Esc closes only the native settings dialog, not the mobile inspector
    # behind it. Re-entering the thread must not replay a checked operation.
    a.locator('.station-header button[aria-label=管理设备]').press('Enter')
    a.locator('.station-pairs button').filter(has_text='工作室主机').press('Enter')
    details = a.locator('.station-history:not(.station-archive)')
    details.locator('summary').press('Enter')
    expect(details.locator('.station-operation code')).to_have_text(operation)
    details.locator('.station-verify-row button').press('Enter')
    expect(details.get_by_role('status')).to_contain_text('已核对')
    a.keyboard.press('Escape')
    expect(composer).to_have_value('')
    assert operator.calls.count('receipt') == 3 and operator.calls.count('send') == 1
    a.locator('.station-header button[aria-label=返回]').click()
    a.locator('.station .station-item').filter(has_text=target.fixture['approval'][:6]).click()
    expect(a.locator('.station-attention')).to_contain_text('请在该设备上处理')
    composer.fill('等待本机处理')
    expect(send).to_be_disabled()
    button(a, '停止任务').click()
    capture(a, 'station-stop')
    button(a, '确认停止').click()
    a.locator('.station-run [data-state=cancelled]').wait_for(timeout=22000)
    assert operator.calls.count('stop') == 1
    revoke(target, operator, operation)
    assert target.calls.count('decide') == target.calls.count('revoke') == 1
    pair(target, operator, read_only=True)
    expect(a.locator('.station-transcript article').filter(has_text=text)).to_have_count(1)
    assert not a.locator('.station textarea').count()
    assert not button(a, '停止任务').count()
    capture(a, 'station-history')
    revoke(target, operator)
    assert target.calls.count('decide') == target.calls.count('revoke') == 2
    assert operator.calls.count('pair') == operator.calls.count('forget') == 2
    assert operator.calls.count('send') == operator.calls.count('stop') == 1
    for side in (target, operator):
        assert not side.errors and not side.external
        assert side.page.evaluate('document.documentElement.scrollWidth <= innerWidth')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--browser', choices=['chromium', 'firefox', 'webkit'], default='chromium')
    parser.add_argument('--executable-path')
    parser.add_argument('--approval', nargs='?', const='normal', choices=['normal', 'lost'])
    args = parser.parse_args()
    expect.set_options(timeout=14000)
    lost = args.approval == 'lost'
    fault = ['--drop-ack'] if lost else []
    with tempfile.TemporaryDirectory(prefix='roppo-station-') as temporary, \
            host(Path(temporary) / 'B', *fault) as target:
        options = ['--approval-target', target['direct']] if args.approval else []
        with host(Path(temporary) / 'A', *options) as operator:
            with sync_playwright() as playwright:
                executable = args.executable_path or (os.getenv('CHROME_PATH') if args.browser == 'chromium' else None)
                browser = getattr(playwright, args.browser).launch(executable_path=executable)
                try:
                    if args.approval:
                        exercise_approval(browser, Station(browser, target, False), Station(browser, operator, False), lost=lost)
                    else:
                        exercise(Station(browser, target, False), Station(browser, operator, True))
                finally:
                    for context in browser.contexts:
                        context.close()
                    browser.close()
    print('Remote Roppo browser verification passed')
