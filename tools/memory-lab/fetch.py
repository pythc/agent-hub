"""Retrieve only explicit benchmark assets. No code execution or zip extraction."""
import argparse
import hashlib
import json
import time
import urllib.request
import zipfile
from pathlib import Path


def check(path, entry):
    sha = hashlib.sha256()
    with path.open('rb') as f:
        for b in iter(lambda: f.read(1048576), b''):
            sha.update(b)
    if sha.hexdigest() == entry['sha256']:
        return
    # GitHub ZIP roots vary between named and pinned revisions. Verify every
    # consumed member and commit, independently of container bytes.
    if 'members' in entry:
        with zipfile.ZipFile(path) as z:
            if z.comment.decode() == entry['revision']:
                relevant = {name:[] for name in entry['members']}
                for name in z.namelist():
                    relative = name.partition('/')[2]
                    if relative in relevant:
                        relevant[relative].append(name)
                    elif '/data/ALL/' in name and name.endswith('.json'):
                        raise ValueError('unexpected meeting')
                if all(len(paths) == 1 and hashlib.sha256(z.read(paths[0])).hexdigest() ==
                       entry['members'][k] for k, paths in relevant.items()):
                    return
    raise ValueError(f'checksum mismatch: {path}')


def fetch(root, name, item, verify_only):
    target = root/name
    if verify_only or target.exists():
        check(target, item)
        return
    target.parent.mkdir(parents=True, exist_ok=True)
    part = target.with_suffix(target.suffix+'.partial')
    for attempt in range(4):
        try:
            with urllib.request.urlopen(item['url'], timeout=90) as src, part.open('wb') as dest:
                for buf in iter(lambda: src.read(1048576), b''):
                    dest.write(buf)
            check(part, item)
            part.replace(target)
            return
        except OSError:
            if attempt == 3:
                raise
            time.sleep(2**attempt)
        finally:
            part.unlink(missing_ok=True)


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('directory', type=Path)
    p.add_argument('--verify-only', action='store_true')
    p.add_argument('--only', nargs='+', help='exact file names in sources.json')
    args = p.parse_args()
    manifest = json.loads(Path(__file__).with_name('sources.json').read_text())
    for name in args.only or manifest:
        fetch(args.directory, name, manifest[name], args.verify_only)
        print('verified', name, flush=True)
