"""Reconcile one lost assistant response after both sides end the pairing.

Build the workspace UI first. Uses two disposable loopback hosts and the
existing fixed model. No account, host, receipt or clipboard input is needed.
"""
from importlib.util import module_from_spec, spec_from_file_location
import os
from pathlib import Path
import tempfile

from playwright.sync_api import expect, sync_playwright

spec = spec_from_file_location('station', Path(__file__).with_name('remote-station.py'))
station = module_from_spec(spec)
spec.loader.exec_module(station)
button = station.button


def lose_receipt(target, operator, target_root):
    station.pair(target, operator, assistant=True)
    b, a = target.page, operator.page
    a.locator('textarea.chat-composer-input').fill('请让工作室主机的 Roppo 确认收到验收消息。')
    button(a, '发送消息').click()
    a.get_by_text('发送到远程 Roppo', exact=True).first.wait_for()
    a.locator('.sidebar-search__tasks').click()
    center = a.locator('dialog[open] .task-center')
    center.locator('.task-find select').first.select_option(operator.fixture['direct'])
    center.locator('button.task-row[data-kind=request]').click()
    button(center, '允许一次').click()
    expect(center).to_contain_text('已同意本次操作。')
    b.keyboard.press('Escape')
    expect(b.locator('.peer-sender')).to_have_text('远程助理 · 外出笔记本')
    expect(b.locator('.conversation-stage__messages')).to_contain_text('已收到本地演示消息。')
    received, = target.ledger('received')
    sent, = operator.ledger('receipts')
    assert received['state'] == 'accepted' and received['agent'] and received['action'] == 'send'
    assert sent['state'] == 'unknown' and sent['agent'] and sent['operationId'] == received['operationId']
    a.keyboard.press('Escape')
    expect(center).not_to_be_visible()

    # Use only the test host's temporary identity. A temporarily unavailable
    # grant must be revocable, even before the original identity is restored.
    identity = target_root / 'run/state/roppo-peers/delegation-identity.json'
    saved = identity.rename(identity.with_suffix('.held'))
    try:
        station.devices(b)
        row = b.locator('.station-pairs button').filter(has_text='外出笔记本')
        expect(row).to_contain_text('不可用')
        row.click()
        expect(b.locator('.station-pair-state')).to_contain_text('在本机撤销授权')
        station.capture(b, 'receipt-unavailable')
        button(b, '撤销授权').click()
        button(b, '确认撤销').click()
        b.locator('.station-archive').wait_for()
        assert not identity.exists()
    finally:
        saved.rename(identity)
    assert target.ledger('grants')[0]['state'] == 'revoked'
    station.devices(a)
    a.locator('.station-pairs button').filter(has_text='工作室主机').click()
    button(a, '移除连接').click()
    button(a, '确认移除').click()
    a.locator('.station-receipts').wait_for()
    assert not operator.ledger('peers') and operator.ledger('receipts')[0]['state'] == 'unknown'
    assert not operator.calls.count('receipt')
    return received


