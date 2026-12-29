import { cosine, lexicalScore, memoryTokens, normalizeMemory } from './memory-policy.ts'
import { listRequest, untag, workRequest } from './roppo-learning.ts'
import type { MemoryType } from './roppo-memory-store.ts'

export type Fact = {
  text:string;at:number;id:string;revision:number;kind:MemoryType
  scope:'private'|'bot'|'profile'|'room'|'managed';source?:string;field?:string
}
export type Scores=Map<string,number>
export const factId=(f:Fact)=>f.id+'#'+f.revision
export function similarities(facts:Fact[],query:number[],vectors:number[][]):Scores{
  return new Map(facts.map((f,i)=>[factId(f),cosine(query,vectors[i]??[])]))
}
const clean=(s:string)=>untag(s).normalize('NFKC').toLowerCase().replace(/(?:请问|告诉我|还记得|你记得|你知道|的|是什么|什么|多少|那个|哪个|我的|给我|之前|当时|[吗呢啊呀]|后面|怎么|叫啥|\b(?:what|who|when|was|were|is|are|the|did|do|my|please|you|remember|about|tell|me|our|a|an|it)\b)/giu,' ').trim()
const codes=(s:string)=>new Set(s.toLowerCase().match(/[a-z]*\d+(?:[-_][a-z0-9]+)*|\b[a-z]+[-_]\d+\b/giu)??[])

// Score only caller-authorized facts. Unique terms (project names, ticket IDs)
// matter much more than words common to every candidate, such as "code".
export function rank(facts:Fact[],question:string,scores:Scores=new Map(),browse=false){
  return selectRecall(facts,question,scores,browse).facts
}

