import { spawn } from 'node:child_process'
import { statSync } from 'node:fs'
import { Duplex, Readable, Writable } from 'node:stream'
import { isIPv6 } from 'node:net'
import { isAbsolute, win32 } from 'node:path'
import { z } from 'zod'
import { ToolArgumentError, ToolNotExecutedError, ToolOutcomeUnknownError } from '../contracts/errors.js'
import type { JsonObject } from '../contracts/index.js'
import type { ConnectorConnection } from './manager.js'
import { prepareAskpass, SshCredentialError, type SshPassword } from './ssh-password.js'

export const sshTargetAddress = z.strictObject({
  hostAlias: z.string().max(253).refine(value =>
    /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(value) || (isIPv6(value) && !value.includes('%')),
    'Enter a host name, IP address or OpenSSH alias'),
  username: z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/).optional(),
  port: z.number().int().min(1).max(65535).optional(),
  directory: z.string().max(1024).regex(/^\/[^\0\r\n]*$/),
  configFile: z.string().max(2048).regex(/^[^\0\r\n]+$/).refine(isAbsolute, 'Use an absolute path to the OpenSSH config').optional(),
})

// A command may start in the login home. Managed workspace roots stay absolute.
export const sshCommandAddress = sshTargetAddress.extend({ directory: sshTargetAddress.shape.directory.or(z.literal('~')) })

// Host-only policy. Neither tool arguments nor remote input can set these options.
type SshClientOptions = { acceptNewHostKeys?: boolean; identityFile?: string }

type SshConnectionOptions = z.infer<typeof sshCommandAddress> & {
  id: string
  principal: string
  revision: string
  password?: SshPassword
  client?: SshClientOptions
  isCurrent(): boolean
}

const checkInput = z.strictObject({})
const execInput = z.strictObject({
  command: z.string().min(1).max(12_000).describe('A POSIX shell command to run on the selected SSH host.'),
  timeoutMs: z.number().int().min(1_000).max(120_000).optional().describe('Local deadline. Defaults to 60 seconds.'),
  outputMode: z.enum(['summary', 'full']).optional().describe('Return short output tails by default. Use full for longer tails.'),
})

const summaryBytes = 1024
const fullBytes = 8 * 1024
export const quoteSshArgument = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'"

type SshAddress = Omit<z.infer<typeof sshTargetAddress>, 'directory'>