def export_code(target, received):
    page = target.page
    page.evaluate("""() => {
      window.readAttempts = 0;
      Object.defineProperty(navigator, 'clipboard', {value: {
        readText: async () => { window.readAttempts++; throw Error(); },
        writeText: async code => { if (!window.allowTestCopy) throw Error(); window.copied = code; },
      }});
    }""")
    page.locator('.station-archive summary').press('Enter')
    page.locator('.station-archive .station-pairs button').first.press('Enter')
    page.locator('.station-history summary').press('Enter')
    panel = page.locator('.station-archive-view')
    expect(panel.locator('.station-operation code')).to_have_text(received['operationId'])
    assert target.calls.count('export_receipt') == 0
    station.capture(page, 'receipt-revoked')
    button(panel, '生成回执码').evaluate('element => {element.click(); element.click()}')
    expect(button(panel, '复制回执码')).to_be_visible()
    assert target.calls.count('export_receipt') == 1 and not page.evaluate('!!window.copied')
    station.capture(page, 'receipt-export')
    button(panel, '复制回执码').press('Enter')
    manual = panel.locator('textarea[readonly]')
    manual.wait_for()
    assert manual.evaluate('field => field.value.length > 0 && field.selectionEnd === field.value.length')
    manual.press('Escape')
    expect(manual).to_have_count(0)
    expect(button(panel, '生成回执码')).to_be_focused()
    button(page.locator('.station-settings'), '返回设备列表').click()
    page.locator('.station-receipts').press('Enter')
    button(panel, '已收到').click()
    field = panel.get_by_role('textbox', name='操作 ID')
    field.fill(received['operationId'])
    field.press('Enter')
    page.evaluate('window.allowTestCopy = true')
    button(panel, '生成回执码').click()
    button(panel, '复制回执码').click()
    expect(panel.get_by_role('status')).to_contain_text('回执码已复制')
    assert target.calls.count('export_receipt') == 2 and page.evaluate('window.readAttempts') == 0
    code = page.evaluate('() => {const value=window.copied; delete window.copied; return value}')
    assert isinstance(code, str) and 0 < len(code) <= 4096 and station.REMOTE_MESSAGE not in code
    button(panel, '完成').click()
    target.assert_private(code)
    return code


def verify_code(operator, received, code):
    page = operator.page
    page.evaluate("""() => {
      window.readAttempts = 0;
      Object.defineProperty(navigator, 'clipboard', {value: {
        readText: async () => { window.readAttempts++; throw Error(); },
      }});
    }""")
    page.locator('button.sidebar-edge-toggle[data-side="left"]').tap()
    page.locator('button[title=Settings]').tap()
    page.locator('.settings-nav button').filter(has_text='Devices').tap()
    expect(page.locator('.station-receipts')).to_contain_text('1')
    expect(page.locator('.station-pairs')).to_have_count(0)
    page.locator('.station-receipts').tap()
    panel = page.locator('.station-archive-view')
    expect(panel.locator('.station-operation code')).to_have_text(received['operationId'])
    expect(panel.locator('.station-record')).to_contain_text('Unconfirmed')
    assert not operator.calls.count('import_receipt')
    assert panel.locator('.station-archive-query input').evaluate('e => parseFloat(getComputedStyle(e).fontSize) >= 16')
    assert panel.locator('.station-receipt-switch button, .station-copy-id, .station-proof-open').evaluate_all(
        'buttons => buttons.every(e => e.getBoundingClientRect().height >= 40)')
    station.capture(page, 'receipt-removed')
    page.keyboard.press('Escape')
    expect(page.locator('dialog[open].settings-dialog')).to_have_count(0)

    # Jump from the original approval after removal, without opening an
    # unrelated device, issuing a remote request or auto-reading a clipboard.
    tasks = page.locator('.sidebar-search__tasks')
    if not tasks.is_visible():
        page.locator('button.sidebar-edge-toggle[data-side="left"]').tap()
    tasks.tap()
    center = page.locator('dialog[open] .task-center')
    button(center, 'Approvals').tap()
    with page.expect_response('**/work-detail?kind=decision*') as response:
        center.locator('button.task-row[data-kind=decision]').filter(has_text='Unconfirmed').tap()
    assert response.value.json()['localReceipts'] is True
    via_proxy = page.request.get(response.value.url, headers={'X-Forwarded-For': '127.0.0.1'})
    assert via_proxy.ok and via_proxy.json()['localReceipts'] is False
    expect(center.locator('.task-peer-id code')).to_have_text(received['operationId'])
    station.capture(page, 'receipt-approval-unconfirmed')
    with page.expect_request(lambda r: r.method == 'POST' and r.url.endswith(station.API)
                             and r.post_data_json.get('action') == 'receipt_history') as lookup:
        button(center, 'Check offline').tap()
    assert lookup.value.post_data_json == dict(action='receipt_history', direction='sent',
                                               id=received['id'], operationId=received['operationId'])
    expect(page.locator('dialog[open]')).to_have_count(1)
    expect(center).to_have_count(0)
    expect(panel.locator('.station-operation code')).to_have_text(received['operationId'])
    expect(panel.locator('.station-archive-query')).to_have_count(0)
    expect(page.locator('.settings-nav button[aria-current=page]')).to_be_in_viewport(ratio=.9)
    assert not operator.calls.count('import_receipt') and page.evaluate('window.readAttempts') == 0
    field = panel.get_by_role('textbox', name='Receipt code')
    expect(field).to_be_focused()
    station.capture(page, 'receipt-import')
    field.fill('invalid')
    field.press('Enter')
    expect(panel.get_by_role('alert')).to_contain_text('Invalid receipt code')
    assert operator.calls.count('import_receipt') == 1 and not field.input_value()
    assert operator.ledger('receipts')[0]['state'] == 'unknown'
    try:
        field.fill(code)
    except Exception:
        raise RuntimeError('Unable to fill local receipt field') from None
    assert operator.calls.count('import_receipt') == 1
    button(panel, 'Verify receipt').evaluate('element => {element.click(); element.click()}')
    expect(panel.get_by_role('status')).to_contain_text('Receipt verified')
    assert page.evaluate('window.readAttempts') == 0
    assert operator.calls.count('import_receipt') == 2
    assert not panel.locator('textarea').count() and not button(panel, 'Check offline').count()
    operator.assert_private(code)
    station.capture(page, 'receipt-verified')
    button(page, 'Back to devices').press('Enter')
    expect(page.locator('.station-receipts')).to_be_focused()
    expect(page.locator('.station-receipts .station-pending')).to_have_count(0)
    saved, = operator.ledger('receipts')
    assert all(saved.get(key) == value for key, value in received.items() if key != 'at')
    assert not operator.ledger('peers')

    # Read the original work-center decision back from the host. Local UI
    # state or a fresh pairing cannot stand in for the actual outcome.
    page.keyboard.press('Escape')
    expect(page.locator('dialog[open].settings-dialog')).to_have_count(0)
    tasks = page.locator('.sidebar-search__tasks')
    if not tasks.is_visible():
        page.locator('button.sidebar-edge-toggle[data-side="left"]').tap()
    tasks.tap()
    center = page.locator('dialog[open] .task-center')
    button(center, 'Approvals').tap()
    row = center.locator('button.task-row[data-kind=decision]').filter(has_text='Received by peer')
    expect(row).to_have_count(1)
    row.tap()
    expect(center.locator('.task-peer-id code')).to_have_text(received['operationId'])
    expect(center.locator('.task-facts dd')).to_have_text(['Approved', 'Received by peer'])
    expect(button(center, 'Check receipt')).to_have_count(0)
    expect(button(center, 'Check offline')).to_have_count(0)
    station.capture(page, 'receipt-approval')