type Match='profile'|'instruction'|'subject'|'related'|'recent'|'browse'
export function selectRecall(facts:Fact[],question:string,scores:Scores=new Map(),browse=false){
  const query=clean(question),q=normalizeMemory(query)
  const tokens=[...memoryTokens(query)].filter(t=>t.length>1||t===q).slice(0,80)
  const ids=codes(query)
  const qualifier=query.match(/\b(?:code|number)\s+(?:for|of)\s+(.+)/iu)?.[1]??query.match(/^(.*?)(?:项目)?\s*(?:代号|编号|代称|暗号|代码|案号|名称|\bcode\b|\bnumber\b)/iu)?.[1]?.trim()
  const subject=qualifier?.replace(/(?:项目|这次|查询|查一下|帮我查|只回复|只回答|请|还|关于|\bproject\b)/giu,'').trim()
  // A shared project identifier can anchor a search, but cannot by itself
  // establish a match for a named object within that project.
  const name=subject?.replace(/\b[a-z]*\d+(?:[-_][a-z0-9]+)*\b/giu,' ').trim()
  const phrase=normalizeMemory(name||subject||'')
  const specific=new Set<Fact>()
  const subjectTokens=subject?[...memoryTokens(subject)].filter(t=>t.length>1):[]
  const documents=facts.map(f=>({f,body:normalizeMemory(f.text),raw:f.text.normalize('NFKC').toLowerCase()}))
  const weights=tokens.map(t=>1+Math.log((1+facts.length)/(1+documents.filter(x=>x.raw.includes(t)).length)))
  const lex:{f:Fact;score:number}[]=[],dense:{f:Fact;score:number}[]=[]
  const profile:Fact[]=[],rules:Fact[]=[],recent:Fact[]=[]
  for(const {f,body,raw} of documents){
    if(browse||!question){recent.push(f);continue}
    if(f.kind==='profile')profile.push(f)
    // Older notebooks may classify any "I prefer" sentence as a rule.
    // Only response/role instructions belong in every unrelated turn.
    if(f.kind==='rule'&&(!/^(?:我(?:偏好|喜欢|不喜欢|习惯)|i prefer )/iu.test(f.text)||
        /(?:回答|回复|语气|风格|格式|写作|翻译|输出|行文|解释|措辞|文案|response|answer|format|tone|writing|style)/iu.test(f.text)))rules.push(f)
    if(f.kind==='work'&&workRequest(question))recent.push(f)
    if(!q)continue
    if(subjectTokens.length&&!subjectTokens.some(t=>raw.includes(t))&&(scores.get(factId(f))??0)<.64)continue
    const other=codes(raw)
    if(ids.size&&other.size&&![...ids].some(t=>other.has(t)))continue
    // Do not upgrade a longer compound (e.g. 灯塔东站 vs 灯塔)
    // on substring overlap. Unusual word order stays a searchable lead.
    const named=phrase&&[...ids].every(t=>other.has(t))&&
      (/(?:代号|编号|代称|暗号|代码|案号|名称)/u.test(query)
        ? raw.split(/(?:代号|编号|代称|暗号|代码|案号|名称)/u).slice(0,-1)
            .some(part=>normalizeMemory(part.replace(/的\s*$/u,'')).endsWith(phrase))
        : (' '+raw.replace(/[^\p{L}\p{N}]+/gu,' ')+' ').includes(' '+(name||subject||'').replace(/[^\p{L}\p{N}]+/gu,' ').trim()+' '))
    if(named)specific.add(f)
    let score=0
    for(const [i,t] of tokens.entries())if(raw.includes(t))score+=weights[i]!
    if(body.includes(q)||named)score+=5
    if(score>0)lex.push({f,score:score+lexicalScore(query,f.text)})
    const sim=scores.get(factId(f))??0
    // A modest similarity between two Latin-script sentences can reflect
    // the language alone with a Chinese encoder. Without any matching word,
    // require a stronger signal before supplying the sentence as evidence.
    const unanchoredLatin=!score&&/\p{Script=Latin}/u.test(query)&&!/\p{Script=Han}/u.test(query)
    if(sim>=(unanchoredLatin ? .60 : .53))dense.push({f,score:sim})
  }
  const newest=(a:Fact,b:Fact)=>b.at-a.at||b.revision-a.revision
  const order=(a:{f:Fact;score:number},b:{f:Fact;score:number})=>b.score-a.score||newest(a.f,b.f)
  lex.sort(order);dense.sort(order)
  const merged=new Map<Fact,number>()
  // Weighted reciprocal ranks. A weak overlap in a boilerplate word should
  // not overwhelm a precise identifier or an unambiguous semantic match.
  for(const [i,{f,score}] of lex.entries()){
    if(i>=24||score<lex[0]!.score*.42)break
    merged.set(f,(score/lex[0]!.score)/(12+i))
  }
  for(const [i,{f,score}] of dense.entries()){
    if(i>=10||score<dense[0]!.score-.075)break
    merged.set(f,(merged.get(f)??0)+(score/dense[0]!.score)/(12+i))
  }
  const related=[...merged.keys()].sort((a,b)=>merged.get(b)!-merged.get(a)!||newest(a,b))
  const output:Fact[]=[],seen=new Set<string>()
  const matches=new Map<Fact,Match>()
  const primary=related.filter(f=>specific.has(f))
  function take(items:Fact[],limit:number,match:Match){
    let used=0
    for(const f of items){
      const size=Buffer.byteLength(JSON.stringify({...f,match}))
      if(used+size>limit||seen.has(factId(f)))continue
      output.push(f);used+=size;seen.add(factId(f));matches.set(f,match)
    }
  }
  take(profile,1400,'profile')
  take(rules.sort(newest),2100,'instruction')
  // Keep semantic alternatives available for aliases and ambiguous questions.
  // For a named lookup, bound weak leads separately from subject matches.
  const leads=related.filter(f=>!seen.has(factId(f))&&!specific.has(f))
  take(phrase?[...primary,...leads.slice(0,primary.length?1:2)]:related,3400,'related')
  for(const f of primary)if(matches.has(f))matches.set(f,'subject')
  take(recent.sort(newest),browse||!question?7600:1800,browse||!question?'browse':'recent')
  const kinds=new Set(matches.values())
  const signal=browse?'browse':kinds.has('subject')?'subject':
    kinds.has('related')||kinds.has('recent')?'related_only':'none'
  return {facts:output,matches,signal}
}

export function summary<T extends {id:string;text:string;sequence:number}>(items:T[],query:string){
  const chosen=items.map(m=>({m,score:lexicalScore(query,m.text)+
    (/(?:决定|结论|定为|确定|待办|待确认|下一步|最终|取消|改为|确认|todo\b|decided|next step|pending|confirmed)/iu.test(m.text)?1:0)}))
    .filter(x=>x.score>0).sort((a,b)=>b.score-a.score||b.m.sequence-a.m.sequence)
    .slice(0,5).sort((a,b)=>a.m.sequence-b.m.sequence)
  if(chosen.length)return chosen.map(({m})=>({id:m.id,text:m.text.slice(0,180)}))
}
export const wantsBrowse=(text:string)=>listRequest(text)||/^(?:查看记忆|memory list)$/iu.test(text.trim())
