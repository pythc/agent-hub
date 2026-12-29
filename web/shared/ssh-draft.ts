/** Keep OpenSSH alias defaults when the user omits a login or port. */
export function sshDestination(input: string) {
  const destination = input.trim()
  const parts = destination.split('@')
  const host = parts.at(-1)!
  const username = parts.length === 2 ? parts[0] : undefined
  if (parts.length > 2 || (parts.length === 2 && !username) || !host || /\s/.test(destination)) return
  const hostAlias = /^\[[0-9a-f:.]+\]$/i.test(host) && host.includes(':') ? host.slice(1, -1) : host
  return { hostAlias, username }
}
