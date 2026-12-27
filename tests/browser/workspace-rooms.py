"""After npm run build:workspace, run with Playwright and optional CHROME_PATH."""
import os
import re
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from workbench_host import button, local_host, settled


def check(page, f):
    base = f['url']
    assert re.fullmatch(r'http://127\.0\.0\.1:\d+', base)
    api = base + '/api/chat/roppos/'
    name, value = f['cookie'].split('=', 1)
    page.context.add_cookies([dict(name=name, value=value, url=base)])
    page.set_default_timeout(8000)
    errors, choices, posts = [], [], []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.on('request', lambda req: posts.append(req.post_data_json)
            if req.method == 'POST' and req.url in [api + f['group'], api + f['second']] else None)

    def decision(route):
        choices.append(route.request.post_data_json['answer'])
        route.fulfill(status=409, json={'code': 'decision_fixture'})

    def screen(scene):
        settled(page)
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), scene
        if folder := os.environ.get('ROOM_SHOTS'):
            Path(folder).mkdir(parents=True, exist_ok=True)
            page.screenshot(path=Path(folder) / (scene + '.png'))

    def click(text):
        button(page, text).click()

    field = page.locator('.room-composer textarea')
    chips = page.locator('.room-chips')
    private = button(page, '私信回复')
    send = button(page, '发送消息')
    left = page.locator('.sidebar-edge-toggle[data-side=left]')

    def room(title='研究群'):
        click('群聊 ' + title)
        expect(field).to_have_attribute('placeholder', '给 ' + title + ' 发消息，输入 @ 选择助理')

    def pick(member):
        click('选择提及的助理')
        page.locator('.room-picker button').filter(has_text='@' + member).click()

    def open_canvas():
        click('通用设置')
        page.locator('.settings-nav button').filter(has_text='工作流').click()
        expect(page.get_by_text('群聊草稿会保留', exact=False)).to_be_visible()
        click('新建工作流')
        page.get_by_text('手动画布', exact=True).click()
        click('打开画布')
        canvas = page.locator('iframe[title=工作流画布]')
        expect(canvas).to_be_visible()
        expect(canvas.content_frame.locator('.react-flow')).to_be_visible()
        assert '#roppo-room/' not in page.url

    page.route('**/decisions', decision)
    page.goto(base + '/chat#conversation/' + f['ada'])
    option = page.get_by_text('按计划执行', exact=True)
    expect(option).to_be_visible()
    settled(page)
    page.locator('.roppo-private-notice__open').first.click()
    expect(button(page, '关闭聊天')).to_be_visible()
    page.keyboard.press('a')
    settled(page)
    assert choices == []
    click('关闭聊天')
    expect(button(page, '关闭聊天')).not_to_be_visible()
    settled(page)

    # Those events must not be consumed even when their target is document.body.
    blocked = option.evaluate("""option => {
        document.activeElement.blur()
        const key = (attrs = {}) => document.body.dispatchEvent(
          new KeyboardEvent('keydown', {key:'A', bubbles:true, cancelable:true, ...attrs}))
        const results = [key({keyCode:229}), key({isComposing:true}), key({repeat:true}), key({ctrlKey:true})]
        document.body.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}))
        results.push(key())
        document.body.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}))
        const list = option.closest('button').parentElement
        for (const attribute of ['inert', 'hidden', 'aria-hidden']) {
          list.setAttribute(attribute,'true')
          results.push(key())
          list.removeAttribute(attribute)
        }
        list.style.opacity='0'
        results.push(key())
        list.style.opacity=''
        return results
    }""")
    assert all(blocked), blocked
    with page.expect_response('**/decisions'):
        page.keyboard.press('a')
    assert choices == ['按计划执行']
    # The synthetic decision conflict should be announced, then clear
    # without covering the next room's recipient and privacy controls.
    conflict = page.get_by_role('status').filter(has_text='操作未完成，请稍后重试。')
    expect(conflict).to_be_visible()

    room()
    field.fill('研究群的草稿')
    pick('小李')
    private.click()
    page.locator('input[aria-label=上传群文件]').set_input_files(
        {'name': 'draft.md', 'mimeType': 'text/markdown', 'buffer': b'draft'})
    expect(chips).to_contain_text('draft.md')
    room('交付群')
    expect(field).to_have_value('')
    expect(chips).to_be_empty()
    field.fill('另一个群的草稿')
    pick('小李')
    private.click()
    room()
    expect(field).to_have_value('研究群的草稿')
    expect(chips).to_contain_text('@小李')
    expect(chips).to_contain_text('draft.md')
    expect(private).to_have_attribute('aria-pressed', 'true')
    expect(send).to_be_enabled()
    expect(conflict).not_to_be_visible()
    screen('room-draft')
    button(page, '回复 小李').last.click()
    room('交付群')
    expect(field).to_have_value('另一个群的草稿')
    room()
    expect(chips).to_contain_text('回复 小李 · 请确认分工')
    expect(private).to_have_attribute('aria-pressed', 'true')

    click('更早消息')
    expect(page.get_by_text('很早的引用', exact=True)).to_be_attached()
    button(page, '回复 小李').first.click()
    expect(chips).to_contain_text('很早的引用')
    open_canvas()
    screen('desktop-workflow')
    room()
    expect(chips).to_contain_text('很早的引用')
    expect(chips).to_contain_text('draft.md')
    expect(field).to_have_value('研究群的草稿')
    expect(private).to_have_attribute('aria-pressed', 'true')
    assert not page.evaluate("JSON.stringify([localStorage,sessionStorage]).includes('研究群的草稿')")

    # A fresh authorized history read no longer finds the original.
    room('交付群')
    older_url = api + f['group'] + '?before=2'

    def without_quote(route):
        original = route.fetch()
        content = original.json()
        content['messages'] = []
        route.fulfill(response=original, json=content)

    page.route(older_url, without_quote)
    room()
    expect(chips).to_contain_text('失效引用')
    expect(send).to_be_disabled()
    field.press('Enter')
    page.unroute(older_url, without_quote)
    room('交付群')
    files_url = api + f['group'] + '/attachments'
    page.route(files_url, lambda route: route.fulfill(json={'attachments': []}))
    room()
    expect(button(page, '确认附件')).to_be_visible()
    expect(send).to_be_disabled()
    field.press('Enter')
    page.unroute(files_url)
    room('交付群')
    room()
    expect(chips).to_contain_text('很早的引用')
    assert posts == []
    # One actual scoped post with the restored quote, attachment and private reply.
    with page.expect_response(lambda res: res.url == api + f['group'] and res.request.method == 'POST') as response:
        send.click()
    assert response.value.status == 202, response.value.status
    expect(field).to_have_value('')
    expect(chips).to_be_empty()
    expect(private).not_to_be_visible()
    assert len(posts) == 1 and posts[0]['privateReply'] is True and posts[0]['replyTo'] == f['old']
    assert len(posts[0]['attachments']) == 1 and 'mentions' not in posts[0]
    actual = page.request.get(api + f['group']).json()
    sent = [m for m in actual['messages'] if m['text'] == '研究群的草稿']
    assert len(sent) == 1 and sent[0]['privateReply'] is True and sent[0]['replyTo'] == f['old']

    # The earlier @ recipient has left a different room while it was unmounted.
    change = page.request.patch(api + f['second'] + '/members', headers={'origin': base},
                                data={'members': [f['ada'], f['bo']], 'previous': [f['ada'], f['li']]})
    assert change.ok, change.status
    room('交付群')
    expect(field).to_have_value('另一个群的草稿')
    expect(button(page, '确认成员')).to_be_visible()
    expect(send).to_be_disabled()
    screen('changed-roster')
    field.press('Enter')
    click('确认成员')
    expect(send).to_be_disabled()
    click('@已离群')
    expect(private).to_have_attribute('aria-pressed', 'true')
    expect(send).to_be_disabled()
    pick('小博')
    expect(send).to_be_enabled()
    assert len(posts) == 1
    click('通用设置')
    page.locator('.settings-nav button').filter(has_text='账号与数据').click()
    click('清理缓存')
    page.keyboard.press('Escape')
    expect(field).to_have_value('')
    expect(chips).to_be_empty()

    page.goto(base + '/chat#conversation/' + f['ada'])
    page.reload()
    page.set_viewport_size({'width': 390, 'height': 844})
    expect(option).to_be_visible()
    left.click()
    expect(page.locator('.workspace-scrim')).to_be_visible()
    page.keyboard.press('b')
    settled(page)
    assert choices == ['按计划执行']
    room('交付群')
    field.fill('窄屏草稿')
    pick('小博')
    private.click()
    screen('mobile-draft')
    left.click()
    open_canvas()
    screen('mobile-workflow')
    page.keyboard.press('c')
    page.keyboard.press('Escape')
    expect(page.locator('.workspace-scrim')).not_to_be_visible()
    left.click()
    room('交付群')
    expect(field).to_have_value('窄屏草稿')
    expect(private).to_have_attribute('aria-pressed', 'true')
    assert choices == ['按计划执行'] and len(posts) == 1

    # Lose the response after the host committed, send another room's draft,
    # then retry the original. Both attempts must use the same receipt.
    target = api + f['second']

    def lose_receipt(route):
        if route.request.method != 'POST':
            route.continue_()
            return
        assert route.fetch().status == 202
        route.abort('failed')

    page.route(target, lose_receipt)
    with page.expect_event('requestfailed', predicate=lambda req: req.url == target and req.method == 'POST'):
        send.click()
    page.unroute(target, lose_receipt)
    expect(send).to_be_enabled()
    left.click()
    room()
    field.fill('核对另一群')
    send.click()
    expect(field).to_have_value('')
    left.click()
    room('交付群')
    expect(field).to_have_value('窄屏草稿')
    send.click()
    expect(field).to_have_value('')
    attempts = [p for p in posts if p['text'] == '窄屏草稿']
    assert len(attempts) == 2 and attempts[0]['clientMessageId'] == attempts[1]['clientMessageId']
    assert len([m for m in page.request.get(target).json()['messages'] if m['text'] == '窄屏草稿']) == 1

    # Revoked access discards the draft even if the same room is later accessible.
    field.fill('失权后应清除')
    left.click()
    room()
    page.route(target, lambda route: route.fulfill(status=403, json={'code': 'revoked'}))
    left.click()
    with page.expect_response(lambda res: res.url == target and res.status == 403):
        click('群聊 交付群')
    expect(field).not_to_be_visible()
    page.unroute(target)
    page.evaluate("id => { location.hash = 'roppo-room/' + id }", f['second'])
    expect(field).to_have_attribute('placeholder', '给 交付群 发消息，输入 @ 选择助理')
    expect(field).to_have_value('')
    assert not errors, errors
    print('Passed desktop and mobile room drafts, visibility checks, choice shortcuts and workflow navigation')


if __name__ == '__main__':
    with local_host(None, fixture='workspace-rooms') as fixture, sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=os.environ.get('CHROME_PATH'), headless=True)
        try:
            check(browser.new_page(viewport={'width': 1370, 'height': 880}, locale='zh-CN',
                                   reduced_motion='reduce'), fixture)
        finally:
            browser.close()