function sshBase(address: SshAddress, password: boolean, client?: SshClientOptions) {
  const { hostAlias, configFile, username, port } = sshTargetAddress.omit({ directory: true }).parse(address)
  const windows = process.platform === 'win32'
  const identity = client?.identityFile
  if (identity !== undefined && (password || !isAbsolute(identity) || /[\0\r\n%]|\$\{/.test(identity))) {
    throw new ToolNotExecutedError('Invalid SSH identity file')
  }
  const command = windows ? win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe') : '/usr/bin/ssh'
  const args = [
    ...(configFile ? ['-F', configFile] : []), '-T', '-e', 'none',
    ...(username ? ['-l', username] : []), ...(port ? ['-p', String(port)] : []),
    ...(identity ? ['-oIdentitiesOnly=yes', '-i', identity] : []),
    ...(password ? [
      '-oBatchMode=no', '-oPreferredAuthentications=password', '-oPasswordAuthentication=yes',
      '-oPubkeyAuthentication=no', '-oKbdInteractiveAuthentication=no', '-oNumberOfPasswordPrompts=1',
      // Never let a jump host or another client inherit the destination's askpass.
      '-oProxyJump=none', '-oProxyCommand=none',
    ] : ['-oBatchMode=yes']),
    client?.acceptNewHostKeys === true ? '-oStrictHostKeyChecking=accept-new' : '-oStrictHostKeyChecking=yes',
    '-oUpdateHostKeys=no',
    '-oClearAllForwardings=yes', '-oForwardAgent=no', '-oForwardX11=no',
    '-oPermitLocalCommand=no', '-oRemoteCommand=none', '-oControlPath=none',
    '-oConnectTimeout=10', '-oServerAliveInterval=5', '-oServerAliveCountMax=2',
  ]
  return { command, args, hostAlias }
}

export function sshLaunch(address: SshAddress, remote: string, password = false, client?: SshClientOptions) {
  const { command, args, hostAlias } = sshBase(address, password, client)
  return { command, args: [...args, '--', hostAlias, remote] }
}

function sshEnvironment(askpass?: Awaited<ReturnType<typeof prepareAskpass>>) {
  return {
    PATH: process.env.PATH, SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK, LANG: process.env.LANG,
    SystemRoot: process.env.SystemRoot, USERPROFILE: process.env.USERPROFILE, ...askpass?.env,
  }
}

function captureOutput(limit: number, secret?: Buffer) {
  const window = limit + (secret?.length ?? 0)
  let size = 0
  let tail = Buffer.alloc(0)
  return {
    append(chunk: Buffer) {
      size += chunk.length
      tail = Buffer.concat([tail, chunk.subarray(-window)]).subarray(-window)
    },
    get text() {
      if (!secret || !tail.includes(secret)) return tail.subarray(-limit).toString('utf8')
      return Buffer.from(tail.toString('utf8').replaceAll(secret.toString('utf8'), '[redacted]')).subarray(-limit).toString('utf8')
    },
    get truncated() { return size > limit },
  }
}

type SshEndpoint = z.infer<typeof sshCommandAddress> & Pick<SshConnectionOptions, 'isCurrent' | 'password' | 'client'>

function checkIdentityFile(client?: SshClientOptions) {
  if (!client?.identityFile) return
  try {
    if (!statSync(client.identityFile).isFile()) throw Error()
  } catch { throw new SshCredentialError('identity') }
}

// One existing, host-approved SSH destination. Standard I/O is forwarded to its
// loopback address, with neither a listening socket nor a remote command.
export async function openSshLoopback(
  options: SshEndpoint, destination: number, ipv6: boolean, signal: AbortSignal,
) {
  const endpoint = (ipv6 ? '[::1]:' : '127.0.0.1:') + z.number().int().min(1024).max(65535).parse(destination)
  const assertCurrent = () => {
    signal.throwIfAborted()
    if (!options.isCurrent()) throw new ToolNotExecutedError('SSH access ended before launch')
  }
  assertCurrent()
  checkIdentityFile(options.client)
  const askpass = options.password && await prepareAskpass(options.password, signal)
  try {
    assertCurrent()
    const { hostAlias, configFile, username, port } = options
    // Use the selected key for peers, but only forward to previously trusted SSH hosts.
    const launch = sshBase({ hostAlias, configFile, username, port }, !!askpass, { identityFile: options.client?.identityFile })
    const windows = process.platform === 'win32'
    const child = spawn(launch.command, [...launch.args, '-W', endpoint, '--', hostAlias], {
      detached: !windows, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], env: sshEnvironment(askpass),
    })
    const pipe = Duplex.fromWeb({ readable: Readable.toWeb(child.stdout), writable: Writable.toWeb(child.stdin) })
    const terminate = () => {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
      try {
        if (windows) child.kill('SIGKILL')
        else process.kill(-child.pid, 'SIGKILL')
      } catch { child.kill('SIGKILL') }
    }
    const abort = () => { pipe.destroy() }
    pipe.on('error', () => { /* forwarded by the request */ })
    pipe.once('close', terminate)
    child.once('error', abort)
    child.once('close', () => {
      signal.removeEventListener('abort', abort)
      askpass?.close()
    })
    signal.addEventListener('abort', abort, { once: true })
    return pipe
  } catch (error) {
    askpass?.close()
    throw error
  }
}

async function runSsh(options: SshEndpoint, command: string, timeoutMs: number, outputBytes: number, signal: AbortSignal) {
  if (signal.aborted || !options.isCurrent()) throw new ToolNotExecutedError('SSH access ended before launch')
  checkIdentityFile(options.client)
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
  const askpass = options.password && await prepareAskpass(options.password, deadline)
  try {
    if (deadline.aborted || !options.isCurrent()) throw new ToolNotExecutedError('SSH access ended before launch')
    return await executeSsh(options, command, outputBytes, deadline, askpass)
  } finally { askpass?.close() }
}

