"""Check shared approval controls and the workbench on a disposable host."""
import os
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

from workbench_host import Workbench, button, local_host, press, settled


def check_hover(page, control):
    """Composite the translucent fill against its actual surface, including intermediate frames."""
    page.mouse.move(1, 1)
    settled(page)
    trace = control.evaluate_handle("""el => {
        const ctx = document.createElement('canvas').getContext('2d', {willReadFrequently: true});
        const samples = [];
        let frame;
        function read() {
            const layers = [];
            for (let node = el; node; node = node.parentElement)
                layers.unshift(getComputedStyle(node).backgroundColor);
            ctx.clearRect(0, 0, 1, 1);
            for (const fill of layers) {
                ctx.fillStyle = fill;
                ctx.fillRect(0, 0, 1, 1);
            }
            samples.push(ctx.getImageData(0, 0, 1, 1).data[0]);
            frame = requestAnimationFrame(read);
        }
        read();
        return async stop => {
            await new Promise(requestAnimationFrame);
            if (stop) cancelAnimationFrame(frame);
            return stop ? samples : samples.at(-1);
        };
    }""")
    control.hover()
    settled(page)
    hovered = trace.evaluate('read => read(false)')
    page.mouse.move(1, 1)
    settled(page)
    values = trace.evaluate('read => read(true)')
    idle = values[0]
    assert idle != hovered and values[-1] == idle, values
    assert min(values) >= min(idle, hovered) - 1 and max(values) <= max(idle, hovered) + 1, values


def maximize(app, width):
    with app.workspace('history', width=width) as page:
        pane = page.locator('#workspace-right-inspector')
        expand = button(pane, '放大工作台')
        reader = page.locator('[data-chat-scroll]')
        if width == 998:
            page.emulate_media(color_scheme='dark')
            expect(page.locator('html')).to_have_attribute('data-settings-theme', 'dark')
        check_hover(page, page.locator('.composer-model'))
        check_hover(page, expand)
        reader.evaluate('el => el.scrollTop = 280')
        expect(reader).to_have_js_property('scrollTop', 280)
        expand.hover()
        split = pane.bounding_box()
        target = expand.bounding_box()
        x, y = target['x'] + target['width'] / 2, target['y'] + target['height'] / 2
        # Checking only the final width misses a restore that overshoots for several frames.
        trace = reader.evaluate_handle("""(chat, [x, y]) => {
            const pane = document.querySelector('#workspace-right-inspector');
            const toggle = document.elementFromPoint(x, y).closest('button');
            const result = {misses: 0, overflow: 0, lostPosition: false, transitions: 0};
            pane.addEventListener('transitionrun', e => {
                if (e.target === pane && e.propertyName === 'width') result.transitions++;
            });
            let frame;
            function sample() {
                if (document.elementFromPoint(x, y)?.closest('button') !== toggle) result.misses++;
                result.overflow = Math.max(result.overflow, pane.getBoundingClientRect().right - innerWidth);
                if (!chat.isConnected || chat.scrollTop !== 280) result.lostPosition = true;
                frame = requestAnimationFrame(sample);
            }
            sample();
            return () => { cancelAnimationFrame(frame); return result; };
        }""", [x, y])
        for label in ('还原工作台', '放大工作台'):
            page.mouse.click(x, y)
            expect(button(pane, label)).to_be_visible()
            settled(page)
            assert button(pane, label).bounding_box() == target
            if label == '还原工作台':
                assert pane.bounding_box()['x'] == page.locator('#workspace-left-sidebar').bounding_box()['width']
            else:
                assert pane.bounding_box() == split
        assert trace.evaluate('finish => finish()') == {
            'misses': 0, 'overflow': 0, 'lostPosition': False, 'transitions': 2,
        }
        expect(reader).to_have_js_property('scrollTop', 280)
        print('Workbench expand and restore', width, 'passed', flush=True)


