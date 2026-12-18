import { createHash } from 'node:crypto'

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

// Keep the upstream hashes unchanged. Only reverse the known branding edit
// in memory and verify every byte of the reconstructed upstream file.
export function verifyCoreSource(file: string, bytes: Buffer, expected: string) {
  if (sha256(bytes) === expected) return 'upstream'
  if (file === 'reasons.ts') {
    const local = Buffer.from("  hostRestarted: 'Roppo restarted',")
    const original = Buffer.from("  hostRestarted: 'dsh-superagent restarted',")
    const offset = bytes.indexOf(local)
    if (offset >= 0) {
      const restored = Buffer.concat([bytes.subarray(0, offset), original, bytes.subarray(offset + local.length)])
      if (sha256(restored) === expected) return 'hostRestarted branding'
    }
  }
  throw Error('Core source changed: ' + file)
}
