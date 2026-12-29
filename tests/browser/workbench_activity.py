"""Cross-surface call inspection, evidence and task center cases."""
import re
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import Locator, Page, expect
from workbench_host import Workbench, button, open_pane, press, settled


def review(page: Page, kind: str):
    dialog = page.locator('dialog.review-window[open]')
    expect(dialog).to_have_count(1)
    expect(dialog).to_have_attribute('data-reduced', 'true' if page.viewport_size['width'] < 600 else 'false')
    current = dialog.locator('.review-page:not([hidden])')
    expect(current).to_have_count(1)
    expect(current).to_have_attribute('data-view', kind)
    expect(dialog.locator('.work-surface')).to_be_in_viewport(ratio=0.99)
    return current


def dismiss(page: Page, opener: Locator):
    page.keyboard.press('Escape')
    expect(page.locator('dialog.review-window')).to_have_count(0)
    expect(opener).to_be_focused()


def timeline(app: Workbench):
    for width in [1470, 390]:
        with app.workspace(width=width) as page:
            panel = open_pane(page, '协作时间线')
            group = panel.locator('button.rp-branch__block[data-partial]')
            expect(group).to_have_accessible_name(re.compile(r'并行调用 3 次.*1 失败'))
            group.scroll_into_view_if_needed()
            settled(page)
            # A regular locator click may find a fallback point even if an adjacent bar covers the center.
            assert group.evaluate("""b => {
                const r = b.getBoundingClientRect();
                return b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
            }"""), 'The following file edit covers the concurrent reads'
            if width < 600:
                group.tap()
            else:
                group.click()
            calls = review(page, 'calls')
            rows = calls.locator('.rp-call-list .work-entry')
            expect(rows).to_have_count(3)
            expect(rows.filter(has_text='missing.md')).to_contain_text('失败')
            app.frame(page, 'parallel-calls')
            search = calls.get_by_label('搜索调用')
            search.fill('missing.md')
            expect(rows).to_have_count(1)
            if width < 600:
                rows.first.tap()
            else:
                press(rows.first)
            detail = calls.locator('.rp-call-detail')
            expect(detail).to_be_visible()
            expect(detail).to_contain_text('missing.md')
            expect(detail.locator('.work-meta')).to_contain_text('工具用时')
            expect(detail.locator('.rp-call-phases')).to_contain_text('宿主执行还包含调用前后的处理')
            app.frame(page, 'failed-call')
            if width < 600:
                page.locator('.review-header').get_by_title('返回').tap()
                expect(rows).to_have_count(1)
                expect(search).to_have_value('missing.md')
                page.locator('.review-header').get_by_title('关闭').tap()
                expect(page.locator('dialog.review-window')).to_have_count(0)
            else:
                dismiss(page, group)

        # On touch devices the workbench occupies the entire screen.
        with app.workspace(width=width) as page:
            def activate(control):
                if width < 600:
                    control.tap()
                else:
                    press(control)

            card = page.locator('.turn-process.ah-thinking-compact').first
            toggle = button(card, '执行过程')
            expect(toggle).to_have_attribute('aria-expanded', 'false')
            expect(card).to_have_text('执行过程')
            activate(toggle)
            details = button(card, '调用详情')
            expect(details).to_have_attribute('aria-expanded', 'false')
            expect(card.locator('.process-line')).to_have_count(7)
            expect(card).not_to_contain_text(re.compile(r'用时|跨度|次调用|失败|\d+ ms'))
            expect(card.locator('.rp-call-jump, .rp-call-summary')).to_have_count(0)
            activate(details)
            metrics = card.locator('.process-metrics')
            expect(metrics).to_contain_text('本轮用时')
            expect(metrics).to_contain_text('7 次调用')
            expect(metrics).to_contain_text('6 成功')
            expect(metrics).to_contain_text('1 失败')
            expect(card.locator('.rp-call-jump')).to_have_count(7)
            expect(card.locator('.rp-call-jump[data-state="failed"]')).to_contain_text('失败')
            settled(page)
            assert card.evaluate('el => el.scrollWidth <= el.clientWidth + 1')
            count = metrics.locator('.rp-call-count')
            activate(count)
            expect(review(page, 'calls').locator('.rp-call-list .work-entry')).to_have_count(7)
            if width < 600:
                page.locator('.review-header').get_by_title('关闭').tap()
            else:
                dismiss(page, count)
            activate(details)
            expect(card.locator('.rp-call-jump, .rp-call-summary')).to_have_count(0)
            activate(card.locator('button.process-line').filter(has_text='missing.md'))
            expect(card.locator('.rp-call-jump')).to_have_count(1)
            expect(card.locator('.process-detail .rp-call-jump')).to_contain_text('失败')
            opener = card.get_by_role('button', name=re.compile('查看调用详情.*missing.md'))
            activate(opener)
            expect(review(page, 'calls').locator('.rp-call-detail')).to_contain_text('missing.md')
            if width < 600:
                page.locator('.review-header').get_by_title('关闭').tap()
            else:
                dismiss(page, opener)
            activate(toggle)
            activate(toggle)
            expect(details).to_have_attribute('aria-expanded', 'false')
            expect(card.locator('.rp-call-jump, .rp-call-summary')).to_have_count(0)


