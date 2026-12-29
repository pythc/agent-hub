"""Local Direct updates and follow-ups on real workbench DTOs and event streams."""
import os
from pathlib import Path
from urllib.parse import quote, urlencode, urlparse

from playwright.sync_api import expect, sync_playwright

from workbench_host import Workbench, button, local_host, press


def exercise(app, width):
    gates = Path(app.fixture['gates'])
    original, update = '整理变更清单', '请保留测试说明。'
    future, dropped = '整理后续计划', '排队后撤销'
    writes = []

    def observe(request):
        action = urlparse(request.url).path.rsplit('/', 1)[-1]
        if request.method == 'POST' and action in ('messages', 'steer', 'approvals'):
            writes.append((action, request.post_data_json))

    def anchor(page, msg):
        return page.locator('[data-workspace-anchor="' + msg['id'] + '"]')

    def field(page):
        return page.locator('textarea.chat-composer-input')

    def activate(control):
        if width < 600:
            control.tap()
        else:
            control.click()

    def stop(page, run):
        response = page.request.post(app.base + '/api/chat/conversations/' + app.fixture['direct'] + '/cancel',
                                     headers={'Origin': app.base}, data={'runId': run})
        assert response.ok and response.json()['cancelled']

    with app.workspace() as page, app.workspace(width=width, lang='en') as phone:
        for p in (page, phone):
            p.on('request', observe)
        desktop = field(page)
        desktop.fill(original)
        desktop.press('Enter')
        expect(desktop).to_have_value('')
        desktop.fill(update)
        press(button(page, '插入当前轮'))
        expect(phone.locator('.turn-input')).to_have_text('Update received')
        field(phone).fill(future)
        activate(button(phone, 'Queue for next turn'))
        expect(page.locator('.turn-input[data-state=queued]')).to_have_count(1)
        desktop.fill(dropped)
        expect(button(page, '排到下一轮')).to_be_visible()
        desktop.press('Alt+Enter')
        expect(phone.locator('.turn-input[data-state=queued]')).to_have_count(2)
        desktop.fill(update)
        press(button(page, '插入当前轮'))
        expect(phone.locator('.turn-input[data-state=received]')).to_have_count(2)
        view = app.api(page, 'direct').json()
        first, a, later, cancel, b = view['messages'][-5:]
        assert [m['text'] for m in (first, a, later, cancel, b)] == [original, update, future, dropped, update]
        assert len({a['id'], b['id']}) == 2 and a['runId'] == b['runId'] == first['runId'] == view['reply']['runId']
        assert a['steeringTurnId'] == b['steeringTurnId'] == view['reply']['steeringTurnId']
        assert view['waitingTurns'] == [later['runId'], cancel['runId']]
        stop(page, cancel['runId'])
        expect(anchor(phone, cancel).locator('.turn-input')).to_have_count(0)
        expect(anchor(phone, later).locator('.turn-input')).to_have_text('Queued for a later turn')
        expect(anchor(page, later).locator('.turn-input')).to_have_text('等待后续轮次')
        app.frame(page, 'admitted')
        app.frame(phone, 'admitted')

        phone.evaluate('(id)=>location.hash="conversation/"+id', app.fixture['history'])
        expect(phone.get_by_text('归档记录 136', exact=True).last).to_be_visible()
        field(phone).fill('Unrelated draft')
        press(anchor(page, a).locator('.turn-input'))
        statuses = page.locator('.turn-updates .task-links small')
        expect(statuses).to_have_text(['已接收补充'] * 2)
        (gates / 'step-1').touch()
        expect(statuses).to_have_text(['已加入上下文'] * 2)
        press(page.locator('.turn-updates .task-links button').first)
        expect(anchor(page, a)).to_be_focused()
        expect(page.locator('.turn-input[data-state=entered]')).to_have_count(2)
        expect(phone.locator('.turn-input')).to_have_count(0)
        expect(field(phone)).to_have_value('Unrelated draft')
        phone.evaluate('(id)=>location.hash="conversation/"+id', app.fixture['direct'])
        expect(phone.locator('.turn-input[data-state=entered]')).to_have_count(2)
        expect(anchor(phone, later).locator('.turn-input')).to_be_visible()
        app.frame(phone, 'in-context')
        activate(anchor(phone, later).locator('.turn-input'))
        state = phone.locator('.task-detail-meta span')
        expect(state).to_have_text('Queued')
        expect(phone.locator('.turn-updates')).to_have_count(0)

        if os.getenv('STEERING_HANDOFF') == 'queued':
            # Model a snapshot between the preceding turn finishing and the
            # scheduler starting this one. Its foreground ID is already the
            # queued turn's. The actual detail is still queued at this point.
            path = app.base + '/api/chat/conversations/' + quote(app.fixture['direct'], safe='') + '?*'
            def foreground(route):
                response = route.fetch()
                snapshot = response.json()
                snapshot['waitingTurns'] = []
                snapshot['reply'] = {'runId': later['runId'], 'state': 'queued'}
                if (snapshot.get('run') or {}).get('id') == later['runId']:
                    snapshot['run']['state'] = 'queued'
                route.fulfill(response=response, json=snapshot)

            phone.route(path, foreground)
            detail = '**/work-detail?' + urlencode({'kind': 'run', 'id': later['runId']})
            with phone.expect_response(detail) as pending:
                phone.evaluate("""() => {
                    window.dispatchEvent(new Event('pagehide'))
                    window.dispatchEvent(new Event('pageshow'))
                }""")
            assert pending.value.json()['state'] == 'queued'
            expect(phone.locator('.task-detail')).to_have_attribute('aria-busy', 'false')
            phone.unroute(path, foreground)

        (gates / 'step-2').touch()
        expect(page.get_by_text('按最新要求整理完毕。', exact=True).last).to_be_visible()
        expect(anchor(page, later).locator('.turn-input')).to_have_count(0)
        expect(state).to_have_text('In progress')
        (gates / 'step-3').touch()
        expect(page.get_by_text('后续任务已完成。', exact=True).last).to_be_visible()
        expect(state).to_have_text('Completed')
        expect(phone.locator('.task-detail .task-text')).to_have_text('后续任务已完成。')
        activate(phone.locator('.task-detail .task-text-action').last)
        expect(phone.locator('.task-detail')).not_to_be_visible()
        assert [route for route, _ in writes] == ['messages', 'steer', 'messages', 'messages', 'steer']
        assert len({body['clientMessageId'] for _, body in writes}) == 5
        assert [body['text'] for _, body in writes] == [original, update, future, dropped, update]
        assert all(set(body) == {'text', 'clientMessageId', 'expectedTurnId', 'runId'}
                   for route, body in writes if route == 'steer')

        press(page.locator('[data-workspace-anchor]').filter(
            has=page.get_by_text('按最新要求整理完毕。', exact=True)).locator('.message-result'))
        activate(anchor(phone, a).locator('.turn-input'))
        for p in (page, phone):
            detail = p.locator('.turn-updates')
            expect(detail).to_be_visible()
            expect(detail.locator('.task-links > button > span')).to_have_text([update, update])
            expect(detail).not_to_contain_text(future)
            app.frame(p, 'turn-updates')
        press(page.locator('.turn-updates .task-links button').first)
        activate(phone.locator('.turn-updates .task-links button').last)
        expect(anchor(page, a)).to_be_focused()
        expect(anchor(phone, b)).to_be_focused()
        app.frame(phone, 'return-to-update')
        assert len(writes) == 5

        desktop.fill('待中止的任务')
        desktop.press('Enter')
        expect(desktop).to_have_value('')
        desktop.fill('尚未进入输入历史')
        press(button(page, '插入当前轮'))
        expect(phone.locator('.turn-input[data-state=received]')).to_have_count(1)
        current = app.api(page, 'direct').json()['messages'][-1]
        stop(page, current['runId'])
        page.reload()
        expect(anchor(page, current).locator('.turn-input')).to_have_text('本轮补充 · 已接收')
        expect(page.locator('.turn-input[data-state=entered]')).to_have_count(2)
        assert len(writes) == 7
        assert len([r for r in app.api(page, 'approval').json()['approvals'] if r['state'] == 'pending']) == 1
        print('Direct updates and queue verified', width, flush=True)


if __name__ == '__main__':
    with local_host(None, '--steering') as fixture, sync_playwright() as pw:
        chrome = pw.chromium.launch(executable_path=os.getenv('CHROME_PATH'))
        try:
            output = Path(os.environ['CHAT_SCREENSHOTS']) if os.getenv('CHAT_SCREENSHOTS') else None
            exercise(Workbench(chrome, fixture, output), int(os.getenv('STEERING_WIDTH', '320')))
        finally:
            chrome.close()
