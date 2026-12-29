// Use fixed local categories only. An unavailable path may be missing, private, moved or ungranted.
export const workspaceFileIssues = {
  unavailable: {
    zh: '文件或目录不可用。请核对路径和工作区的访问范围。',
    en: 'File or directory unavailable. Check the path and workspace access.',
  },
  revision: {
    zh: '文件版本不一致。请先核对最新内容。',
    en: 'File revision changed. Review the current contents first.',
  },
  existing: {
    zh: '目标文件已存在。请核对目标路径和现有版本。',
    en: 'The destination exists. Check the path and current version.',
  },
  no_match: {
    zh: '没有找到要替换的原文。请核对最新内容与选定行。',
    en: 'No text matched the edit. Check the latest contents and line range.',
  },
  several_matches: {
    zh: '原文匹配了多处。请缩小行范围或补充上下文。',
    en: 'The edit matched more than once. Narrow the line range or include more context.',
  },
  overlap: {
    zh: '多处修改覆盖了相同的原文。请先合并重叠的编辑。',
    en: 'Replacement ranges overlap. Combine the overlapping edits first.',
  },
  binary: {
    zh: '文件包含二进制内容，无法按文本处理。',
    en: 'The file contains binary data and cannot be treated as text.',
  },
  size: {
    zh: '文件超出了本次操作的大小上限。',
    en: 'The file exceeds the size limit for this operation.',
  },
  offset: {
    zh: '读取位置超出文件末尾。请核对文件大小和读取位置。',
    en: 'Read offset past the end of the file. Check the file size and offset.',
  },
} as const
export type WorkspaceFileIssue = keyof typeof workspaceFileIssues
const fileTools = new Set(['direct_read','direct_list','direct_search','direct_deliver','direct_edit','direct_propose','file_patch'])

export const isWorkspaceFileTool = (name: string) => fileTools.has(name)

export function visibleFileIssue(call: {kind: string; name: string; state: string; permission?: string; fileIssue?: unknown}) {
  const issue = call.fileIssue
  if (call.kind !== 'tool' || call.state !== 'failed' || call.permission !== undefined || !isWorkspaceFileTool(call.name) ||
      typeof issue !== 'string' || !Object.hasOwn(workspaceFileIssues, issue)) return
  return issue as WorkspaceFileIssue
}
