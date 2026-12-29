"""Run after npm run build:workspace. A fresh host starts automatically.

Set CHROME_PATH for a system browser. Captures are optional and must stay private.
The full suite creates two branches, uploads and removes two draft attachments,
declines the pending fixture edit, and sends a quote to the local mock.
"""
import argparse
import json
import os
import re
from hashlib import sha256
from pathlib import Path
from urllib.parse import urlencode

from playwright.sync_api import Page, expect, sync_playwright

from workbench_activity import approval_outcomes, check_task_filters, evidence, insights, original, panel_choice, tasks, timeline
from workbench_file_controls import file_controls
from workbench_files import attachments, change_references, comparison, history, revisions
from workbench_host import Workbench, button, local_host, open_pane, press


def verify_source(app: Workbench, page: Page):
    """Assert the expected underlying events independently of the rendered summary."""
    snapshot = app.api(page, 'direct').json()
    calls = [c for c in snapshot['calls'] if c['kind'] == 'tool']
    assert len(calls) == 7 and all(c['runId'] == app.fixture['run'] for c in calls)
    reads = [c for c in calls if c['name'] == 'direct_read']
    assert sorted(c['state'] for c in reads) == ['completed', 'completed', 'failed']
    assert next(c for c in reads if c['state'] == 'failed')['trace']['label'] == 'missing.md'
    ordered = sorted(reads, key=lambda c: c['startedAt'])
    for i, call in enumerate(ordered[1:], 1):
        assert call['startedAt'] < max(c['endedAt'] for c in ordered[:i]), 'Expected a group of overlapping reads'
    changes = [patch for m in snapshot['messages'] for patch in m.get('fileChanges', [])]
    assert [(c['path'], c['added'], c['removed']) for c in changes] == [('notes.md', 1, 1), ('notes.md', 2, 2)]
    first, second = [app.api(page, 'direct', '/patches/' + c['id']).text() for c in changes]
    assert '+REVISION-A' in first and '+REVISION-B' in second and '+REVISION-C' in second
    assert len(re.findall('^@@ ', second, re.M)) == 2
    deliveries = [f for m in snapshot['messages'] for f in m.get('deliveries', [])]
    assert [f['name'] for f in deliveries] == ['notes.md', 'notes.md']
    old, new = [app.api(page, 'direct', '/deliveries/' + f['id']).text() for f in deliveries]
    assert re.findall('REVISION-.', old) == ['REVISION-A']
    assert re.findall('REVISION-.', new) == ['REVISION-A', 'REVISION-B', 'REVISION-C']
    assert app.api(page, 'direct', '/workbench/file?path=notes.md').json()['text'] == new
    history = []
    before = None
    for size in (60, 60, 16):
        suffix = '?' + urlencode({'before': before}) if before else ''
        batch = app.api(page, 'history', '/checkpoints' + suffix).json()
        assert len(batch['records']) == size
        history = [r['text'] for r in batch['records']] + history
        before = batch.get('before')
    assert not before and history == [f'归档记录 {i:03}' for i in range(1, 137)]


def smoke(app: Workbench):
    """Repeat the same hardware-independent baseline on desktop and narrow touch."""
    for width in (1470, 390):
        with app.workspace(width=width) as page:
            if width == 1470:
                verify_source(app, page)
            app.frame(page, 'conversation')
            toggle = page.locator('button.process-heading').first
            if toggle.get_attribute('aria-expanded') != 'true':
                press(toggle)
            expect(toggle).to_have_attribute('aria-expanded', 'true')
            expect(page.locator('.turn-process')).to_contain_text('missing.md')
            app.frame(page, 'process')
            pane = open_pane(page, '文件改动')
            expect(pane).to_contain_text('notes.md')
            expect(pane).to_contain_text('REVISION-B')
            app.frame(page, 'changes')
            open_pane(page, '协作时间线')
            expect(pane.locator('.rp-branch__block').first).to_be_visible()
            app.frame(page, 'timeline')
            open_pane(page, '上下文用量')
            expect(pane).to_contain_text('系统提示词')
            app.frame(page, 'context')
            open_pane(page, '检查点')
            expect(pane).to_contain_text('missing.md')
            if pane.locator('.rp-checkpoints').count():
                expect(button(pane, '从这里新建助理')).to_be_enabled()
            app.frame(page, 'checkpoints')
    with app.workspace('history', width=1365, lang='en') as page:
        pane = open_pane(page, 'Checkpoints')
        expect(pane).to_contain_text('归档记录 136')
        if pane.locator('.rp-checkpoints').count():
            expect(pane.locator('.cp-scope')).to_contain_text('100')
        app.frame(page, 'history')
    with app.workspace('edges', width=390) as page:
        pane = open_pane(page, '文件改动')
        expect(pane).to_contain_text('long.ts')
        app.frame(page, 'unusual-diffs')


