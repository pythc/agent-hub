import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { verifyCoreSource } from './acceptance/upstream-core.ts'

const hashes: Record<string, string> = JSON.parse(readFileSync('docs/upstream-core-sha256.json', 'utf8'))
const source = (file: string) => readFileSync('src/vendor/dsh-core/' + file)

it('checks the entire upstream core and identifies the one local branding change', () => {
  for (const [file, hash] of Object.entries(hashes)) {
    expect(verifyCoreSource(file, source(file), hash)).toBe(file === 'reasons.ts' ? 'hostRestarted branding' : 'upstream')
  }
})

it('rejects other edits, even in the adapted file', () => {
  const local = source('reasons.ts')
  const hash = hashes['reasons.ts']!
  const original = Buffer.from(local.toString().replace('Roppo restarted', 'dsh-superagent restarted'))
  expect(verifyCoreSource('reasons.ts', original, hash)).toBe('upstream')
  for (const bytes of [local, original]) {
    expect(() => verifyCoreSource('reasons.ts', Buffer.concat([bytes, Buffer.from(' ')]), hash)).toThrow('Core source changed')
  }
  expect(() => verifyCoreSource('other.ts', local, hash)).toThrow('Core source changed')
  expect(() => verifyCoreSource('reasons.ts', Buffer.from(local.toString().replace('Roppo restarted', 'Restarted')), hash))
    .toThrow('Core source changed')
})
