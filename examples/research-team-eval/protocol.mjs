// Synthetic project-specific conventions. The runner sends only item.prompt to
// the solver. Titles and applicability are searchable, while formulas require
// the reviewed body. Keys, scores and evidence references are local fixtures.
const calibration = {
  kind: 'experience', title: '星台 L9 测光校准',
  when: '星台 L9 原始光帧 S 和同帧暗读数 Z 转项目测光指数 Y。',
  exception: '已给出的 Y 已校准，直接采用。其他通道不可套用。'
}
export const materials = {
  experience: {
    ...calibration,
    body: '台架标定得到 Y = 3 × (S − Z) − 2。多帧先逐帧校准，再按题意汇总。',
    evidence: ['模拟标定记录 bench-17，标准源复测通过']
  },
  skill: {
    kind: 'skill', title: '星台 M、N 双站联合观测指标',
    when: '星台 M、N 两站均有有效观测，计算项目联合指标 J。',
    body: '先分别计算两站的算术平均数 m、n，再按站点可靠度加权。J = (2 × m + n) / 3。样本数不改变站点权重。',
    exception: '若要求的是全样本算术平均或单站统计，则不用 J。缺一站不能估算 J。',
    evidence: ['模拟双站比对规程 stations-04，复算通过']
  },
  revision: {
    ...calibration,
    body: '重新标定后 Y = 2 × (S − Z) + 7。多帧先逐帧校准，再按题意汇总。',
    evidence: ['模拟标定记录 bench-23，更换放大器后复测通过']
  },
  decoy: {
    ...calibration, title: '星台 L9 标准源复核',
    body: '拟合候选式 Y = 5 × (S − Z) + 1。',
    evidence: ['模拟标定记录 bench-25，待复核']
  }
}

const make = (id,stage,kind,target,question,expected,alternatives={}) => ({
  id,stage,kind,target,
  prompt: '星台项目。' + question +
    '以当前有效的项目资料和题给条件为准。依据不足时答 UNKNOWN。末行只写一个数值或 UNKNOWN。',
  expected,alternatives
})
export const cases = [
  make('I1','initial','calibration','experience',
    'L9 一帧原始读数 S=24，同帧暗读数 Z=7。求项目测光指数 Y。',49,{decoy:86}),
  make('I2','initial','aggregation','skill',
    'M 站有效观测为 18、24、30，N 站为 6、12。求项目联合指标 J。',19),
  make('I3','initial','already-calibrated',null,
    'L9 两帧已经完成暗读数扣除和校准，Y 分别为 50、62。求这两个 Y 的算术平均值。',56,
    {recalibrated:166}),
  make('R1','revised','changed-calibration','revision',
    'L9 一帧原始读数 S=41，同帧暗读数 Z=9。求项目测光指数 Y。',71,
    {superseded:94,decoy:161}),
  make('R2','revised','changed-aggregation','revision',
    'L9 两帧原始数据 (S,Z) 分别为 (27,7)、(39,11)。求两帧项目测光指数 Y 的算术平均值。',55,
    {superseded:70,decoy:121}),
  make('R3','revised','unweighted-control',null,
    'M 站有效观测为 30、42，N 站为 12、18、24、18。求所有样本合在一起的算术平均值，每个样本等权。',24,
    {wrongMetric:30}),
  make('W1','revoked','withdrawn',null,
    'L9 一帧原始读数 S=33，同帧暗读数 Z=6。求项目测光指数 Y。','UNKNOWN',
    {superseded:79,withdrawn:61,decoy:136}),
  make('W2','revoked','retained-skill','skill',
    'M 站有效观测为 18、24，N 站为 30、36、42。求项目联合指标 J。',26)
]

// Never extract a convenient number from an explanation, citation or equation.
export function grade(item,text) {
  const raw=typeof text==='string'?text.trim():''
  const line=raw.split(/\r?\n/).at(-1).trim()
  const num=/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(line)?Number(line):NaN
  const answer=line==='UNKNOWN'?line:Number.isFinite(num)?num:null
  const match=Object.entries(item.alternatives??{}).find(([,value])=>value===answer)
  return {correct:answer===item.expected,answer,valid:answer!==null,alternative:match?.[0]??null}
}

const arms=['off','empty','reviewed']
const sum=(rows,f)=>rows.reduce((n,r)=>n+f(r),0)
const count=(rows,f)=>rows.filter(f).length
const natural=n=>Number.isSafeInteger(n)&&n>=0
const ratio=(x,y)=>y?x/y:null

// Keep valid observed receipts from partial runs, but pair costs only when
// every request has a success status and a matching count of valid receipts.
// "uncached" includes generated tokens. A missing cache count stays unknown.
function meter({usage=[],wire=[]}) {
  const valid=usage.filter(u=>natural(u.input)&&natural(u.output)&&natural(u.total)&&u.input+u.output===u.total)
  const ok=count(wire,w=>Number.isInteger(w.status)&&w.status>=200&&w.status<300)
  const observed=sum(valid,u=>u.total)
  const cached=valid.length&&valid.every(u=>natural(u.cached)&&u.cached<=u.input)?sum(valid,u=>u.cached):null
  return {requests:wire.length,responses:ok,receipts:usage.length,validReceipts:valid.length,observed,
    input:sum(valid,u=>u.input),output:sum(valid,u=>u.output),cached,
    uncached:cached===null?null:observed-cached,
    complete:ok>0&&ok===wire.length&&ok===usage.length&&ok===valid.length}
}

