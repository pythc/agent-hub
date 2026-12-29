import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { protocol, run, read, compare, trial, candidate, restore, idea, note } from './schema.ts'
import { restoreFiles } from './artifacts.ts'
import { ResearchError, type ResearchStore } from './store.ts'

function tool(name: string, description: string, schema: z.ZodObject, readOnly: boolean): Tool {
  const inputSchema = z.toJSONSchema(schema, { target: 'draft-2020-12' }) as Tool['inputSchema']
  return { name, description, inputSchema, annotations: { readOnlyHint: readOnly, destructiveHint: false, openWorldHint: false } }
}

const readers = [
  tool('research_read', 'Read the current research project. Newest summaries, related(id), detail(id or request_id), handoffs(optional id) with correction flags. For detail or handoffs, watch=true returns changeWatch when current. Poll changes(ids,cursor) until more=false. Without a cursor replay invalidations. External references are unverified.', read, true),
  tool('research_compare', 'Compare recorded runs. Delta is run minus reference, only for current measurements under the same protocol. Returns units, direction and mismatch reasons. paired=true adds coverage, wins/losses and timing. focus=1..8 also identifies gains, regressions and improvements unique among compared runs, versions and other host measurements. watch=true returns changeWatch for current runs. No ranking.', compare, true)
]
const writers = [
  tool('research_trial', 'Save a candidate and measurement under an existing or inline protocol in one transaction. No file access or execution. Identical versions and protocols are reused. Use a new request_id for a new measurement.', trial, false),
  tool('research_idea', 'Record a research question or hypothesis, optionally under a parent. Does not start work.', idea, false),
  tool('research_note', 'Record a claim with evidence_ids or a candidate handoff linking recorded runs. Revisions preserve history.', note, false),
  tool('research_candidate', 'Register a candidate with an exact version, optional source candidates and runs. Use an existing snapshot_id from research_read for archived files. References alone do not save files.', candidate, false),
  tool('research_protocol', 'Register an immutable measurement protocol in this project. Returns its ID. Changed conditions can reference a previous protocol.', protocol, false),
  tool('research_run', 'Append an experimental observation, measurement, interruption or invalid result. Returns its ID. Optionally include execution conditions and cases by ID. A retry is a separate attempt. Does not execute experiments.', run, false)
]

export function researchServer(store: ResearchStore, restoreRoot?: string) {
  const server = new Server({ name: 'roppo-research', version: '0.3.0' }, { capabilities: { tools: {} } })
  const tools = store.readOnly ? readers : [...readers,...writers]
  const destination = store.readOnly ? undefined : restoreRoot
  if (destination) tools.push(tool('research_restore', 'Deliver one explicitly chosen archived candidate to a new folder in the configured destination. Verifies bytes. Never replaces or executes files. Reuse the same request_id only for an identical delivery.',restore,false))
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }))
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const input = params.arguments
    try {
      let result
      switch (params.name) {
        case 'research_read': result = store.read(read.parse(input)); break
        case 'research_compare': result = store.compare(compare.parse(input)); break
        case 'research_trial': result = store.recordTrial(trial.parse(input)); break
        case 'research_idea': result = store.append(idea.parse(input)); break
        case 'research_note': result = store.append(note.parse(input)); break
        case 'research_candidate': result = store.append(candidate.parse(input)); break
        case 'research_restore':
          if (!destination) throw new ResearchError('File delivery is not enabled')
          result = restoreFiles(store,destination,restore.parse(input))
          break
        case 'research_protocol': result = store.append(protocol.parse(input)); break
        case 'research_run': result = store.append(run.parse(input)); break
        default: throw new ResearchError('Unknown research tool')
      }
      return { content: [{ type: 'text', text: JSON.stringify({ project: store.project, ...result }) }] }
    } catch (e) {
      const error = e instanceof ResearchError ? e.message : e instanceof z.ZodError
        ? e.issues.slice(0,5).map(issue => issue.path.join('.') + ': ' + issue.message).join(', ')
        : 'Database error. Check the project and look up the request_id before retrying a write.'
      return { isError: true, content: [{ type: 'text', text: error }] }
    }
  })
  return server
}
