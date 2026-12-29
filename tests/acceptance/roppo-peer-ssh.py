"""Optional POSIX smoke test with a preinstalled AsyncSSH and system OpenSSH.

Run from the repository root with an isolated Python interpreter (3.9+).
    /absolute/path/to/venv/bin/python -I tests/acceptance/roppo-peer-ssh.py "$(command -v node)"
No hostnames, accounts, SSH settings or keys are taken from the user.
"""
import asyncio
import http.client
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
from contextlib import asynccontextmanager
from uuid import uuid4

REPO = Path(__file__).resolve().parents[2]
HOST = '127.0.0.1'
PEERS = '/api/settings/roppo-peers'
DEVICES = '/api/settings/devices'
CHATS = '/api/chat/conversations'


def environment(home):
    (home / 'tmp').mkdir(mode=0o700, exist_ok=True, parents=True)
    return {'HOME': str(home), 'TMPDIR': str(home / 'tmp'), 'PATH': '/usr/bin:/bin', 'LANG': 'C'}


class Operator:
    def __init__(self, port, code):
        assert 1024 <= port <= 65535
        self.port, self.code, self.cookie = port, code, ''

    def _request(self, path, body, expected):
        conn = http.client.HTTPConnection(HOST, self.port, timeout=25)
        try:
            headers = {'Origin': f'http://{HOST}:{self.port}', 'Cookie': self.cookie,
                       'Content-Type': 'application/json', 'Connection': 'close'}
            conn.request('GET' if body is None else 'POST', path,
                         None if body is None else json.dumps(body), headers)
            res = conn.getresponse()
            data = json.loads(res.read())
            assert res.status == expected, f'{path} returned HTTP {res.status}'
            self.cookie = res.getheader('set-cookie', self.cookie).split(';')[0]
            return data
        finally:
            conn.close()

    async def api(self, path, body=None, expected=200):
        # Keep the SSH forwarding server responsive during real HTTP exchanges.
        return await asyncio.to_thread(self._request, path, body, expected)

    async def setup(self):
        credentials = {'username': 'fixture', 'password': str(uuid4()), 'remember': True}
        await self.api('/pair', {'code': self.code})
        await self.api('/account/setup', dict(credentials, displayName='Fixture'), 201)
        return credentials


@asynccontextmanager
async def host(node, directory, role, ssh_port=0):
    process = await asyncio.create_subprocess_exec(
        node, '--import', 'tsx/esm', 'tests/fixtures/roppo-peer-ssh-host.ts', role, str(ssh_port),
        cwd=REPO, env=environment(directory), stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE)
    operator = None
    try:
        ready = await asyncio.wait_for(process.stdout.readline(), 45)
        assert ready, f'{role} failed to start'
        operator = Operator(**json.loads(ready))
        yield operator
    finally:
        process.stdin.close()
        try:
            await asyncio.wait_for(process.wait(), 15)
        except asyncio.TimeoutError:
            process.kill()
            await process.wait()
            raise
        assert process.returncode == 0, f'{role} exited with {process.returncode}'
        if operator:
            operator.calls = json.loads(await process.stdout.readline())['calls']


