"""Run after npm run build:workspace. A fresh host starts automatically.

Set CHROME_PATH for a system browser. Captures are optional and must stay private.
The approval scenario declines the pending fixture edit and can run once per host.
"""
import argparse
import json
import os
import re
import subprocess
import time
from contextlib import contextmanager
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlencode, urlparse

from playwright.sync_api import Browser, Locator, Page, expect, sync_playwright


@contextmanager
def local_host(directory: Path | None):
    if directory:
        yield json.loads((directory / 'fixture.json').read_text())
        return
    with TemporaryDirectory(prefix='roppo-review-') as tmp:
        root = Path(tmp) / 'host'
        env = dict(PATH=os.environ['PATH'], HOME=tmp, TMPDIR=tmp, CI='true', LANG='en_US.UTF-8')
        command = ['node', '--import', 'tsx', 'tests/fixtures/workbench-review.ts', str(root)]
        host = subprocess.Popen(command, env=env)
        try:
            deadline = time.monotonic() + 120
            while host.poll() is None and time.monotonic() < deadline:
                try:
                    data = json.loads((root / 'fixture.json').read_text())
                except (FileNotFoundError, json.JSONDecodeError):
                    time.sleep(0.1)
                    continue
                yield data
                return
            raise RuntimeError('Could not start the isolated workbench fixture')
        finally:
            if host.poll() is None:
                host.terminate()
                try:
                    exit_code = host.wait(timeout=35)
                    assert exit_code == 0, 'Isolated workbench fixture failed to close'
                except subprocess.TimeoutExpired:
                    host.kill()
                    host.wait(timeout=5)
                    raise


def button(parent: Page | Locator, name: str) -> Locator:
    return parent.get_by_role('button', name=name, exact=True)


def press(control: Locator):
    control.focus()
    expect(control).to_be_focused()
    control.press('Enter')


def settled(page: Page):
    page.evaluate("""async () => {
        await document.fonts.ready;
        const finite = document.getAnimations().filter(animation => {
            const t = animation.effect?.getComputedTiming();
            return animation.playState === 'running' && t && t.endTime < 1600;
        });
        await Promise.allSettled(finite.map(animation => animation.finished));
    }""")


def frame(page: Page, label: str):
    settled(page)
    width = page.viewport_size['width']
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), f'Overflow at {label}, {width}px'
    if args.screenshots:
        args.screenshots.mkdir(parents=True, exist_ok=True)
        locale = page.locator('html').get_attribute('lang')
        page.screenshot(path=args.screenshots / f'{label}-{width}-{locale}.png')


def api(page: Page, key: str, suffix=''):
    response = page.request.get(base + '/api/chat/conversations/' + fixture[key] + suffix)
    assert response.ok, (key, response.status)
    return response


def open_pane(page: Page, name: str) -> Locator:
    pane = page.locator('#workspace-right-inspector')
    if not pane.is_visible():
        page.locator('button[aria-controls="workspace-right-inspector"]').click()
    expect(pane).to_be_visible()
    launcher = button(pane, name)
    if not launcher.is_visible():
        pane.get_by_title('打开新标签页', exact=True).click()
    if page.viewport_size['width'] < 600:
        launcher.tap()
    else:
        press(launcher)
    return pane


@contextmanager
def workspace(browser: Browser, key='direct', width=1470, lang='zh'):
    mobile = width < 600
    theme = 'dark' if mobile else 'light'
    context = browser.new_context(
        viewport={'width': width, 'height': 844 if mobile else 962},
        is_mobile=mobile, has_touch=mobile, color_scheme=theme,
        reduced_motion='reduce' if mobile else 'no-preference',
        locale='en-US' if lang == 'en' else 'zh-CN',
    )
    try:
        name, value = fixture['cookie'].split('=', 1)
        context.add_cookies([dict(name=name, value=value, url=base)])
        context.add_init_script("localStorage.setItem('roppo-workspace:interface', JSON.stringify({language:'"+lang+"'}))")
        page = context.new_page()
        page.set_default_timeout(15000)
        errors = []
        page.on('pageerror', lambda exc: errors.append(str(exc)[:200]))
        page.on('console', lambda msg: errors.append(msg.text[:200])
                if msg.type == 'error' and not msg.text.startswith('Failed to load resource:') else None)
        page.on('response', lambda r: errors.append((r.status, urlparse(r.url).path))
                if r.status >= 400 and not r.headers.get('x-workbench-test') else None)
        page.goto(base + '/chat#conversation/' + fixture[key], wait_until='domcontentloaded', timeout=45000)
        expect(page.locator('html')).to_have_attribute('lang', 'en' if lang == 'en' else 'zh-CN')
        expect(page.locator('html')).to_have_attribute('data-settings-theme', theme)
        expect(page.locator('.conversation-stage__messages').get_by_text({
            'direct': '已交付两版 notes.md。未找到 missing.md，请确认文件名。',
            'approval': '复核待批准的记录',
            'edges': '补丁格式示例',
            'history': '归档记录 136',
        }[key], exact=True).last).to_be_visible(timeout=15000)
        yield page
        assert not errors, errors
    finally:
        context.close()


