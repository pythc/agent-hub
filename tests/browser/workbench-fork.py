"""Exercise selective file forks, later edits, and lost replies in a disposable local workspace.

Run npm run build:workspace first. Set CHROME_PATH for a system browser.
This script always creates its own loopback host. No existing workspace is accepted.
"""
import argparse
import json
import os
from pathlib import Path
from tempfile import gettempdir

from playwright.sync_api import expect, sync_playwright

from workbench_files import lose_first_reply
from workbench_host import Workbench, button, local_host, open_pane, press


def open_versions(page, en):
    pane = open_pane(page, 'Checkpoints' if en else '检查点')
    click = (lambda item: item.tap()) if page.viewport_size['width'] < 600 else press
    click(pane.locator('.cp-row').filter(has_text='已交付两版'))
    click(pane.locator('.cpv-options button').filter(has_text='File versions' if en else '文件版本'))
    view = pane.locator('.cpv-pane')
    expect(view.locator('.cpv-row').filter(has_text='notes.md')).to_be_visible()
    return view, click


def private_workspace(app, page):
    data = app.api(page, 'direct').json()['conversation']
    cwd = Path(data['workspace']).resolve(strict=True)
    root = cwd.parents[2]
    # The fixture creates this working copy independently of the original project.
    assert root.parent.parent == Path(gettempdir()).resolve() and root.parent.name.startswith('roppo-review-')
    assert cwd.parent == root / 'state/session-workspaces' and root.name == 'host'
    assert json.loads((root / 'fixture.json').read_text()) == app.fixture
    assert Path(data['project']).resolve(strict=True) == root / 'workspace'
    return cwd


