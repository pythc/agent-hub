"""Exercise the library file picker and real workflow endpoints on an isolated host."""
import argparse
import json
import os
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from workbench_host import Workbench, button, local_host, open_pane, press, settled


def export_file(page, base):
    # Round-trip an actual export. No workflow execution or model credentials needed.
    number = {'type': 'number'}
    doc = {
        'apiVersion': 1, 'format': 'roppo-workflow', 'id': 'weekly-count', 'version': '1.0.0',
        'name': '每周汇总', 'description': '统计本周已完成的任务数量。', 'status': 'draft', 'executionDigest': '0' * 64,
        'inputs': {'type': 'object', 'properties': {}}, 'outputs': number,
        'requirements': {'modelSlots': {}, 'toolSlots': {}, 'connectorSlots': {'workspace': {'connectorType': 'local'}}},
        'execution': {'limits': {'maxWallMs': 5000, 'maxTotalIterations': 1, 'maxToolCalls': 0},
                      'root': {'id': 'main', 'type': 'sequence', 'steps': [
                          {'id': 'count', 'type': 'code', 'inputBindings': {}, 'outputSchema': number,
                           'usesTools': [], 'source': 'return 7'}]}},
        'fixtures': {'samples': []},
    }
    api = base + '/api/flows'
    headers = {'Origin': base}
    assert page.request.post(api + '/save', headers=headers, data={'raw': json.dumps(doc)}).ok
    raw = page.request.get(api + '/weekly-count/export').json()
    assert page.request.post(api + '/weekly-count/delete', headers=headers, data={}).ok
    return raw.encode()


def pick(page, control, data):
    with page.expect_file_chooser() as picker:
        press(control)
    picker.value.set_files({'name': 'weekly-count.roppo-workflow.json', 'mimeType': 'application/json', 'buffer': data})


def capture(app, page, root, label):
    settled(page)
    section = root.locator('.settings-section').filter(has=root.page.locator('.workflow-import, .workflow-search'))
    assert section.evaluate('el => el.scrollWidth <= el.clientWidth + 1'), label
    if app.screenshots:
        app.screenshots.mkdir(parents=True, exist_ok=True)
        section.screenshot(path=app.screenshots / (label + '.png'))


def invalid_preview(route):
    response = route.fetch()
    assert response.status == 400
    route.fulfill(response=response, headers={**response.headers, 'X-Workbench-Test': 'invalid workflow'})


def ambiguous_preview(route):
    response = route.fetch()
    data = response.json()
    # The fixture has one real local source. Simulate another candidate in the preview only.
    data['suggestions']['connectors']['workspace'].append('another-source')
    route.fulfill(response=response, json=data)


def missing_after_save(route):
    response = route.fetch()
    data = response.json()
    data['suggestions']['connectors']['workspace'] = []
    route.fulfill(response=response, json=data)


def lose_confirmation(route):
    # The host commits but the client never gets the confirmation. Retry the same operation.
    response = route.fetch()
    assert response.ok
    route.fulfill(status=503, json={}, headers={'X-Workbench-Test': 'lost confirmation'})