def choices(app, width, lang):
    en = lang == 'en'
    policy = 'Approval policy' if en else '审批策略'
    ask = 'Ask for approval' if en else '请求批准'
    full = 'No approval' if en else '无需审批'
    with app.workspace(width=width, lang=lang) as page:
        if width == 320:
            page.set_viewport_size({'width': width, 'height': 568})
        events = []

        def monitor(req):
            if req.method == 'PATCH' and req.url.endswith('/chat/space'):
                events.append(req.post_data_json.get('approvalMode'))
            if req.method == 'POST' and req.url.endswith('/messages'):
                events.append('sent')

        page.on('request', monitor)
        toolbar = page.locator('.harness-toolbar')
        composer = page.locator('textarea.chat-composer-input')
        picker = page.locator('.composer-policies')
        trigger = toolbar.locator('.composer-policy')
        expect(trigger).to_have_accessible_name(ask)
        expect(trigger).to_have_attribute('title', policy + (' · ' + ask + ' (change)' if en else '：' + ask + '（点击切换）'))
        composer.fill('draft not sent')
        press(trigger)
        approved = picker.get_by_role('button', pressed=True)
        expect(picker).to_have_accessible_name(policy)
        expect(approved).to_be_focused()
        expect(approved).to_contain_text(ask)
        expect(approved).to_contain_text('Required to receive' if en else '接收其他设备')
        other = picker.locator('button[aria-pressed="false"]')
        expect(other).to_contain_text('on another device' if en else '仍需你逐次批准')
        app.frame(page, 'composer-policy')
        page.keyboard.press('Escape')
        expect(trigger).to_be_focused()
        expect(composer).to_have_value('draft not sent')
        expect(picker).to_be_hidden()
        press(trigger)
        approved.press('Space')
        expect(trigger).to_be_focused()
        expect(picker).to_be_hidden()
        assert not events, events
        composer.fill('/approv' if en else '/审批')
        command = page.locator('.chat-composer button').filter(has_text='/permissions')
        expect(command).to_contain_text(policy)
        composer.press('Enter')
        expect(approved).to_be_focused()
        expect(composer).to_have_value('')
        page.keyboard.press('Tab')
        expect(other).to_be_focused()
        page.keyboard.press('Enter')
        expect(trigger).to_have_accessible_name(full)
        expect(picker).to_be_hidden()
        assert events == ['full'], events
        for control in [trigger, toolbar.locator('.composer-model'), toolbar.locator('.chat-composer-send')]:
            expect(control).to_be_in_viewport(ratio=1)
        assert toolbar.evaluate("""el => el.scrollWidth <= el.clientWidth &&
            el.querySelector('.composer-model-name').clientWidth >= 40 &&
            el.offsetHeight <= 42""")
        app.frame(page, 'composer-full')
        if width < 600:
            page.locator('button.sidebar-edge-toggle[data-side="left"]').click()
        button(page, 'Settings' if en else '通用设置').click()
        # A search for Devices must not hide the Safety tab after following its shortcut.
        page.locator('.settings-search input').fill('Devices' if en else '设备连接')
        button(page.locator('.settings-nav'), 'Devices' if en else '设备连接').click()
        expect(page.locator('.station-settings')).to_contain_text(ask)
        button(page, 'Open safety settings' if en else '打开安全与边界').click()
        safety = page.locator('.settings-approval')
        expect(safety).to_have_accessible_name(policy)
        expect(safety.get_by_role('button', pressed=True)).to_contain_text(full)
        app.frame(page, 'safety-approval')
        press(safety.get_by_role('button', pressed=False))
        expect(safety.get_by_role('button', pressed=True)).to_contain_text(ask)
        expect(trigger).to_have_attribute('aria-label', ask)
        assert events == ['full', 'ask'], events
        print('Composer and settings', width, lang, 'passed', flush=True)


if __name__ == '__main__':
    with local_host(None, '--peers') as fixture, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv('CHROME_PATH'))
        try:
            shots = os.getenv('CHAT_SCREENSHOTS')
            workbench = Workbench(browser, fixture, Path(shots) if shots else None)
            for width in (1700, 998):
                maximize(workbench, width)
            for size, language in [(320, 'en'), (390, 'zh'), (1470, 'en'), (320, 'zh'), (390, 'en'), (1470, 'zh')]:
                choices(workbench, size, language)
        finally:
            browser.close()
