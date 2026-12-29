"""Exercise real production chunks on an authenticated, disposable workbench."""
import os
from pathlib import Path
from playwright.sync_api import expect, sync_playwright
from workbench_host import Workbench, local_host, open_pane, press, settled


def inspector(app, width):
    with app.workspace(width=width) as page:
        settled(page)
        assert not page.evaluate(r"""() => performance.getEntriesByType('resource')
          .some(r => /\/assets\/(?:RightWorkbenchTools|ContextUsageView|AgentBranches|CommitTrail|CheckpointRail)-/.test(r.name))""")
        # A late download must not steal focus or change tabs.
        held = []
        page.route('**/assets/ContextUsageView-*.js', lambda route: held.append(route))
        pane = open_pane(page, '文件改动')
        expect(pane).to_contain_text('REVISION-B')
        open_pane(page, '上下文用量')
        expect(pane.get_by_role('status').filter(has_text='正在加载')).to_be_visible()
        diff = pane.get_by_role('tab', name='文件改动')
        press(diff)
        expect(pane).to_contain_text('REVISION-B')
        assert len(held) == 1
        with page.expect_response('**/assets/ContextUsageView-*.js') as module:
            held[0].continue_()
        assert module.value.ok
        module.value.finished()
        settled(page)
        expect(diff).to_be_focused()
        expect(diff).to_have_attribute('aria-selected', 'true')
        expect(pane).to_contain_text('REVISION-B')
        press(pane.get_by_role('tab', name='上下文用量'))
        expect(pane).to_contain_text('系统提示词')
        assert len(held) == 1
        app.frame(page, 'lazy-panel')
        print('Deferred inspector', width, 'passed', flush=True)


def missing_panel(app):
    # The production React error boundary logs only this failed module import.
    with app.workspace(allowed_console_error='Failed to fetch dynamically imported module: ' + app.base +
                       '/workspace-ui/assets/ContextUsageView-') as page:
        page.route('**/assets/ContextUsageView-*.js', lambda route:
                   route.fulfill(status=503, headers={'x-workbench-test': '1'}, body='unavailable'))
        pane = open_pane(page, '上下文用量')
        expect(pane.get_by_role('alert')).to_contain_text('刷新页面')
        open_pane(page, '文件改动')
        expect(pane).to_contain_text('REVISION-B')
        expect(pane.get_by_role('alert')).to_have_count(0)
        expect(page.locator('.conversation-stage__messages')).to_contain_text('未找到 missing.md')
        print('Unavailable inspector isolated', flush=True)


def missing_settings(app):
    with app.workspace(allowed_console_error='Failed to fetch dynamically imported module: ' + app.base +
                       '/workspace-ui/assets/SettingsDialog-') as page:
        composer = page.locator('textarea.chat-composer-input')
        composer.fill('不应被丢弃的草稿')
        page.route('**/assets/SettingsDialog-*.js', lambda route:
                   route.fulfill(status=503, headers={'x-workbench-test': '1'}, body='unavailable'))
        page.locator('button[title="通用设置"]').click()
        expect(page.get_by_role('status').filter(has_text='刷新页面')).to_be_visible()
        expect(composer).to_have_value('不应被丢弃的草稿')
        expect(open_pane(page, '文件改动')).to_contain_text('REVISION-B')
        print('Unavailable settings preserve draft', flush=True)


def typesetting(app, width, blocked=False):
    with app.workspace(width=width, lang='en' if width == 320 else 'zh') as page:
        messages = page.locator('.conversation-stage__messages')
        # Ordinary chats should not request either the typesetter or its font bundle.
        assert not page.evaluate(r"""() => performance.getEntriesByType('resource')
          .some(r => /\/assets\/(?:MathTypesetting-|KaTeX_)/.test(r.name))""")
        value = '示例 `$code$`。单价 $12'
        def snapshot(route):
            raw = route.fetch()
            view = raw.json()
            target = next(m for m in view['messages'] if m['role'] == 'user')
            target['text'] = value
            route.fulfill(response=raw, json=view)

        page.route('**/conversations/' + app.fixture['direct'] + '?withPending=*', snapshot)
        loads = []
        def track(route):
            loads.append(route.request.url)
            if blocked:
                route.fulfill(status=503, headers={'x-workbench-test':'1'}, body='unavailable')
            else:
                route.continue_()
        page.route('**/assets/MathTypesetting-*.js', track)
        page.add_init_script("""window.loadErrors = [];
            addEventListener('vite:preloadError', event => window.loadErrors.push(String(event.payload)));""")
        page.reload(wait_until='domcontentloaded')
        expect(messages).to_contain_text('单价')
        expect(messages.locator('.user-bubble code').first).to_have_text('$code$')
        settled(page)
        assert not loads

        value = r"""方程 \(x^2=4\) 和 $y=2$。

\[x+y=4\]

$$z=x y$$

~~~math
a+b=c
~~~

| 样本 | 公式 |
| --- | --- |
| A | $\alpha$ |
"""
        page.reload(wait_until='domcontentloaded')
        expect(messages).to_contain_text('方程')
        user = messages.locator('.user-bubble .roppo-markdown').filter(has_text='方程')
        if blocked:
            page.wait_for_function('window.loadErrors.length > 0')
            expect(user.locator('code.language-math').first).to_be_visible()
            expect(user).to_contain_text('x^2=4')
            expect(user).to_contain_text('a+b=c')
        else:
            expect(user.locator('.katex')).to_have_count(6)
            expect(user.locator('.katex-display')).to_have_count(3)
            expect(user.locator('td .katex')).to_have_count(1)
            expect(user.locator('code.language-math')).to_have_count(0)
            expect(user.locator('.katex-mathml annotation').first).to_have_text('x^2=4')
        settled(page)
        # If modulepreload fails before CSS is ready, Chromium may also try
        # the import itself. There must only be one application-level attempt.
        errors = page.evaluate('window.loadErrors')
        if blocked:
            assert len(errors) == 1 and 'MathTypesetting-' in errors[0], errors
            preloads = page.locator('link[rel="modulepreload"][href*="MathTypesetting-"]').count()
            assert len(set(loads)) == 1 and len(loads) <= 1 + preloads
        else:
            assert not errors and len(loads) == 1, (errors, len(loads))
        app.frame(page, 'math-fallback' if blocked else 'math')
        print('Math display', width, 'fallback' if blocked else 'formatted', 'passed', flush=True)


with local_host(None) as fixture, sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.getenv('CHROME_PATH'))
    try:
        app = Workbench(browser, fixture, Path(os.environ['CHAT_SCREENSHOTS']) if os.getenv('CHAT_SCREENSHOTS') else None)
        inspector(app, 1470)
        inspector(app, 390)
        missing_panel(app)
        missing_settings(app)
        typesetting(app, 1470)
        typesetting(app, 320)
        typesetting(app, 390, blocked=True)
    finally:
        browser.close()
