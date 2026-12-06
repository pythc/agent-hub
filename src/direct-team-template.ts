import { isAlias, isNode, parseDocument, visit } from 'yaml'
import { z } from 'zod'
import { writeTodos, type TodoBoard } from '#roppo-harness'
import { TEMPLATE_MAX_BYTES, workerTemplateSchema } from './worker-templates.ts'

const text = z.string().trim()
const initialTodo = z.strictObject({ id: text, title: text, after: z.array(text).optional() })
const role = workerTemplateSchema.pick({
  id: true, description: true, instructions: true,
  backendId: true, model: true, effort: true, tools: true, skills: true,
}).extend({
  todo: z.array(initialTodo).superRefine((items, ctx) => {
    // Validate with the live tool's DAG rules without creating a board or recording progress.
    try { writeTodos(undefined, { items }) }
    catch (error) {
      ctx.addIssue({ code: 'custom', message: error instanceof Error ? error.message : 'Invalid initial Todo' })
    }
  }),
})

export type TeamNode = z.infer<typeof role> & { children: TeamNode[] }
const node: z.ZodType<TeamNode> = role.extend({
  children: z.lazy(() => z.array(node)).default([]).refine(children =>
    new Set(children.map(child => child.id)).size === children.length, 'Duplicate child role ID'),
})
const template = z.strictObject({
  id: workerTemplateSchema.shape.id, name: workerTemplateSchema.shape.label, root: node,
})
export type TeamTemplate = z.infer<typeof template>

export function parseTeamTemplate(raw: string): TeamTemplate {
  if (Buffer.byteLength(raw) > TEMPLATE_MAX_BYTES) throw Error('Team template exceeds ' + TEMPLATE_MAX_BYTES + ' bytes')
  // JSON is a YAML 1.2 subset. Accept one data document and never expand references.
  const doc = parseDocument(raw, { prettyErrors: false, stringKeys: true, merge: false, resolveKnownTags: false })
  if (doc.errors.length || doc.warnings.length) throw Error('Invalid team template YAML or JSON')
  visit(doc, (_, value, path) => {
    if (path.length > 256) throw Error('Excessive team template nesting')
    if (isAlias(value) || (isNode(value) && (value.tag || value.anchor)))
      throw Error('Team template tags, anchors and aliases are not supported')
  })
  const result = template.safeParse(doc.toJS({ maxAliasCount: 0 }))
  if (!result.success) {
    const issue = result.error.issues[0]!
    throw Error('Invalid team template ' + issue.path.join('.') + ': ' + issue.message)
  }
  return result.data
}

/** Same instructions for every activation. Only the first one needs the seed.
 * A saved board with zero items was deliberately cleared and must stay empty. */
export function teamPrompt(node: TeamNode | undefined, board: TodoBoard | undefined, hasTodos=true): string {
  return [
    hasTodos && 'Maintain your own Todo with todo_write. Use todo_read as needed. Adjust steps and dependencies freely, patch only changes and verify results before marking complete. Todo never gates tools, delegation or handoff.',
    !hasTodos ? undefined : board
      ? 'Continue your existing Todo (' + board.items.filter(item => item.status === 'completed').length + '/' +
        board.items.length + ' completed). Do not reinitialize it.'
      : node
        ? 'Adapt this initial Todo to your assignment and initialize with todo_write: ' + JSON.stringify({ items: node.todo })
        : 'Create your own Todo for the assignment with todo_write.',
    node && 'Your role: ' + node.id + ' — ' + node.description + '\n' + node.instructions,
    node?.tools?.length && 'Optional tool suggestions: ' + node.tools.join(', '),
    node?.children.length && 'Direct members: ' + JSON.stringify(node.children.map(({ id, description }) => ({ id, description }))) +
      '\nUse a role ID as direct_delegate template for a new instance or assistant_message id to contact a member. Use the returned instance ID to continue a specific assistant. Optionally pass parentTodoId to link work to your Todo. Update your own progress after reviewing results.',
    'You can work independently, delegate suitable parallel work, or create temporary assistants without a template.',
  ].filter(Boolean).join('\n')
}
