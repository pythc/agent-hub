"""Revision-specific review and checkpoint fork recovery cases."""
import re
from urllib.parse import urlencode, urlparse

from playwright.sync_api import Page, expect
from workbench_host import Workbench, button, inspect_links, open_pane, press


def revisions(app: Workbench):
    with app.workspace() as page:
        sent = []
        page.on('request', lambda req: sent.append(req.url) if req.method == 'POST' and
                urlparse(req.url).path.endswith(('/messages', '/approvals', '/steer')) else None)
        # Capture what the UI hands to the browser without modifying the system clipboard.
        page.evaluate("""Object.defineProperty(navigator, 'clipboard', {
            value: {writeText: async text => { window.copiedPatch = text; }}
        })""")
        initial = app.api(page, 'direct').json()
        patches = [p for m in initial['messages'] for p in m.get('fileChanges', [])]
        source = app.api(page, 'direct', '/patches/' + patches[-1]['id']).text()
        inline = page.locator('.rp-inline-changes')
        expect(inline).to_have_count(2)
        expect(button(inline.first, '查看完整改动')).to_have_text('查看改动')
        press(inline.last.get_by_title('查看完整改动'))
        changes = page.locator('#workspace-right-inspector .rp-changes')
        expect(changes).to_contain_text('REVISION-C')
        expect(changes.locator('.rp-change-file[data-path="notes.md"]')).to_have_count(1)
        press(button(changes, '复制 Unified Patch'))
        page.wait_for_function('window.copiedPatch !== undefined')
        assert page.evaluate('window.copiedPatch') == source
        press(button(changes, '切换分栏对比视图'))
        expect(changes.locator('.rp-patch__lines[data-split]').first).to_be_visible()
        app.frame(page, 'changes-split')
        press(button(changes, '切换统一对比视图'))
        press(button(changes, '标记已看'))
        expect(button(changes, '取消已看')).to_be_visible()
        press(button(changes, '上一版本'))
        expect(changes).to_contain_text('REVISION-A')
        expect(changes).not_to_contain_text('REVISION-C')
        expect(button(changes, '标记已看')).to_be_visible()
        app.frame(page, 'changes-first')
        press(button(changes, '下一版本'))
        expect(changes).to_contain_text('REVISION-C')
        expect(button(changes, '取消已看')).to_be_visible()
        press(button(changes.locator('[data-hunk="0"]'), '下一处改动'))
        expect(changes.locator('[data-hunk="1"]')).to_be_focused()
        composer = page.locator('textarea.chat-composer-input')
        composer.fill('请保留原文')
        press(button(changes, '引用这处改动').last)
        expect(composer).to_be_focused()
        draft = inspect_links(composer)
        assert draft.startswith('请保留原文') and patches[-1]['id'] in draft
        assert 'notes.md' in draft and '第 2 处' in draft and '@@ -47,7 +47,7 @@' in draft
        patch = '#patch/' + patches[-1]['id'] + '/edit/h2'
        assert patch in draft
        press(button(changes, '批注改后第 50 行'))
        expect(composer).to_be_focused()
        short = composer.input_value()
        assert '〔2〕' in short
        expect(page.locator('.patch-draft-item')).to_have_count(2)
        cited = inspect_links(composer)
        assert cited.startswith(draft.rstrip()) and patch + '/next/50' in cited and '改后第 50 行' in cited
        app.frame(page, 'changes-cited')
        press(button(changes, '本轮净变化'))
        for line in ['REVISION-A', 'REVISION-B', 'REVISION-C']:
            expect(changes).to_contain_text(line)
        app.frame(page, 'changes-net')
        button(page, '长会话检查点').click()
        expect(page.locator('.conversation-stage__messages')).to_contain_text('归档记录 136')
        expect(composer).to_have_value('')
        composer.fill('历史草稿')
        button(page, '核对清单并交付两版记录').click()
        expect(composer).to_have_value(short)
        # Cross-link the earlier edit through its exact checkpoint, preserving the newer draft.
        first = app.api(page, 'direct', '/patches?patchId=' + patches[0]['id']).json()['items'][0]
        press(inline.first.get_by_title('查看完整改动'))
        expect(changes).to_contain_text('REVISION-A')
        press(button(changes, '定位检查点'))
        checkpoint = page.locator('.rp-checkpoints')
        expect(checkpoint.locator('.cp-row[aria-current=true]')).to_have_attribute(
            'data-checkpoint', 'm:' + first['messageId'])
        press(checkpoint.locator('.cp-file').filter(has_text='查看改动'))
        expect(changes).to_contain_text('REVISION-A')
        expect(changes).not_to_contain_text('REVISION-C')
        expect(composer).to_have_value(short)
        assert inspect_links(composer) == cited
        assert not sent
        assert app.api(page, 'direct').json()['run']['id'] == app.fixture['run']


