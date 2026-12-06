import { directAssistantInstructions, directBase } from '../direct-instructions.ts'
import type { ModelRequest } from '../model.ts'

/** Responses on the supported endpoint can cache developer input. Split only
 * known host instructions, never search user text for apparent delimiters. */
export function responsesInstructions(r: ModelRequest, model: string, endpoint: string, instructions: string) {
  if (
    !r.directTurn ||
    !r.managed ||
    !/^gpt-6\.2(?:-|$)/.test(model) ||
    endpoint.replace(/\/$/, '') !== 'https://api.openai.com/v1'
  )
    return
  const layout = r.directLayout
  if (layout && !instructions.startsWith(layout.source + '\n')) return
  const remaining = layout ? instructions.slice(layout.source.length + 1) : instructions
  const base = [directAssistantInstructions, directBase].find((s) => remaining.startsWith(s)) ?? ''
  const stable = [layout?.stable, base].filter(Boolean).join('\n')
  const live = [layout?.live, remaining.slice(base.length)].filter(Boolean).join('\n').trim()
  // Keep the subscription's required instructions field. A refreshed prompt
  // that no longer matches the host layout falls back to the unsplit request.
  if (stable && live)
    return {
      developer: { role: 'developer', content: [{ type: 'input_text', text: stable }] },
      instructions: live,
    }
}
