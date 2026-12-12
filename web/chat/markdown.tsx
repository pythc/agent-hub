import {defaultUrlTransform} from 'react-markdown'
import type {ChatDelivery} from '../../src/chat-deliveries.ts'
import {deliveryHref} from './delivery-links.ts'
import {MarkdownTextPrimitive, type SyntaxHighlighterProps} from '@assistant-ui/react-markdown'
import type {Element, Root} from 'hast'
import remarkMath from 'remark-math'
import remarkGfm from 'remark-gfm'
import rehypeKatex from 'rehype-katex'
import {normalizeMath,remarkDisplayMath} from './math.ts'
import {CopyButton} from './copy-button.tsx'
import { SlackSearchLink, liveLink } from './slack-live-search.tsx'
import { InlineLink, type OpenWorkspaceReference } from './inline-link.tsx'
import { workspaceReference } from './workspace-reference.ts'
import 'katex/dist/katex.min.css'

function codeFrames(){
  function wrap(node:Root|Element){
    node.children.forEach((child,index)=>{
      if(child.type!=='element')return
      if(child.tagName==='pre' && child.children.some(item=>item.type==='element' && item.tagName==='code')){
        node.children[index]={type:'element',tagName:'div',properties:{className:['code-frame']},children:[child]}
      }else wrap(child)
    })
  }
  return wrap
}

function DiffCode({code, components: {Pre, Code}}: SyntaxHighlighterProps) {
  const lines = code.replace(/\n$/, '').split('\n')
  return <Pre className="appearance-diff"><Code>{lines.map((line, index) => {
    const change = line.startsWith('+') && !/^\+\+\+\s/.test(line) ? 'add' : line.startsWith('-') && !/^---\s/.test(line) ? 'remove' : null
    return <span key={index} className={'appearance-diff-line' + (change ? ' appearance-diff-' + change : '')}>{change ? <><span className="appearance-diff-marker">{line[0]}</span>{line.slice(1)}</> : line}</span>
  })}</Code></Pre>
}

export default function Markdown({L,files,openReference}:{L:(en:string,zh:string)=>string;files?:ChatDelivery[];openReference:OpenWorkspaceReference}){
  return <MarkdownTextPrimitive smooth={false} defer preprocess={normalizeMath}
    componentsByLanguage={{diff: {SyntaxHighlighter: DiffCode}}}
    remarkPlugins={[remarkGfm,remarkMath,remarkDisplayMath]}
    rehypePlugins={[[rehypeKatex,{trust:false,strict:'ignore',maxExpand:1000}],codeFrames]}
    urlTransform={(url,key)=>{
      const resolved=files?deliveryHref(url,files):url
      const reference=key==='href' && workspaceReference(url)
      if(reference && (!resolved || resolved===url || reference.line!==undefined))return url
      return defaultUrlTransform(resolved)
    }}
    components={{
      a:({href,children})=>href && liveLink.test(href)?<SlackSearchLink href={href} L={L}>{children}</SlackSearchLink>
        :<InlineLink href={href} files={files} openReference={openReference} L={L}>{children}</InlineLink>,
      img:({alt})=><span>{alt}</span>,
      CodeHeader:({language,code})=>{
        const label=language && !/^(text|txt|plain|plaintext)$/i.test(language) ? language : undefined
        return <div className="code-header" data-language={label||undefined}>
          {label && <span>{label}</span>}
          <CopyButton value={code} L={L} label={label?L('Copy code','复制代码'):L('Copy text block','复制文本块')}/>
        </div>
      },
    }}/>
}