def lose_first_reply(page: Page, url: str):
    """Simulate a transport failure after committing the fork. Preserve the receipt for verification."""
    pending = []

    def deliver(route):
        if route.request.method != 'POST' or pending:
            return route.continue_()
        response = route.fetch()
        pending.append((response.status, route.request.post_data_json, response.json()))
        route.fulfill(status=503, headers={'x-workbench-test': 'lost-reply'}, json={'code': 'unavailable'})

    page.route(url, deliver)
    return pending


def history(app: Workbench):
    with app.workspace('history') as page:
        scope = open_pane(page, '检查点').get_by_role('region', name='检查点', exact=True)
        listed = scope.locator('button[data-checkpoint]')
        earlier = button(scope, '加载更早的记录')
        expect(listed).to_have_count(60)
        expect(scope.locator('.cp-scope')).to_contain_text('100 条记录')
        for count in [120, 136]:
            press(earlier)
            expect(listed).to_have_count(count)
        expect(earlier).to_have_count(0)
        ids = listed.evaluate_all('rows => rows.map(row => row.dataset.checkpoint)')
        assert ids == [f'm:review-point-{index}' for index in range(1, 137)]
        point = 'm:review-point-36'
        press(scope.locator(f'button[data-checkpoint="{point}"]'))
        expect(scope.locator('.cp-scope')).to_contain_text('36 条记录')
        app.frame(page, 'history-earlier')

        path = '/checkpoints?' + urlencode({'through': point})
        initial = app.api(page, 'history', path).json()
        assert len(initial['records']) == 36 and initial['records'][-1]['id'] == point
        url = app.base + '/api/chat/conversations/' + app.fixture['history'] + '/checkpoints'
        lost = lose_first_reply(page, url)
        fork = button(scope, '从这里新建助理')
        press(fork)
        expect(scope.get_by_role('alert')).to_contain_text('还未确认创建结果')
        first_status, request, child = lost[0]
        assert first_status == 201 and request['point'] == point
        app.frame(page, 'history-lost-reply')
        with page.expect_response(lambda r: r.url == url and r.request.method == 'POST') as replay:
            press(fork)
        retry = replay.value
        assert retry.request.post_data_json == request
        assert retry.status == 201 and retry.json()['id'] == child['id']
        expect(page.locator('.cp-origin')).to_contain_text('36 条继承记录')
        app.frame(page, 'history-inherited')
        origin = page.request.get(app.base + '/api/chat/conversations/' + child['id'] + '/checkpoint-origin').json()
        assert origin['conversation'] == app.fixture['history'] and not origin['truncated']
        assert [r['id'] for r in origin['records']] == ids[:36]
        after = app.api(page, 'history', path).json()
        assert len(after['branches']) == len(initial['branches']) + 1
        assert [b['parent'] for b in after['branches'] if b['id'] == child['id']] == [point]
        press(button(page.locator('.cp-origin'), '打开来源'))
        expect(scope.locator('.cp-branch').first).to_be_visible()
        expect(scope.locator('.cp-scope')).to_contain_text('36 条记录')
        app.frame(page, 'history-return')


def comparison(app: Workbench):
    with app.workspace() as page:
        file_path = '/workbench/file?path=notes.md'
        before = app.api(page, 'direct', file_path).json()['text']
        pane = open_pane(page, '检查点')
        checkpoint = pane.locator('.cp-row').filter(has_text='已交付两版')
        press(checkpoint)
        press(pane.locator('.cpv-options button').filter(has_text='文件版本'))
        view = pane.locator('.cpv-pane')
        press(view.locator('.cpv-row button').filter(has_text='notes.md'))
        for line in ['REVISION-A', 'REVISION-B', 'REVISION-C']:
            expect(view.locator('.cpv-list')).to_contain_text(line)
        app.frame(page, 'snapshot-comparison')
        press(button(view, '交换版本'))
        view.get_by_role('checkbox', name='选择 notes.md').check()
        expect(view.locator('.cpv-fork')).to_contain_text('仅应用所选 1 项改动')
        app.frame(page, 'snapshot-restore')
        url = app.base + '/api/chat/conversations/' + app.fixture['direct'] + '/checkpoints'
        with page.expect_response(lambda r: r.url == url and r.request.method == 'POST', timeout=30000) as response:
            press(button(view, '用副本新建助理'))
        assert response.value.status == 201
        body = response.value.request.post_data_json
        assert body['workspace']['point'] == 'base' and body['workspace']['paths'] == ['notes.md']
        assert body['workspace']['onto']['point'] == body['point']
        child = response.value.json()['id']
        assert child != app.fixture['direct']
        expect(pane).to_contain_text(re.compile('已在副本中(应用 1 项文件改动|恢复 1 个文件)'))
        restored = page.request.get(app.base + '/api/chat/conversations/' + child + file_path)
        assert restored.ok and restored.json()['text'] == ''.join(f'line-{i}\n' for i in range(1, 61))
        assert app.api(page, 'direct', file_path).json()['text'] == before
        app.frame(page, 'snapshot-restored')


