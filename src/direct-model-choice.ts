import { z } from 'zod'
import { effortSchema, reasoningControlSchema } from './backend-config.ts'
import { ChatError } from './chat-errors.ts'
import { ModelCapabilityCatalog } from './model-capabilities.ts'
import { isOpenRouter } from './agent-options.ts'
import type { ReasoningCapability } from './reasoning-effort.ts'
import type { Runtime } from './runtime.ts'
import type { ChatConversation } from './chat.ts'

export const directModelChoice=z.strictObject({
  backendId:z.string().min(1).max(100),
  model:z.string().trim().min(1).max(300).optional(),
  effort:effortSchema.nullable().optional(),
  reasoningControl:reasoningControlSchema.optional(),
})
export type DirectModelChoice=z.infer<typeof directModelChoice>
type Request=Partial<DirectModelChoice>

export function checkReasoningChoice(choice:DirectModelChoice,reasoning:ReasoningCapability){
  if((choice.reasoningControl===true&&!reasoning.toggle)||
    (typeof choice.reasoningControl==='number'&&!reasoning.supportsMaxTokens)||
    (choice.effort!=null&&!reasoning.efforts.includes(choice.effort)))
    throw new ChatError('reasoning_effort_unavailable','Refresh the available reasoning settings for this model.',400)
}

export const hasModelChoice=(input:Request)=>input.backendId!==undefined || input.model!==undefined ||
  input.effort!==undefined || input.reasoningControl!==undefined

function unavailable():never {
  throw new ChatError('model_unavailable','Choose a connection and model from list_models.',400)
}

/** Expose only model IDs and public capabilities. Credentials and connection details stay in the host. */
export class RoppoModelChoices {
  private catalog=new ModelCapabilityCatalog()
  constructor(private host:Runtime){}
  async prepare(owner:string,target:ChatConversation|undefined,request:Request,offset=0,listing=false){
    const {chat}=this.host
    const entries=chat.directModels(target?.id,owner)
    const active=entries.find(d=>d.selected)
    const backendId=request.backendId??active?.backend
    const entry=entries.find(d=>d.backend===backendId)
    if(!entry || !backendId)unavailable()
    const definition=this.host.config.backends[backendId]
    const initial=await this.catalog.read(this.host,backendId)
    // read(model) includes the queried ID even for values absent from a catalog.
    // Establish eligibility from the unfiltered query before requesting details.
    const ids=[...new Set([...initial.models,entry.model,entry.selected?.model].filter((id):id is string=>!!id))]
    const model=request.model??entry.selected?.model??entry.model??initial.model
    if(model&&!ids.includes(model))unavailable()
    const info=model&&initial.model!==model?await this.catalog.read(this.host,backendId,model):initial
    if(definition!==this.host.config.backends[backendId])unavailable()
    if(listing){
      const models=ids.slice(offset,offset+24)
      return {listing:{
        roppoId:target?.id,locked:!!target?.modelLocked,
        current:{backendId:active?.backend,model:active?.selected?.model,effort:active?.selected?.effort,
          reasoningControl:target?.directModel?.options?.reasoningControl},
        connections:entries.map(d=>({backendId:d.backend,defaultModel:d.model})),
        backendId,models,model,reasoning:info.reasoning,
        ...(info.catalogUnavailable&&{catalogUnavailable:true}),
        ...(offset+models.length<ids.length&&{nextOffset:offset+models.length}),
      }}
    }
    const choice={backendId,model,effort:request.effort,reasoningControl:request.reasoningControl}
    if(request.effort!=null || request.reasoningControl!==undefined){
      if(info.reasoning.source!=='unknown'||isOpenRouter(definition))checkReasoningChoice(choice,info.reasoning)
    }
    return {choice}
  }
}