def evidence(app: Workbench):
    for width in [1470, 390]:
        with app.workspace(width=width) as page:
            files = [f['id'] for m in app.api(page, 'direct').json()['messages'] for f in m.get('deliveries', [])]
            links = page.locator('.conversation-stage__messages .chat-delivery-origin')
            expect(links).to_have_count(2)
            if width < 600:
                links.last.tap()
            else:
                press(links.last)
            view = review(page, 'evidence').locator('.evidence-view')
            download = view.locator('.evidence-download')
            expect(download).to_have_attribute('href', re.compile('/deliveries/' + files[1]))
            expect(view.locator('.evidence-version')).to_have_count(2)
            app.frame(page, 'delivery-current')
            view.locator('.evidence-compare').click()
            patch = view.locator('.rp-patch')
            expect(patch).to_contain_text('REVISION-B')
            expect(patch).to_contain_text('REVISION-C')
            expect(patch).not_to_contain_text('REVISION-A')
            app.frame(page, 'delivery-compare')
            page.keyboard.press('Escape')
            expect(patch).to_have_count(0)
            view.locator('.evidence-version:not(:disabled)').click()
            expect(download).to_have_attribute('href', re.compile('/deliveries/' + files[0]))
            press(button(view, '预览此版本'))
            preview = view.locator('.evidence-preview pre')
            expect(preview).to_contain_text('REVISION-A')
            expect(preview).not_to_contain_text('REVISION-C')
            page.keyboard.press('Escape')
            expect(preview).to_have_count(0)
            with page.expect_download() as saved:
                download.click()
            assert saved.value.suggested_filename == 'notes.md'
            assert saved.value.path().read_bytes() == app.api(page, 'direct', '/deliveries/' + files[0]).body()
            source = button(view.locator('.evidence-actions'), '来源调用')
            press(source)
            detail = review(page, 'calls').locator('.rp-call-detail')
            expect(detail).to_contain_text('notes.md')
            app.frame(page, 'delivery-source-call')
            back = page.locator('.review-header').get_by_title('返回')
            if width < 600:
                back.tap()
                expect(review(page, 'calls').locator('.rp-call-list')).to_be_visible()
            back.click()
            expect(download).to_have_attribute('href', re.compile('/deliveries/' + files[0]))
            expect(source).to_be_focused()
            page.locator('.review-header').get_by_title('关闭').click()
            expect(page.locator('dialog.review-window')).to_have_count(0)


def insights(app: Workbench):
    with app.workspace() as page:
        pane = open_pane(page, '上下文用量')
        window = pane.locator('.rpi-window')
        turn = pane.locator('.rpi-run[aria-label="回合分析"]')
        # The latest input window and the whole six-request turn use different denominators.
        expect(window).to_contain_text('3,090')
        expect(window).to_contain_text('48.5%')
        grid = window.locator('.rpi-grid')
        expect(grid.get_by_text('系统提示词', exact=True)).to_be_visible()
        expect(grid.get_by_text('工具与 MCP', exact=True)).to_be_visible()
        assert grid.evaluate("el => getComputedStyle(el).gridTemplateColumns.split(' ').length >= 2")
        expect(button(turn, '运行对比')).to_be_visible()
        for value in ['17,019', '9,000', '53.5%']:
            expect(turn.locator('.rpi-tokens')).to_contain_text(value)
        slider = turn.get_by_role('slider', name='每次推理的输入')
        expect(slider).to_have_value('5')
        slider.press('Home')
        expect(turn.locator('.rpi-chart-label')).to_contain_text('2,515')
        slider.press('End')
        expect(turn.locator('.rpi-chart-label')).to_contain_text('3,090')
        press(turn.locator('summary').filter(has_text='各阶段最长耗时'))
        expect(turn.locator('.rpi-phase-row').nth(6)).to_be_visible()
        app.frame(page, 'context-timings')
        opener = button(turn, '查看调用')
        press(opener)
        expect(review(page, 'calls').locator('.rp-call-list .work-entry')).to_have_count(7)
        dismiss(page, opener)
        press(button(pane, '刷新上下文用量'))
        expect(turn.locator('.rpi-tokens')).to_contain_text('17,019')