@asynccontextmanager
async def forwarder(ssh, home, target, stats):
    key = ssh.generate_private_key('ssh-ed25519')
    client = ssh.generate_private_key('ssh-ed25519')
    public = client.convert_to_public()
    (home / 'identity').write_bytes(client.export_private_key('openssh'))
    live = set()

    class ForwardOnly(ssh.SSHServer):
        def connection_made(self, conn):
            assert conn.get_extra_info('peername')[0] == HOST
            self.conn = conn
            live.add(conn)
            stats['connections'] += 1

        def connection_lost(self, exc):
            live.discard(self.conn)
            stats['closed'] += 1

        def auth_completed(self):
            if self.conn.get_extra_info('client_version', '').startswith('SSH-2.0-OpenSSH_'):
                stats['openSSHAuthenticated'] += 1

        def public_key_auth_supported(self):
            return True

        def validate_public_key(self, username, candidate):
            return username == 'roppo-fixture' and candidate == public

        def session_requested(self):
            stats['sessions'] += 1
            return False

        def connection_requested(self, dest_host, dest_port, orig_host, orig_port):
            if (dest_host, dest_port) != (HOST, target):
                stats['otherDestinations'] += 1
                return False
            stats['forwards'] += 1
            return True

    listener = await ssh.listen(HOST, 0, server_factory=ForwardOnly, config=None,
                                server_host_keys=[key], known_client_hosts=None, host_based_auth=False,
                                kbdint_auth=False, password_auth=False, public_key_auth=True,
                                allow_pty=False, x11_forwarding=False, agent_forwarding=False)
    try:
        port = listener.get_port()
        assert 1024 <= port <= 65535
        for name, host_key in [('known_hosts', key), ('mismatch', ssh.generate_private_key('ssh-ed25519'))]:
            (home / name).write_bytes(f'[{HOST}]:{port} '.encode() + host_key.export_public_key('openssh'))
        # -F selects this file instead of either machine's default OpenSSH configuration.
        (home / 'ssh_config').write_text(f"""Host 127.0.0.1
    HostName 127.0.0.1
    AddressFamily inet
    IdentitiesOnly yes
    IdentityFile "{home}/identity"
    IdentityAgent none
    UserKnownHostsFile "{home}/known_hosts"
    GlobalKnownHostsFile /dev/null
    PreferredAuthentications publickey
    StrictHostKeyChecking yes
    VerifyHostKeyDNS no
    UpdateHostKeys no
    BatchMode yes
    CanonicalizeHostname no
    HostKeyAlgorithms ssh-ed25519
    ProxyJump none
    ProxyCommand none
""")
        yield port
    finally:
        listener.close()
        await listener.wait_closed()
        connections = list(live)
        for conn in connections:
            conn.close()
        await asyncio.gather(*(conn.wait_closed() for conn in connections))


