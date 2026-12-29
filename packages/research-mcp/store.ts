import { createHash, randomUUID } from 'node:crypto'
import { closeSync, openSync, statSync } from 'node:fs'
import { backup, DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { cases, handoff, trial, type Trial } from './schema.ts'
import type { Protocol, Run, Read, Compare, Candidate, Snapshot, Idea, Note } from './schema.ts'

export class ResearchError extends Error {}

export const version = 3
const application = 0x52504c42 // RPLB
const recordsLayout = `
  CREATE TABLE records (
    seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('protocol','run','candidate','snapshot','idea','note')),
    request_id TEXT UNIQUE NOT NULL, recorded_at TEXT NOT NULL,
    payload TEXT NOT NULL CHECK(json_valid(payload)),
    protocol_id TEXT REFERENCES records(id),
    previous_id TEXT REFERENCES records(id),
    prior_run_id TEXT REFERENCES records(id),
    corrects_id TEXT UNIQUE REFERENCES records(id)
  ) STRICT;
  CREATE INDEX protocol_runs ON records(protocol_id,seq);
  CREATE INDEX versions ON records(previous_id,seq);
  CREATE INDEX attempts ON records(prior_run_id,seq);
  CREATE TABLE links (
    child TEXT NOT NULL REFERENCES records(id),
    parent TEXT NOT NULL REFERENCES records(id),
    rel TEXT NOT NULL CHECK(rel IN ('source','snapshot','candidate','parent','idea','evidence','supersedes')),
    PRIMARY KEY (child,parent)
  ) STRICT;
  CREATE INDEX by_parent ON links(parent);
  CREATE UNIQUE INDEX one_candidate_per_run ON links(child) WHERE rel='candidate';
  CREATE UNIQUE INDEX one_revision_per_note ON links(parent) WHERE rel='supersedes';
`
const chunksLayout = `
  CREATE TABLE chunks (
    snapshot TEXT NOT NULL REFERENCES records(id), file INTEGER NOT NULL,
    part INTEGER NOT NULL, content BLOB NOT NULL, PRIMARY KEY(snapshot,file,part)
  ) STRICT, WITHOUT ROWID;
`

export function reserve(path: string) {
  closeSync(openSync(path, 'wx', 0o600))
}

export function initialize(path: string, name: string) {
  if (!name.trim() || name.length > 160) throw new ResearchError('Provide a project name of 1–160 characters')
  reserve(path)
  const db = new DatabaseSync(path)
  try {
    db.exec(`BEGIN IMMEDIATE; PRAGMA application_id=${application}; PRAGMA user_version=${version}; CREATE TABLE project (id TEXT PRIMARY KEY, name TEXT NOT NULL) STRICT; ${recordsLayout} ${chunksLayout}`)
    db.prepare('INSERT INTO project VALUES (?,?)').run(randomUUID(), name)
    db.exec('COMMIT')
  } finally {
    db.close()
  }
}

function checkVersion(db: DatabaseSync, expected = [version]) {
  const app = db.prepare('PRAGMA application_id').get()?.application_id
  const actual = db.prepare('PRAGMA user_version').get()?.user_version
  if (app === application && (actual === 1 || actual === 2) && expected.includes(version))
    throw new ResearchError('This project version is unsupported. Stop writers and run upgrade DB NEW_DB to migrate a copy.')
  if (app !== application || typeof actual !== 'number' || !expected.includes(actual))
    throw new ResearchError('Unknown database or unsupported project version')
  return actual
}

// Always migrate a new backup. The earlier file remains usable by the previous release.
export async function upgrade(source: string, destination: string) {
  const old = new DatabaseSync(source,{readOnly:true})
  let previous: number
  try {
    previous = checkVersion(old,[1,2])
    reserve(destination)
    await backup(old,destination)
  } finally { old.close() }
  const db = new DatabaseSync(destination)
  try {
    checkVersion(db,[previous])
    // Leave v2 chunks in place. While renaming records, preserve the chunks FK target 'records'.
    // This is a private migration connection on the new copy only.
    db.exec(`PRAGMA foreign_keys=OFF;
      PRAGMA legacy_alter_table=ON;
      BEGIN IMMEDIATE;
      ${previous === 2 ? 'DROP INDEX by_parent; DROP INDEX one_candidate_per_run; ALTER TABLE links RENAME TO old_links;' : ''}
      DROP INDEX protocol_runs;
      DROP INDEX versions;
      DROP INDEX attempts;
      ALTER TABLE records RENAME TO legacy;
      ${recordsLayout}
      INSERT INTO records SELECT * FROM legacy;
      ${previous === 2 ? 'INSERT INTO links SELECT * FROM old_links; DROP TABLE old_links;' : chunksLayout}
      DROP TABLE legacy;
      PRAGMA user_version=${version};`)
    if (db.prepare('PRAGMA foreign_key_list(chunks)').get()?.table !== 'records' ||
        db.prepare('PRAGMA foreign_key_check').get() ||
        db.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok')
      throw new ResearchError('Invalid migrated project')
    db.exec('COMMIT')
  } finally { db.close() }
}

export function openProject(path: string, readOnly = false) {
  if (!statSync(path).isFile()) throw new ResearchError('Expected a project database')
  const db = new DatabaseSync(path, { readOnly })
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF')
    checkVersion(db)
    return new ResearchStore(db, readOnly)
  } catch (error) {
    db.close()
    throw error
  }
}

type Entry = Protocol | Run | Candidate | Idea | Note

function recordKind(data: Entry | Snapshot) {
  if ('statement' in data) return 'idea'
  if ('interpretation' in data) return 'note'
  if ('outcome' in data) return 'run'
  if ('metric' in data) return 'protocol'
  if ('files' in data) return 'snapshot'
  return 'candidate'
}

type Row = {
  seq: number, id: string, kind: ReturnType<typeof recordKind>, request_id: string,
  recorded_at: string, payload: string, candidate_id: string | null, corrected_by: string | null, superseded_by: string | null, corrections: string | null
}

const select = `SELECT r.seq,r.id,r.kind,r.request_id,r.recorded_at,r.payload,
  (SELECT parent FROM links WHERE child=r.id AND rel='candidate') AS candidate_id,
  (SELECT id FROM records WHERE corrects_id=r.id) AS corrected_by,
  CASE WHEN r.kind='note' THEN (SELECT child FROM links WHERE parent=r.id AND rel='supersedes') END AS superseded_by,
  CASE WHEN r.kind='note' THEN (
    SELECT json_group_array(json_object('id',l.parent,'corrected_by',c.id))
    FROM links l JOIN records c ON c.corrects_id=l.parent
    WHERE l.child=r.id AND l.rel='evidence'
  ) END AS corrections FROM records r`

function present(row: Row, detail = false) {
  const data = JSON.parse(row.payload)
  const common = { id: row.id, kind: row.kind, recorded_at: row.recorded_at, corrected_by: row.corrected_by }
  if (row.candidate_id) data.candidate_id = row.candidate_id
  if (row.kind === 'idea') return { ...common, ...(detail ? data : {
    statement: data.statement.slice(0,240), parent_id: data.parent_id
  }) }
  if (row.kind === 'note') return {
    ...common, ...(detail ? data : {
      idea_id: data.idea_id, interpretation: data.interpretation.slice(0,240),
      evidence_count: data.evidence_ids.length, ...(data.handoff && {has_handoff:true}), supersedes_id: data.supersedes_id
    }),
    superseded_by: row.superseded_by, corrected_evidence: JSON.parse(row.corrections ?? '[]')
  }
  if (detail) return { ...common, ...data }
  if (row.kind === 'candidate' || row.kind === 'snapshot') return {
    ...common, label: data.label, version_ref: data.version_ref, change_set_id: data.change_set_id,
    snapshot_id: data.snapshot_id, source_ids: data.source_ids, file_count: data.files?.length,
    storage: row.kind === 'snapshot' || data.snapshot_id ? 'archived' : 'references_only'
  }
  if (row.kind === 'protocol') return {
    ...common, metric: data.metric, unit: data.unit, direction: data.direction,
    dataset: data.dataset.slice(0,120), split: data.split.slice(0,120), previous_id: data.previous_id
  }
  return {
    ...common, idea_id: data.idea_id, candidate_id: data.candidate_id, protocol_id: data.protocol_id, outcome: data.outcome, value: data.value,
    observation: data.observation.slice(0,240), prior_run_id: data.prior_run_id,
    corrects_id: data.corrects_id, evidence_count: data.evidence.length,
    ...(data.cases && {case_count:data.cases.length})
  }
}

// The aggregate measurement belongs to the protocol. Never infer it from a partial table.
function pairCases(base:Run,sample:Run,direction:Protocol['direction']){
  if(!base.cases || !sample.cases)return {reason:'missing_cases'}
  const left=new Map(base.cases.map(row=>[row.id,row]))
  const right=new Map(sample.cases.map(row=>[row.id,row]))
  const failures=(rows:NonNullable<Run['cases']>)=>rows.filter(row=>row.status!=='measured').length
  let shared=0,wins=0,ties=0,losses=0,timed=0,referenceMs=0,sampleMs=0
  for(const [id,a] of left){
    const b=right.get(id)
    if(!b)continue
    shared++
    if(a.status!=='measured' || b.status!=='measured')continue
    if(a.value===b.value)ties++
    else if(direction==='maximize' ? b.value!>a.value! : b.value!<a.value!)wins++
    else losses++
    if(a.elapsed_ms!==undefined && b.elapsed_ms!==undefined){
      timed++
      referenceMs+=(a.elapsed_ms-referenceMs)/timed
      sampleMs+=(b.elapsed_ms-sampleMs)/timed
    }
  }
  const paired=wins+ties+losses
  return {shared,paired,wins,ties,losses,failed_pairs:shared-paired,
    only_reference:left.size-shared,only_sample:right.size-shared,
    reference_failures:failures(base.cases),sample_failures:failures(sample.cases),
    timing:{paired:timed,reference_mean_ms:timed?referenceMs:null,sample_mean_ms:timed?sampleMs:null}}
}

type ProtocolFields = Omit<Protocol,'request_id'>
type Measurement = { row: Row; run: Run; protocol?: ProtocolFields }

function comparePair(base: Measurement, sample: Measurement, paired?: boolean) {
  const reasons: string[] = []
  if (base.row.corrected_by || sample.row.corrected_by) reasons.push('superseded')
  if (base.run.outcome !== 'measured' || sample.run.outcome !== 'measured') reasons.push('unmeasured')
  if (base.run.protocol_id !== sample.run.protocol_id) reasons.push('different_protocol')
  const fields = ['dataset','split','evaluator','metric','unit','direction','conditions'] as const
  const differences = fields.filter(key => sample.protocol?.[key] !== base.protocol?.[key])
  const delta = reasons.length ? null : sample.run.value! - base.run.value!
  if (delta !== null && !Number.isFinite(delta)) reasons.push('numeric_overflow')
  return { differences, reasons, delta: reasons.length ? null : delta,
    ...(paired && {paired:reasons.length || !base.protocol ? null : pairCases(base.run,sample.run,base.protocol.direction)}) }
}

// A case win is local evidence, never an estimate of the score of a
// hypothetical ensemble. Only count unique gains on fully observed IDs.
function caseContrasts(base:Measurement,samples:Measurement[],limit:number){
  if(!base.run.cases || !base.protocol || base.row.corrected_by || base.run.outcome!=='measured')return
  if(samples.some(s=>!s.run.cases || s.run.outcome!=='measured' || s.row.corrected_by ||
    s.run.protocol_id!==base.run.protocol_id))return
  const tables=samples.map(s=>new Map(s.run.cases!.map(v=>[v.id,v])))
  type Example={id:string;reference:number;value:number;gain:number}
  const details=samples.map(()=>({gains:[] as Example[],regressions:[] as Example[],unique:[] as Example[]}))
  const direction=base.protocol.direction==='maximize'?1:-1
  let complete=0,overflow=0
  for(const row of base.run.cases){
    if(row.status!=='measured')continue
    const reference=row.value!
    const values=tables.map(table=>table.get(row.id))
    const all=values.every(v=>v?.status==='measured')
    if(all)complete++
    const improves=values.map(v=>v?.status==='measured' && (direction===1?v.value!>reference:v.value!<reference))
    const unique=all && improves.filter(Boolean).length===1
    for(const [i,v] of values.entries()){
      if(v?.status!=='measured' || v.value===reference)continue
      const value=v.value!,gain=direction*(value-reference)
      if(!Number.isFinite(gain)){overflow++;continue}
      const example={id:row.id,reference,value,gain}
      const summary=details[i]!
      if(gain>0){
        summary.gains.push(example)
        if(unique)summary.unique.push(example)
      }else summary.regressions.push(example)
    }
  }
  const top=(v:Example[])=>v.sort((a,b)=>Math.abs(b.gain)-Math.abs(a.gain)).slice(0,limit)
  return {complete_cases:complete,overflow_pairs:overflow,
    by_run:details.map((v,i)=>({id:samples[i]!.row.id,gains:top(v.gains),regressions:top(v.regressions),
      ...(samples.length>1 && {unique_count:v.unique.length,unique:top(v.unique)})}))}
}

function handoffPair(base: Measurement, sample: Measurement, paired: boolean) {
  const comparison = comparePair(base,sample,paired)
  const pairs = comparison.paired
  if (pairs && ('paired' in pairs
    ? pairs.only_reference || pairs.only_sample || pairs.failed_pairs
    : !!base.run.cases !== !!sample.run.cases)) comparison.reasons.push('partial_coverage')
  return comparison
}

// Start from watched identities and their actual measurement links. Do not
// subscribe to every run using the same protocol or to a candidate's parents.
// Follow only explicit correction/revision edges, including across pages.
// UNION deduplicates overlapping paths before grouping by the replacement.
const changeQuery = `WITH RECURSIVE
  watched(id) AS (SELECT value FROM json_each(?)),
  roots(watched,id) AS (
    SELECT id,id FROM watched
    UNION ALL SELECT child,parent FROM links JOIN watched ON child=watched.id WHERE rel='evidence'
    UNION ALL SELECT parent,child FROM links JOIN watched ON parent=watched.id WHERE rel='candidate'
  ),
  trace(watched,id,replaced) AS (
    SELECT watched,id,NULL FROM roots
    UNION SELECT t.watched,r.id,r.corrects_id FROM trace t JOIN records r ON r.corrects_id=t.id
    UNION SELECT t.watched,l.child,l.parent FROM trace t JOIN links l ON l.parent=t.id AND l.rel='supersedes'
  )
  SELECT r.seq,r.id,r.kind,t.replaced,json_group_array(t.watched ORDER BY t.watched) AS affected
  FROM trace t JOIN records r ON r.id=t.id
  WHERE t.replaced IS NOT NULL AND r.seq>?
  GROUP BY r.seq ORDER BY r.seq LIMIT ?`

type Position = Pick<Row,'seq'|'id'>
type ChangeRow = Position & {kind:'note'|'run'; replaced:string; affected:string}
type ChangeWatch = {ids:string[];source:string;cursor:string}
type Changes = {
  source:string; cursor:string; reset:boolean; more:boolean
  events:{id:string;kind:'note_revised'|'run_corrected';affected:string[];replaced:string;replacement:string}[]
}
type RecordView = ReturnType<typeof present>
type Details = {record:RecordView; changeWatch?:ChangeWatch}
type Page = {records:RecordView[]; next_cursor:string|null; changeWatch?:ChangeWatch}

// A cursor is a read position, not an authorization token. Bind it to this
// project, the selection and a record UUID so a restored fork can be detected.
function changeCursor(source:string, ids:string[], row:Position){
  const anchor=createHash('sha256').update(JSON.stringify([ids,row.id])).digest('base64url').slice(0,22)
  return 'v1.'+source+'.'+row.seq+'.'+anchor
}

export class ResearchStore {
  readonly db: DatabaseSync
  readonly readOnly: boolean
  readonly project: { id: string, name: string }
  constructor(db: DatabaseSync, readOnly: boolean) {
    this.db = db
    this.readOnly = readOnly
    const project = db.prepare('SELECT id,name FROM project').all()
    if (project.length !== 1) throw new ResearchError('Expected one research project')
    this.project = project[0] as { id: string, name: string }
  }

  private transaction<T>(write: boolean, operation: () => T): T {
    if (write && this.readOnly) throw new ResearchError('Project is read-only')
    this.db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN')
    try {
      // A second process may have upgraded the file since this connection opened.
      checkVersion(this.db)
      const result = operation()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      throw error
    }
  }

  private lookup(id: string, kind?: Row['kind'], byRequest = false) {
    const row = this.db.prepare(select + (byRequest ? ' WHERE r.request_id=?' : ' WHERE r.id=?')).get(id) as Row | undefined
    if (!row || (kind && row.kind !== kind)) throw new ResearchError('No matching ' + (kind ?? 'record') + ' in this project: ' + id)
    return row
  }

  snapshotFor(candidateId: string) {
    return this.transaction(false, () => {
      const candidate: Candidate = JSON.parse(this.lookup(candidateId,'candidate').payload)
      if (!candidate.snapshot_id) throw new ResearchError('References only. No archived files for this candidate.')
      const row = this.lookup(candidate.snapshot_id,'snapshot')
      const manifest: Snapshot = JSON.parse(row.payload)
      this.checkBinding(candidate,manifest)
      return { id: row.id, manifest }
    })
  }

  private checkBinding(candidate: Candidate, manifest: Snapshot) {
    if (candidate.version_ref !== manifest.version_ref || candidate.change_set_id !== manifest.change_set_id)
      throw new ResearchError('Candidate version or change set does not match the snapshot')
  }

  append(data: Entry) {
    if ('host_evaluation' in data) throw new ResearchError('Reserved host field')
    return this.insert(data)
  }

  stage(data: Snapshot, storeFiles: (id: string) => void) {
    return this.insert(data,storeFiles)
  }

  // Resolve reverse candidate links as well as run.candidate_id. The same transaction
  // validates, canonicalizes and writes every edge. No file or report is opened.
  private noteWithLinks(note: Note) {
    const ids = note.evidence_ids ?? []
    if (new Set(ids).size !== ids.length) throw new ResearchError('Duplicate evidence ID')
    const evidence = new Set(ids)
    if (note.handoff) {
      const parsed = handoff.safeParse(note.handoff)
      if (!parsed.success) throw new ResearchError('Invalid candidate handoff')
      const {candidate_id, run_id, reference_id, counterexample_ids = []} = parsed.data
      const runs = [run_id, ...(reference_id ? [reference_id] : []), ...counterexample_ids]
      if (new Set(runs).size !== runs.length) throw new ResearchError('Duplicate run in handoff')
      for (const id of runs) {
        const row = this.lookup(id,'run')
        if (id === run_id && row.candidate_id !== candidate_id)
          throw new ResearchError('Run does not belong to the specified candidate')
        if (id === reference_id && !row.candidate_id)
          throw new ResearchError('Reference run must be linked to a candidate')
        evidence.add(id)
        // A counterexample may acquire a candidate later. Never change a retried write.
        if (row.candidate_id && (id === run_id || id === reference_id)) evidence.add(row.candidate_id)
        const run: Run = JSON.parse(row.payload)
        if (run.protocol_id) evidence.add(run.protocol_id)
      }
    }
    return {...note, evidence_ids:[...evidence]}
  }

  recordTrial(input: Trial) { return this.saveTrial(input,false) }

  // For an authorized in-process evaluator only. Never register this method
  // as an MCP tool. The stamp describes the source, not a verdict or an approval.
  recordEvaluation(input: Trial) { return this.saveTrial(input,true) }

  private saveTrial(input: Trial, host: boolean) {
    const {request_id,candidate,protocol,measurement}=trial.parse(input)
    const key=(tag:string,body:unknown)=>tag+'-'+createHash('sha256').update(JSON.stringify(body)).digest('hex')
    return this.transaction(true,()=>{
      const protocol_id=typeof protocol==='string' ? protocol :
        this.insertRow({...protocol,request_id:key('protocol',protocol)}).id
      const candidate_id=this.insertRow({...candidate,request_id:key('candidate',candidate)}).id
      const saved=this.insertRow({...measurement,candidate_id,protocol_id,request_id,...(host && {host_evaluation:true})})
      return {...saved,candidate_id,protocol_id}
    })
  }

  private insert(input: Entry | Snapshot, storeFiles?: (id: string) => void) {
    return this.transaction(true, () => this.insertRow(input,storeFiles))
  }

  private insertRow(input: Entry | Snapshot, storeFiles?: (id: string) => void) {
    const data = 'interpretation' in input ? this.noteWithLinks(input) : input
    const isRun = 'outcome' in data
    const kind = recordKind(data)
    const existing = this.db.prepare(select + ' WHERE r.request_id=?').get(data.request_id) as Row | undefined
    if (existing) {
      if (existing.kind !== kind || !isDeepStrictEqual(JSON.parse(existing.payload), JSON.parse(JSON.stringify(data))))
        throw new ResearchError('request_id already used for a different write')
      return { id: existing.id, recorded_at: existing.recorded_at, replayed: true }
    }
    if ('idea_id' in data && data.idea_id) this.lookup(data.idea_id,'idea')
    if ('statement' in data) {
      if (data.parent_id) this.lookup(data.parent_id,'idea')
    } else if ('interpretation' in data) {
      if (!data.evidence_ids.length || data.evidence_ids.length > 50)
        throw new ResearchError('Expected 1 to 50 evidence IDs')
      for (const evidence of data.evidence_ids) {
        const record = this.lookup(evidence)
        if (record.kind === 'note' || record.kind === 'idea')
          throw new ResearchError('Evidence must be a run, candidate, snapshot or protocol')
      }
      if (data.supersedes_id) {
        const old = this.lookup(data.supersedes_id,'note')
        if (old.superseded_by) throw new ResearchError('Note already revised by ' + old.superseded_by)
        if (JSON.parse(old.payload).idea_id !== data.idea_id)
          throw new ResearchError('Revisions must keep the original note scope')
      }
    } else if (isRun) {
      if (data.cases){
        if(!data.protocol_id)throw new ResearchError('Case measurements require protocol_id')
        if(!cases.safeParse(data.cases).success)throw new ResearchError('Invalid or duplicate cases')
      }
      if (data.outcome === 'measured' && (!data.protocol_id || !Number.isFinite(data.value)))
        throw new ResearchError('A measurement requires protocol_id and a finite value')
      if (data.outcome !== 'measured' && data.value !== undefined)
        throw new ResearchError('Only measured outcomes may have a value')
      if (data.protocol_id) this.lookup(data.protocol_id, 'protocol')
      if (data.prior_run_id) this.lookup(data.prior_run_id, 'run')
      if (data.corrects_id && this.lookup(data.corrects_id, 'run').corrected_by)
        throw new ResearchError('Already corrected. Read the replacement before making a further correction.')
      if (data.candidate_id) this.lookup(data.candidate_id,'candidate')
    } else if ('metric' in data) {
      if (data.previous_id) this.lookup(data.previous_id, 'protocol')
    } else if (!('files' in data)) {
      if (data.snapshot_id) this.checkBinding(data,JSON.parse(this.lookup(data.snapshot_id,'snapshot').payload))
      for (const parent of data.source_ids ?? []) this.lookup(parent,'candidate')
      for (const run of data.run_ids ?? []) {
        if (this.lookup(run,'run').candidate_id) throw new ResearchError('Run already linked to a candidate')
      }
      for (const ids of [data.source_ids,data.run_ids]) {
        if (ids && new Set(ids).size !== ids.length) throw new ResearchError('Duplicate linked ID')
      }
    }

    const id = kind[0]!.toUpperCase() + '-' + randomUUID()
    const recorded_at = new Date().toISOString()
    this.db.prepare(`INSERT INTO records
      (id,kind,request_id,recorded_at,payload,protocol_id,previous_id,prior_run_id,corrects_id)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(
      id, kind, data.request_id, recorded_at, JSON.stringify(data),
      isRun ? data.protocol_id ?? null : null, 'metric' in data ? data.previous_id ?? null : null,
      isRun ? data.prior_run_id ?? null : null, isRun ? data.corrects_id ?? null : null
    )
    const link = this.db.prepare('INSERT INTO links(child,parent,rel) VALUES (?,?,?)')
    if ('parent_id' in data && data.parent_id) link.run(id,data.parent_id,'parent')
    if ('idea_id' in data && data.idea_id) link.run(id,data.idea_id,'idea')
    if ('interpretation' in data) {
      for (const evidence of data.evidence_ids) link.run(id,evidence,'evidence')
      if (data.supersedes_id) link.run(id,data.supersedes_id,'supersedes')
    }
    if (isRun && data.candidate_id) link.run(id,data.candidate_id,'candidate')
    if ('label' in data && !('files' in data)) {
      if (data.snapshot_id) link.run(id,data.snapshot_id,'snapshot')
      for (const parent of data.source_ids ?? []) link.run(id,parent,'source')
      for (const run of data.run_ids ?? []) link.run(run,id,'candidate')
    }
    storeFiles?.(id)
    return { id, recorded_at, replayed: false }
  }

  private head(){
    // Each caller has already resolved at least one record in this transaction.
    return this.db.prepare('SELECT seq,id FROM records ORDER BY seq DESC LIMIT 1').get() as Position
  }

  private changeWatch(enabled:boolean|undefined, rows:Row[]){
    if(!enabled)return {}
    const ids=[...new Set(rows.filter(row=>
      ['run','note','candidate'].includes(row.kind) && !row.corrected_by && !row.superseded_by &&
      !JSON.parse(row.corrections ?? '[]').length
    ).map(row=>row.id))].sort()
    if(!ids.length)return {}
    const source=this.project.id
    return {changeWatch:{ids,source,cursor:changeCursor(source,ids,this.head())}}
  }

  private changes(query:Read):Changes{
    if(!query.ids?.length || query.ids.length>64 || query.id || query.kind || query.request_id || query.watch ||
       new Set(query.ids).size!==query.ids.length)
      throw new ResearchError('Changes takes 1–64 distinct ids with optional cursor and limit')
    const ids=[...query.ids].sort()
    const source=this.project.id
    const snapshot=JSON.stringify(ids)
    const valid=this.db.prepare(`SELECT count(*) AS n FROM records
      WHERE kind IN ('note','run','candidate') AND id IN (SELECT value FROM json_each(?))`).get(snapshot)
    if(valid?.n!==ids.length)throw new ResearchError('Expected run, candidate or note IDs in this project')
    const head=this.head()
    let after=0
    if(query.cursor){
      const parts=query.cursor.split('.')
      if(parts[0]==='v1' && parts[1]!==source)throw new ResearchError('Cursor belongs to a different project')
      const seq=Number(parts[2])
      if(Number.isSafeInteger(seq) && seq>0 && seq<=head.seq){
        const row=seq===head.seq ? head : this.db.prepare('SELECT id,seq FROM records WHERE seq=?').get(seq) as Position|undefined
        if(row && changeCursor(source,ids,row)===query.cursor)after=seq
      }
    }
    const limit=query.limit??10
    if(!Number.isInteger(limit)||limit<1||limit>50)throw new ResearchError('Expected limit 1–50')
    const rows=after===head.seq?[]:this.db.prepare(changeQuery).all(snapshot,after,limit+1) as ChangeRow[]
    // Advance past unrelated writes only after exhausting the relevant rows.
    const more=rows.length>limit
    const cursor=changeCursor(source,ids,more?rows[limit-1]!:head)
    const events: Changes['events']=rows.slice(0,limit).map(row=>({
      id:row.id,kind:row.kind==='run'?'run_corrected':'note_revised',affected:JSON.parse(row.affected) as string[],
      replaced:row.replaced,replacement:row.id
    }))
    return {source,cursor,reset:after===0,more,events}
  }

  read(query:Read & {view:'changes'}):{changes:Changes}
  read(query:Read & {view:'detail'}):Details
  read(query:Read & {view:'summary'|'related'|'handoffs'}):Page
  read(query:Read):Details|Page|{changes:Changes}
  read(query:Read):Details|Page|{changes:Changes} {
    return this.transaction(false, () => {
      if(query.view==='changes')return {changes:this.changes(query)}
      if(query.ids || query.watch && query.view!=='detail' && query.view!=='handoffs')
        throw new ResearchError('ids requires changes. watch is available on detail or handoffs.')
      if (query.view === 'detail') {
        if (!!query.id === !!query.request_id || query.limit || query.cursor || query.kind)
          throw new ResearchError('Detail takes one id or request_id and no filters')
        const row=this.lookup(query.id ?? query.request_id!, undefined, !!query.request_id)
        return { record: present(row,true), ...this.changeWatch(query.watch,[row]) }
      }
      const handoffs = query.view === 'handoffs'
      if (handoffs && (query.kind || query.request_id))
        throw new ResearchError('Handoffs takes optional id, cursor and limit only')
      if (!handoffs && (query.request_id || (query.view === 'related') !== !!query.id))
        throw new ResearchError('Related requires id. Summary takes no id. request_id is for detail.')
      const where: string[] = []
      const params: (number | string)[] = []
      if (handoffs) {
        where.push("r.kind='note' AND json_type(r.payload,'$.handoff')='object'")
        if (query.id) {
          const row = this.lookup(query.id)
          where.push("(r.id=? OR r.id IN (SELECT child FROM links WHERE parent=? AND rel IN ('evidence','idea')))")
          params.push(row.id,row.id)
        }
      }
      if (query.kind) {
        where.push('r.kind=?')
        params.push(query.kind)
      }
      if (query.cursor) {
        where.push('r.seq<?')
        params.push(this.lookup(query.cursor).seq)
      }
      if (!handoffs && query.id) {
        const row = this.lookup(query.id)
        where.push(`(r.protocol_id=? OR r.previous_id=? OR r.prior_run_id=? OR r.corrects_id=? OR
          r.id IN (SELECT parent FROM links WHERE child=? UNION SELECT child FROM links WHERE parent=?
          UNION SELECT protocol_id FROM records WHERE id=? UNION SELECT previous_id FROM records WHERE id=?
          UNION SELECT prior_run_id FROM records WHERE id=? UNION SELECT corrects_id FROM records WHERE id=?))`)
        params.push(...Array<string>(10).fill(row.id))
      }
      const limit = handoffs ? Math.min(query.limit ?? 5, 10) : query.limit ?? 10
      const rows = this.db.prepare(select + (where.length ? ' WHERE ' + where.join(' AND ') : '') +
        ' ORDER BY r.seq DESC LIMIT ?').all(...params, limit + 1) as Row[]
      const page=rows.slice(0,limit)
      return { records: page.map(row => handoffs ? this.handoffSummary(row,query.id===row.id) : present(row)),
        ...this.changeWatch(query.watch,page),
        next_cursor: rows.length > limit ? rows[limit-1]!.id : null }
    })
  }

  private measurement(id: string, protocols: Map<string,ProtocolFields>): Measurement {
    const row = this.lookup(id,'run')
    const run: Run = JSON.parse(row.payload)
    if (!run.protocol_id) return {row,run}
    if (!protocols.has(run.protocol_id)) {
      const {request_id,...description} = JSON.parse(this.lookup(run.protocol_id,'protocol').payload)
      protocols.set(run.protocol_id,description)
    }
    return {row,run,protocol:protocols.get(run.protocol_id)}
  }

  // The original run ID is on the enclosing handoff. Read only IDs along
  // explicit correction edges, never retries or other runs of the candidate.
  private followCorrections(original: Measurement, protocols: Map<string,ProtocolFields>) {
    if (!original.row.corrected_by) return {measurement:original}
    const chain = this.db.prepare(`WITH RECURSIVE replacements(id,depth) AS (
      SELECT id,1 FROM records WHERE corrects_id=?
      UNION ALL SELECT r.id,c.depth+1 FROM replacements c JOIN records r ON r.corrects_id=c.id
        WHERE c.depth<128
    ) SELECT id FROM replacements ORDER BY depth`).all(original.row.id) as {id:string}[]
    const last = this.measurement(chain.pop()!.id,protocols)
    // Keep short chains fully auditable. The first link is also available
    // in corrected_evidence and every intermediate run can be read by ID.
    const via = chain.slice(0,4).map(r=>r.id)
    return {measurement:last, ...(via.length && {via}),
      ...(chain.length>via.length && {omitted:chain.length-via.length})}
  }

  // All reads for a page share one SQLite snapshot. A handoff records a claim,
  // not verification. Only stored observations contribute a numerical delta.
  private handoffSummary(row: Row, exact: boolean) {
    const note: Note = JSON.parse(row.payload)
    const {run_id,reference_id,counterexample_ids,report_ref} = note.handoff!
    const clip = (text: string, max = 160) => text.length > max ? text.slice(0,max)+'…' : text
    const protocols = new Map<string,ProtocolFields>()
    const sample = this.measurement(run_id,protocols)
    const base = reference_id ? this.measurement(reference_id,protocols) : undefined
    const describe = ({row,run,protocol}: Measurement) => {
      const candidate: Candidate = JSON.parse(this.lookup(row.candidate_id!,'candidate').payload)
      return {
        run_id:row.id, candidate_id:row.candidate_id, version_ref:clip(candidate.version_ref),
        change_set_id:candidate.change_set_id, snapshot_id:candidate.snapshot_id,
        protocol_id:run.protocol_id, outcome:run.outcome, value:run.value,
        ...(protocol && {metric:clip(protocol.metric,80),unit:clip(protocol.unit,48),direction:protocol.direction})
      }
    }
    const summary = present(row)
    const reasons: string[] = []
    if (row.superseded_by) reasons.push('revised_note')
    if (summary.corrected_evidence.length) reasons.push('corrected_evidence')
    const stale = reasons.length > 0
    const comparison = base && handoffPair(base,sample,!stale)
    if (comparison) reasons.push(...comparison.reasons)

    // Only expand the selected handoff. Never reinterpret a revised note or
    // substitute a measurement from a different candidate into the claim.
    const current = () => {
      const right = this.followCorrections(sample,protocols)
      const left = base && this.followCorrections(base,protocols)
      const target = right.measurement
      const ref = left?.measurement
      if (target.row.corrected_by || ref?.row.corrected_by) return {
        delta:null, reasons:['chain_limit'],
        candidate_next:target.row.corrected_by, reference_next:ref?.row.corrected_by
      }
      const pair = ref && handoffPair(ref,target,true)
      const issues = pair ? pair.reasons : target.run.outcome==='measured' ? [] : ['unmeasured']
      if (target.row.id===ref?.row.id) issues.push('same_run')
      if (target.row.candidate_id!==sample.row.candidate_id || ref?.row.candidate_id!==base?.row.candidate_id)
        issues.push('candidate_changed')
      if (target.run.protocol_id!==sample.run.protocol_id || ref?.run.protocol_id!==base?.run.protocol_id)
        issues.push('protocol_changed')
      if (summary.corrected_evidence.some(({id}:{id:string})=>id!==run_id && id!==reference_id))
        issues.push('other_corrected_evidence')
      const common = !ref || ref.run.protocol_id===target.run.protocol_id
      const measure = ({measurement:{row,run},...trace}: typeof right) => ({
        run_id:row.id, value:run.value ?? null, ...trace,
        ...(run.outcome!=='measured' && {outcome:run.outcome}),
        ...(issues.includes('candidate_changed') && {candidate_id:row.candidate_id}),
        ...(!common && {protocol_id:run.protocol_id})
      })
      const p = common && target.protocol
      return {
        candidate:measure(right), reference:left && measure(left),
        ...(p && {protocol_id:target.run.protocol_id,metric:clip(p.metric,80),unit:clip(p.unit,48),direction:p.direction}),
        delta:issues.length ? null : pair?.delta ?? null, reasons:issues
      }
    }
    return {
      ...summary, limits:note.limits && clip(note.limits), report_ref, counterexample_ids,
      candidate:describe(sample), reference:base && describe(base),
      reasons, delta:reasons.length ? null : comparison?.delta ?? null,
      ...(comparison && {differences:comparison.differences, paired:comparison.paired ?? null}),
      ...(exact && !row.superseded_by && (sample.row.corrected_by || base?.row.corrected_by) && {current:current()})
    }
  }

  // Summarize other current host measurements for this exact candidate
  // and protocol. A repeated value does not imply independent replication.
  private contextFor({row,run}:Measurement) {
    const origin='host_evaluation' in run && run.host_evaluation===true ? 'host' : 'reported'
    if(!row.candidate_id)return {origin}
    const candidate:Candidate=JSON.parse(this.lookup(row.candidate_id,'candidate').payload)
    const version={candidate_id:row.candidate_id,version_ref:candidate.version_ref,source_ids:candidate.source_ids}
    if(!run.protocol_id || row.corrected_by)return {origin,version}
    const other_host_runs=this.db.prepare(`SELECT count(*) AS n,
      min(json_extract(r.payload,'$.value')) AS minimum, max(json_extract(r.payload,'$.value')) AS maximum
      FROM links l JOIN records r ON r.id=l.child
      WHERE l.parent=? AND l.rel='candidate' AND r.protocol_id=? AND r.id<>?
      AND json_extract(r.payload,'$.host_evaluation')=1 AND json_extract(r.payload,'$.outcome')='measured'
      AND NOT EXISTS (SELECT 1 FROM records c WHERE c.corrects_id=r.id)`)
      .get(row.candidate_id,run.protocol_id,row.id)
    return {origin,version,other_host_runs}
  }

  compare(query: Compare) {
    return this.transaction(false, () => {
      const protocols = new Map<string,ProtocolFields>()
      const base = this.measurement(query.reference_id,protocols)
      const watched = [base.row]
      if(query.focus!==undefined && (query.focus<1 || query.focus>8 || !Number.isInteger(query.focus) ||
          new Set([query.reference_id,...query.run_ids]).size!==query.run_ids.length+1))
        throw new ResearchError('Use distinct runs and focus from 1 through 8')
      const samples=query.run_ids.map(id=>this.measurement(id,protocols))
      const comparisons = samples.map(sample => {
        if (query.watch) watched.push(sample.row)
        const comparison=query.focus ? handoffPair(base,sample,true) : comparePair(base,sample,query.paired)
        const gain=comparison.delta==null || comparison.reasons.length ? null :
          comparison.delta===0 ? 0 : (base.protocol?.direction==='maximize' ? comparison.delta : -comparison.delta)
        return {...present(sample.row), ...comparison,
          ...(query.focus && {gain,context:this.contextFor(sample)})}
      })
      const contrasts=query.focus ? caseContrasts(base,samples,query.focus):undefined
      return { reference:{...present(base.row),...(query.focus && {context:this.contextFor(base)})},
        comparisons, protocols:Object.fromEntries(protocols),
        ...(query.focus && {contrasts:contrasts??null}),
        ...this.changeWatch(query.watch,watched) }
    })
  }
}
