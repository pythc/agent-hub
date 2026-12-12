import {existsSync} from 'node:fs'
import {homedir} from 'node:os'
import {join, resolve} from 'node:path'

// Never move an installation implicitly. The terminal can create ~/.roppo/terminal
// before the first host launch, so the directory alone is not proof of a new host.
export function personalDirectory(home=homedir()) {
  const current = join(home, '.roppo')
  const previous = join(home, '.agent-hub')
  return !existsSync(join(current, 'config.json')) && existsSync(join(previous, 'config.json'))
    ? previous : current
}

// If an existing configuration omitted stateDir, keep its original state and tokens.
export function defaultStateDirectory(base: string) {
  const current = resolve(base, '.roppo')
  const previous = resolve(base, '.superagent')
  return !existsSync(current) && existsSync(previous) ? previous : current
}
