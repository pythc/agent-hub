import { readFileSync, realpathSync, lstatSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { backup } from 'node:sqlite'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { initialize, openProject, reserve, upgrade, version } from './store.ts'
import { researchServer } from './server.ts'

import { makeManifest, stage, restoreFiles, verify } from './artifacts.ts'
import { restore, trial } from './schema.ts'

async function main() {
  const [command, path, extra, ...rest] = process.argv.slice(2)
  const usage = 'Usage: cli.ts init DB NAME | record DB TRIAL_JSON | serve DB [--read-only | --restore-root DIR] | backup DB NEW_DB | upgrade DB NEW_DB | export DB | manifest DIR VERSION ROLE=FILE... | stage DB DIR MANIFEST | verify DB CANDIDATE DIR | restore DB CANDIDATE ROOT KEY (absolute paths)'
  if (!path || !isAbsolute(path)) throw new Error(usage)
  if (command === 'record' && extra && isAbsolute(extra) && !rest.length) {
    const data=trial.parse(JSON.parse(readFileSync(extra,'utf8')))
    const store=openProject(path)
    try { console.log(JSON.stringify(store.recordTrial(data))) }
    finally { store.db.close() }
    return
  }
  if (command === 'manifest' && extra && rest.length) {
    console.log(JSON.stringify(makeManifest(path,extra,rest),null,2))
    return
  }
  if (command === 'stage' && extra && rest.length === 1 && isAbsolute(rest[0]!)) {
    const store = openProject(path)
    try { console.log(JSON.stringify(stage(store,extra,JSON.parse(readFileSync(rest[0]!,'utf8'))))) }
    finally { store.db.close() }
    return
  }
  if (command === 'verify' && extra && rest.length === 1) {
    const store = openProject(path,true)
    try { console.log(JSON.stringify(verify(rest[0]!,store.snapshotFor(extra).manifest))) }
    finally { store.db.close() }
    return
  }
  if (command === 'restore' && extra && rest.length === 2) {
    const store = openProject(path,true)
    try { console.log(JSON.stringify(restoreFiles(store,rest[0]!,restore.parse({candidate_id:extra,request_id:rest[1]})))) }
    finally { store.db.close() }
    return
  }
  if (command === 'serve') {
    let root: string | undefined
    if (extra === '--restore-root' && rest.length === 1 && isAbsolute(rest[0]!) && lstatSync(rest[0]!).isDirectory())
      root = realpathSync(rest[0]!)
    else if (rest.length || (extra !== undefined && extra !== '--read-only')) throw new Error(usage)
    const store = openProject(path,extra === '--read-only')
    const server = researchServer(store,root)
    server.onclose = () => store.db.close()
    await server.connect(new StdioServerTransport())
    return
  }
  if (rest.length) throw new Error(usage)
  if (command === 'init' && extra) return initialize(path,extra)
  if (command === 'upgrade' && extra && isAbsolute(extra)) return upgrade(path,extra)
  if (command === 'backup' && extra && isAbsolute(extra)) {
    const store = openProject(path,true)
    try {
      reserve(extra)
      await backup(store.db,extra)
      const copy = openProject(extra,true)
      try {
        if (copy.db.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok' ||
            copy.db.prepare('PRAGMA foreign_key_check').get() || copy.project.id !== store.project.id)
          throw new Error('Backup verification failed')
      } finally { copy.db.close() }
    } finally { store.db.close() }
    return
  }
  if (command === 'export' && extra === undefined) {
    const store = openProject(path,true)
    try {
      store.db.exec('BEGIN')
      console.log(JSON.stringify({ project: store.project, version }))
      for (const row of store.db.prepare('SELECT id,kind,recorded_at,payload FROM records ORDER BY seq').iterate()) {
        const { payload, ...record } = row
        console.log(JSON.stringify({ ...record, ...JSON.parse(String(payload)) }))
      }
    } finally { store.db.close() }
    return
  }
  throw new Error(usage)
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : 'Research MCP startup failed')
  process.exitCode = 1
})
