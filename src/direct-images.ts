import { isAbsolute, relative } from 'node:path'
import { z } from 'zod'
import { imagePreviewMime } from './chat-images.ts'
import { withinWorkspace } from './chat-workbench-files.ts'
import type { ToolResult } from './chat-permissions.ts'
import { spec } from './direct-assistant-tools.ts'
import { fileBytes, fileDigest } from './direct-files.ts'
import type { DirectSkillResources } from './direct-skill-resources.ts'
import { maxInlineImageBytes } from './execution-limits.ts'
import { localFilePath } from './local-files.ts'

const input = z.strictObject({path: localFilePath})
export const viewImageTool = spec(
  'view_image',
  'Inspect a PNG, JPEG, WebP or GIF in your workspace or a selected skill directory. Call directly to see pixels. Use a workspace-relative path or the absolute path in the granted directory. This does not send a chat message.',
  input,
)

export async function viewImage(
  args: unknown, workspace: string | undefined, skills: DirectSkillResources | undefined, signal: AbortSignal,
): Promise<ToolResult> {
  const {path} = input.parse(args)
  let target = skills?.resolve(path)
  if (!target && workspace && (!isAbsolute(path) || withinWorkspace(workspace, path)))
    target = {root: workspace, path: isAbsolute(path) ? relative(workspace, path) : path}
  if (!target) throw Error('Choose an image in this workspace or a selected skill directory.')
  return inspectImage(target.root, target.path, signal)
}

// A project preview reads and identifies the same bytes, without resolving a local or skill path.
export async function inspectImage(
  root:string, path:string, signal:AbortSignal, job?:{id:string;snapshot?:number;expected?:string},
):Promise<ToolResult>{
  const bytes = await fileBytes(root, path, maxInlineImageBytes)
  signal.throwIfAborted()
  const mime = imagePreviewMime(bytes)
  if (!mime) throw Error('Choose a PNG, JPEG, WebP or GIF image.')
  const result:ToolResult={success: true, contentItems: [{type: 'inputImage', imageUrl: 'data:' + mime + ';base64,' + bytes.toString('base64')}]}
  if(job){
    const revision=fileDigest(bytes)
    if(job.expected && revision!==job.expected)throw Error('Image does not match the published revision')
    result.contentItems.push({type:'inputText',text:JSON.stringify({id:job.id,snapshot:job.snapshot,path,revision,bytes:bytes.length})})
  }
  return result
}
