import { makeManifest, stage } from './artifacts.ts'
import { ResearchError, type ResearchStore } from './store.ts'

// Structural subset of Roppo's WorkspaceManager. Never expose the manager as a model tool.
interface SubmittedWorkspaces {
  child(session: string, id: string): { submitted?: string }
  readSnapshot(session: string, id: string, signal: AbortSignal): Promise<string>
}

export interface SubmittedArchive {
  session: string
  changeSetId: string
  checkpoint: string
  request_id: string
  label: string
  entries: string[]
}

/** Host-side adapter for a previously authorized change set and explicit file selection. */
export async function stageSubmitted(store: ResearchStore, manager: SubmittedWorkspaces,
  source: SubmittedArchive, signal: AbortSignal) {
  const {session,changeSetId,checkpoint} = source
  const check = () => {
    signal.throwIfAborted()
    if (!checkpoint || manager.child(session,changeSetId).submitted !== checkpoint)
      throw new ResearchError('The submitted checkpoint does not match this change set')
  }
  check()
  const root = await manager.readSnapshot(session,checkpoint,signal)
  check()
  const manifest = makeManifest(root,checkpoint,source.entries)
  return stage(store,root,{...manifest,label:source.label,request_id:source.request_id,change_set_id:changeSetId})
}