def attachments(app: Workbench):
    """A pending upload that finishes after switching chats must stay with its original draft."""
    with app.workspace() as page:
        compose = page.locator('textarea.chat-composer-input')
        picker = page.locator('.conversation-stage__composer input[type=file]')
        a = button(page, '移除附件 direct.txt')
        b = button(page, '移除附件 archive.txt')
        direct = button(page, '核对清单并交付两版记录')
        history = button(page, '长会话检查点')
        compose.fill('直接会话草稿')
        picker.set_input_files({'name': 'direct.txt', 'mimeType': 'text/plain', 'buffer': b'direct only'})
        expect(a).to_be_visible()
        history.click()
        expect(compose).to_have_value('')
        expect(a).to_have_count(0)
        compose.fill('历史会话草稿')
        waiting = []
        url = app.base + '/api/chat/conversations/' + app.fixture['history'] + '/attachments/'
        page.route(url + '**', lambda route: waiting.append(route), times=1)
        with page.expect_request(lambda r: r.method == 'POST' and r.url.startswith(url)):
            picker.set_input_files({'name': 'archive.txt', 'mimeType': 'text/plain', 'buffer': b'archive only'})
        direct.click()
        expect(compose).to_have_value('直接会话草稿')
        expect(a).to_be_visible()
        with page.expect_response(lambda r: r.url.startswith(url)) as completed:
            waiting.pop().continue_()
        assert completed.value.ok
        expect(b).to_have_count(0)
        for key, name in [('history', 'archive.txt'), ('direct', 'direct.txt')]:
            assert [f['name'] for f in app.api(page, key, '/attachments').json()['attachments']] == [name]
        app.frame(page, 'draft-isolated')
        history.click()
        expect(compose).to_have_value('历史会话草稿')
        expect(b).to_be_visible()
        expect(a).to_have_count(0)
        b.click()
        expect(b).to_have_count(0)
        direct.click()
        expect(compose).to_have_value('直接会话草稿')
        a.click()
        expect(a).to_have_count(0)
        assert all(not app.api(page, key, '/attachments').json()['attachments'] for key in ('direct', 'history'))


def change_references(app: Workbench):
    """Only a tracked quote can expand into a full patch link. No OS clipboard."""
    with app.workspace() as page:
        sent = []
        page.on('request', lambda req: sent.append(req.post_data_json) if req.method == 'POST' and
                urlparse(req.url).path.endswith(('/messages', '/approvals', '/steer')) else None)
        field = page.locator('textarea.chat-composer-input')
        field.fill('逐条核对')
        press(page.locator('.rp-inline-changes').last.get_by_title('查看完整改动'))
        pane = page.locator('#workspace-right-inspector .rp-changes')
        expect(pane).to_contain_text('REVISION-C')
        for n, comment in [(10, '甲保留'), (50, '乙请修改。')]:
            press(button(pane, '批注改后第 %d 行' % n))
            expect(field).to_be_focused()
            page.keyboard.insert_text(comment)
        short = field.input_value()
        assert short == '逐条核对\n请审阅 〔1〕 甲保留\n请审阅 〔2〕 乙请修改。'
        full = inspect_links(field)
        assert '/edit/h1/next/10)' in full and '/edit/h2/next/50)' in full
        # The selection is expanded for copying, using a private event buffer.
        copied = field.evaluate("""field => {
            field.select()
            const clipboardData = new DataTransfer()
            field.dispatchEvent(new ClipboardEvent('copy', {bubbles: true, cancelable: true, clipboardData}))
            return clipboardData.getData('text/plain')
        }""")
        assert copied == full
        app.frame(page, 'draft-references')
        press(page.get_by_role('button', name=re.compile('^定位改动引用 1 ')))
        quoted = pane.locator('button[data-side="next"][aria-current="location"]')
        expect(quoted).to_have_text('10')
        expect(quoted).to_be_focused()
        expect(field).to_have_value(short)
        press(page.get_by_role('button', name=re.compile('^移除改动引用 1 ')))
        expect(field).to_be_focused()
        expect(field).to_have_value('逐条核对\n甲保留\n请审阅 〔2〕 乙请修改。')
        assert not sent

        # Keyboard deletion of a complete marker removes that quote only.
        press(button(pane, '批注改后第 10 行'))
        expect(field).to_be_focused()
        assert field.input_value().endswith('请审阅 〔3〕 ')
        field.press('ArrowLeft')
        field.press('Backspace')
        expect(field).to_have_value('逐条核对\n甲保留\n请审阅 〔2〕 乙请修改。')
        page.keyboard.insert_text('另附 〔1〕')
        assert '另附 〔1〕' in field.input_value()
        press(button(page, '展开改动链接'))
        raw = field.input_value()
        assert raw.count('#patch/') == 1 and '/edit/h2/next/50)' in raw and '另附 〔1〕' in raw
        press(button(page, '收起改动链接'))
        assert not sent
        with page.expect_request('**/messages'):
            press(button(page, '发送消息'))
        expect(page.locator('.patch-draft')).to_have_count(0)
        expect(field).to_have_value('')
        assert [r['text'] for r in sent] == [raw.strip()]
        expect(page.get_by_text('另附 〔1〕', exact=False).last).to_be_visible()