def check_task_filters(center: Locator):
    """Long native option labels must not expand the search controls across the detail panel."""
    sidebar = center.locator('.task-index')
    expect(sidebar).to_be_visible()
    expect(sidebar.locator('.task-find select')).to_have_count(2)
    overflow = sidebar.evaluate("""panel => {
        const bounds = panel.getBoundingClientRect()
        return [...panel.querySelectorAll('.task-find :is(label, input, select)')].map(control => {
            const box = control.getBoundingClientRect()
            return Math.max(bounds.left - box.left, box.right - bounds.right, 0)
        })
    }""")
    assert max(overflow) <= 1, f'Task filters cross their column by {max(overflow):.1f}px'


def tasks(app: Workbench):
    """Navigation and filtering never respond to another conversation's approval."""
    with app.workspace() as page:
        requests = []
        page.on('request', lambda req: requests.append(req.url) if req.method == 'POST'
                and urlparse(req.url).path.endswith('/approvals') else None)
        opener = page.locator('.sidebar-search__tasks')
        press(opener)
        center = review(page, 'tasks').locator('.task-center')
        rows = center.locator('button.task-row[data-kind="request"]')
        expect(rows).to_have_count(1)
        expect(button(center, '允许一次')).to_have_count(0)
        press(rows.first)
        detail = center.locator('.task-detail')
        expect(detail).to_contain_text('notes.md')
        expect(detail.locator('.task-times dt')).to_have_text(['申请时间', '当前状态'])
        expect(button(detail, '允许一次')).to_be_enabled()
        expect(button(detail, '拒绝请求')).to_be_enabled()
        expect(detail.locator('.edit-approval').get_by_text('版本标识', exact=True)).to_be_visible()
        expect(detail.locator('.edit-approval-change [data-edit=add]')).to_contain_text('REVIEW-PENDING')
        app.frame(page, 'task-permission')
        press(center.locator('.task-toolbar button').filter(has_text='审批记录'))
        past = center.locator('button.task-row[data-kind="decision"]')
        expect(past).to_have_count(2)
        with page.expect_response(lambda res: urlparse(res.url).path.endswith('/work-detail')
                                  and parse_qs(urlparse(res.url).query).get('kind') == ['decision']) as selected:
            press(past.first)
        record = selected.value.json()
        expect(detail.locator('.task-times dt')).to_have_text(['申请时间', '已同意'])
        stamps = detail.locator('.task-times time').evaluate_all('nodes => nodes.map(n => Date.parse(n.dateTime))')
        assert stamps == [record['createdAt'], record['decision']['at']]
        expect(detail).to_contain_text('已同意')
        expect(detail.locator('.task-facts dd')).to_have_text(['已同意', '已完成'])
        expect(button(detail, '允许一次')).to_have_count(0)
        app.frame(page, 'task-history')
        check_task_filters(center)
        dismiss(page, opener)
        assert not requests
        assert [a['state'] for a in app.api(page, 'approval').json()['approvals']] == ['pending']

    with app.workspace(width=390) as page:
        button(page, '展开左侧栏').tap()
        page.locator('.sidebar-search__tasks').tap()
        center = review(page, 'tasks').locator('.task-center')
        button(center, '审批记录').tap()
        approved = center.locator('button.task-row[data-kind="decision"]')
        expect(approved).to_have_count(2)
        expect(approved.locator('.task-row-edits')).to_have_text(['· 拟改 2 处', '· 拟改 1 处'])
        assert all(len(text.split(':')) == 3 for text in approved.locator('time').all_text_contents())
        app.frame(page, 'task-history')
        check_task_filters(center)
        center.get_by_label('审批结果').select_option('denied')
        expect(center.locator('.task-rows').get_by_role('status')).to_have_text('没有符合条件的记录')
        button(center, '清除筛选').tap()
        expect(approved).to_have_count(2)
        app.frame(page, 'task-history')
        approved.first.tap()
        expect(center.locator('.task-times dt')).to_have_text(['申请时间', '已同意'])
        expect(center.locator('.task-times time')).to_have_count(2)
        app.frame(page, 'task-history-detail')

    with app.workspace(lang='en') as page:
        press(page.locator('.sidebar-search__tasks'))
        center = review(page, 'tasks').locator('.task-center')
        press(center.locator('button.task-row[data-kind="request"]'))
        # This pending approval belongs to an independent chat.
        action = center.locator('.task-detail-top .task-text-action')
        expect(action).to_have_accessible_name('Open chat')
        expect(center.locator('.task-times dt')).to_have_text(['Requested', 'Current status'])
        expect(center.locator('.edit-approval').get_by_text('Revision', exact=True)).to_be_visible()
        app.frame(page, 'task-open-chat')
        press(action)
        expect(page.locator('.conversation-stage__messages')).to_contain_text('复核待批准的记录')
        assert [a['state'] for a in app.api(page, 'approval').json()['approvals']] == ['pending']


