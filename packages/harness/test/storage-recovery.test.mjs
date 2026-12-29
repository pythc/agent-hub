import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { Worker } from 'node:worker_threads'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { SqliteRunStore } from '../dist/index.js'

const moduleUrl = new URL('../dist/storage/sqlite.js', import.meta.url).href
function database(t) {
  const dir = mkdtempSync(join(tmpdir(), 'harness-store-recovery-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return join(dir, 'ledger.sqlite')
}
function makeCommand(id, text) {
  return { id, taskId: 'child', action: 'message', text }
}

test('control text including NUL and lone surrogates survives replay, with duplicate IDs still checked', (t) => {
  const filename = database(t)
  const owner = new SqliteRunStore(filename)
  const {
    run: { runId },
  } = owner.claim('p', 'req', 'cfg')
  owner.append('p', runId, { taskId: 'child', type: 'task.started', data: {} })
  const exact = 'head\0body\ud800tail'
  owner.command('p', runId, makeCommand('a', exact))
  owner.close()
  const reader = new SqliteRunStore(filename)
  t.after(() => reader.close())
  assert.deepEqual(reader.journal('p', runId).commands(), [makeCommand('a', exact)])
  reader.command('p', runId, makeCommand('a', exact))
  assert.throws(() => reader.command('p', runId, makeCommand('a', 'head')), /conflict/)
})

for (const version of [1, 2, 3, 4, 5, 6]) {
  test('upgrades v' + version + ' atomically, preserving original persisted receipts and controls', (t) => {
    const filename = database(t)
    const old = new SqliteRunStore(filename)
    const terminal = old.claim('p', 'complete', 'cfg').run.runId
    old.finish('p', terminal, 'completed', 'exact\0answer\ud800')
    const active = old.claim('p', 'open', 'cfg').run.runId
    old.append('p', active, { taskId: 'child', type: 'task.started', data: {} })
    old.close()
    const raw = new DatabaseSync(filename)
    raw.exec('DROP TABLE run_tails; DROP TABLE receipt_checks')
    if (version < 6) raw.exec('DROP TABLE original_bodies')
    if (version < 5) raw.exec('DROP TABLE session_terms; DROP TABLE session_index')
    if (version < 3) raw.exec('DROP TABLE session_turns; DROP TABLE sessions')
    if (version < 2) raw.exec('DROP TABLE commands; DROP TABLE checkpoints')
    else {
      raw
        .prepare('INSERT INTO commands(run_id,id,task_id,action,body) VALUES(?,?,?,?,?)')
        .run(active, 'legacy', 'child', 'message', version >= 4 ? JSON.stringify('old\0text "quoted"') : 'old\0text "quoted"')
      raw
        .prepare("INSERT INTO checkpoints(run_id,key,value) VALUES(?,'custom',?)")
        .run(active, '{"kept":true}')
    }
    raw.exec('PRAGMA user_version=' + version)
    raw.close()
    const migrated = new SqliteRunStore(filename)
    t.after(() => migrated.close())
    assert.equal(migrated.get('p', terminal).output, 'exact\0answer\ud800')
    assert.equal(migrated.events('p', terminal).length, 2)
    if (version === 1) assert.throws(() => migrated.takeOver('p', 'open', 'cfg'), /no recoverable checkpoint/)
    else {
      assert.deepEqual(migrated.journal('p', active).read('custom'), { kept: true })
      assert.deepEqual(migrated.journal('p', active).commands(), [
        makeCommand('legacy', 'old\0text "quoted"'),
      ])
      migrated.command('p', active, makeCommand('legacy', 'old\0text "quoted"'))
    }
    migrated.command('p', active, makeCommand('new', 'new\0text'))
    assert.deepEqual(migrated.journal('p', active).commands().at(-1), makeCommand('new', 'new\0text'))
    const probe = new DatabaseSync(filename)
    assert.equal(probe.prepare('PRAGMA user_version').get().user_version, 7)
    probe.close()
  })
}

test('failed migration rolls back the version and all partially-created tables', (t) => {
  const filename = database(t)
  const first = new SqliteRunStore(filename)
  first.close()
  const fixture = new DatabaseSync(filename)
  fixture.exec('DROP TABLE session_turns; DROP TABLE sessions; DROP TABLE checkpoints; PRAGMA user_version=1')
  fixture.close()
  assert.throws(() => new SqliteRunStore(filename), /commands already exists/)
  const probe = new DatabaseSync(filename)
  t.after(() => probe.close())
  assert.equal(probe.prepare('PRAGMA user_version').get().user_version, 1)
  assert.equal(probe.prepare("SELECT 1 FROM sqlite_schema WHERE name='checkpoints'").get(), undefined)
})

test('four independent SQLite writers racing to adopt a dead writer admit exactly one resume', async (t) => {
  const filename = database(t)
  const init = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      'import {SqliteRunStore} from ' +
        JSON.stringify(moduleUrl) +
        '; const s=new SqliteRunStore(process.argv[1]); console.log(s.claim("p","one","cfg").run.runId);',
      filename,
    ],
    { encoding: 'utf8' },
  )
  assert.equal(init.status, 0, init.stderr)
  const id = init.stdout.trim()
  const script = `const {workerData,parentPort}=require('node:worker_threads');
    (async()=>{ const {SqliteRunStore}=await import(workerData.url); const s=new SqliteRunStore(workerData.file);
      parentPort.postMessage('ready'); parentPort.once('message',()=>{
        try {parentPort.postMessage({fresh:s.takeOver('p','one','cfg').fresh})}
        catch(e){parentPort.postMessage({error:e.message})} finally{s.close()}
      });
    })()`
  const workers = Array.from(
    { length: 4 },
    () => new Worker(script, { eval: true, workerData: { url: moduleUrl, file: filename } }),
  )
  t.after(async () => Promise.all(workers.map((w) => w.terminate())))
  await Promise.all(workers.map((w) => once(w, 'message')))
  const done = workers.map((w) => once(w, 'message').then(([msg]) => msg))
  for (const worker of workers) worker.postMessage('go')
  const replies = await Promise.all(done)
  assert.equal(replies.filter((r) => r.fresh).length, 1)
  assert.equal(replies.filter((r) => r.error?.includes('Prior writer is live')).length, 3)
  const observer = new SqliteRunStore(filename)
  t.after(() => observer.close())
  assert.equal(observer.events('p', id).filter((e) => e.type === 'run.resumed').length, 1)
  assert.equal(observer.journal('p', id).read('attempt/' + id), undefined)
  assert.throws(() => observer.takeOver('p', 'one', 'wrong'), /different request/)
  assert.throws(() => observer.takeOver('p', 'typo', 'cfg'), /No prior run/)
  assert.equal(observer.claim('p', 'typo', 'cfg').fresh, true)
})

