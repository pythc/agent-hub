import { z } from 'zod'
import { ToolArgumentError } from '../contracts/errors.js'
import type { JsonObject, ToolDefinition } from '../contracts/index.js'

const optionId = z.string().trim().min(1).max(64)
const option = z.strictObject({
  id: optionId,
  label: z.string().trim().min(1).max(120),
  detail: z.string().trim().max(300).optional(),
})
const ask = z.strictObject({
  question: z.string().trim().min(1).max(500),
  options: z.array(option).max(10).optional(),
  allowCustom: z.boolean().optional(),
})

export type QuestionOption = z.infer<typeof option>
export type AskUserArgs = z.infer<typeof ask>

/** One user question: option labels the user can pick, plus an optional free-text answer. */
export interface UserQuestion {
  question: string
  options: QuestionOption[]
  allowCustom: boolean
}

function schema(input: z.ZodType): JsonObject {
  const { $schema, ...rest } = z.toJSONSchema(input, { target: 'draft-7', io: 'input' })
  return rest as JsonObject
}

export const questionTools: ToolDefinition[] = [
  {
    name: 'ask_user',
    description:
      'Ask the user one question when their choice blocks the work. Offer up to 10 options with short labels and one-line details; ' +
      'set allowCustom false only when no free-text answer makes sense. ' +
      'Prefer options for a bounded choice; use a free-text question when the answer cannot be listed. ' +
      'Do not ask for secrets, credentials or anything the user already answered.',
    inputSchema: schema(ask),
  },
]

export function questionGuidance() {
  return 'When a decision needs the user, call ask_user once with the question and the options. Wait for its answer before continuing that step.'
}

export function parseAskUser(args: unknown): UserQuestion {
  const result = ask.safeParse(args)
  if (!result.success) {
    const issue = result.error.issues[0]!
    throw new ToolArgumentError('Invalid ask_user ' + (issue.path.join('.') || 'arguments') + ': ' + issue.message)
  }
  const options = result.data.options ?? []
  const allowCustom = result.data.allowCustom ?? true
  if (!options.length && !allowCustom)
    throw new ToolArgumentError('ask_user needs options or a custom answer')
  return { question: result.data.question, options, allowCustom }
}
