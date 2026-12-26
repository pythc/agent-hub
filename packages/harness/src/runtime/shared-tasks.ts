import { z } from 'zod'

const text = (max: number) => z.string().trim().min(1).max(max)
const title = text(160)
const id = z.uuid()
const revision = z.number().int().positive()
const requestId = text(128).optional()
const edits = {
  title: title.optional(),
  status: text(64).nullable().optional(),
  assignee: text(128).nullable().optional(),
  parent: id.nullable().optional(),
  body: text(2400).nullable().optional(),
  links: z.array(text(256)).max(16).refine(x => new Set(x).size === x.length, 'Duplicate link').optional(),
}
const page = {
  offset: z.number().int().nonnegative().default(0),
  limit: z.number().int().min(1).max(20).default(5),
}
const patchSchema = z.strictObject(edits)
export type SharedTaskPatch = z.infer<typeof patchSchema>
type Field = keyof SharedTaskPatch
const fields = Object.keys(edits) as Field[]
export const sharedTaskInput = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('task_create'), ...edits, title, requestId }),
  z.strictObject({ action: z.literal('task_list'), ...page }),
  z.strictObject({ action: z.literal('task_update'), id, revision, ...edits, requestId }),
  z.strictObject({ action: z.literal('task_history'), id, ...page }),
  z.strictObject({ action: z.literal('task_read'), id, revision: revision.optional(), conflict: id.optional() }),
  z.strictObject({ action: z.literal('task_fork'), id, revision: revision.optional(), conflict: id.optional(), ...edits, requestId }),
]).refine(x => !('conflict' in x && x.conflict && x.revision), 'Select a revision or a conflict, not both')

/** Extract only the editable fields. Identity, authorship and timestamps come from the host. */
export function sharedTaskPatch(input: z.infer<typeof sharedTaskInput>): SharedTaskPatch {
  return patchSchema.parse(Object.fromEntries(Object.entries(input).filter(([key]) => fields.includes(key as Field))))
}

type Actor = { actor: string; at: number }
type Attribution = Actor & { revision: number }
type TaskFields = SharedTaskPatch & { title: string }
export type SharedTaskVersion = Attribution & {
  id: string
  data: TaskFields
  from?: { id: string; revision: number; conflict?: string }
  changed: Partial<Record<Field, Attribution>>
}
const stamp = z.strictObject({ actor: text(256), at: z.number().int().nonnegative() })
const origin = z.strictObject({ id, revision, conflict: id.optional() })

/** A branch starts an independent history and pins its exact source. */
export function createSharedTask(taskId: string, input: TaskFields, author: Actor,
  from?: SharedTaskVersion['from']): SharedTaskVersion {
  const data = patchSchema.extend({ title }).parse(input)
  const meta = { ...stamp.parse(author), revision: 1 }
  return {
    id: id.parse(taskId), ...meta, data,
    ...(from && { from: origin.parse(from) }),
    changed: Object.fromEntries(Object.keys(data).map(key => [key, meta])),
  }
}

/**
 * Apply only against a matching head. On stale input the host must preserve
 * the proposal and leave the head unchanged, even if the edits are disjoint.
 * Per-field stamps detect A -> B -> A edits without reading old bodies.
 */
export function updateSharedTask(head: SharedTaskVersion, expected: number, edits: SharedTaskPatch, author: Actor) {
  revision.parse(expected)
  if (expected > head.revision) throw Error('Unknown task revision')
  const patch = patchSchema.parse(edits)
  const requested = fields.filter(key => patch[key] !== undefined)
  if (!requested.length) throw Error('Supply at least one task change')
  const source = stamp.parse(author)
  if (expected < head.revision) {
    const changed = fields.filter(key => (head.changed[key]?.revision ?? 0) > expected)
    return {
      kind: 'conflict' as const, revision: head.revision, baseRevision: expected,
      fields: changed.filter(key => requested.includes(key)), changed, patch, ...source,
    }
  }
  const changes = requested.filter(key => JSON.stringify(head.data[key]) !== JSON.stringify(patch[key]))
  if (!changes.length) return { kind: 'unchanged' as const, version: head }
  const meta = { ...source, revision: head.revision + 1 }
  const overrides = Object.fromEntries(changes.map(key => [key, patch[key]]))
  const version: SharedTaskVersion = {
    ...head, ...meta, data: { ...head.data, ...overrides },
    changed: { ...head.changed, ...Object.fromEntries(changes.map(key => [key, meta])) },
  }
  return { kind: 'updated' as const, version }
}