function stoppedWriter(t) {
  const filename = database(t)
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { SqliteRunStore } from ` + JSON.stringify(moduleUrl) + `
    const store = new SqliteRunStore(process.argv[1])
    const { run: { runId } } = store.claim('p','one','cfg')
    const journal = store.journal('p',runId)
    journal.put('join/parent/1',{ reports: [{ taskId: 'child', output: 'done' }] })
    journal.put('observed/parent/child',{ done: true })
    journal.put('tool/one',{ phase: 'started', effect: 'write', taskId: 'parent' },
      { taskId:'parent', type:'tool.started', data:{ operationId:'one' } })
    journal.put('tool/one',{ phase: 'done', content: 'saved', effect: 'write', taskId: 'parent' },
      { taskId:'parent', type:'tool.completed', data:{ operationId:'one' } })
    process.exit(73)
  `, filename], { encoding: 'utf8' })
  assert.equal(child.status, 73, child.stderr)
  const db=new DatabaseSync(filename)
  const id=db.prepare('SELECT id FROM runs').get().id
  const store=new SqliteRunStore(filename)
  t.after(()=>{store.close();db.close()})
  return {db,id,store}
}

for(const damage of ['missing','malformed']){
  test('restores one '+damage+' final event with the original sequence, before takeover', t=>{
    const {db,id,store}=stoppedWriter(t)
    const expected=store.events('p',id)
    db.exec(damage==='missing'?'DELETE FROM events WHERE sequence=3':
      "PRAGMA ignore_check_constraints=ON; UPDATE events SET data='{' WHERE sequence=3")
    assert.throws(()=>store.takeOver('other','one','cfg'),/No prior run/)
    assert.throws(()=>store.takeOver('p','one','other'),/different request/)
    assert.equal(store.takeOver('p','one','cfg').fresh,true)
    const events=store.events('p',id)
    assert.deepEqual(events.slice(0,3),expected)
    assert.equal(events[3].type,'run.resumed')
    assert.equal(store.journal('p',id).read('tool/one').content,'saved')
    assert.equal(store.journal('p',id).read('observed/parent/child').done,true)
  })
}

for(const [name,sql,error] of [
  ['lost write',"DELETE FROM checkpoints WHERE key='tool/one'",/Missing recovery receipt/],
  ['lost join',"DELETE FROM checkpoints WHERE key='join/parent/1'",/Missing recovery receipt/],
  ['stale consumption',"UPDATE checkpoints SET value='{}' WHERE key LIKE 'observed/%'",/receipt mismatch/],
  ['internal gap','DELETE FROM events WHERE sequence=2',/journal gap/],
  ['conflicting event',"UPDATE events SET data='{}' WHERE sequence=3",/Conflicting/],
  ['damaged head',"UPDATE run_tails SET body='{}'",/Damaged/],
  ['lost head','DELETE FROM run_tails',/Missing recovery head/],
]){
  test('refuses takeover without replacing the writer on '+name,t=>{
    const {db,store}=stoppedWriter(t)
    const before=db.prepare('SELECT writer FROM runs').get()
    db.exec(sql)
    assert.throws(()=>store.takeOver('p','one','cfg'),error)
    assert.deepEqual(db.prepare('SELECT writer FROM runs').get(),before)
    assert.equal(db.prepare("SELECT 1 FROM events WHERE type='run.resumed'").get(),undefined)
  })
}

test('failed tail publication rolls back event and receipt, leaving the write unresolved', t => {
  const filename = database(t)
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { DatabaseSync } from 'node:sqlite'
    import { SqliteRunStore } from ` + JSON.stringify(moduleUrl) + `
    const store = new SqliteRunStore(process.argv[1])
    const db = new DatabaseSync(process.argv[1])
    const {run:{runId}} = store.claim('p','one','cfg')
    const j = store.journal('p',runId)
    const intent = {taskId:'parent',phase:'started',effect:'write'}
    j.put('tool/a',intent,{taskId:'parent',type:'tool.started',data:{operationId:'a'}})
    db.exec("CREATE TRIGGER fail BEFORE INSERT ON run_tails BEGIN SELECT RAISE(ABORT,'reject head'); END")
    try {
      j.put('tool/a',{...intent,phase:'done'},{taskId:'parent',type:'tool.completed',data:{operationId:'a'}})
    } catch (error) {
      if (error.message.includes('reject head')) process.exit(73)
      throw error
    }
  `, filename], { encoding: 'utf8' })
  assert.equal(child.status, 73, child.stderr)
  const db = new DatabaseSync(filename)
  assert.equal(db.prepare('SELECT sequence FROM run_tails').get().sequence, 2)
  db.exec('DROP TRIGGER fail')
  db.close()
  const resumed = new SqliteRunStore(filename)
  t.after(() => resumed.close())
  const { run } = resumed.takeOver('p', 'one', 'cfg')
  assert.deepEqual(resumed.journal('p',run.runId).read('tool/a'), {taskId:'parent',phase:'started',effect:'write'})
  assert.deepEqual(resumed.events('p',run.runId).map(e=>e.type), ['run.started','tool.started','run.resumed'])
})

test('migration failure leaves v6 data and user_version intact', t => {
  const filename = database(t)
  const old = new SqliteRunStore(filename)
  const { run } = old.claim('p','old','cfg')
  old.journal('p',run.runId).put('tool/a', { phase:'done', content:'saved' })
  old.close()
  const db = new DatabaseSync(filename)
  t.after(() => db.close())
  db.exec('DROP TABLE receipt_checks; DROP TABLE run_tails; CREATE TABLE receipt_checks(x); PRAGMA user_version=6')
  assert.throws(() => new SqliteRunStore(filename), /receipt_checks/)
  assert.equal(db.prepare('PRAGMA user_version').get().user_version,6)
  assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='run_tails'").get(),undefined)
  db.exec('DROP TABLE receipt_checks')
  const upgraded = new SqliteRunStore(filename)
  t.after(() => upgraded.close())
  assert.equal(upgraded.journal('p',run.runId).read('tool/a').content,'saved')
  assert.equal(db.prepare('SELECT count(*) AS n FROM receipt_checks').get().n,1)
})