def check(app):
    with app.workspace() as page:
        data = export_file(page, app.base)
        api = app.base + '/api/flows'
        pane = open_pane(page, '工作流画布')
        upload = button(pane, '导入 JSON')
        confirm = button(pane, '确认导入')
        expect(upload).to_be_visible()
        capture(app, page, pane, 'library-light')
        pick(page, upload, b' ' * 512001)
        expect(pane.get_by_role('alert')).to_contain_text('512 KB')
        page.route('**/api/flows/import/preview', invalid_preview, times=1)
        pick(page, upload, b'{')
        expect(pane.get_by_role('alert')).to_contain_text('工作流文件无效')
        unavailable = json.loads(data)
        unavailable['requirements']['connectorSlots']['workspace']['connectorType'] = 'unavailable'
        pick(page, upload, json.dumps(unavailable).encode())
        expect(confirm).to_be_disabled()
        expect(pane.get_by_role('alert')).to_contain_text('缺少的连接')
        press(button(pane, '取消'))
        expect(upload).to_be_focused()
        assert not page.request.get(api).json()
        page.route('**/api/flows/import/preview', ambiguous_preview, times=1)
        pick(page, upload, data)
        select = pane.get_by_role('combobox', name='workspace')
        expect(select).to_have_value('')
        expect(confirm).to_be_disabled()
        select.select_option('local')
        expect(confirm).to_be_enabled()
        capture(app, page, pane, 'preview-light')
        page.route('**/api/flows/import/create', lose_confirmation, times=1)
        press(confirm)
        expect(pane.get_by_role('alert')).to_contain_text('暂时无法确认导入结果')
        press(confirm)
        expect(pane.get_by_role('status')).to_contain_text('已导入')
        expect(pane.get_by_text('每周汇总', exact=True)).to_be_visible()
        pick(page, upload, data)
        expect(pane.get_by_role('alert')).to_contain_text('工作流 ID 已存在')
        records = page.request.get(api).json()
        assert [(f['id'], f['bindingState']) for f in records] == [('weekly-count', 'active')]
        press(button(pane, '打开'))
        press(button(pane, '打开最新版'))
        editor = page.locator('iframe[title=工作流画布]').content_frame
        expect(editor.locator('.wf-studio-title-row')).to_contain_text('每周汇总')
        expect(editor.locator('.wf-shell-narrow, input[type=file][accept*="json"]')).to_have_count(0)

        # Saving a new revision must keep the frame mounted until the connection dialog closes.
        press(button(editor, '修改'))
        rename = editor.locator('.wf-inline-rename-input')
        rename.fill('每周汇总修订版')
        rename.press('Enter')
        page.route('**/api/flows/import/preview', missing_after_save, times=1)
        press(editor.locator('.wf-bar-command[data-unsaved]'))
        expect(button(editor, '保存连接')).to_be_disabled()
        press(button(editor, '稍后配置'))
        expect(editor.locator('.wf-studio-title-row')).to_contain_text('每周汇总修订版')
        assert len(page.request.get(api).json()) == 2

    with app.workspace(width=390) as page:
        button(page, '展开左侧栏').tap()
        button(page, '通用设置').tap()
        dialog = page.locator('.settings-dialog')
        press(button(dialog.locator('.settings-nav'), '工作流'))
        upload = button(dialog, '导入 JSON')
        expect(upload).to_be_visible()
        capture(app, page, dialog, 'library-dark')
        copy = json.loads(data)
        copy['id'] = 'second-count'
        pick(page, upload, json.dumps(copy).encode())
        expect(dialog.get_by_role('combobox', name='workspace')).to_have_value('local')
        expect(button(dialog, '确认导入')).to_be_enabled()
        capture(app, page, dialog, 'preview-dark')
        press(button(dialog, '确认导入'))
        expect(dialog.get_by_role('status')).to_contain_text('已导入')
        assert len(page.request.get(api).json()) == 3

    with app.workspace(width=320, lang='en') as page:
        pane = open_pane(page, '工作流画布')
        upload = button(pane, 'Import JSON')
        expect(upload).to_be_visible()
        capture(app, page, pane, 'library-narrow')
        copy['id'] = 'unbound-preview'
        copy['requirements']['connectorSlots'] = {}
        pick(page, upload, json.dumps(copy).encode())
        expect(button(pane, 'Confirm import')).to_be_enabled()
        press(button(pane, 'Cancel'))
        expect(upload).to_be_focused()
        assert len(page.request.get(api).json()) == 3


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--screenshots', type=Path)
    args = parser.parse_args()
    with sync_playwright() as playwright, local_host(None) as fixture:
        browser = playwright.chromium.launch(executable_path=os.getenv('CHROME_PATH'))
        try:
            check(Workbench(browser, fixture, args.screenshots))
        finally:
            browser.close()
    print('Passed workflow library import, bindings, duplicate protection and canvas handoff')