def verify_source(page: Page):
    """Assert the expected underlying events independently of the rendered summary."""
    snapshot = api(page, 'direct').json()
    calls = [c for c in snapshot['calls'] if c['kind'] == 'tool']
    assert len(calls) == 7 and all(c['runId'] == fixture['run'] for c in calls)
    reads = [c for c in calls if c['name'] == 'direct_read']
    assert sorted(c['state'] for c in reads) == ['completed', 'completed', 'failed']
    assert next(c for c in reads if c['state'] == 'failed')['trace']['label'] == 'missing.md'
    ordered = sorted(reads, key=lambda c: c['startedAt'])
    for i, call in enumerate(ordered[1:], 1):
        assert call['startedAt'] < max(c['endedAt'] for c in ordered[:i]), 'Expected a group of overlapping reads'
    changes = [patch for m in snapshot['messages'] for patch in m.get('fileChanges', [])]
    assert [(c['path'], c['added'], c['removed']) for c in changes] == [('notes.md', 1, 1), ('notes.md', 2, 2)]
    first, second = [api(page, 'direct', '/patches/' + c['id']).text() for c in changes]
    assert '+REVISION-A' in first and '+REVISION-B' in second and '+REVISION-C' in second
    assert len(re.findall('^@@ ', second, re.M)) == 2
    deliveries = [f for m in snapshot['messages'] for f in m.get('deliveries', [])]
    assert [f['name'] for f in deliveries] == ['notes.md', 'notes.md']
    old, new = [api(page, 'direct', '/deliveries/' + f['id']).text() for f in deliveries]
    assert re.findall('REVISION-.', old) == ['REVISION-A']
    assert re.findall('REVISION-.', new) == ['REVISION-A', 'REVISION-B', 'REVISION-C']
    assert api(page, 'direct', '/workbench/file?path=notes.md').json()['text'] == new
    history = []
    before = None
    for size in (60, 60, 16):
        suffix = '?' + urlencode({'before': before}) if before else ''
        batch = api(page, 'history', '/checkpoints' + suffix).json()
        assert len(batch['records']) == size
        history = [r['text'] for r in batch['records']] + history
        before = batch.get('before')
    assert not before and history == [f'归档记录 {i:03}' for i in range(1, 137)]


def smoke(browser: Browser):
    """Repeat the same hardware-independent baseline on desktop and narrow touch."""
    for width in (1470, 390):
        with workspace(browser, width=width) as page:
            if width == 1470:
                verify_source(page)
            frame(page, 'conversation')
            toggle = page.locator('button.process-heading').first
            if toggle.get_attribute('aria-expanded') != 'true':
                press(toggle)
            expect(toggle).to_have_attribute('aria-expanded', 'true')
            expect(page.locator('.turn-process')).to_contain_text('missing.md')
            frame(page, 'process')
            pane = open_pane(page, '文件改动')
            expect(pane).to_contain_text('notes.md')
            expect(pane).to_contain_text('REVISION-B')
            frame(page, 'changes')
            open_pane(page, '协作时间线')
            expect(pane.locator('.rp-branch__block').first).to_be_visible()
            frame(page, 'timeline')
            open_pane(page, '上下文用量')
            expect(pane).to_contain_text('系统提示词')
            frame(page, 'context')
            open_pane(page, '检查点')
            expect(pane).to_contain_text('missing.md')
            frame(page, 'checkpoints')
    with workspace(browser, 'history', width=1365, lang='en') as page:
        pane = open_pane(page, 'Checkpoints')
        expect(pane).to_contain_text('归档记录 136')
        frame(page, 'history')
    with workspace(browser, 'edges', width=390) as page:
        pane = open_pane(page, '文件改动')
        expect(pane).to_contain_text('long.ts')
        frame(page, 'unusual-diffs')


def verify_snapshots(page: Page):
    point = api(page, 'direct', '/checkpoints').json()['records'][-1]['id']
    suffix = '?' + urlencode({'point': point})
    preview = api(page, 'direct', '/checkpoints/preview' + suffix).json()
    assert preview['snapshot']['point'] == point and preview['snapshot']['kind'] == 'reply'
    versions = api(page, 'direct', '/checkpoints/versions' + suffix).json()['snapshots']
    initial = next(v for v in versions if v['kind'] == 'initial')
    saved = preview['snapshot']
    comparison = '/checkpoints/comparison?' + urlencode({
        'from': initial['point'], 'fromVersion': initial['version'],
        'to': saved['point'], 'toVersion': saved['version'],
    })
    assert api(page, 'direct', comparison).json()['files'] == [{'path': 'notes.md', 'status': 'M'}]
    patch = api(page, 'direct', comparison + '&path=notes.md').json()['text']
    assert re.findall(r'^\+REVISION-.', patch, re.M) == ['+REVISION-A', '+REVISION-B', '+REVISION-C']
    return point