function executeSsh(options: SshEndpoint, command: string, outputBytes: number, deadline: AbortSignal,
  askpass?: Awaited<ReturnType<typeof prepareAskpass>>) {
  const windows = process.platform === 'win32'
  const cd = options.directory === '~' ? 'cd' : 'cd ' + quoteSshArgument(options.directory)
  const remote = `${cd} && exec /bin/sh -c ${quoteSshArgument(command)}`
  const { hostAlias, configFile, username, port } = options
  const launch = sshLaunch({ hostAlias, configFile, username, port }, remote, !!askpass, options.client)
  return new Promise<{ exitCode: number; stdout: string; stderr: string; stdoutTruncated: boolean; stderrTruncated: boolean }>((resolve, reject) => {
    const child = spawn(launch.command, launch.args, {
      detached: !windows,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: sshEnvironment(askpass),
    })
    const stdout = captureOutput(outputBytes, askpass?.bytes)
    const stderr = captureOutput(outputBytes, askpass?.bytes)
    const terminate = () => {
      if (!child.pid) return
      try {
        if (windows) child.kill('SIGKILL')
        else process.kill(-child.pid, 'SIGKILL')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') reject(new ToolOutcomeUnknownError())
      }
    }

    deadline.addEventListener('abort', terminate, { once: true })
    child.once('spawn', () => { if (deadline.aborted) terminate() })
    child.stdout.on('data', stdout.append)
    child.stderr.on('data', stderr.append)
    child.once('error', () => {
      deadline.removeEventListener('abort', terminate)
      reject(child.pid ? new ToolOutcomeUnknownError() : new ToolNotExecutedError('Cannot start the system OpenSSH client'))
    })
    child.once('close', (exitCode) => {
      deadline.removeEventListener('abort', terminate)
      if (deadline.aborted || exitCode === null || !options.isCurrent()) {
        reject(new ToolOutcomeUnknownError())
        return
      }
      const identity = options.client?.identityFile
      resolve({ exitCode, stdout: stdout.text, stderr: identity ? stderr.text.replaceAll(identity, '[identity file]') : stderr.text,
        stdoutTruncated: stdout.truncated, stderrTruncated: stderr.truncated })
    })
  })
}

/** Probe only the configured working directory, including before an AI grant exists. */
export async function checkSshAccess(address: z.infer<typeof sshCommandAddress>, signal: AbortSignal, isCurrent = () => true,
  password?: SshPassword, client?: SshClientOptions) {
  const result = await runSsh({ ...sshCommandAddress.parse(address), isCurrent, password, client }, 'pwd', password ? 45_000 : 20_000, summaryBytes, signal)
  return { ...result, ready: result.exitCode === 0 }
}

/** Bind the system OpenSSH client to a target supplied by the host. */
export function createSshConnection(options: SshConnectionOptions): ConnectorConnection {
  const { id, principal, revision, isCurrent, password, client, ...address } = options
  const target = { id, principal, revision, isCurrent, password, client, ...sshCommandAddress.parse(address) }
  const identity = { host: target.hostAlias, directory: target.directory,
    ...(target.username && { username: target.username }), ...(target.port && { port: target.port }) }
  return {
    id: target.id,
    principal: target.principal,
    revision: target.revision,
    isCurrent: target.isCurrent,
    shareReads: true,
    tools: [
      {
        name: 'ssh_check',
        description: 'Check SSH access and the configured remote directory without modifying the host.',
        effect: 'read',
        inputSchema: z.toJSONSchema(checkInput, { target: 'draft-7' }) as JsonObject,
        async execute(_args, { signal }) {
          return { ...identity, ...await checkSshAccess(address, signal, isCurrent, password, client) }
        },
      },
      {
        name: 'ssh_exec',
        description: 'Run a command in the configured remote directory. Use one command for related steps. A disconnect may leave the remote result unknown.',
        effect: 'write',
        inputSchema: z.toJSONSchema(execInput, { target: 'draft-7', io: 'input' }) as JsonObject,
        async execute(args, { signal }) {
          const parsed = execInput.safeParse(args)
          if (!parsed.success || !parsed.data.command.trim() || parsed.data.command.includes('\0')) {
            throw new ToolArgumentError('Supply a non-empty SSH command without NUL characters')
          }
          const { command, timeoutMs, outputMode } = parsed.data
          const result = await runSsh(target, command, timeoutMs ?? 60_000, outputMode === 'full' ? fullBytes : summaryBytes, signal)
          if (result.exitCode === 255) throw new ToolOutcomeUnknownError()
          return { ...identity, ...result }
        },
      },
    ],
  }
}
