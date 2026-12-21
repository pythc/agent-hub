// Adapted from langchain-ai/deepagents bd22f401582ee016cf9fa9354db3092551fd0dae,
// filesystem.py and _message_eviction.py. MIT, Copyright (c) LangChain, Inc.
// Reuse the authorized Roppo receipt store instead of a second filesystem.
import { projectHostedResult, resultMetadata } from '#roppo-harness'
import type { ToolResult } from '../chat-permissions.ts'

const excluded = new Set([
  'ls', 'glob', 'grep', 'read_file', 'edit_file', 'write_file', 'delete',
  'direct_list', 'direct_search', 'direct_read', 'direct_edit', 'file_patch', 'file_change',
])
const toolTokenLimit = 20_000
const charsPerToken = 4
const lineLimit = 1000

// Python string lengths count Unicode code points. Do not split surrogate pairs.
function exceeds(text: string, limit: number) {
  if (text.length <= limit) return false
  let count = 0
  for (const _ of text) if (++count > limit) return true
  return false
}

export function contentPreview(text: string) {
  // str.splitlines() consumes CRLF together and drops the final empty line.
  const lines = text.split(/\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/u)
  if (lines.at(-1) === '') lines.pop()
  let linesClipped = false
  const sample = (group: string[], first: number) => {
    const width = String(first + group.length - 1).length
    return group.map((line, i) => {
      if (line.length > lineLimit) {
        const prefix = Array.from(line.slice(0, lineLimit * 2)).slice(0, lineLimit).join('')
        if (line.length !== prefix.length) linesClipped = true
        line = prefix
      }
      return String(first + i).padStart(width) + '  ' + line
    }).join('\n')
  }
  const linesOmitted = lines.length > 10
  const preview = linesOmitted
    ? [sample(lines.slice(0, 5), 1), '... [' + (lines.length - 10) + ' lines truncated] ...',
        sample(lines.slice(-5), lines.length - 4)].join('\n')
    : sample(lines, 1)
  return { preview, linesClipped, linesOmitted }
}

export async function deepAgentResult(name: string, result: ToolResult, budget: number,
  retain: (result: ToolResult) => Promise<string>, reader: string) {
  const text = result.contentItems.filter(p => p.type === 'inputText').map(p => p.text ?? '').join('\n')
  if (excluded.has(name) || !exceeds(text, toolTokenLimit * charsPerToken))
    return projectHostedResult(result, budget, retain, reader)
  // A hard host byte limit still applies, even for an exempt tool or preview.
  return projectHostedResult(result, 0, retain, reader, {
    maxBytes: budget,
    present(resource) {
      const receipt = {
        status: 'retained', resultSuccess: result.success, resource,
        ...resultMetadata(JSON.stringify(result)), ...contentPreview(text),
        notice: 'Read the original with ' + reader + ' using resource, offset and limit. Continue from nextOffset.',
      }
      return { success: result.success, contentItems: [
        { type: 'inputText', text: JSON.stringify(receipt) },
        ...result.contentItems.filter(item => item.type !== 'inputText'),
      ] }
    },
  })
}