async def exercise(a, b, home, stats):
    conversation = (await b.api(CHATS + '?mode=direct', {}, 201))['id']
    invite = await b.api(PEERS, dict(action='invite', name='Target', hours=1, conversations=[conversation],
                                     scopes=dict(send=True, stop=False, history=False, agent=False)))
    grant = invite['grant']['id']
    pairing = dict(action='pair', invitation=invite['invitation'], controller='Controller',
                   route={'deviceId': 'lab'}, agent=False)
    devices = await a.api(DEVICES)
    device, = devices['devices']
    assert device['managed'] and device['auth'] == 'key' and not device['checkOnly']
    disabled = await a.api(DEVICES, dict(action='toggle', id='lab', version=devices['version'], enabled=False))
    assert (await a.api(PEERS, pairing, 409))['code'] == 'peer_device_unavailable'
    assert stats['connections'] == 0
    await a.api(DEVICES, dict(action='toggle', id='lab', version=disabled['version'], enabled=True))
    pending = await a.api(PEERS, pairing)
    target, = (await b.api(PEERS))['grants']
    assert pending['id'] == target['id'] == grant and pending['state'] == target['state'] == 'pending'
    verification = pending['verification']
    assert verification == target['verification'] and len(verification) == 6 and verification.isdigit()
    read = dict(action='view', id=grant, conversation=conversation)
    assert (await a.api(PEERS, read, 409))['code'] == 'peer_not_ready'
    approval = await b.api(PEERS, dict(action='decide', id=grant, verification=verification, accept=True))
    assert approval['state'] == 'active'
    refresh = dict(action='refresh', id=grant)
    shared = await a.api(PEERS, refresh)
    assert shared['peer']['route'] == {'deviceId': 'lab'} and shared['peer']['state'] == 'active'
    assert [chat['id'] for chat in shared['conversations']] == [conversation]

    write = dict(read, action='send', text='SSH fixture input', operationId=str(uuid4()))
    accepted = await a.api(PEERS, write)
    assert accepted['state'] == 'accepted' and accepted['operationId'] == write['operationId']
    sent = stats['forwards']
    assert await a.api(PEERS, write) == accepted and stats['forwards'] == sent
    for _ in range(150):
        local = await b.api(CHATS + '/' + conversation)
        if local['run']['state'] == 'completed':
            break
        await asyncio.sleep(0.1)
    assert local['run']['state'] == 'completed' and local['run']['id'] == accepted['runId']
    view = await a.api(PEERS, read)
    user, reply = view['messages']
    assert user['remotePeer'] and user['text'].endswith(write['text'])
    assert reply['role'] == 'assistant' and reply['text'] == 'SSH fixture reply'
    assert reply['runId'] == accepted['runId'] and view['canSend']

    known = home / 'known_hosts'
    original = known.read_bytes()
    known.write_bytes((home / 'mismatch').read_bytes())
    before = stats['forwards']
    mismatch = await a.api(PEERS, read, 409)
    assert mismatch['code'] in ('peer_offline', 'peer_unverified') and stats['forwards'] == before
    known.write_bytes(original)
    assert (await a.api(PEERS, refresh))['peer']['state'] == 'active'

    # The controller still believes this peer is active. Let B reject the next write itself.
    assert (await b.api(PEERS, dict(action='revoke', id=grant)))['state'] == 'revoked'
    refused = await a.api(PEERS, dict(write, operationId=str(uuid4()), text='Refuse this after revoke'))
    assert refused['state'] == 'rejected' and refused['issue'] == 'peer_revoked'
    assert (await a.api(PEERS, read, 409))['code'] == 'peer_revoked'
    assert not (await a.api(PEERS, refresh))['conversations']
    received, = (await b.api(PEERS))['received']
    assert received['operationId'] == accepted['operationId']
    return dict(paired=True, confirmed=True, duplicateForwarded=False, replyRead=True,
                mismatchForwarded=False, revokeWrite=refused['issue'], revokeRead='peer_revoked')


async def run(ssh, node, root):
    controller = root / 'controller'
    stats = dict(connections=0, openSSHAuthenticated=0, forwards=0, sessions=0, otherDestinations=0, closed=0)
    async with host(node, controller, 'setup') as setup:
        credentials = await setup.setup()
    async with host(node, root / 'target', 'target') as b:
        await b.setup()
        async with forwarder(ssh, controller, b.port, stats) as port:
            async with host(node, controller, 'controller', port) as a:
                await a.api('/account/login', credentials)
                outcome = await exercise(a, b, controller, stats)
    assert stats == dict(connections=7, openSSHAuthenticated=6, forwards=6, sessions=0, otherDestinations=0, closed=7)
    assert setup.calls == a.calls == 0 and b.calls == 1
    return dict(outcome, ssh=stats, targetModelCalls=b.calls, controllerModelCalls=a.calls)


if __name__ == '__main__':
    if not sys.flags.isolated or not __debug__ or os.name != 'posix' or len(sys.argv) != 2:
        raise SystemExit(__doc__)
    node = Path(sys.argv[1])
    if not node.is_absolute() or not node.is_file():
        raise SystemExit(__doc__)
    os.umask(0o077)
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    with tempfile.TemporaryDirectory(prefix='roppo-peer-ssh-', dir='/tmp') as directory:
        root = Path(directory).resolve()
        os.environ.clear()
        os.environ.update(environment(root))
        try:
            import asyncssh
        except ImportError as exc:
            raise SystemExit('Use a Python virtual environment with AsyncSSH for this optional test.') from exc

        version = subprocess.run(['/usr/bin/ssh', '-F', '/dev/null', '-V'], capture_output=True,
                                 text=True, check=True).stderr.split(',')[0]
        assert version.startswith('OpenSSH_')
        result = asyncio.run(run(asyncssh, node, root))
    assert not root.exists()
    print(json.dumps(dict(result, client=version, server=asyncssh.__version__, cleaned=True)))