def approval_outcomes(app: Workbench):
    """Inject only the presentation boundary. Real signed recovery is exercised in roppo-peers.spec.ts."""
    for width in (1470, 390, 320):
        with app.workspace(width=width) as page:
            operations = []
            verified = False
            peer = dict(id='desktop', operationId='8da7265b-0822-4839-a14b-2cc22d860809',
                        agent=True, action='send', conversation='travel-report', at=1787774241000)
            items = []

            def responses(route):
                raw = route.fetch()
                data = raw.json()
                if 'items' in data:
                    for index, item in enumerate(row for row in data['items'] if row['kind'] == 'decision'):
                        if item['id'] not in items:
                            items.append(item['id'])
                        item['execution'] = 'cancelled' if index == 0 else 'remote_accepted' if verified else 'uncertain'
                        item['title'] = '整理试验数据' if index == 0 else '请实验室的 Roppo 汇总今日结果'
                elif data.get('kind') == 'approval' and data['request']['id'] in items:
                    approval = data['request']
                    if approval['id'] == items[0]:
                        approval.update(executionState='cancelled', notice='整理试验数据',
                                        facts=dict(tool='workspace_shell', command='python report.py'))
                    else:
                        data['peer'] = dict(peer, state='accepted' if verified else 'unknown')
                        approval.update(executionState='complete' if verified else 'uncertain',
                                        notice='请实验室的 Roppo 汇总今日结果',
                                        facts=dict(tool='roppo_remote', action='send', peer='实验室工作站',
                                                   fingerprint='DEMO-01', conversation=peer['conversation'],
                                                   target='试验日报', change='请汇总今日结果'))
                route.fulfill(response=raw, json=data)

            def receipt(route):
                nonlocal verified
                if route.request.method == 'GET':
                    return route.continue_()
                operations.append(route.request.post_data_json)
                # An unrelated response can never advance the originating approval.
                verified = len(operations) > 1
                route.fulfill(json=dict(peer, agent=verified, state='accepted', runId='remote-01'))

            page.route('**/work-center?*', responses)
            page.route('**/work-detail?*', responses)
            page.route('**/api/settings/roppo-peers', receipt)
            if width < 600:
                button(page, '展开左侧栏').tap()
            page.locator('.sidebar-search__tasks').click()
            center = review(page, 'tasks').locator('.task-center')
            button(center, '审批记录').click()
            past = center.locator('button.task-row[data-kind="decision"]')
            detail = center.locator('.task-detail')
            facts = detail.locator('.task-facts dd')
            expect(past).to_have_count(2)
            expect(past.first).to_contain_text('已取消')
            past.first.click()
            expect(facts).to_have_text(['已同意', '已取消'])
            expect(button(detail, '核对远端回执')).to_have_count(0)
            if width < 600:
                page.keyboard.press('Escape')
            expect(past.last).to_contain_text('结果待核实')
            past.last.click()
            expect(facts).to_have_text(['已同意', '结果待核实'])
            expect(detail.locator('.task-peer-id code')).to_have_text(peer['operationId'])
            expect(button(detail, '复制操作 ID')).to_be_visible()
            expect(button(detail, '允许一次')).to_have_count(0)
            app.frame(page, 'approval-unknown')
            assert detail.evaluate('e => e.scrollWidth <= e.clientWidth + 1')
            lookup = button(detail, '核对远端回执')
            lookup.click()
            expect(detail).to_contain_text('暂时无法确认结果')
            expect(facts).to_have_text(['已同意', '结果待核实'])
            lookup.click()
            expect(facts).to_have_text(['已同意', '远端已接收'])
            expect(detail).to_contain_text('消息已送达')
            expect(lookup).to_have_count(0)
            app.frame(page, 'approval-received')
            button(detail, '打开远程会话').click()
            expect(page.locator('dialog.review-window')).to_have_count(0)
            expect(page.locator('section.station')).to_contain_text('允许沙盒访问外网')
            assert operations == [dict(action='receipt', id=peer['id'], operationId=peer['operationId'])] * 2


