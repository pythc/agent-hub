import { shellInput } from '#roppo-harness'
import { commandOutputMode } from './command-receipt.ts'
import { spec, pathInput } from './direct-assistant-tools.ts'
import { listInput } from './direct-files.ts'
import { viewImageTool } from './direct-images.ts'
import { localFilePath } from './local-files.ts'
import { jobInput } from './work.ts'
import { z } from 'zod'

export const directJobInput = jobInput.extend({ action: z.enum([...jobInput.shape.action.options, 'input']),
  until: z.string().min(1).max(165).optional(), after: z.string().max(64).optional(),
  text: z.string().max(8192).optional(), eof: z.boolean().optional(), outputMode: commandOutputMode.optional() })
export const assistantJobInput = directJobInput.extend({
  action: z.enum([...directJobInput.shape.action.options, 'report', 'workspace','recover','integrate']),
  offset: z.number().int().default(0),
  cursor:listInput.shape.cursor,
  snapshot:z.number().int().min(1).max(24).optional(),
  keepCurrent:z.boolean().optional(),
  testCommand:z.string().trim().min(1).max(16000).optional(),
  path:pathInput.optional(),
  to:pathInput.optional(),
  sourceRevision:z.string().regex(/^[a-f0-9]{64}$/).optional(),
  targetRevision:z.string().regex(/^(new|[a-f0-9]{64})$/).optional()
})
export const jobImageInput=z.strictObject({path:pathInput,job:z.strictObject({id:z.string().uuid(),snapshot:assistantJobInput.shape.snapshot})})
export const jobImageTool=spec(viewImageTool.name,viewImageTool.description+
  ' With job={id}, inspect a relative path in a completed child workspace. Add job.snapshot for a published version, required for an explicitly shared sibling version. Returns revision.',
  jobImageInput.extend({path:localFilePath}).partial({job:true}))

export const receivedFile=z.strictObject({
  path:pathInput,revision:z.literal('new'),fromSnapshot:jobImageInput.shape.job.required().extend({path:pathInput})
})

export const jobTool = spec(
  'job_control',
  'This turn’s jobs or chat interactive/background commands. input text (include newline) or eof. read offset/limit. wait until text:literal or failure (JSONL status=failed). Resume via after.',
  directJobInput
)
export const assistantJobTool = spec('job_control',
  'Read, stop, input text/eof, wait. Optional wait until checkpoint, failure (JSONL status=failed) or text:literal. Resume via after. report pages child text (negative offset from end, after pins checkpoint). workspace lists/reads path. integrate verified changeSetId or path with workspace sourceRevision, direct_read targetRevision or new, optional to. recover interrupted change, keepCurrent preserves files.',
  assistantJobInput.omit({snapshot:true}))
export const snapshotJobTool = spec(assistantJobTool.name,assistantJobTool.description+
  ' Use snapshot from a published report for workspace or single-file integrate even while running. With snapshot omit sourceRevision.',assistantJobInput)
export const attachedJobTool=spec(assistantJobTool.name,assistantJobTool.description+
  ' A sibling’s private workspace is unavailable. With a snapshot explicitly shared with you, use workspace with its id, snapshot and optional path for read-only access.',assistantJobInput)

export const directShellInput = shellInput.extend({
  network:z.literal(true).optional(),
  wakeOnCompletion:z.literal(true).optional().describe('With background=true, resume this conversation when the command exits.')
})
export const shellTool = spec(
  'workspace_shell',
  'Run a command in the workspace under the current request policy. Set inputMode=pipe or terminal for interactive input. Use yieldMs to get a job ID while it runs. Interactive jobs in the main chat can stay open after the reply. Set background=true to return immediately, and add wakeOnCompletion=true to automatically report the exit result. Use job_control to read, send input, or stop a job. Use outputMode=summary for a log preview or full for its first page.',
  directShellInput
)
