"""Run after build:workspace using an isolated host, Playwright and optional CHROME_PATH."""
import argparse
import os
import re
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from workbench_host import Workbench, button, local_host, open_pane, press, settled


def open_editor(page, theme):
    page.emulate_media(color_scheme=theme)
    expect(page.locator('html')).to_have_attribute('data-settings-theme', theme)
    pane = open_pane(page, '工作流画布')
    for name in ('新建工作流', '手动画布', '打开画布'):
        pane.get_by_text(name, exact=True).click()
    editor = page.locator('iframe[title=工作流画布]').content_frame
    expect(editor.locator('.wf-start-node')).to_be_visible()
    return editor


def check_layout(app, page, editor, theme, *, expanded=False):
    settled(page)
    expect(editor.locator('html')).to_have_attribute('data-settings-theme', theme)
    expect(editor.locator('.react-flow')).to_have_class(re.compile(r'\b' + theme + r'\b'))
    expect(editor.locator('.wf-tool-rail button')).to_have_count(7)
    for selector in ('.wf-start-node', '.wf-end-node', '.wf-bar-actions'):
        expect(editor.locator(selector)).to_be_in_viewport(ratio=0.98)
    info = editor.locator('.wf-studio').evaluate("""async studio => {
        await document.fonts.ready
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        const find = s => studio.querySelector(s)
        const box = s => find(s)?.getBoundingClientRect()
        const rail = box('.wf-tool-rail')
        const controls = [...studio.querySelectorAll('.wf-tool-rail button')].map(b => b.getBoundingClientRect())
        const background = getComputedStyle(find('.react-flow__background')).backgroundColor
        return {
            width: studio.clientWidth, overflow: document.documentElement.scrollWidth > innerWidth,
            header: box('.wf-studio-bar').height, rail: [rail.width,rail.height],
            button: Math.min(...controls.flatMap(r => [r.width, r.height])),
            rows: new Set(controls.map(r => Math.round(r.top))).size,
            map: box('.react-flow__minimap')?.width ?? 0, label: box('.wf-terminal-meta strong').height,
            background: background.match(/[0-9]+/g).slice(0,3).map(Number),
            duration: getComputedStyle(find('.wf-tool-rail button')).transitionDuration,
        }
    }""")
    print(page.viewport_size['width'], theme, info)
    mobile = page.viewport_size['width'] < 600
    assert not info['overflow'] and info['button'] >= 33.9
    assert info['header'] <= (106 if mobile else 74) and info['label'] >= 11
    assert max(info['background']) < 65 if theme == 'dark' else min(info['background']) > 220
    assert info['rows'] == (7 if expanded else 1)
    assert 90 <= info['map'] <= 160 if expanded else info['map'] == 0
    if mobile:
        assert info['rail'][1] <= 48 and info['duration'] == '0s'
    app.frame(page, ('expanded-' if expanded else 'canvas-') + theme)


def gesture(page, editor):
    area = editor.locator('.react-flow__pane').bounding_box()
    x, y = area['x'] + 94, area['y'] + 118
    session = page.context.new_cdp_session(page)
    try:
        for move in range(6):
            session.send('Input.dispatchTouchEvent', {
                'type': 'touchMove' if move else 'touchStart',
                'touchPoints': [{'x': x + move * 12, 'y': y + move * 15}],
            })
        session.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
    finally:
        session.detach()


