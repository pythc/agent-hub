import type { MouseEvent, ReactNode } from 'react'
import { Atom, FileText, Globe } from 'lucide-react'
import type { ChatDelivery } from '../../src/chat-deliveries.ts'
import { AppBrand } from './app-brand.tsx'
import { downloadUrl } from './delivery-links.ts'
import type { Localize } from './composer-commands.tsx'
import docker from '../../src/ui/assets/docker-docs.png'
import gitlab from '../../src/ui/assets/gitlab-docs.png'

import { referenceExtension, workspaceReference, type WorkspaceReference } from './workspace-reference.ts'

export type OpenWorkspaceReference = (file: WorkspaceReference, opener: HTMLElement) => void

const fileTypes: Record<string, {name: string; tone: string}> = {
  ts:{name:'TS',tone:'blue'}, js:{name:'JS',tone:'amber'}, css:{name:'CSS',tone:'blue'}, scss:{name:'CSS',tone:'rose'},
  py:{name:'PY',tone:'blue'}, go:{name:'GO',tone:'blue'}, rs:{name:'RS',tone:'amber'}, sh:{name:'SH',tone:'green'},
  json:{name:'{}',tone:'amber'}, md:{name:'MD',tone:'neutral'}, tex:{name:'TEX',tone:'green'}, sql:{name:'SQL',tone:'blue'},
  pdf:{name:'PDF',tone:'rose'}, xlsx:{name:'XLS',tone:'green'}, docx:{name:'DOC',tone:'blue'},
}
function FileMark({path}: {path:string}) {
  const ext=referenceExtension(path), type=ext?fileTypes[ext]:undefined
  if(ext==='tsx'||ext==='jsx')return <Atom size={14} data-tone="blue"/>
  return type?<span className="chat-link-extension" data-tone={type.tone} aria-hidden="true">{type.name}</span>:<FileText size={14}/>
}

const brands = [
  ['github.com','github'],['feishu.cn','feishu'],['larksuite.com','feishu'],['linear.app','linear'],
  ['notion.so','notion'],['notion.site','notion'],['slack.com','slack'],
] as const
function WebsiteMark({host}: {host:string}) {
  const isDomain=(domain:string)=>host===domain||host.endsWith('.'+domain)
  const branded=brands.find(([domain])=>isDomain(domain))
  if(branded)return <AppBrand category="source" kind={branded[1]} size={14}/>
  if(isDomain('docker.com'))return <img src={docker} alt="" width={14} height={14}/>
  if(isDomain('gitlab.com'))return <img src={gitlab} alt="" width={14} height={14}/>
  if(isDomain('arxiv.org'))return <span className="chat-link-extension" data-tone="rose" aria-hidden="true">arX</span>
  return <Globe size={14}/>
}

function LinkContents({icon, children, lines}: {icon: ReactNode; children: ReactNode; lines?: string}) {
  return <>
    <span className="chat-link-mark" aria-hidden="true">{icon}</span>
    <span className="chat-link-text">
      <span className="chat-link-label">{children}</span>
      {lines && <span className="chat-link-line"> {lines}</span>}
    </span>
  </>
}

export function InlineLink({href,children,files,openReference,L}: {
  href?:string;children:ReactNode;files?:ChatDelivery[];openReference:OpenWorkspaceReference;L:Localize
}) {
  if(!href)return <span>{children}</span>
  const reference=workspaceReference(href)
  if(reference){
    const {path,line,endLine}=reference
    const lines=line===undefined ? undefined : endLine && endLine!==line
      ? L('lines '+line+'–'+endLine,'第 '+line+'–'+endLine+' 行')
      : L('line '+line,'第 '+line+' 行')
    const open=(event:MouseEvent<HTMLButtonElement>)=>openReference(reference,event.currentTarget)
    return <button type="button" className="chat-inline-link" title={path} onClick={open}>
      <LinkContents icon={<FileMark path={path}/>} lines={lines}>{children}</LinkContents>
    </button>
  }
  const file=files?.find(file=>downloadUrl(file)===href)
  if(file)return <a className="chat-inline-link" href={href} title={file.name}>
    <LinkContents icon={<FileMark path={file.name}/>}>{children}</LinkContents>
  </a>
  if(/^(?:https?:\/\/|\/\/)/i.test(href)){
    let host: string
    try {host=new URL(href.startsWith('//')?'https:'+href:href).hostname}
    catch{return <span>{children}</span>}
    return <a className="chat-inline-link" href={href} target="_blank" rel="noopener noreferrer" title={host}>
      <LinkContents icon={<WebsiteMark host={host}/>}>{children}</LinkContents>
    </a>
  }
  return <a href={href}>{children}</a>
}
