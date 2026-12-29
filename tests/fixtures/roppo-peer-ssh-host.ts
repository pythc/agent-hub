// Child of tests/acceptance/roppo-peer-ssh.py. Its private stdout carries a
// one-use setup code to that runner. All external model calls are replaced.
import { strict as assert } from 'node:assert'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { configSchema } from '../../src/config.ts'
import { registeredPersonalOwner } from '../../src/personal-account.ts'
import { Runtime } from '../../src/runtime.ts'
import { serve } from '../../src/server.ts'

const [role, port] = process.argv.slice(2)
const home = realpathSync(homedir())
assert(['setup', 'controller', 'target'].includes(role ?? ''))
assert(!process.stdin.isTTY && !process.stdout.isTTY && !process.env.SSH_AUTH_SOCK)
assert.equal(dirname(dirname(home)), realpathSync('/tmp'))
assert.match(basename(dirname(home)), /^roppo-peer-ssh-[\w-]+$/)
assert.equal(basename(home), role === 'target' ? 'target' : 'controller')
assert.equal(realpathSync(tmpdir()), join(home, 'tmp'))
process.umask(0o077)

const stateDir = join(home, 'state')
const cwd = join(home, 'project')
mkdirSync(cwd, { recursive: true })
const configFile = join(home, 'ssh_config')
if (role === 'controller') {
  assert(lstatSync(configFile).isFile())
  assert(Number.isInteger(Number(port)) && Number(port) >= 1024 && Number(port) <= 65535)
}
const config = configSchema.parse({
  stateDir, port: 0, work: { network: true, sandboxDriver: 'disabled' },
  execution: { router: { mode: 'assessment' }, workers: [] },
  sources: [{ id: 'local', kind: 'local', cwd, allowedActors: ['operator'], workspace: { mode: 'source' } }],
  sshTargets: role === 'controller' ? {
    lab: {
      owner: registeredPersonalOwner(stateDir), label: 'Isolated target', configFile,
      hostAlias: '127.0.0.1', port: Number(port), username: 'roppo-fixture', directory: '/fixture',
    },
  } : undefined,
})
let calls = 0
const runtime = new Runtime(config, { model: {
  async run(request) {
    calls++
    assert.equal(role, 'target')
    assert(request.ephemeral && request.managed && request.directTurn)
    assert.equal(request.sandbox, 'read-only')
    assert.deepEqual(request.tools, [])
    assert(request.input.includes('SSH fixture input'))
    const threadId = randomUUID()
    request.onThread?.(threadId)
    return { threadId, turnId: randomUUID(), text: 'SSH fixture reply' }
  },
} })
const host = await serve(runtime, { clientHome: home })
try {
  const address = host.server.address()
  assert(address && typeof address !== 'string' && address.address === '127.0.0.1')
  console.log(JSON.stringify({ port: address.port, code: new URL(host.operatorUrl).hash.slice(6) }))
  process.stdin.resume()
  await once(process.stdin, 'end')
} finally {
  await host.shutdown()
}
console.log(JSON.stringify({ calls }))
