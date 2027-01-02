"""Run workbench checks serially against disposable loopback hosts.

Run npm run build:workspace first. Install Python Playwright and Chromium,
or set CHROME_PATH to an existing Chrome executable. Each fixture sets up
its own state and mock model. This runner never takes a live instance URL.
"""
from __future__ import annotations

import argparse
from importlib.util import find_spec
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory, mkdtemp

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
SCRIPTS = (
    'workbench-review', 'workbench-controls', 'workbench-drafts', 'workbench-sync',
    'workbench-resilience', 'workbench-quotes', 'work-search', 'workbench_patch_ranges',
    'workbench-draft-patches', 'workbench-fork', 'run-comparison', 'run-sources',
    'job-evidence', 'command-search', 'usage-coverage', 'call-history', 'task-calls',
    'workspace-rooms', 'workflow-canvas', 'workflow-import', 'workbench-loading', 'workbench-focus',
    'remote-station', 'remote-receipts', 'remote-switching',
)
CASES = {name: (name, [], {}) for name in SCRIPTS}
CASES['remote-approval'] = ('remote-station', ['--approval'], {})
CASES['remote-lost'] = ('remote-station', ['--approval', 'lost'], {})
for variant, width in [('desktop', 1470), ('touch', 390), ('mobile', 320), ('handoff', 320)]:
    CASES['workbench-steering-' + variant] = ('workbench-steering', [], {
        'STEERING_WIDTH': str(width),
        'STEERING_HANDOFF': 'queued' if variant == 'handoff' else '',
    })
SHOT_OPTIONS = {'workbench-review', 'workbench-drafts', 'workbench_patch_ranges',
                'workbench-fork', 'workflow-canvas', 'workflow-import'}
SHOT_ENV = ('CHAT_SCREENSHOTS', 'JOB_SHOTS', 'TASK_CALL_SHOTS', 'ROOM_SHOTS')


def run(name: str, captures: Path | None) -> bool:
    script, flags, options = CASES[name]
    command = [sys.executable, '-B', str(HERE / (script + '.py')), *flags]
    env = {k: v for k, v in os.environ.items() if k not in SHOT_ENV}
    env.update(options)
    if captures:
        folder = captures / name
        folder.mkdir(mode=0o700)
        env.update(dict.fromkeys(SHOT_ENV, str(folder)))
        if script in SHOT_OPTIONS:
            command.extend(['--screenshots', str(folder)])
    # macOS has a short Unix socket path limit. Nested fixture directories
    # under its usual per-user TMPDIR can exceed it before the first request.
    with TemporaryDirectory(prefix='rp-', dir='/tmp' if sys.platform == 'darwin' else None) as tmp:
        env['TMPDIR'] = tmp
        return subprocess.run(command, cwd=ROOT, env=env).returncode == 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--case', action='append', choices=CASES, help='repeat to select several cases')
    parser.add_argument('--list', action='store_true', help='print the case names and exit')
    parser.add_argument('--capture', action='store_true', help='save private screenshots under .local/')
    args = parser.parse_args()
    if args.list:
        print(*CASES, sep='\n')
        return 0
    if sys.version_info < (3, 10) or find_spec('playwright') is None:
        parser.error('Use Python 3.10+ with Playwright and Chromium installed.')
    if not __debug__:
        parser.error('Run with Python assertions enabled.')
    if not (ROOT / 'dist/workspace-ui/index.html').is_file():
        parser.error('Run npm run build:workspace first.')
    captures = None
    if args.capture:
        parent = ROOT / '.local'
        parent.mkdir(mode=0o700, exist_ok=True)
        captures = Path(mkdtemp(prefix='workbench-', dir=parent))
        print('Private screenshots:', captures, flush=True)
    cases = list(dict.fromkeys(args.case or CASES))
    failed = []
    for index, name in enumerate(cases, 1):
        print(f'[{index}/{len(cases)}] {name}', flush=True)
        if run(name, captures):
            print('passed', name, flush=True)
        else:
            print('failed', name, flush=True)
            failed.append(name)
    print(f'{len(cases) - len(failed)}/{len(cases)} passed')
    if failed:
        print('Failed:', ', '.join(failed))
    return int(bool(failed))


if __name__ == '__main__':
    sys.exit(main())