def selective(app, width, en=False):
    with app.workspace(width=width, lang='en' if en else 'zh') as page:
        if width == 320:
            page.set_viewport_size(dict(width=320, height=568))
        cwd = private_workspace(app, page)
        note, keep = cwd / 'notes.md', cwd / 'preserve.txt'
        note.write_text('Manual changes ' + str(width))
        keep.write_text('First draft')
        (cwd / 'checklist.md').unlink(missing_ok=True)
        (cwd / 'new.txt').write_text('Only remove this in the copy')
        (cwd / 'binary.dat').write_bytes(b'a\0b')
        (cwd / '.private-file').write_text('not listed')
        (cwd / 'after.txt').unlink(missing_ok=True)
        for i in range(5):
            (cwd / f'file-{i}.txt').write_text('Extra')

        url = app.base + '/api/chat/conversations/' + app.fixture['direct'] + '/checkpoints'
        view, click = open_versions(page, en)
        save = button(view, 'Save current files as base' if en else '保存当前为基准')
        fork = button(view, 'Fork with copy' if en else '用副本新建助理')
        swap = button(view, 'Swap versions' if en else '交换版本')
        whole = button(view, 'Use full target instead' if en else '改用完整目标版本')
        impact = view.locator('.cpv-impact')
        summary = view.locator('.cpv-fork')
        def row(name):
            return view.locator('.cpv-row').filter(has_text=name)

        def check_file(name):
            checkbox = row(name).get_by_role('checkbox')
            if width < 600:
                checkbox.tap()
            else:
                checkbox.focus()
                checkbox.press('Space')

        check_file('notes.md')
        expect(summary).to_contain_text('1 selected' if en else '仅应用所选 1 项改动')
        if width == 1470:
            # The snapshot reached disk. A retry must not relabel intervening edits as part of it.
            lost = lose_first_reply(page, url + '/versions')
            click(save)
            expect(view.get_by_role('alert')).to_contain_text('保存结果尚未确认')
            keep.write_text('Newer draft')
            retry = button(view, '重试上次保存')
            expect(retry).to_be_focused()
            with page.expect_response(url + '/versions') as replay:
                click(retry)
            assert replay.value.request.post_data_json == lost[0][1]
            assert replay.value.json() == lost[0][2]
            expect(view).to_contain_text('已核对上次保存')
            expect(save).to_be_focused()
            click(row('preserve.txt').get_by_role('button'))
            expect(view.locator('.rp-patch')).to_contain_text('First draft')
            expect(view.locator('.rp-patch')).not_to_contain_text('Newer draft')
        else:
            keep.write_text('Newer draft')
        with page.expect_response(url + '/versions') as saved:
            click(save)
        current = saved.value.json()
        expect(view.locator('select').first).to_have_value(current['point'])
        expect(row('notes.md')).to_contain_text('Replace' if en else '替换')
        expect(row('checklist.md')).to_contain_text('Add' if en else '新增')
        expect(row('new.txt')).to_contain_text('Delete' if en else '删除')
        expect(view).not_to_contain_text('.private-file')
        expect(fork).to_be_disabled()
        expect(view.locator('input:checked')).to_have_count(0)
        expect(summary).to_contain_text('Select files again' if en else '对比已更新，请重新勾选文件')
        if width == 1470:
            click(button(view, '全选本页'))
            expect(button(view, '已选 10 项')).to_be_focused()
            click(button(view, '清空选择'))
            expect(whole).to_be_focused()
            expect(fork).to_be_disabled()
        click(whole)
        expect(fork).to_be_focused()
        expect(impact).to_contain_text('8 deleted' if en else '删除 8')
        expect(summary).to_contain_text('remote actions' if en else '远端操作')
        if width == 320:
            expect(view.locator('.cpv-row').first).to_be_in_viewport(ratio=0.75)
        app.frame(page, 'fork-impact')
        search = view.get_by_role('searchbox')
        search.fill('notes')
        expect(view.locator('.cpv-row')).to_have_count(1)
        expect(impact).to_contain_text('8 deleted' if en else '删除 8')
        check_file('notes.md')
        check_file('notes.md')
        expect(fork).to_be_disabled()
        expect(whole).to_be_visible()
        check_file('notes.md')
        search.clear()
        click(row('binary.dat').get_by_role('button'))
        expect(view.locator('.cpv-list')).to_contain_text('whole file' if en else '按整个文件处理')
        click(row('binary.dat').get_by_role('button'))
        check_file('new.txt')
        click(swap)
        expect(impact).to_contain_text('1 added' if en else '新增 1')
        expect(row('new.txt')).to_contain_text('Add' if en else '新增')
        click(swap)
        expect(row('new.txt')).to_contain_text('Delete' if en else '删除')
        check_file('checklist.md')
        click(button(view, '3 selected' if en else '已选 3 项'))
        expect(view.locator('.cpv-row')).to_have_count(3)
        for value in (['1 added', '1 replaced', '1 deleted'] if en else ['新增 1', '替换 1', '删除 1']):
            expect(impact).to_contain_text(value)
        assert view.evaluate('el => el.scrollWidth <= el.clientWidth + 1')
        expect(fork).to_be_in_viewport()
        if width == 320:
            # The summary must not cover rows while scrolling a short viewport.
            row('checklist.md').scroll_into_view_if_needed()
            box = row('checklist.md').bounding_box()
            assert box['y'] + box['height'] <= summary.bounding_box()['y'] + 1
        app.frame(page, 'fork-selection')
        if width < 600:
            assert impact.evaluate("el => getComputedStyle(el).animationName") == 'none'
        else:
            # Saving identical bytes changes the snapshot point but not the reviewed delta.
            with page.expect_response(url + '/versions') as same:
                click(save)
            again = same.value.json()
            assert again['version'] == current['version'] and again['point'] != current['point']
            current = again
            expect(view.locator('input:checked')).to_have_count(3)

        # The user continues editing after the preview. Neither request touches current files.
        keep.write_text('After preview')
        (cwd / 'after.txt').write_text('After preview')
        lost = lose_first_reply(page, url)
        click(fork)
        expect(page.locator('.rp-checkpoints').get_by_role('alert')).to_contain_text(
            'Fork not confirmed' if en else '还未确认创建结果')
        status, request, child = lost[0]
        assert status == 201 and request['workspace']['point'] == request['point']
        assert request['workspace']['onto'] == {field: current[field] for field in ('point', 'version')}
        assert request['workspace']['paths'] == ['checklist.md', 'new.txt', 'notes.md']
        if width == 1470:
            expect(fork).to_be_focused()
        with page.expect_response(lambda r: r.url == url and r.request.method == 'POST') as retried:
            click(fork)
        assert retried.value.request.post_data_json == request
        assert retried.value.json()['id'] == child['id']
        if width < 600:
            expect(page.locator('#workspace-right-inspector')).to_be_hidden()
            open_pane(page, 'Checkpoints' if en else '检查点')
        expect(page.locator('.cp-inherited')).to_contain_text('changes (3)' if en else '应用 3 项文件改动')
        child_url = app.base + '/api/chat/conversations/' + child['id']
        assert page.request.get(child_url + '/workbench/files').ok
        copy = Path(page.request.get(child_url).json()['conversation']['workspace'])
        assert copy.parent == cwd.parent and copy != cwd
        assert (copy / 'preserve.txt').read_text() == 'Newer draft'
        assert (copy / 'checklist.md').is_file() and not (copy / 'new.txt').exists()
        assert (copy / 'binary.dat').read_bytes() == b'a\0b'
        assert 'REVISION-C' in (copy / 'notes.md').read_text() and not (copy / 'after.txt').exists()
        assert note.read_text() == 'Manual changes ' + str(width)
        assert keep.read_text() == 'After preview' and (cwd / 'new.txt').is_file()
        assert not (cwd / 'checklist.md').exists() and (cwd / 'after.txt').is_file()
        assert (cwd.parents[2] / 'workspace/notes.md').read_text().startswith('line-1\nline-2\nline-3\n')
        print(width, 'direction, counts, retry, fork contents, current and source files OK', flush=True)


