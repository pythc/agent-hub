"""File panel regression checks against a local host and isolated browser permissions."""
from playwright.sync_api import expect

from workbench_host import Workbench, button, open_pane, press


def deny_once(page, url):
    page.route(url, lambda route: route.fulfill(
        status=403, headers={'x-workbench-test': 'permission'}, json={'code': 'unavailable'}
    ), times=1)


def file_controls(app: Workbench):
    root = app.base + '/api/chat/conversations/' + app.fixture['direct'] + '/workbench/'
    listing = root + 'files'
    notes = root + 'file?path=notes.md'
    checklist = root + 'file?path=checklist.md'

    # Exercise Chromium's real clipboard denial with a trusted touchscreen event.
    # This context never grants access to the machine clipboard.
    with app.workspace(width=320) as page:
        page.context.grant_permissions([], origin=app.base)
        assert page.evaluate("navigator.permissions.query({name:'clipboard-write'}).then(s => s.state)") == 'denied'
        panel = open_pane(page, '文件管理器').get_by_role('tabpanel')
        search = panel.get_by_label('筛选文件')
        search.fill('notes')
        button(panel, 'notes.md').tap()
        expect(panel).to_contain_text('REVISION-C')
        page.evaluate("""document.addEventListener('pointerdown', e => {
            window.touch = [e.isTrusted, e.pointerType]
        }, {once:true})""")
        button(panel, '复制').tap()
        assert page.evaluate('window.touch') == [True, 'touch']
        expect(button(panel, '复制失败')).to_be_visible()
        expect(button(panel, '已复制')).to_have_count(0)
        app.frame(page, 'file-copy-denied')
        deny_once(page, notes)
        button(panel, '刷新文件').tap()
        expect(panel.get_by_role('alert')).to_have_text('文件不可用或已无权查看。')
        expect(panel).not_to_contain_text('REVISION-C')
        expect(button(panel, '复制')).to_be_disabled()
        expect(button(panel, '引用')).to_be_disabled()
        app.frame(page, 'file-access-denied')
        button(panel, '刷新文件').tap()
        expect(panel).to_contain_text('REVISION-C')
        reader = panel.locator('.rp-files__reader .clean-scroll')
        reader.evaluate('node => {node.scrollTop = 140}')
        pending = []
        page.route(listing, lambda route: pending.append(route), times=1)
        reload = button(panel, '刷新文件')
        with page.expect_request(listing):
            reload.tap()
        expect(reload).to_be_disabled()
        expect(button(panel, '复制')).to_be_disabled()
        expect(panel).not_to_contain_text('REVISION-C')
        assert reload.locator('svg').evaluate('node => getComputedStyle(node).animationName') == 'none'
        with page.expect_response(notes) as reloaded:
            pending.pop().continue_()
        assert reloaded.value.ok
        expect(panel).to_contain_text('REVISION-C')
        assert reader.evaluate('node => node.scrollTop') == 140
        button(panel, '返回文件列表').tap()
        expect(search).to_have_value('notes')
        with page.expect_response(listing) as refreshed:
            button(panel, '刷新文件').tap()
        assert refreshed.value.ok
        expect(search).to_have_value('notes')
        expect(button(panel, 'checklist.md')).to_have_count(0)
        button(panel, '清除筛选').tap()
        expect(button(panel, 'checklist.md')).to_be_visible()
        app.frame(page, 'file-list')

    with app.workspace(lang='en') as page:
        requests = []
        page.on('request', lambda r: requests.append((r.method, r.url)) if r.url.startswith(root) else None)
        launcher = page.get_by_label('Search tools or workspace files')
        launcher.fill('notes.md')
        panel = page.locator('#workspace-right-inspector').get_by_role('tabpanel')
        button(panel, 'notes.md').click()
        expect(panel).to_contain_text('REVISION-C')
        search = panel.get_by_label('Filter files')
        search.fill('.md')
        # Show a stale preview, then fetch the real, complete file through Refresh.
        page.route(checklist, lambda route: route.fulfill(json={'text': 'Review edits', 'truncated': True}), times=1)
        press(button(panel, 'checklist.md'))
        expect(button(panel, 'Copy preview')).to_be_enabled()
        page.evaluate("Object.defineProperty(navigator, 'clipboard', {configurable:true, value:undefined})")
        press(button(panel, 'Copy preview'))
        expect(button(panel, 'Copy failed')).to_be_visible()
        expect(button(panel, 'Copied')).to_have_count(0)
        # Resolve the write manually to test feedback timing without writing to the system clipboard.
        page.evaluate("""Object.defineProperty(navigator, 'clipboard', {value: {
            writeText: text => new Promise(resolve => { window.write = {text, resolve} })
        }})""")
        press(panel.locator('.rp-files__copy'))
        assert page.evaluate('window.write.text') == 'Review edits'
        expect(button(panel, 'Copied')).to_have_count(0)
        refresh = button(panel, 'Refresh files')
        requests.clear()
        press(refresh)
        expect(panel).to_contain_text('Review edits and verify each delivery.')
        assert requests == [('GET', listing), ('GET', checklist)]
        expect(search).to_have_value('.md')
        expect(button(panel, 'checklist.md')).to_have_attribute('aria-current', 'true')
        page.evaluate('window.write.resolve()')
        expect(button(panel, 'Copy')).to_be_enabled()
        press(button(panel, 'Copy'))
        assert page.evaluate('window.write.text') == app.api(page, 'direct', '/workbench/file?path=checklist.md').json()['text']
        expect(button(panel, 'Copied')).to_have_count(0)
        page.evaluate('window.write.resolve()')
        expect(button(panel, 'Copied')).to_be_visible()
        app.frame(page, 'file-refreshed')

        # Revocation must discard former rows and preview without fetching under old permissions.
        requests.clear()
        deny_once(page, listing)
        press(refresh)
        expect(panel.get_by_role('alert')).to_have_text('The file list is unavailable or access has changed.')
        expect(panel).not_to_contain_text('Review edits')
        expect(button(panel, 'checklist.md')).to_have_count(0)
        assert requests == [('GET', listing)]
        expect(search).to_have_value('.md')
        app.frame(page, 'file-list-denied')
        press(refresh)
        expect(panel).to_contain_text('Review edits and verify each delivery.')
        expect(search).to_have_value('.md')
        page.route(checklist, lambda route: route.fulfill(json={'binary': True}), times=1)
        press(refresh)
        expect(panel.get_by_role('status')).to_have_text('Binary file')
        expect(button(panel, 'Copy')).to_be_disabled()
        expect(panel).not_to_contain_text('Review edits')
        search.press('Escape')
        expect(search).to_have_value('')