def original(app: Workbench):
    """Opening a 240-message-old request must keep the unloaded range explicit."""
    with app.workspace('archive') as page:
        expect(page.locator('button.process-heading')).to_have_count(0)
    with app.workspace() as page:
        queries = []
        path = '/api/chat/conversations/' + app.fixture['archive']
        page.on('request', lambda req: queries.append(parse_qs(urlparse(req.url).query))
                if req.method == 'GET' and urlparse(req.url).path == path else None)
        press(page.locator('.sidebar-search__tasks'))
        center = review(page, 'tasks')
        press(center.locator('.task-views button[aria-label="执行历史"]'))
        center.locator('.task-find input[type="search"]').fill('交付最早的记录')
        rows = center.locator('button.task-row[data-kind="run"]')
        expect(rows).to_have_count(1)
        press(rows.first)
        press(button(center.locator('.task-detail-top'), '打开原会话'))
        messages = page.locator('.conversation-stage__messages')
        original = messages.locator('[data-workspace-anchor]').filter(has_text='交付最早的记录')
        expect(original).to_be_focused()
        expect(original).to_be_in_viewport(ratio=0.9)
        gap = messages.locator('.conversation-gap')
        expect(gap).to_contain_text('中间还有消息')
        assert sum('around' in query for query in queries) == 1
        assert not any('before' in query for query in queries)
        app.frame(page, 'original-message')
        press(button(gap, '继续加载'))
        expect(messages.get_by_text('后续消息 041', exact=True)).to_be_visible()
        press(button(gap, '继续加载'))
        expect(gap).to_have_count(0)
        assert sum('before' in query for query in queries) == 2
        loaded = messages.get_by_text(re.compile(r'^后续消息 [0-9]{3}$'))
        expect(loaded).to_have_count(240)
        assert loaded.all_text_contents() == [f'后续消息 {i:03}' for i in range(1, 241)]
        expect(original).to_have_count(1)


def panel_choice(app: Workbench):
    """Background updates must respect an explicit panel, search, or close."""
    for width in (1470, 390):
        with app.workspace(width=width) as page:
            counter = 0
            url = app.base + '/api/chat/conversations/' + app.fixture['direct'] + '?withPending='
            def new_assistant(route):
                response = route.fetch()
                view = response.json()
                view['assistants'] = [{
                    'id': 'background-' + str(counter), 'runId': app.fixture['run'],
                    'name': '校对', 'task': '核对结果', 'state': 'running', 'createdAt': 1700000000000,
                }]
                route.fulfill(response=response, json=view)
            page.route(url + '*', new_assistant)
            def update():
                nonlocal counter
                counter += 1
                with page.expect_response(lambda r: r.url.startswith(url)) as result:
                    page.evaluate("""() => {
                      window.dispatchEvent(new Event('pagehide'));
                      window.dispatchEvent(new Event('pageshow'));
                    }""")
                assert result.value.json()['assistants'][0]['id'] == 'background-' + str(counter)
                page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
                settled(page)
            pane = page.locator('#workspace-right-inspector')
            toggle = page.locator('button[aria-controls="workspace-right-inspector"]')
            if width > 1000:
                update()
                expect(pane.get_by_role('tab', name='协作时间线')).to_have_attribute('aria-selected', 'true')
                pane.get_by_title('打开新标签页', exact=True).click()
            else:
                update()
                expect(pane).not_to_be_visible()
                toggle.tap()
            search = pane.get_by_role('textbox', name='搜索工具或工作区文件')
            expect(search).to_be_visible()
            search.fill('补丁')
            update()
            expect(search).to_have_value('补丁')
            expect(search).to_be_focused()
            search.fill('')
            open_pane(page, '文件改动')
            expect(pane).to_contain_text('REVISION-B')
            update()
            expect(pane.get_by_role('tab', name='文件改动')).to_have_attribute('aria-selected', 'true')
            toggle.click()
            expect(toggle).to_have_attribute('aria-expanded', 'false')
            expect(pane).to_have_count(0)
            update()
            expect(pane).to_have_count(0)
            toggle.click()
            expect(pane.get_by_role('tab', name='文件改动')).to_have_attribute('aria-selected', 'true')
