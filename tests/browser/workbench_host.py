"""Run one isolated loopback fixture and a fresh browser context per review scenario."""
import json
import os
import re
import subprocess
import time
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlparse

from playwright.sync_api import Browser, Locator, Page, expect


@contextmanager
def local_host(directory: Path | None, *flags: str, fixture='workbench-review'):
    if directory:
        yield json.loads((directory / 'fixture.json').read_text())
        return
    with TemporaryDirectory(prefix='roppo-review-') as tmp:
        root = Path(tmp) / 'host'
        env = dict(PATH=os.environ['PATH'], HOME=tmp, TMPDIR=tmp, CI='true', LANG='en_US.UTF-8')
        command = ['node', '--import', 'tsx', f'tests/fixtures/{fixture}.ts', *flags, str(root)]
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
    expect(control).to_be_enabled()
    control.focus()
    expect(control).to_be_focused()
    control.press('Enter')


def inspect_links(field: Locator, en=False, leave_open=False):
    page = field.page
    before = field.input_value()
    assert '〔1〕' in before and '#patch/' not in before
    press(button(page, 'Expand change links' if en else '展开改动链接'))
    expect(field).to_be_focused()
    original = field.input_value()
    assert '#patch/' in original and '〔1〕' not in original
    if not leave_open:
        press(button(page, 'Collapse change links' if en else '收起改动链接'))
        expect(field).to_be_focused()
        expect(field).to_have_value(before)
    return original


def settled(page: Page):
    page.evaluate("""async () => {
        await document.fonts.ready;
        const finite = document.getAnimations().filter(animation => {
            const t = animation.effect?.getComputedTiming();
            return animation.playState === 'running' && t && t.endTime < 1600;
        });
        await Promise.allSettled(finite.map(animation => animation.finished));
    }""")


def open_pane(page: Page, name: str) -> Locator:
    pane = page.locator('#workspace-right-inspector')
    if not pane.is_visible():
        page.locator('button[aria-controls="workspace-right-inspector"]').click()
    expect(pane).to_be_visible()
    launcher = button(pane, name)
    if not launcher.is_visible():
        title = 'Open new tab' if page.locator('html').get_attribute('lang') == 'en' else '打开新标签页'
        pane.get_by_title(title, exact=True).click()
    if page.viewport_size['width'] < 600:
        launcher.tap()
    else:
        press(launcher)
    return pane


class Workbench:
    def __init__(self, browser: Browser, fixture: dict, screenshots: Path | None):
        self.browser = browser
        self.base = fixture['url']
        self.fixture = fixture
        self.screenshots = screenshots
        assert re.fullmatch(r'http://127\.0\.0\.1:\d+', self.base)
        assert {'direct', 'approval', 'history', 'edges', 'run'} <= fixture.keys()

    def frame(self, page: Page, label: str):
        settled(page)
        width = page.viewport_size['width']
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), f'Overflow at {label}, {width}px'
        if self.screenshots:
            self.screenshots.mkdir(parents=True, exist_ok=True)
            locale = page.locator('html').get_attribute('lang')
            page.screenshot(path=self.screenshots / f'{label}-{width}-{locale}.png')

    def api(self, page: Page, key: str, suffix=''):
        response = page.request.get(self.base + '/api/chat/conversations/' + self.fixture[key] + suffix)
        assert response.ok, (key, response.status)
        return response

    @contextmanager
    def workspace(self, key='direct', width=1470, lang='zh', *, allowed_console_error=None):
        mobile = width < 600
        theme = 'dark' if mobile else 'light'
        context = self.browser.new_context(
            viewport={'width': width, 'height': 844 if mobile else 962},
            is_mobile=mobile, has_touch=mobile, color_scheme=theme,
            reduced_motion='reduce' if mobile else 'no-preference',
            locale='en-US' if lang == 'en' else 'zh-CN',
        )
        try:
            name, value = self.fixture['cookie'].split('=', 1)
            context.add_cookies([dict(name=name, value=value, url=self.base)])
            context.add_init_script("localStorage.setItem('roppo-workspace:interface', JSON.stringify({language:'"+lang+"'}))")
            page = context.new_page()
            page.set_default_timeout(15000)
            errors = []
            page.on('pageerror', lambda exc: errors.append(str(exc)[:200]))
            page.on('console', lambda msg: errors.append(msg.text[:200])
                    if msg.type == 'error' and not msg.text.startswith('Failed to load resource:')
                    and not (allowed_console_error and allowed_console_error in msg.text) else None)
            page.on('response', lambda r: errors.append((r.status, urlparse(r.url).path))
                    if r.status >= 400 and not r.headers.get('x-workbench-test') else None)
            page.goto(self.base + '/chat#conversation/' + self.fixture[key], wait_until='domcontentloaded', timeout=45000)
            expect(page.locator('html')).to_have_attribute('lang', 'en' if lang == 'en' else 'zh-CN')
            expect(page.locator('html')).to_have_attribute('data-settings-theme', theme)
            expect(page.locator('.conversation-stage__messages').get_by_text({
                'direct': '已交付两版 notes.md。未找到 missing.md，请确认文件名。',
                'approval': '复核待批准的记录',
                'edges': '补丁格式示例',
                'history': '归档记录 136',
                'archive': '后续消息 240',
            }[key], exact=True).last).to_be_visible(timeout=15000)
            yield page
            assert not errors, errors
        finally:
            context.close()
