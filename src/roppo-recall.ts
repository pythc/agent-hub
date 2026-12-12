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
  const query=clean(question),q=normalizeMemory(query)
  const tokens=[...memoryTokens(query)].filter(t=>t.length>1||t===q).slice(0,80)
  const ids=codes(query)
  const qualifier=query.match(/^(.*?)(?:项目)?\s*(?:代号|编号|代称|暗号|代码|案号|名称|\bcode\b|\bnumber\b)/iu)?.[1]?.trim()
  const subject=qualifier?.replace(/(?:项目|这次|查询|查一下|帮我查|只回复|只回答|请|还|关于|\bproject\b)/giu,'').trim()
  const subjectTokens=subject?[...memoryTokens(subject)].filter(t=>t.length>1):[]
  const documents=facts.map(f=>({f,body:normalizeMemory(f.text),raw:f.text.toLowerCase()}))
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
    let score=0
    for(const [i,t] of tokens.entries())if(raw.includes(t))score+=weights[i]!
    if(body.includes(q))score+=5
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
  function take(items:Fact[],limit:number){
    let used=0
    for(const f of items){
      const size=Buffer.byteLength(JSON.stringify(f))
      if(used+size>limit||seen.has(factId(f)))continue
      output.push(f);used+=size;seen.add(factId(f))
    }
  }
  take(profile,1400)
  take(rules.sort(newest),2100)
  take(related,3400)
  take(recent.sort(newest),browse||!question?7600:1800)
  return output
}

export function summary<T extends {id:string;text:string;sequence:number}>(items:T[],query:string){
  const chosen=items.map(m=>({m,score:lexicalScore(query,m.text)+
    (/(?:决定|结论|定为|确定|待办|待确认|下一步|最终|取消|改为|确认|todo\b|decided|next step|pending|confirmed)/iu.test(m.text)?1:0)}))
    .filter(x=>x.score>0).sort((a,b)=>b.score-a.score||b.m.sequence-a.m.sequence)
    .slice(0,5).sort((a,b)=>a.m.sequence-b.m.sequence)
  if(chosen.length)return chosen.map(({m})=>({id:m.id,text:m.text.slice(0,180)}))
}
export const wantsBrowse=(text:string)=>listRequest(text)||/^(?:查看记忆|memory list)$/iu.test(text.trim())
