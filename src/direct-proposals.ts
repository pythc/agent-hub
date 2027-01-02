import type { PinnedRead } from './connector-read-grants.ts'
import type { ChildInput, Materials } from './direct-turn-state.ts'
import type { WorkManager, WorkOwner } from './work.ts'
import { applyTextReplacements, createArtifactReader, planTextReplacements, patchMismatch, reviewProposal, type ArtifactPage } from '#roppo-harness'
import { z } from 'zod'
import { fileDigest, patchInput, validateEdit, type sourceText } from './direct-files.ts'

type Snapshot = Awaited<ReturnType<typeof sourceText>>
export type DirectFileProposal = {
  base?: Snapshot
  path: string
  revision: string
  batches: ReturnType<typeof planTextReplacements>[]
}

const proposalId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}[.][1-9][0-9]?$/
export const applyArtifactInput = z.object({ id: z.string().regex(proposalId) }).strict()
export const directArtifactReader = createArtifactReader(proposalId,
  'Single id defaults to changes. File offsets count Unicode characters.')

/** File versions belong to one assistant. Publish references only after its work item completes. */
export class AssistantPatches {
  private staged = new Map<string, { file: Snapshot; proposal: DirectFileProposal }>()
  private count = 0

  constructor(private readonly original: (path: string) => Snapshot) {}

  read(path: string) { return this.staged.get(path)?.file ?? this.original(path) }

  patch(args: unknown) {
    const { path, revision, edits } = patchInput.parse(args)
    const current = this.read(path)
    if (revision !== current.revision) throw patchMismatch(current.text, edits[0]!.oldText, 0, current.revision, 'revision-conflict')
    if (this.count >= 12) throw Error('Assistant patch limit reached')
    const ranges = current.revision === 'new'
      ? [{ at: 0, end: 0, text: validateEdit({ path, revision, edits }) }]
      : planTextReplacements(current.text, edits, current.revision)
    const text = applyTextReplacements(current.text, ranges)
    if (Buffer.byteLength(text) > 512 * 1024) throw Error('Proposed file exceeds 512 KiB')
    const next = fileDigest(text)
    const batches = [...(this.staged.get(path)?.proposal.batches ?? []), ranges]
    const staged = next !== this.original(path).revision
    if (!staged) this.staged.delete(path)
    else this.staged.set(path, { file: { path, revision: next, text }, proposal: { path, revision: next, batches } })
    this.count++
    return { staged, path, revision: next }
  }

  finish(jobId: string) {
    const proposals = Array.from(this.staged.values(), ({ proposal }) => proposal)
    return { proposals, artifacts: proposals.map(({ path }, i) => ({ id: jobId + '.' + (i + 1), path })) }
  }
}

export function reviewDirectProposal(id: string, source: Snapshot, proposal: DirectFileProposal, args: ArtifactPage) {
  const text = proposal.batches.reduce(applyTextReplacements, source.text)
  const result = reviewProposal({ id, path: source.path, baseRevision: source.revision, revision: proposal.revision, text },
    { ...args, view: args.view ?? (args.offset !== undefined || args.limit !== undefined ? 'file' : 'change') }, () => source)
  // Models only need the ID to apply. The host retains both versions for the write and its approval.
  const { baseRevision, revision, ...preview } = result
  return preview
}

// Encode only the replaced span. Large source files with small changes must fit the parent edit command.
export function privateWorkspaceProposal(base:Snapshot, final:Snapshot):DirectFileProposal {
  let start=0
  const before=base.text, after=final.text
  while(start<before.length && start<after.length && before[start]===after[start])start++
  let end=before.length, next=after.length
  while(end>start && next>start && before[end-1]===after[next-1]){end--;next--}
  return {base,path:base.path,revision:final.revision,batches:[[{at:start,end,text:after.slice(start,next)}]]}
}

export function proposalLookup(work: Pick<WorkManager, 'directProposalJob'>, owner: WorkOwner) {
  // Several slots may share the same completed job and its captured source texts.
  const jobs = new Map<string, { id:string; materials: Materials; proposals: DirectFileProposal[]; connectorReads?: PinnedRead[] } | undefined>()
  return (id: string) => {
    const [jobId, slot] = id.split('.') as [string, string]
    if (!jobs.has(jobId)) {
      const item = work.directProposalJob(owner, jobId)
      jobs.set(jobId, item && { id:jobId, materials: (JSON.parse(item.prompt) as ChildInput).materials, proposals: item.proposals, connectorReads: item.connectorReads })
    }
    const job = jobs.get(jobId)
    const proposal = job?.proposals[Number(slot) - 1]
    if (!job || !proposal) return undefined
    const source = proposal.base ?? job.materials.find(file => file.path === proposal.path)
    if (!source) throw Error('Proposal source is unavailable')
    return { source, proposal, author: job }
  }
}
