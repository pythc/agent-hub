/** Historical host observations, never instructions or claims about model reasoning. */
export type RecalledMemory = {
  kind: 'fact' | 'rule' | 'profile'
  revision: number
  messageId: string
}

export type ExperienceSource = {
  method: string
  messageId?: string
  version?: string
  origin: 'past_request' | 'unverified_report' | 'saved_method'
  offered: boolean
  inspected: boolean
  choice?: 'use' | 'reject'
  compared: boolean
  executions: number
}

export interface RunSources {
  runId: string
  replyId: string
  skill?: { name: string; loaded: boolean }
  memories: RecalledMemory[]
  experience: ExperienceSource[]
}