def records(browser: Browser):
    """Link timings, aggregate overlap and two same-name deliveries to actual host IDs."""
    with workspace(browser) as page:
        verify_snapshots(page)
        data = api(page, 'direct').json()
        query = '?' + urlencode({'run': fixture['run']})
        calls = api(page, 'direct', '/calls' + query).json()['calls']
        tools = [c for c in data['calls'] if c['kind'] == 'tool']
        assert [c['id'] for c in calls] == [c['id'] for c in tools]
        stats = api(page, 'direct', '/insights' + query).json()
        assert stats['runId'] == fixture['run'] and not stats['partial']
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
            detail = api(page, 'direct', '/calls?' + urlencode({'call': item['id']})).json()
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
            evidence = api(page, 'direct', url + '/evidence').json()
            version = evidence['version']
            assert (version['id'], version['integrity']) == (file, 'checked')
            assert version['sha256'] == sha256(api(page, 'direct', url).body()).hexdigest()
            assert evidence['origin']['call'] == {'id': by_call[file], 'name': 'direct_deliver'}
            assert {v['id']: v['relation'] for v in evidence['history']} == {
                k: 'selected' if k == file else 'path' for k in files}
        compare = api(page, 'direct', '/deliveries/' + files[1] + '/evidence?compare=' + files[0]).json()
        assert compare['kind'] == 'text' and [compare['from']['id'], compare['to']['id']] == files
        assert re.findall(r'^\+REVISION-.', compare['patch'], re.M) == ['+REVISION-B', '+REVISION-C']


def keyboard(browser: Browser):
    """Search by a tool alias, move focus without loading content, then open a real file."""
    with workspace(browser, lang='en') as page:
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
        frame(page, 'tools-file-search')
        search.press('Enter')
        expect(tabs.get_by_role('tab', name='Files')).to_have_attribute('aria-selected', 'true')
        expect(panel.get_by_role('tabpanel')).to_contain_text('REVISION-B')
        frame(page, 'tools-file')


def approval(browser: Browser):
    # This is the sole pending write in this disposable fixture. Never allow it.
    with workspace(browser, 'approval') as page:
        snapshot = api(page, 'approval').json()
        pending = [a for a in snapshot['approvals'] if a['state'] == 'pending']
        assert len(pending) == 1, 'Use a fresh fixture for the approval scenario'
        facts = pending[0]['facts']
        assert facts.get('tool') == 'file_patch' and facts.get('path') == 'notes.md'
        assert 'REVIEW-PENDING' in facts['change']
        file = '/workbench/file?path=notes.md'
        before = api(page, 'approval', file).json()['text']
        assert 'REVIEW-PENDING' not in before
        decisions = []
        path = '/api/chat/conversations/' + fixture['approval'] + '/approvals'
        page.on('request', lambda r: decisions.append(r.post_data_json) if r.method == 'POST' and r.url == base + path else None)
        expect(button(page, '允许一次')).to_be_enabled()
        if button(page, '本会话始终允许').is_visible():
            expect(button(page, '本会话始终允许')).to_be_disabled()
        frame(page, 'permission-pending')
        with page.expect_response(lambda r: r.url == base + path and r.request.method == 'POST') as response:
            press(button(page, '拒绝'))
        assert response.value.ok
        expect(button(page, '拒绝')).to_have_count(0)
        reply = page.locator('.conversation-stage__messages').get_by_text('已收到本地演示消息。', exact=True)
        expect(reply).to_be_visible(timeout=20000)
        page.reload(wait_until='domcontentloaded')
        expect(reply).to_be_visible(timeout=15000)
        latest = api(page, 'approval').json()
        assert latest['run']['state'] == 'completed'
        assert [(a['state'], a['executionState']) for a in latest['approvals']] == [('denied', 'denied')]
        assert [(c['name'], c.get('permission')) for c in latest['calls'] if c['kind'] == 'tool'] == [('file_patch', 'denied')]
        assert len(decisions) == 1 and decisions[0] == {'id': pending[0]['id'], 'value': 'decline'}
        assert api(page, 'approval', file).json()['text'] == before
        expect(button(page, '允许一次')).to_have_count(0)
        frame(page, 'permission-denied')


SUITES = {'smoke': smoke, 'records': records, 'keyboard': keyboard, 'approval': approval}
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('directory', type=Path, nargs='?', help='use an already running local workbench fixture')
parser.add_argument('--only', action='append', choices=SUITES, help='run just this scenario, repeatable')
parser.add_argument('--screenshots', type=Path, help='private output folder for rendered screenshots')
args = parser.parse_args()
if not __debug__:
    parser.error('Run with Python assertions enabled')
with local_host(args.directory) as fixture, sync_playwright() as playwright:
    base = fixture['url']
    assert re.fullmatch(r'http://127\.0\.0\.1:\d+', base) and {'direct', 'approval', 'history', 'edges', 'run'} <= fixture.keys()
    browser = playwright.chromium.launch(executable_path=os.getenv('CHROME_PATH'))
    try:
        for scenario in args.only or SUITES:
            SUITES[scenario](browser)
            print(f'{scenario} passed', flush=True)
    finally:
        browser.close()