def check(app, page, lang, theme):
    def label(en, zh):
        return en if lang == 'en' else zh

    def action(en, zh):
        return button(editor, label(en, zh))

    def activate(control):
        control.tap() if mobile else press(control)

    mobile = page.viewport_size['width'] < 600
    editor = open_editor(page, theme)
    rail = editor.get_by_role('group', name=label('Canvas tools', '画布工具'), exact=True)
    expect(rail).to_be_visible()
    expect(editor.locator('.wf-start-node')).to_contain_text(label('Workflow start', '工作流开始'))
    check_layout(app, page, editor, theme)
    view = editor.locator('.react-flow__viewport')
    before = view.get_attribute('style')
    if not mobile:
        page.get_by_title(label('Expand workbench', '放大占据整个 Chat 页'), exact=True).click()
        check_layout(app, page, editor, theme, expanded=True)
        page.get_by_title(label('Restore chat', '退出全屏并恢复对话'), exact=True).click()
        expect(editor.locator('.react-flow__minimap')).to_have_count(0)
        expect(view).to_have_attribute('style', before)

    activate(action('Pan', '手形模式'))
    expect(action('Pan', '手形模式')).to_have_attribute('aria-pressed', 'true')
    if mobile:
        gesture(page, editor)
        expect(view).not_to_have_attribute('style', before)
        activate(action('Fit', '适配'))
        expect(view).to_have_attribute('style', before)
    activate(action('Pointer', '指针模式'))
    activate(action('Zoom in', '放大'))
    expect(view).not_to_have_attribute('style', before)
    activate(action('Zoom out', '缩小'))
    activate(action('Fit', '适配'))
    expect(view).to_have_attribute('style', before)

    overview = action('Overview', '小地图')
    activate(overview)
    expect(overview).to_have_attribute('aria-pressed', 'true')
    minimap = editor.locator('.react-flow__minimap')
    expect(minimap).to_be_in_viewport(ratio=0.98)
    assert minimap.bounding_box()['width'] <= (105 if mobile else 160)
    if mobile:
        app.frame(page, 'overview-' + theme)
    activate(overview)
    expect(minimap).to_have_count(0)
    activate(action('Suggest change', '提出修改'))
    expect(rail).to_be_hidden()
    activate(action('Exit annotation mode', '退出标注模式'))
    expect(rail).to_be_visible()

    add = action('Add step', '添加步骤')
    activate(add)
    picker = editor.locator('.wf-step-picker')
    expect(picker).to_be_in_viewport(ratio=0.98)
    search = picker.get_by_role('searchbox')
    expect(search).to_be_focused()
    app.frame(page, 'picker-' + theme)
    search.fill('not-a-workflow-step')
    expect(picker.get_by_role('status')).to_have_text(label('No matching steps', '没有匹配的步骤'))
    action('Nodes', '节点').press('Escape')
    expect(picker).to_be_hidden()
    expect(add).to_be_focused()

    activate(action('Edit', '修改'))
    rename = editor.locator('.wf-inline-rename-input')
    draft = '工作流 · ' + 'Draft for a new review ' * 4
    rename.fill(draft)
    rename.press('Enter')
    expect(editor.locator('.wf-studio-title-row strong')).to_have_text(draft.strip())
    activate(add)
    search.fill('Agent')
    activate(button(picker, 'Agent'))
    step = editor.locator('.wf-node-selected')
    expect(step).to_be_in_viewport(ratio=0.95)
    if mobile:
        assert step.bounding_box()['width'] >= 160
        assert action('Remove step', '移除节点').bounding_box()['width'] >= 25
        connectors = editor.locator('.wf-edge-add-btn')
        expect(connectors).to_have_count(2)
        for link in connectors.all():
            expect(link).to_be_in_viewport(ratio=0.95)
    app.frame(page, 'selected-' + theme)

    # Appearance/language changes in the outer document must preserve unsaved graph edits.
    next_theme = 'light' if theme == 'dark' else 'dark'
    page.evaluate("""([mode, language]) => {
        window.roppoAppearance.setAppearance(old => ({...old, mode, motion: 'on'}))
        localStorage.setItem('roppo-workspace:interface', JSON.stringify({language}))
    }""", [next_theme, label('zh', 'en')])
    expect(editor.locator('html')).to_have_attribute('data-settings-theme', next_theme)
    expect(editor.locator('.react-flow')).to_have_class(re.compile(r'\b' + next_theme + r'\b'))
    expect(editor.locator('.wf-start-node')).to_contain_text(label('工作流开始', 'Workflow start'))
    expect(editor.locator('.wf-studio-title-row strong')).to_have_text(draft.strip())
    expect(step).to_have_count(1)
    expect(editor.locator('.wf-bar-command[data-unsaved]')).to_be_enabled()
    expect(editor.locator('.wf-tool-rail button').first).to_have_css('transition-duration', '0s')
    activate(action('适配', 'Fit'))
    for selector in ('.wf-start-node', '.wf-end-node'):
        expect(editor.locator(selector)).to_be_in_viewport(ratio=0.98)
    if mobile:
        editor.locator('.react-flow__pane').tap(position={'x': 120, 'y': 100})
        expect(step).to_have_count(0)
        expect(editor.locator('.wf-node-actions')).to_have_css('pointer-events', 'none')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--screenshots', type=Path)
    args = parser.parse_args()
    with sync_playwright() as playwright, local_host(None) as fixture:
        browser = playwright.chromium.launch(executable_path=os.getenv('CHROME_PATH'))
        app = Workbench(browser, fixture, args.screenshots)
        try:
            for width in (320, 390, 1370):
                for lang, theme in [('zh', 'dark'), ('en', 'light')]:
                    with app.workspace(width=width, lang=lang) as page:
                        check(app, page, lang, theme)
        finally:
            browser.close()
    print('Passed isolated canvas layout, themes, gestures, keyboard and unsaved changes')
