import type { Store } from './store.ts'
import { stableDigest } from './sources.ts'

// Nothing here is a second transcript. Even an extract or an experience must
// be resolved against an extant, authorized source every time it is used.
export type Reference = {id:string;roomId?:string;span?:[number,number]}
export type MemoryType = 'fact'|'rule'|'profile'|'work'|'candidate'
export type Entry = Reference & {
  botId:string; key:string; digest:string; revision:number; at:number; kind:MemoryType
  personal?:true; inferred?:true; expires?:number; evidence?:Reference[]; field?:string; label?:(Reference & {digest:string})
}
export type Notebook = {items:Entry[];revision:number;epoch?:number;floor?:number;mode?:'auto'|'adaptive'|'explicit_only'}
export type Retraction = {
  book:string; botId?:string; keys:string[]; all?:true; reset?:true
  // A content-free fence through the last previously accepted turn.
  floor?:number
}
export const sharedId=(owner:string)=>'profile:'+stableDigest(owner)
export const readBook=(store:Store,id:string)=>store.get<Notebook>('roppo-notebook',id)
export function putBook(store:Store,id:string,book:Notebook){
  store.requireRoppoMemorySchema()
  store.put('roppo-notebook',id,book)
}

// Replayed by RouterMemory before a restored database can serve requests.
// Suppress by stable attribute (also covers an older revision in a backup).
export function applyRetractions(store:Store,changes:Retraction[],seq:number){
  for(const change of changes){
    const book=readBook(store,change.book)??{items:[],revision:0}
    if((book.epoch??0)>=seq)continue
    const keys=new Set(change.keys)
    book.items=book.items.filter(x=>!change.all&&!keys.has(x.key)&&(!change.botId||x.botId!==change.botId))
    if(change.floor!==undefined)book.floor=Math.max(book.floor??0,change.floor)
    book.epoch=seq
    book.revision++
    putBook(store,change.book,book)
    if(!change.book.startsWith('profile:'))
      store.put('chat-roppo-memory',change.book,{conversationId:change.book,items:[]})
  }
}