def exercise(browser, target_fixture, operator_fixture, target_root):
    target = station.Station(browser, target_fixture, False)
    operator = station.Station(browser, operator_fixture, False)
    received = lose_receipt(target, operator, target_root)
    marker = len(target.calls)
    code = export_code(target, received)
    phone = station.Station(browser, operator_fixture, True, settings=False, english=True)
    verify_code(phone, received, code)
    assert set(target.calls[marker:]) <= {'inventory', 'receipt_history', 'export_receipt'}
    assert set(phone.calls) <= {'inventory', 'receipt_history', 'import_receipt'}
    assert target.ledger('received') == [received]
    assert target.ledger('grants')[0]['state'] == 'revoked'
    for side in (target, operator, phone):
        assert not side.errors and not side.external
        assert side.page.evaluate('document.documentElement.scrollWidth <= innerWidth')


if __name__ == '__main__':
    expect.set_options(timeout=14000)
    with tempfile.TemporaryDirectory(prefix='receipt-ui-') as tmp, \
            station.host(Path(tmp) / 'B', '--drop-ack') as target, \
            station.host(Path(tmp) / 'A', '--approval-target', target['direct']) as operator, \
            sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=os.getenv('CHROME_PATH'))
        try:
            exercise(browser, target, operator, Path(tmp) / 'B')
        finally:
            browser.close()
    print('Offline receipt UI verification passed')