def check_patches(app: Workbench, page: Page):
    latest, first = app.api(page, 'direct', '/patches?path=notes.md').json()['items']
    assert [latest['hunkCount'], first['hunkCount']] == [2, 1]
    net = app.api(page, 'direct', '/patches/' + latest['id'] + '/net').json()
    anchored = app.api(page, 'direct', '/patches/' + first['id'] + '/net?through=1').json()
    assert net['count'] == 2 and anchored['count'] == 1
    assert re.findall(r'^\+REVISION-.', net['text'], re.M) == ['+REVISION-A', '+REVISION-B', '+REVISION-C']
    assert re.findall(r'^\+REVISION-.', anchored['text'], re.M) == ['+REVISION-A']
    sample = app.api(page, 'edges', '/patches').json()['items']
    binary, rename, undo = [next(s for s in sample if s['path'] == name)
                            for name in ('pixel.png', 'renamed.md', 'revert.txt')]
    assert binary['binary'] and rename['previousPath'] == 'old.md'
    for entry, state in [(binary, 'unavailable'), (rename, 'unavailable'), (undo, 'unchanged')]:
        result = app.api(page, 'edges', '/patches/' + entry['id'] + '/net').json()
        assert result['state'] == state and 'text' not in result


def verify_snapshots(app: Workbench, page: Page):
    point = app.api(page, 'direct', '/checkpoints').json()['records'][-1]['id']
    suffix = '?' + urlencode({'point': point})
    preview = app.api(page, 'direct', '/checkpoints/preview' + suffix).json()
    assert preview['snapshot']['point'] == point and preview['snapshot']['kind'] == 'reply'
    versions = app.api(page, 'direct', '/checkpoints/versions' + suffix).json()['snapshots']
    initial = next(v for v in versions if v['kind'] == 'initial')
    saved = preview['snapshot']
    comparison = '/checkpoints/comparison?' + urlencode({
        'from': initial['point'], 'fromVersion': initial['version'],
        'to': saved['point'], 'toVersion': saved['version'],
    })
    assert app.api(page, 'direct', comparison).json()['files'] == [{'path': 'notes.md', 'status': 'M'}]
    patch = app.api(page, 'direct', comparison + '&path=notes.md').json()['text']
    assert re.findall(r'^\+REVISION-.', patch, re.M) == ['+REVISION-A', '+REVISION-B', '+REVISION-C']
    return point


def records(app: Workbench):
    """Link timings, aggregate overlap and two same-name deliveries to actual host IDs."""
    with app.workspace() as page:
        verify_snapshots(app, page)
        check_patches(app, page)
        data = app.api(page, 'direct').json()
        query = '?' + urlencode({'run': app.fixture['run']})
        calls = app.api(page, 'direct', '/calls' + query).json()['calls']
        tools = [c for c in data['calls'] if c['kind'] == 'tool']
        assert [c['id'] for c in calls] == [c['id'] for c in tools]
        stats = app.api(page, 'direct', '/insights' + query).json()
        assert stats['runId'] == app.fixture['run'] and not stats['partial']
        metrics = stats['tools']
        assert (metrics['count'], metrics['completed'], metrics['failed'], metrics['measured']) == (7, 6, 1, 7)
        # Count each occupied interval only once even when three spans overlap.
        ticks = sorted({t for c in calls for t in (c['startedAt'], c['endedAt'])})
        intervals = [(b - a, sum(c['startedAt'] <= a < c['endedAt'] for c in calls))
                     for a, b in zip(ticks, ticks[1:])]
        assert metrics['activeMs'] == sum(ms for ms, n in intervals if n)
        assert metrics['parallelMs'] == sum(ms for ms, n in intervals if n > 1) > 0
        assert metrics['spanMs'] == ticks[-1] - ticks[0]
        usage = stats['usage']
        assert (usage['steps'], usage['cachedInputTokens'], usage['totalTokens']) == (6, 9000, 17019)
        by_call = {}
        for item in calls:
            detail = app.api(page, 'direct', '/calls?' + urlencode({'call': item['id']})).json()
            assert detail['call'] == item and detail['parent']['id'] == item['parentId']
            assert not re.search(r'"(?:read-(?:first|missing|again)|edit-(?:a|bc)|deliver-(?:a|bc))"', json.dumps(detail))
            timing = detail['timing']
            times = [timing[k + 'AtMs'] for k in ('queued', 'admitted', 'invoked', 'hostStart',
                                                   'returned', 'receipt', 'handoff', 'nextInference')]
            assert times == sorted(times)
            if item['name'] == 'direct_deliver':
                assert len(detail['deliveries']) == 1
                by_call[detail['deliveries'][0]['id']] = item['id']

        files = [f['id'] for m in data['messages'] for f in m.get('deliveries', [])]
        assert files == list(by_call) and len(files) == 2
        for file in files:
            url = '/deliveries/' + file
            evidence = app.api(page, 'direct', url + '/evidence').json()
            version = evidence['version']
            assert (version['id'], version['integrity']) == (file, 'checked')
            assert version['sha256'] == sha256(app.api(page, 'direct', url).body()).hexdigest()
            assert evidence['origin']['call'] == {'id': by_call[file], 'name': 'direct_deliver'}
            assert {v['id']: v['relation'] for v in evidence['history']} == {
                k: 'selected' if k == file else 'path' for k in files}
        compare = app.api(page, 'direct', '/deliveries/' + files[1] + '/evidence?compare=' + files[0]).json()
        assert compare['kind'] == 'text' and [compare['from']['id'], compare['to']['id']] == files
        assert re.findall(r'^\+REVISION-.', compare['patch'], re.M) == ['+REVISION-B', '+REVISION-C']