def refresh_and_recheck(app):
    with app.workspace() as page:
        view, click = open_versions(page, False)
        base = view.locator('select').first
        fork = button(view, '用副本新建助理')
        check = view.get_by_role('checkbox', name='选择 notes.md')
        check.check()
        original = base.input_value()
        manual = base.locator('option').filter(has_text='手动保存').first.get_attribute('value')
        assert manual and manual != original
        base.focus()
        base.select_option(value=manual)
        expect(base).to_be_focused()
        expect(view).to_contain_text('请重新勾选文件')
        expect(fork).to_be_disabled()
        base.select_option(value=original)
        expect(base).to_be_focused()
        check.check()
        refresh = button(view, '刷新')
        click(refresh)
        expect(view).to_contain_text('请重新勾选文件')
        expect(fork).to_be_disabled()
        expect(refresh).to_be_focused()
        check.check()

        def deny_once(route):
            route.fulfill(status=403, json={'error': 'forbidden'}, headers={'x-workbench-test': '1'})

        page.route('**/checkpoints/comparison?*', deny_once, times=1)
        click(button(view, '交换版本'))
        expect(view.get_by_role('alert')).to_be_visible()
        expect(fork).to_be_disabled()
        expect(view.locator('.cpv-row')).to_have_count(0)
        click(button(view, '重试'))
        expect(fork).to_be_enabled()
        expect(view.locator('.cpv-list')).to_be_focused()
        expect(check).to_be_checked()
        page.route('**/checkpoints/comparison?*', deny_once, times=1)
        notes = view.locator('.cpv-row').filter(has_text='notes.md').get_by_role('button')
        click(notes)
        expect(view.get_by_role('alert')).to_be_visible()
        click(button(view, '重试'))
        expect(view.locator('.rp-patch')).to_be_visible()
        expect(notes).to_be_focused()
        print('switch, refresh, failed read, keyboard retry and focus OK', flush=True)


def directory_collision(app):
    with app.workspace() as page:
        note = private_workspace(app, page) / 'notes.md'
        note.unlink()
        note.mkdir()
        (note / 'child.txt').write_text('New child')
        view, click = open_versions(page, False)
        click(button(view, '保存当前为基准'))
        file = view.get_by_role('checkbox', name='选择 notes.md/child.txt')
        expect(file).to_be_enabled()
        file.check()
        click(button(view, '交换版本'))
        expect(view).to_contain_text('基准中有文件占用上级目录')
        expect(button(view, '用副本新建助理')).to_be_disabled()
        expect(file).to_be_checked()
        file.uncheck()
        expect(file).to_be_disabled()
        app.frame(page, 'fork-collision')
        click(button(view, '交换版本'))
        expect(file).to_be_enabled()
        print('directory collision is directional OK', flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--screenshots', type=Path)
    args = parser.parse_args()
    if not __debug__:
        parser.error('Run with Python assertions enabled')
    with local_host(None) as fixture, sync_playwright() as driver:
        browser = driver.chromium.launch(executable_path=os.getenv('CHROME_PATH'))
        app = Workbench(browser, fixture, args.screenshots)
        selective(app, 1470)
        selective(app, 390)
        selective(app, 320, True)
        refresh_and_recheck(app)
        directory_collision(app)
        browser.close()
