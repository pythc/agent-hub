"""File panel regression checks against a local host and isolated browser permissions."""
from playwright.sync_api import expect

from workbench_host import Workbench, button, open_pane, press


def deny_once(page, url):
    page.route(url, lambda route: route.fulfill(
        status=403, headers={'x-workbench-test': 'permission'}, json={'code': 'unavailable'}
    ), times=1)


def file_controls(app: Workbench):
    root = app.base + '/api/chat/conversations/' + app.fixture['direct'] + '/workbench/'
    listing = root + 'explorer'
    notes = listing + '?path=notes.md&view=file'
    checklist = listing + '?path=checklist.md&view=file'

    # Exercise Chromium's real clipboard denial with a trusted touchscreen event.
    # This context never grants access to the machine clipboard.
    with app.workspace(width=320) as page:
        page.context.grant_permissions([], origin=app.base)
        assert page.evaluate("navigator.permissions.query({name:'clipboard-write'}).then(s => s.state)") == 'denied'
        panel = open_pane(page, '文件管理器').get_by_role('tabpanel')
        button(panel, '快速打开').tap()
        search = panel.get_by_placeholder('按文件名或路径查找')
        search.fill('notes')
        button(panel.locator('.wb-hits'), 'notes.md').tap()
        expect(panel).to_contain_text('REVISION-C')
        panel.get_by_label('文件操作', exact=True).tap()
        page.evaluate("""document.addEventListener('pointerdown', e => {
            window.touch = [e.isTrusted, e.pointerType]
        }, {once:true})""")
        button(panel, '复制全文').tap()
        assert page.evaluate('window.touch') == [True, 'touch']
        expect(panel.get_by_role('status')).to_have_text('复制失败')
        expect(panel).not_to_contain_text('已复制')
        app.frame(page, 'file-copy-denied')
        deny_once(page, notes)
        button(panel, '刷新文件').tap()
        expect(panel.get_by_role('alert')).to_contain_text('文件不可用或已无权查看。')
        expect(panel).not_to_contain_text('REVISION-C')
        expect(panel.get_by_text('复制全文', exact=True)).to_have_count(0)
        expect(button(panel, '引用文件路径')).to_be_disabled()
        app.frame(page, 'file-access-denied')
        button(panel, '刷新文件').tap()
        expect(panel).to_contain_text('REVISION-C')
        # The Markdown renderer folds plain newlines. A short viewport makes this fixture scroll.
        page.set_viewport_size({'width': 320, 'height': 320})
        reader = panel.locator('.wb-markdown')
        reader.evaluate('node => {node.scrollTop = 140}')
        expect(reader).to_have_js_property('scrollTop', 140)
        pending = []
        page.route(listing, lambda route: pending.append(route), times=1)
        reload = button(panel, '刷新文件')
        with page.expect_request(listing):
            reload.tap()
        expect(reload).to_be_disabled()
        expect(panel.get_by_text('复制全文', exact=True)).to_have_count(0)
        expect(panel).not_to_contain_text('REVISION-C')
        assert reload.locator('svg').evaluate('node => getComputedStyle(node).animationName') == 'none'
        with page.expect_response(notes) as reloaded:
            pending.pop().continue_()
        assert reloaded.value.ok
        expect(panel).to_contain_text('REVISION-C')
        expect(reader).to_have_js_property('scrollTop', 140)
        page.set_viewport_size({'width': 320, 'height': 844})
        button(panel, '切换文件树').tap()
        with page.expect_response(listing) as refreshed:
            reload.tap()
        assert refreshed.value.ok
        button(panel, '快速打开').tap()
        expect(search).to_have_value('notes')
        hits = panel.locator('.wb-hits')
        expect(button(hits, 'notes.md')).to_be_visible()
        expect(button(hits, 'checklist.md')).to_have_count(0)
        search.fill('')
        expect(button(hits, 'checklist.md')).to_be_visible()
        app.frame(page, 'file-list')

    with app.workspace(lang='en') as page:
        requests = []
        page.on('request', lambda r: requests.append((r.method, r.url)) if r.url.startswith(root) else None)
        launcher = page.get_by_label('Search tools or workspace files')
        launcher.fill('notes.md')
        panel = page.locator('#workspace-right-inspector').get_by_role('tabpanel')
        button(panel, 'notes.md').click()
        expect(panel).to_contain_text('REVISION-C')
        press(button(panel, 'Quick open'))
        search = panel.get_by_placeholder('Find by name or path')
        search.fill('.md')
        # Show a stale preview, then fetch the real, complete file through Refresh.
        page.route(checklist, lambda route: route.fulfill(json={
            'text': 'Review edits', 'truncated': True, 'revision': 'preview', 'size': 600000, 'writable': False
        }), times=1)
        press(button(panel.locator('.wb-hits'), 'checklist.md'))
        menu = panel.get_by_label('File actions', exact=True)
        press(menu)
        expect(button(panel, 'Copy preview')).to_be_enabled()
        page.evaluate("Object.defineProperty(navigator, 'clipboard', {configurable:true, value:undefined})")
        press(button(panel, 'Copy preview'))
        expect(panel.get_by_role('status')).to_have_text('Copy failed')
        expect(panel).not_to_contain_text('Copied')
        # Resolve the write manually to test feedback timing without writing to the system clipboard.
        page.evaluate("""Object.defineProperty(navigator, 'clipboard', {value: {
            writeText: text => new Promise(resolve => { window.write = {text, resolve} })
        }})""")
        press(menu)
        press(button(panel, 'Copy preview'))
        assert page.evaluate('window.write.text') == 'Review edits'
        expect(panel).not_to_contain_text('Copied')
        refresh = button(panel, 'Refresh files')
        requests.clear()
        press(refresh)
        expect(panel).to_contain_text('Review edits and verify each delivery.')
        assert requests == [('GET', listing), ('GET', checklist)], requests
        expect(button(panel.locator('.wb-doc-tabs'), 'checklist.md')).to_have_attribute('aria-pressed', 'true')
        page.evaluate('window.write.resolve()')
        expect(panel).not_to_contain_text('Copied')
        press(menu)
        press(button(panel, 'Copy contents'))
        assert page.evaluate('window.write.text') == app.api(page, 'direct', '/workbench/file?path=checklist.md').json()['text']
        expect(panel).not_to_contain_text('Copied')
        page.evaluate('window.write.resolve()')
        expect(panel.get_by_role('status')).to_have_text('Copied')
        app.frame(page, 'file-refreshed')

        # Revocation must discard former rows and preview without fetching under old permissions.
        requests.clear()
        deny_once(page, listing)
        press(refresh)
        expect(panel.get_by_role('alert')).to_have_text('The file list is unavailable or access has changed.')
        expect(panel).not_to_contain_text('Review edits')
        expect(button(panel, 'checklist.md')).to_have_count(0)
        assert requests == [('GET', listing)], requests
        app.frame(page, 'file-list-denied')
        press(refresh)
        expect(panel).to_contain_text('Review edits and verify each delivery.')
        page.route(checklist, lambda route: route.fulfill(json={
            'type': 'application/octet-stream', 'revision': 'binary', 'size': 200, 'writable': False
        }), times=1)
        press(refresh)
        expect(panel).to_contain_text('Preview unavailable')
        expect(panel.get_by_text('Copy contents', exact=True)).to_have_count(0)
        expect(panel).not_to_contain_text('Review edits')
        press(button(panel, 'Quick open'))
        expect(search).to_have_value('.md')
        search.press('Escape')
        expect(search).not_to_be_visible()