def keyboard(app: Workbench):
    """Search by a tool alias, move focus without loading content, then open a real file."""
    with app.workspace(lang='en') as page:
        # Trial history and patch actions share a short label in the original interface.
        inline = page.locator('.rp-inline-changes').first
        expect(button(inline, 'View full changes')).to_have_text('View changes')
        panel = page.locator('#workspace-right-inspector')
        tabs = panel.get_by_role('tablist', name='Workbench tools')
        search = panel.get_by_label('Search tools or workspace files')
        search.fill('diff')
        expect(button(panel, 'Changes')).to_be_visible()
        search.press('Enter')
        changes = tabs.get_by_role('tab', name='Changes', exact=True)
        expect(changes).to_have_attribute('aria-selected', 'true')
        expect(panel.get_by_role('tabpanel')).to_contain_text('REVISION-B')
        add = panel.get_by_title('Open new tab')
        press(add)
        search.fill('checkpoints')
        search.press('Enter')
        points = tabs.get_by_role('tab', name='Checkpoints', exact=True)
        expect(points).to_have_attribute('aria-selected', 'true')
        points.press('ArrowLeft')
        expect(changes).to_be_focused()
        expect(points).to_have_attribute('aria-selected', 'true')
        page.keyboard.press('Space')
        expect(changes).to_have_attribute('aria-selected', 'true')
        changes.press('End')
        expect(points).to_be_focused()
        points.press('Delete')
        expect(points).to_have_count(0)
        expect(changes).to_be_focused()
        handle = panel.get_by_role('separator')
        original = int(handle.get_attribute('aria-valuenow'))
        handle.press('ArrowRight')
        expect(handle).to_have_attribute('aria-valuenow', str(original - 20))
        handle.press('Enter')
        expect(handle).to_have_attribute('aria-valuenow', str(original))
        press(add)
        search.fill('notes.md')
        expect(panel.get_by_role('button', name=re.compile('notes.md'))).to_have_count(1)
        search.press('Escape')
        expect(search).to_have_value('')
        search.fill('notes.md')
        expect(panel.get_by_role('button', name=re.compile('notes.md'))).to_have_count(1)
        app.frame(page, 'tools-file-search')
        search.press('Enter')
        expect(tabs.get_by_role('tab', name='Files')).to_have_attribute('aria-selected', 'true')
        files = panel.get_by_role('tabpanel')
        expect(files).to_contain_text('REVISION-B')
        expect(button(files, 'Quick open')).to_be_enabled()
        expect(button(files, 'Refresh files')).to_be_enabled()
        expect(files.get_by_label('File actions', exact=True)).to_be_enabled()
        app.frame(page, 'tools-file')
        press(button(files, 'Quote path'))
        expect(page.locator('textarea.chat-composer-input')).to_have_value(re.compile(r'@notes\.md\s*$'))

    with app.workspace(lang='en', width=390) as page:
        files = open_pane(page, 'Files').get_by_role('tabpanel')
        button(files, 'Quick open').tap()
        search = files.get_by_placeholder('Find by name or path')
        search.fill('notes.md')
        button(files.locator('.wb-hits'), 'notes.md').tap()
        expect(files).to_contain_text('REVISION-B')
        app.frame(page, 'tools-file')
        button(files, 'Toggle file tree').tap()
        button(files, 'Quick open').tap()
        expect(search).to_have_value('notes.md')