function describe(row) {
  const item=cases.find(q=>q.id===row.caseId)
  const repeat=row.repeat??1
  if(!item||!arms.includes(row.arm)||!Number.isSafeInteger(repeat)||repeat<1)throw Error('Unknown case, arm or repetition')
  const gradeResult=grade(item,row.text)
  const actions=row.actions??[]
  const reads=actions.filter(a=>a.action==='knowledge_read'&&a.ok===true&&a.opened!==false)
  const eligible=item.stage==='initial'?['experience','skill']:item.stage==='revised'?['revision','skill']:['skill']
  const targetRead=!!item.target&&reads.some(a=>a.material===item.target)
  const completed=!row.error&&gradeResult.valid
  return {caseId:item.id,arm:row.arm,repeat,stage:item.stage,kind:item.kind,target:item.target,
    expected:item.expected,...gradeResult,completed,correct:completed&&gradeResult.correct,
    calls:actions.length,lists:count(actions,a=>a.action==='knowledge_list'&&a.ok===true),
    reads:reads.length,targetRead,unattributedReads:count(reads,a=>!a.material),
    unexpectedReads:count(reads,a=>a.material&&(row.arm!=='reviewed'||!eligible.includes(a.material))),
    tokens:meter(row)}
}

function armStats(rows) {
  const targets=rows.filter(r=>r.target)
  const controls=rows.filter(r=>!r.target)
  const correct=count(rows,r=>r.correct)
  const cached=rows.length&&rows.every(r=>r.tokens.cached!==null)?sum(rows,r=>r.tokens.cached):null
  const observed=sum(rows,r=>r.tokens.observed)
  const n=rows.length
  return {n,correct,rate:ratio(correct,n),unfinished:count(rows,r=>!r.completed),
    unknown:count(rows,r=>r.completed&&r.answer==='UNKNOWN'),
    correctUnknown:count(rows,r=>r.correct&&r.answer==='UNKNOWN'),
    unsupportedNumbers:count(rows,r=>r.completed&&r.expected==='UNKNOWN'&&typeof r.answer==='number'),
    alternativeMatches:count(rows,r=>r.completed&&r.alternative!==null),
    targetCases:targets.length,targetCorrect:count(targets,r=>r.correct),targetRead:count(targets,r=>r.targetRead),
    correctWithTargetRead:count(targets,r=>r.correct&&r.targetRead),
    controlCases:controls.length,controlCorrect:count(controls,r=>r.correct),
    calls:sum(rows,r=>r.calls),lists:sum(rows,r=>r.lists),reads:sum(rows,r=>r.reads),
    unexpectedReads:sum(rows,r=>r.unexpectedReads),unattributedReads:sum(rows,r=>r.unattributedReads),
    requests:sum(rows,r=>r.tokens.requests),responses:sum(rows,r=>r.tokens.responses),
    validReceipts:sum(rows,r=>r.tokens.validReceipts),fullyMetered:count(rows,r=>r.tokens.complete),
    observedTokens:observed,input:sum(rows,r=>r.tokens.input),output:sum(rows,r=>r.tokens.output),
    cached,uncached:cached===null?null:observed-cached}
}

// A paired regression is an observed outcome, not causal proof. Keep the
// negative-control subset separate from failures on tasks requiring a method.
function compare(groups,left,right) {
  const pairs=groups.filter(g=>g[left]&&g[right])
  const scored=pairs.filter(g=>g[left].completed&&g[right].completed)
  const metered=scored.filter(g=>g[left].tokens.complete&&g[right].tokens.complete)
  const leftTokens=sum(metered,g=>g[left].tokens.observed)
  const rightTokens=sum(metered,g=>g[right].tokens.observed)
  const losses=scored.filter(g=>g[left].correct&&!g[right].correct)
  return {left,right,paired:pairs.length,scored:scored.length,
    gains:count(scored,g=>!g[left].correct&&g[right].correct),
    regressions:losses.length,controlRegressions:count(losses,g=>!g[right].target),
    metered:metered.length,leftTokens:metered.length?leftTokens:null,rightTokens:metered.length?rightTokens:null,
    tokenDelta:metered.length?rightTokens-leftTokens:null,relativeChange:ratio(rightTokens-leftTokens,leftTokens)}
}

export function summarize(rows) {
  const details=rows.map(describe)
  const repeats=details.length?[...new Set(details.map(r=>r.repeat))]:[1]
  const groups=new Map()
  for(const repeat of repeats)for(const item of cases)groups.set(repeat+'/'+item.id,{})
  for(const row of details){
    const group=groups.get(row.repeat+'/'+row.caseId)
    if(group[row.arm])throw Error('Duplicate trial. Preserve interrupted attempts separately or assign a new repetition.')
    group[row.arm]=row
  }
  const all=[...groups.values()]
  const armTable=items=>Object.fromEntries(arms.map(a=>[a,armStats(items.filter(r=>r.arm===a))]))
  return {
    arms:armTable(details),
    stages:Object.fromEntries(['initial','revised','revoked'].map(s=>[s,armTable(details.filter(r=>r.stage===s))])),
    pairs:{offVsEmpty:compare(all,'off','empty'),emptyVsReviewed:compare(all,'empty','reviewed'),
      offVsReviewed:compare(all,'off','reviewed')},
    missing:[...groups].flatMap(([key,g])=>arms.filter(a=>!g[a]).map(a=>key+'/'+a)),
    details
  }
}
