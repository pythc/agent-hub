import { assertNoMemorySecret, normalizeMemory } from './memory-policy.ts'
import { stableDigest } from './sources.ts'

const remember=/^(?:请(?:你)?|帮我|麻烦你)?(?:记住|记下|记得|牢记|记一下|以后记住|please\s+remember\b|remember\b|keep in mind\b)(?:\s+that\b)?[\s:：,，]*/iu
const preference=/^(?:我的.{1,60}(?:是|叫|为|改成|改为)|我(?:叫|住在|喜欢|偏好|习惯|不喜欢|希望你)|以后(?:请|都|用)|今后|始终|每次|通常|总是|请叫我|(?:项目|代号|暗号|偏好).{0,24}(?:是|叫|为|改成)|my .{1,48} (?:is|are) |i (?:prefer|like|live in|am) |always |never |call me |from now on\b)/iu
const change=/(?:改成|改为|更正为|更新为|换成|以后(?:都)?用|今后(?:都)?用|\b(?:changed? to|now is|is now|from now on)\b)/iu
const forget=/^(?:请(?:你)?|帮我|麻烦你)?(?:忘掉|忘记|删除记忆|清除记忆|不要再记|删除这条记忆|please forget\b|forget\b)\s*[:：]?\s*/iu
const noSave=/(?:别|不要|不能|不用|请勿|不许)(?:再)?(?:记住|记下|保存|记录|记忆|存入|记)|(?:do not|don['’]t|never) (?:save|store|remember)/iu
const restricted=/(?:不要|不能|禁止|别|不许|不准|不要再|不在).{0,25}(?:群|公开|转告|透露|告诉别人|分享)|(?:仅限|只在|只限|仅在|仅供|只能在|只留在?|仅留在?|只告诉).{0,8}(?:私聊|私信|你我)|保密|私密|不外传|(?:private|dm|private chat) only|only in (?:our |a )?(?:dm|private chat)|keep .{0,40}private|do(?: not|n['’]t) (?:share|tell|mention|repeat)/iu
const temporary=/(?:这次|这一次|本次|这回|暂时|临时|今天先|仅今天|只用一次|仅此一次|这一轮|这轮|\b(?:this time|just for|for now|today only|temporar(?:y|ily)|this once|one[- ]off)\b)/iu
const hypothetical=/^(?:假如|如果|假定|假设|举例|示例|比方|也许|可能|设想|据说|引用|转述|他说|她说|你说|if\b|suppose\b|imagine\b|example\b|maybe\b|what if\b|[“"'「>`])/iu
const sensitive=/(?:密码|口令|令牌|密钥|验证码|身份证|银行卡|信用卡|手机号|电话号码|家庭住址|收件地址|password|passwd|passcode|api[ _-]?key|access[ _-]?token|bearer\s+|-----BEGIN |\b(?:sk|ghp|github_pat)[-_][\w-]{10,}|[\w.+-]+@[\w.-]+\.\w+|(?:\d[ -]?){11,})/iu
export function safe(text:string){
  try{assertNoMemorySecret(text)}catch{return false}
  return !sensitive.test(text)
}
export const shareable=(text:string)=>safe(text)&&!restricted.test(text)&&!noSave.test(text)
export const untag=(text:string)=>text.trim().replace(/^(?:[@＠][^，,、：:\s]+[\s,，、：:]*)+/u,'').trim()
const strip=(value:string)=>value.trim().replace(/[。.!！]+$/u,'').trim()
export const resetRequest=(s:string)=>/^(?:请)?(?:重新开始(?:这段|当前|本次)?(?:对话|会话)|重置(?:当前|本次)?(?:对话|会话|上下文)|清空短期上下文|reset (?:this |the )?(?:conversation|context)|start a new conversation)$/iu.test(strip(s))
export const listRequest=(s:string)=>/(?:你(?:还|都)?记(?:得|住)(?:了)?(?:我|关于我)?(?:的)?(?:哪些|什么)|你(?:有|的)(?:什么|哪些)?(?:长期)?记忆|(?:列出|查看|展示).{0,6}记忆|what (?:do you (?:know|remember)|have you (?:stored|saved)) (?:about (?:me|us)|so far)|list (?:my |your )?memories)/iu.test(s)
export const workRequest=(s:string)=>/(?:做过|做了|处理过|工作记录|工作日志|工作经历|任务记录|上次.{0,12}(?:工作|文件|任务|结果|交付)|work log|what (?:did|have) (?:you|we) (?:do|done|deliver))/iu.test(s)

const profilePatterns=[
 ['name',/^(?:我叫|我的(?:名字|姓名|称呼|昵称)(?:是|改成|改为)|(?:请|以后)?叫我|my name is |call me )([^\s，,、。!?！？；;：:]{1,30}(?: [\p{L}-]{1,20}){0,2})$/iu],
 ['timezone',/^(?:(?:我的)?(?:默认)?时区(?:是|为|改为|改成|用)|my time ?zone is )\s*([\p{L}_/+\d:-]{2,40})$/iu],
 ['language',/^(?:(?:我的)?(?:默认|首选|偏好|回复)语言(?:是|为|改为|用)|my (?:preferred |default )?language is )\s*([\p{L}-]{2,20})$/iu],
] as const
export function profileField(text:string){
  for(const [field,pattern] of profilePatterns)if(pattern.test(text))return field
}
export function topic(text:string){
  return normalizeMemory(text.replace(/^(?:请|今后|从现在起|以后|我的|my |the |please |from now on[ ,]*)+/iu,'').replace(/(?:以后|今后|从现在起|现在|以后都|之前|现在都)$/u,'').replace(/的/gu,''))
}
const divider=/(?:更新为|改为|改成|更正为|换成|是|叫|为|用|[:：]|\s+(?:is now|is|are|changed to|=)\s+)/iu
export function attribute(text:string){
  const i=text.search(divider)
  return i>0&&i<=100?topic(text.slice(0,i)):''
}
export type Decision =
 |{type:'forget'|'restrict';query:string;last:boolean;all:boolean}
 |{type:'save';text:string;start:number;key:string;field?:string;personal:boolean;rule:boolean;candidate:boolean;explicit:boolean;correct:boolean;relative:boolean}
 |{type:'skip'|'reset'}
const skip={type:'skip'} as const
export function decide(raw:string,selection?:string,explicitOnly=false):Decision{
  const request=untag(raw)
  if(!request||request.length>3000)return skip
  if(resetRequest(request))return {type:'reset'}
  const remove=forget.test(request),personal=restricted.test(request)
  const explicit=remember.test(request)||personal&&/^(?:请)?(?:只在|仅在|仅限|只限)(?:私聊|私信)(?:中|里)?(?:记住|记下|保存)/u.test(request)
  const value=strip(request.replace(/^(?:请)?(?:只在|仅在|仅限|只限)(?:私聊|私信)(?:中|里)?(?=记住|记下|保存)/u,'').replace(remember,'')).trim()
  if(!safe(request)||hypothetical.test(request)||hypothetical.test(value)||noSave.test(request)&&!remove)return skip
  if(selection&&(remove||personal||!request.includes(selection)||!selection.trim()))return skip
  const relativeLast=/(?:^(?:以后|今后)?(?:只在|只留在|仅限)(?:私聊|私信)(?:中|里)?(?:用|使用|说)?$|这条|刚才|上面|上一条|这件事|这件事情|这个|这项|刚说的|^that$|^it$|the last|what I just|keep (?:that|this|it) private)/iu
  if(!remove&&(/[？?]/u.test(request)||!explicit&&/(?:什么|哪里|何处|哪(?:一)?个|是谁|几点|多少|啥|哪天)(?:来着|呀|啊|呢)?[。!！]?$/u.test(request)))return skip
  const statement=strip(value.split(/[。！？\n]|[.!?]\s/u)[0]!)
  if(remove||personal&&!explicit&&(relativeLast.test(request)||!attribute(statement)||!preference.test(statement)&&!change.test(statement))){
    const query=strip(request.replace(forget,'')).replace(/(?:的记忆|这条记忆|这个记忆)$/u,'')
    return {type:remove?'forget':'restrict',query,last:relativeLast.test(query)||remove&&/^(?:这条记忆|这件事)$/u.test(strip(request.replace(forget,''))),all:remove&&/^(?:所有|全部|一切|之前的|所有记忆|全部记忆|所有的记忆|all|everything|all memories)$/iu.test(query)}
  }
  if(temporary.test(request)||/^(?:请问|你还记得|还记得)|(?:吗|么|呢)$/u.test(statement))return skip
  if(explicitOnly&&!explicit)return skip
  let text=selection??statement
  if(personal){
    const prefix=text.split(/[,，;；]/u)
    text=prefix.find(x=>!restricted.test(x)&&!!x.trim())?.trim()??text
    text=text.replace(remember,'')
  }
  if(text.length<2||text.length>400||!raw.includes(text)||hypothetical.test(text))return skip
  const field=profileField(text),correct=change.test(text)
  const rule=/^(?:请(?:总是|一直)|以后|今后|总是|每次|始终|永远|我(?:偏好|喜欢|不喜欢|习惯|希望你)|always |never |from now on|i prefer )/iu.test(text)
  const candidate=!explicit&&!field&&!correct&&!preference.test(text)&&!personal
  if(candidate&&!selection&&(!/^(?:请|麻烦|帮我|请你|please |could you )/iu.test(text)||
    !/(?:结论|依据|格式|风格|语言|语气|先.{1,24}再|用.{1,12}(?:回答|回复|写)|简洁|详细|summary|format|style|tone|brief|concise|bullet|evidence)/iu.test(text)))return skip
  const relative=/^(?:以后|今后|请|从现在起|现在|把它|它|这个|这条|from now on[ ,]*|please )*(?:都)?(?:改成|改为|换成|更正为|更新为|change (?:that|it) to )/iu.test(text)
  const key=stableDigest(field?'profile:'+field:'attribute:'+(attribute(text)||topic(text)))
  return {type:'save',text,start:raw.indexOf(text),key,field,personal,rule,candidate,explicit,correct,relative}
}