def approval(app: Workbench):
    # This is the sole pending write in this disposable fixture. Never allow it.
    with app.workspace('approval') as page:
        snapshot = app.api(page, 'approval').json()
        pending = [a for a in snapshot['approvals'] if a['state'] == 'pending']
        assert len(pending) == 1, 'Use a fresh fixture for the approval scenario'
        facts = pending[0]['facts']
        assert facts.get('tool') == 'file_patch' and facts.get('path') == 'notes.md'
        assert 'REVIEW-PENDING' in facts['change']
        file = '/workbench/file?path=notes.md'
        before = app.api(page, 'approval', file).json()['text']
        assert 'REVIEW-PENDING' not in before
        decisions = []
        path = '/api/chat/conversations/' + app.fixture['approval'] + '/approvals'
        page.on('request', lambda r: decisions.append(r.post_data_json) if r.method == 'POST' and r.url == app.base + path else None)
        expect(button(page, '允许一次')).to_be_enabled()
        if button(page, '本会话始终允许').is_visible():
            expect(button(page, '本会话始终允许')).to_be_disabled()
        expect(button(page, '拒绝请求')).to_be_enabled()
        expect(page.locator('.process-sheen')).to_have_count(0)
        expect(button(page, '终止当前生成')).to_be_enabled()
        expect(page.locator('.edit-approval-change [data-edit=add]')).to_contain_text('REVIEW-PENDING')
        app.frame(page, 'permission-pending')
        with page.expect_response(lambda r: r.url == app.base + path and r.request.method == 'POST') as response:
            press(button(page, '拒绝请求'))
        assert response.value.ok
        expect(button(page, '拒绝请求')).to_have_count(0)
        reply = page.locator('.conversation-stage__messages').get_by_text('已收到本地演示消息。', exact=True)
        expect(reply).to_be_visible(timeout=20000)
        page.reload(wait_until='domcontentloaded')
        expect(reply).to_be_visible(timeout=15000)
        latest = app.api(page, 'approval').json()
        assert latest['run']['state'] == 'completed'
        assert [(a['state'], a['executionState']) for a in latest['approvals']] == [('denied', 'denied')]
        assert [(c['name'], c.get('permission')) for c in latest['calls'] if c['kind'] == 'tool'] == [('file_patch', 'denied')]
        assert app.api(page, 'approval', file).json()['text'] == before
        expect(button(page, '允许一次')).to_have_count(0)
        app.frame(page, 'permission-denied')
        press(page.locator('.sidebar-search__tasks'))
        center = page.locator('dialog.review-window .task-center')
        press(button(center, '审批记录'))
        press(center.locator('button.task-row[data-kind="decision"]').filter(has_text='已拒绝'))
        expect(center.locator('.task-facts dd')).to_have_text(['已拒绝'])
        expect(button(center, '允许一次')).to_have_count(0)
        expect(button(center, '拒绝请求')).to_have_count(0)
        assert decisions == [{'id': pending[0]['id'], 'value': 'decline'}]
        app.frame(page, 'task-denied')
        check_task_filters(center)


SUITES = {
    'smoke': smoke, 'records': records, 'keyboard': keyboard, 'revisions': revisions, 'attachments': attachments,
    'timeline': timeline, 'insights': insights, 'evidence': evidence, 'comparison': comparison, 'history': history,
    'panels': panel_choice, 'outcomes': approval_outcomes, 'files': file_controls, 'tasks': tasks, 'original': original, 'approval': approval,
    'change-references': change_references,
}
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('directory', type=Path, nargs='?', help='use an already running local workbench fixture')
parser.add_argument('--only', action='append', choices=SUITES, help='run just this scenario, repeatable')
parser.add_argument('--screenshots', type=Path, help='private output folder for rendered screenshots')
args = parser.parse_args()
if not __debug__:
    parser.error('Run with Python assertions enabled')
with local_host(args.directory) as fixture, sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path=os.getenv('CHROME_PATH'))
    try:
        app = Workbench(browser, fixture, args.screenshots)
        if (not args.only or 'original' in args.only) and 'archive' not in fixture:
            parser.error('Start a fresh workbench fixture to test the archived message jump')
        for name, scenario in SUITES.items():
            if args.only and name not in args.only:
                continue
            scenario(app)
            print(f'{name} passed', flush=True)
    finally:
        browser.close()
