import {NodeRevision,type NodeProposal} from './NodeRevision.tsx'
import {NodeTrial} from './NodeTrial.tsx'
import {createPortal} from 'react-dom'
import {BranchSettings} from './BranchSettings.tsx'
import {canonicalSemantics, getHandleLabels, outputPorts} from './editor.ts'
import {nodeKind, type StepKind} from './transforms.ts'
import {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react'
import {
  AlertTriangle,
  Check,
  ChevronRight,
  Download,
  X,
  Pencil,
  Play,
  Plus,
  Save,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from 'lucide-react'
import type {FlowDocument} from '../../../src/flow-contract.ts'
import type {CanvasEdge, CanvasNode} from '../../../src/flow-graph-shared.ts'
import {SelectField, TextField, TextAreaField} from '../../ui/controls.tsx'
import {
  GlassButton,
  GlassIconButton,
  JsonTreeInspector,
  GlassTooltip,
} from '../lumina/LuminaPrimitives.tsx'
import * as api from '../../workspace-ui/src/live/api'
import {useInterfacePreferences} from '../../workspace-ui/src/live/interfacePreferences'
import '../lumina/lumina-kit.css'
import {FlowCanvas, kindIcon, STEP_CATALOG, type CanvasTool, friendlyEdgeLabel, friendlyKindName, type Labels} from './FlowCanvas.tsx'
import {CanvasAnnotationIcon, type WorkflowAnnotation} from './CanvasAnnotations.tsx'
import {FlowBindingDialog} from './FlowBindingDialog.tsx'
import {bindingsComplete, prefillBindings, type BindingChoices, type ImportPreviewPayload} from './FlowBindingFields.tsx'
import {FlowInspector, WorkflowVerifyPanel, type FlowRunDetail} from './FlowInspector.tsx'
import {
  createBlankWorkflow,
  editedFlow,
  initialGraph,
  insertBlockIntoGraph,
  moveStepInGraph,
  newBlock,
  removeNodeFromGraph,
  replaceBlockInGraph,
  safeJsonParse,
} from './editor.ts'
import './workflows.css'

function formatFlowError(cause: unknown, L: Labels): string {
  const obj = cause as {payload?: {code?: unknown;error?:string; diagnostics?: unknown}; message?: string} | null
  const code = typeof obj?.payload?.code === 'string' ? obj.payload.code : obj?.message ?? String(cause)
  const messages: Record<string, [string, string]> = {
    validation_error: ['Check the workflow settings and input values, then try again.', '请检查工作流配置和输入内容后重试。'],
    flow_size_exceeded: ['Workflow file exceeds the 512 KB limit.', '工作流文件超过 512 KB 上限。'],
    flow_depth_exceeded: ['Workflow JSON nesting exceeds depth limit (24).', '工作流 JSON 嵌套深度超过上限 (24)。'],
    flow_invalid_json: ['Valid JSON without comments or trailing commas is required.', '仅支持标准 JSON 格式。'],
    flow_duplicate_key: ['Duplicate keys detected in JSON.', '工作流 JSON 中包含重复键。'],
    flow_digest_mismatch: ['Verification digest does not match this workflow body.', '工作流内容校验摘要不匹配。'],
    flow_compile_failed: ['Workflow graph has configuration errors.', '流程图存在待修正的节点或连线问题。'],
    binding_required: ['Workflow needs capability configuration before running.', '当前工作流引用的模型或工具未完成配置。'],
  }
  const base = messages[code] ? L(...messages[code]) : (obj?.payload?.error??obj?.message??code).replace(/^Error: /,'')
  if (Array.isArray(obj?.payload?.diagnostics) && obj.payload.diagnostics.length) {
    return `${base} — ${obj.payload.diagnostics.map((d: any) => d.message ?? JSON.stringify(d)).join('; ')}`
  }
  return base
}

const english: Labels = en => en
const chinese: Labels = (_, zh) => zh

export default function FlowsWorkspace({
  selected,
  onBuild,
  fresh = false,
  onSaved,
}: {
  selected: string
  fresh?: boolean
  onSaved: (id: string) => void
  onBuild: (description: string, contextFile?: File) => Promise<void>
}) {
  // The embedded canvas has its own document. Follow live workspace settings
  // without replacing the editor (or recreating a user's unsaved workflow).
  const {language} = useInterfacePreferences()
  const L = language === 'en' ? english : chinese
  useEffect(() => {
    document.documentElement.lang = language === 'en' ? 'en' : 'zh-CN'
  }, [language])

  const [doc, setDoc] = useState<FlowDocument>()
  const [savedEditor, setSavedEditor] = useState('')
  const [baselineSemantics, setBaselineSemantics] = useState<string>('')
  const [graph, setGraph] = useState<{nodes: CanvasNode[]; edges: CanvasEdge[]}>({nodes: [], edges: []})
  const {nodes, edges} = graph
  const [trialNode,setTrialNode]=useState('')
  const [nodeHistory,setNodeHistory]=useState<string|null>(null)
  const [pickedNode, setPickedNode] = useState('')
  const [pickedEdge, setPickedEdge] = useState('')
  const [reportOpen, setReportOpen] = useState(false)

  const [busy, setBusy] = useState(false)
  const [runningVerify, setRunningVerify] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  useEffect(() => {
    if (!error && !notice) return
    const timer = window.setTimeout(() => { setError(''); setNotice('') }, error ? 4500 : 1500)
    return () => window.clearTimeout(timer)
  }, [error, notice])

  const [input, setInput] = useState('{}')
  const [run, setRun] = useState<FlowRunDetail>()
  const [verifyPendingApprovalRunId, setVerifyPendingApprovalRunId] = useState<string | null>(null)

  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const renameCommitLockRef = useRef(false)

  const [pendingBinding, setPendingBinding] = useState<{preview: ImportPreviewPayload; bindings: BindingChoices}>()

  const [inlineId, setInlineId] = useState<string | null>(null)
  const [revisionTarget,setRevisionTarget]=useState('')
  const [annotating, setAnnotating] = useState(false)
  const closeAnnotations = useCallback(() => setAnnotating(false), [])
  const [revisionNumber,setRevisionNumber]=useState(0)

  const request = useCallback(
    <T,>(path: string, body?: unknown) =>
      body === undefined ? api.request<T>('/api/flows' + path) : api.command<T>('/api/flows' + path, body),
    [],
  )

  const loadTools=useCallback(()=>request<CanvasTool[]>('/catalog/tools'),[request])
  const loadDocumentIntoEditor = useCallback((nextDoc: FlowDocument) => {
    const g = initialGraph(nextDoc)
    const positions = Object.fromEntries(g.nodes.map(node => [node.id, node.position]))
    const normalized = {...nextDoc, meta: {...nextDoc.meta, layout: {...nextDoc.meta?.layout, nodes: positions}}}
    setSavedEditor(JSON.stringify({doc:normalized,graph:g}))
    setDoc(normalized)
    setGraph(g)
    setBaselineSemantics(canonicalSemantics(nextDoc))
    setPickedNode('')
    setPickedEdge('')
    setReportOpen(false)
    setRun(undefined)
    setVerifyPendingApprovalRunId(null)
    setRenamingId(null)
    setInlineId(null)
    setError('')
    const defaults=Object.fromEntries(Object.entries(nextDoc.inputs.properties??{}).flatMap(([key,field])=>
      field&&typeof field==='object'&&!Array.isArray(field)&&field.default!==undefined?[[key,field.default]]:[]))
    setInput(JSON.stringify({...defaults,...nextDoc.fixtures.samples[0]?.inputs},null,2))
  }, [])

  useEffect(() => {
    let alive = true
    setError('')
    setNotice('')
    void (async () => {
      try {
        if (fresh) {
          loadDocumentIntoEditor(createBlankWorkflow(selected,L('Untitled workflow','未命名工作流')))
          return
        }
        const loaded = await request<FlowDocument>('/' + encodeURIComponent(selected))
        if (alive) loadDocumentIntoEditor(loaded)
      } catch (e) {
        if (alive) setError(formatFlowError(e, L))
      }
    })()
    return () => {
      alive = false
    }
  }, [selected, request, loadDocumentIntoEditor, fresh])

  const runAction = async (fn: () => Promise<void>) => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await fn()
    } catch (e) {
      setError(formatFlowError(e, L))
    } finally {
      setBusy(false)
    }
  }

  const validateSource = useCallback(
    (source: string) => api.command<{error?: {message: string; line: number}}>('/api/flows/validate/source', {source}),
    [api],
  )

  const graphState = useMemo(
    () => (doc ? editedFlow(doc, nodes, edges, baselineSemantics) : undefined),
    [doc, nodes, edges, baselineSemantics],
  )

  const currentDoc = graphState?.draftDocument ?? doc
  const submitAnnotations = async (items: WorkflowAnnotation[]) => {
    if (!currentDoc) return
    const context = {
      format: 'roppo-workflow-annotations',
      workflowId: currentDoc.id,
      name: currentDoc.name,
      executionDigest: currentDoc.executionDigest,
      ...((fresh || hasUnsavedChanges) && {canvas: graphState?.document, fresh}),
      annotations: items.map(({number, title, instruction, targets, point, region}) => ({
        number, title, instruction: instruction.trim(), point, region,
        targets,
      })),
    }
    const text = items.filter(item => item.instruction.trim()).map(item => {
      const instruction = item.instruction.trim()
      const label = L(`Location ${item.number}`, `${item.number}号位置`)
      return instruction.startsWith(label) ? instruction : label + L(': ', '，') + instruction
    }).join('\n\n')
    setBusy(true)
    setError('')
    try {
      if (!graphState?.document) throw Error(graphState?.diagnostics[0]?.message ?? L('Invalid canvas', '画布结构有误'))
      const basename = Array.from(currentDoc.name.replace(/[\x00-\x1f\x7f/\\]/g, '-')).slice(0, 110).join('')
      await onBuild(text, new File([JSON.stringify(context)], basename + L('-annotations.json','-修改标注.json'), {type:'application/json'}))
      closeAnnotations()
    } catch (e) {
      setError(formatFlowError(e, L))
      throw e
    } finally {
      setBusy(false)
    }
  }
  const [environmentTools,setEnvironmentTools]=useState<CanvasTool[]>()
  const toolSlots = currentDoc?.requirements.toolSlots
  const checkToolsFor = toolSlots && Object.keys(toolSlots).length ? currentDoc?.id : undefined
  useEffect(()=>{
    setEnvironmentTools(undefined)
    if(!checkToolsFor)return
    let active=true
    loadTools().then(items=>{if(active)setEnvironmentTools(items)},()=>{})
    return ()=>{active=false}
  },[checkToolsFor,loadTools])
  const unavailable = useMemo(()=>{
    if (!environmentTools || !toolSlots) return []
    const byConnection = new Map<string,Set<string>>()
    for (const tool of environmentTools) {
      if (tool.kind==='skill') continue
      const names = byConnection.get(tool.id) ?? new Set<string>()
      names.add(tool.name)
      byConnection.set(tool.id,names)
    }
    const connections = [...byConnection.values()]
    return [...new Set(Object.values(toolSlots)
      .filter(slot=>slot.tools.length && !connections.some(names=>slot.tools.every(name=>names.has(name))))
      .flatMap(slot=>slot.tools))]
  },[environmentTools,toolSlots])
  const selectedBlock = nodes.find((n) => n.id === pickedNode)?.data.block
  useEffect(()=>setTrialNode(''),[pickedNode])
  const pickedStart=pickedNode===currentDoc?.execution.root.id
  const pickedKind=selectedBlock?nodeKind(selectedBlock):'output'
  const PickedIcon=pickedStart?Play:kindIcon(pickedKind)
  const editorSnapshot = useMemo(() => JSON.stringify({doc,graph}), [doc,graph])
  const latestSnapshot = useRef(editorSnapshot)
  const savedSnapshot = useRef(savedEditor)
  useLayoutEffect(() => {
    latestSnapshot.current = editorSnapshot
    savedSnapshot.current = savedEditor
  }, [editorSnapshot, savedEditor])
  const hasUnsavedChanges = !!doc && editorSnapshot !== savedEditor
  const [externalChange, setExternalChange] = useState<'revision' | 'deleted'>()
  useEffect(() => {
    setExternalChange(undefined)
    if (fresh) return
    const controller = new AbortController()
    const signal = controller.signal
    const read = <T,>(path: string) => api.request<T>('/api/flows' + path, {signal})
    let revision: number | undefined
    let retry: number
    async function sync() {
      try {
        const version = await read<{revision: number}>('/revision')
        if (version.revision !== revision) {
          const items = await read<{id:string}[]>('')
          if (signal.aborted) return
          const summary = items.find(item => item.id === selected)
          const base = savedSnapshot.current
          const snapshot = base ? JSON.parse(base) as {doc: FlowDocument; graph: typeof graph} : undefined
          const previous = snapshot?.doc
          if (!summary) {
            setExternalChange('deleted')
            if (latestSnapshot.current === base) {
              setDoc(undefined)
              setSavedEditor('')
            }
          } else {
            const saved = await read<FlowDocument>('/' + encodeURIComponent(selected))
            if (signal.aborted) return
            if (!previous || previous.id !== saved.id || previous.executionDigest !== saved.executionDigest) {
              if (!previous || latestSnapshot.current === savedSnapshot.current) {
                setExternalChange(undefined)
                loadDocumentIntoEditor(saved)
              } else {
                setExternalChange('revision')
              }
            } else {
              setExternalChange(undefined)
              const status = {status: saved.status, name: saved.name, description: saved.description}
              setDoc(current => current?.id === saved.id && current.executionDigest === saved.executionDigest ? {
                ...current,
                status: saved.status,
                name: current.name === previous.name ? saved.name : current.name,
                description: current.description === previous.description ? saved.description : current.description,
              } : current)
              setSavedEditor(current => {
                if (!current) return current
                const prior = JSON.parse(current) as {doc: FlowDocument; graph: typeof graph}
                return prior.doc.id === saved.id && prior.doc.executionDigest === saved.executionDigest
                  ? JSON.stringify({...prior, doc: {...prior.doc, ...status}}) : current
              })
            }
          }
          revision = version.revision
        }
      } catch {
        // Retry transient reads while this workspace remains open.
      } finally {
        if (!signal.aborted) retry = window.setTimeout(sync, 750)
      }
    }
    void sync()
    return () => { controller.abort(); window.clearTimeout(retry) }
  }, [selected, fresh, loadDocumentIntoEditor])

  const runStates = useMemo(
    () => Object.fromEntries((run?.steps ?? []).map((s) => [s.nodeId, s.state])),
    [run],
  )

  const startRename = (item: {id:string;name:string}) => {
    renameCommitLockRef.current = false
    setRenamingId(item.id)
    setRenameDraft(item.name)
  }

  const saveMetadata = (id:string, patch:{name?:string;description?:string}) => {
    setDoc(current => current?.id === id ? {...current,...patch} : current)
  }

  const commitRename = (item:{id:string;name:string}) => {
    if (renameCommitLockRef.current) return
    renameCommitLockRef.current = true
    setRenamingId(null)
    const name = renameDraft.trim()
    if (name && name !== item.name) saveMetadata(item.id,{name})
  }

  const nameEditor = (item:{id:string;name:string}) => (
    <form className="wf-inline-rename-form" onSubmit={event=>{event.preventDefault();commitRename(item)}}>
      <input autoFocus aria-label={L('Workflow name','工作流名称')} className="wf-inline-rename-input"
        value={renameDraft} onFocus={event=>event.currentTarget.select()} onChange={event=>setRenameDraft(event.target.value)}
        onBlur={()=>commitRename(item)} onKeyDown={event=>{
          if(event.key==='Escape' && !event.nativeEvent.isComposing){
            renameCommitLockRef.current=true
            setRenamingId(null)
          }
        }} />
    </form>
  )

  const handleSave = async () => {
    if (!graphState?.document || externalChange) return undefined
    const saved = await request<FlowDocument>('/save', {raw: JSON.stringify(graphState.document), revision: !fresh})
    if (latestSnapshot.current === editorSnapshot) loadDocumentIntoEditor(saved)
    else setSavedEditor(editorSnapshot)
    const preview = await request<ImportPreviewPayload>('/import/preview', {raw: JSON.stringify(saved)})
    const bindings = prefillBindings(preview, 'first')
    if (!bindingsComplete(preview.suggestions, bindings)) {
      // Updating the parent changes the iframe URL. Keep this editor mounted
      // until the user has finished reviewing the saved workflow's bindings.
      setPendingBinding({preview, bindings})
      return
    }
    await bindSaved(saved.id, bindings)
  }

  const bindSaved = async (id: string, bindings: BindingChoices) => {
    await request('/' + encodeURIComponent(id) + '/bind', {requestId: crypto.randomUUID(), bindings})
    setPendingBinding(undefined)
    setNotice(L('Saved', '已保存'))
    onSaved(id)
  }

  const handleVerifyRun = async () => {
    if (!currentDoc) return
    const parsed = safeJsonParse(input)
    if (!parsed.ok) {
      setError(parsed.error)
      return
    }
    setReportOpen(true)
    setRunningVerify(true)
    setError('')
    setNotice('')
    try {
      const draft = hasUnsavedChanges ? JSON.stringify(graphState?.document) : undefined
      const res = await request<{verified: boolean; document: FlowDocument; run: FlowRunDetail}>(
        '/' + encodeURIComponent(currentDoc.id) + '/verify',
        {inputs: parsed.value, draft},
      )
      setRun(res.run)
      if (!draft && res.run.state === 'waiting_approval') {
        setVerifyPendingApprovalRunId(res.run.runId)
      } else {
        setVerifyPendingApprovalRunId(null)
      }
      if (res.verified) {
        if (!draft) {
          setDoc(curr=>curr && ({...curr,status:res.document.status,executionDigest:res.document.executionDigest}))
          setSavedEditor(JSON.stringify({doc:{...doc,status:res.document.status,executionDigest:res.document.executionDigest},graph}))
        }
        setNotice(L('Workflow verification passed.', '效果验证通过，流程可正常跑通。'))
      }
    } catch (e) {
      setError(formatFlowError(e, L))
    } finally {
      setRunningVerify(false)
    }
  }

  const handleExport = async () => {
    const id = currentDoc?.id
    if (!id) return
    const raw = await request<string>('/' + encodeURIComponent(id) + '/export')
    const url = URL.createObjectURL(new Blob([raw], {type: 'application/json'}))
    const a = document.createElement('a')
    a.href = url
    a.download = `${id}.roppo-workflow.json`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const handleInsertStep = async (
    type: StepKind,
    options: {sourcePort?:string; edgeId?: string; afterNodeId?: string; position?: {x: number; y: number}; tool?:CanvasTool},
  ) => {
    if (!currentDoc) return
    const block = newBlock(type, currentDoc, nodes)
    if(block.type==='branch'){block.routed=true;block.cases[0]!.when={op:'and',args:[]}}
    if (options.tool) {
      const tool=options.tool
      if (block.type === 'llm') {
        try {
          const skill = await request<{instructions:string}>('/catalog/skill?id='+encodeURIComponent(tool.id))
          block.instructions=skill.instructions
          block.promptTemplate=tool.name
        } catch(err) {setError(formatFlowError(err,L)); return}
      } else if (block.type === 'tool') {
        block.toolName=tool.name
        block.toolSlot=block.id
        setDoc(curr=>curr && ({...curr,requirements:{...curr.requirements,toolSlots:{...curr.requirements.toolSlots,
          [block.id]:{kind:tool.kind==='mcp'?'mcp':'host_tool',tools:[tool.name],mode:'write',description:tool.id}}}}))
      }
      setDoc(curr=>curr && ({...curr,meta:{...curr.meta,nodeDescriptions:{...curr.meta?.nodeDescriptions,[block.id]:tool.name}}}))
    }
    if (block.type === 'llm' && !currentDoc.requirements.modelSlots[block.modelSlot]) {
      setDoc(prev=>prev && ({...prev,requirements:{...prev.requirements,modelSlots:{...prev.requirements.modelSlots,[block.modelSlot]:{tier:'general',capabilities:[]}}}}))
    }
    const inserted = insertBlockIntoGraph(nodes, edges, block, {
      edgeId: options.edgeId,
      sourcePort:options.sourcePort,
      afterNodeId: options.afterNodeId,
      position: options.position,
    })
    setGraph({nodes: inserted.nodes, edges: inserted.edges})
    setPickedNode(inserted.insertedId)
    setPickedEdge('')

  }

  const handleDeleteNode = useCallback((nodeId: string) => {
    setGraph((prev) => {
      const res = removeNodeFromGraph(prev.nodes, prev.edges, nodeId)
      return res.removed ? {nodes: res.nodes, edges: res.edges} : prev
    })
    setPickedNode((curr) => (curr === nodeId ? '' : curr))
  }, [])

  const handleMoveStep = useCallback((nodeId: string, dir: 'up' | 'down') => {
    setGraph((prev) => {
      const res = moveStepInGraph(prev.nodes, prev.edges, nodeId, dir)
      return res.moved ? {nodes: res.nodes, edges: res.edges} : prev
    })
  }, [])

  const showRun = async (r: FlowRunDetail) => {
    const detail = await request<FlowRunDetail>('/runs/' + encodeURIComponent(r.runId))
    setRun(detail)
    setReportOpen(true)
  }

  const feedback = (error || notice) && createPortal(
    <div className="wf-feedback lg-glass" data-error={!!error}>
      {error ? <ShieldAlert size={15}/> : <Check size={15}/>}
      <span role={error ? 'alert' : 'status'}>{error || notice}</span>
      <button type="button" aria-label={L('Dismiss notification','关闭提示')} onClick={() => { setError(''); setNotice('') }}>
        <X size={14}/>
      </button>
    </div>, document.body)


  const descriptionControl = (item: {id:string; description?:string}) => inlineId === item.id ? (
    <TextField label={L('Description', '描述')} autoFocus defaultValue={item.description ?? ''}
      onBlur={event => {
        const description = event.currentTarget.value.trim()
        setInlineId(null)
        if (description === (item.description ?? '')) return
        saveMetadata(item.id,{description})
      }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Enter') event.currentTarget.blur()
        if (event.key === 'Escape') {
          event.currentTarget.value = item.description ?? ''
          event.currentTarget.blur()
        }
      }} />
  ) : <button type="button" className="wf-description" title={item.description} onClick={() => setInlineId(item.id)}>
    {item.description || L('Add description', '添加描述')}
  </button>

  return (
    <section className="wf-studio roppo-ui" aria-label={L('Workflow studio', '工作流画布')}>
      <header className="wf-studio-bar">
        <div className="wf-bar-left">
          <div className="wf-title-block">
            {currentDoc && renamingId === currentDoc.id ? nameEditor(currentDoc) : (
              <div className="wf-studio-title-row">
                <strong
                  title={currentDoc?.name}
                  onDoubleClick={() => currentDoc && startRename(currentDoc)}
                >
                  {currentDoc?.name ?? selected}
                </strong>
                {currentDoc && (
                  <GlassTooltip text={L('Edit', '修改')} pos="bottom">
                    <GlassIconButton
                      size="sm"
                      tone="quiet"
                      label={L('Edit', '修改')}
                      onClick={() => startRename(currentDoc)}
                    >
                      <Pencil size={12} />
                    </GlassIconButton>
                  </GlassTooltip>
                )}
              </div>
            )}

            {currentDoc && descriptionControl(currentDoc)}
          </div>
        </div>

        <div className="wf-bar-actions">
          {currentDoc && (
            <span
              className={`gate-risk-badge ${
                graphState?.diagnostics.length
                  ? 'is-denied'
                  : graphState?.document?.status === 'verified'
                    ? 'is-approved'
                    : ''
              }`}
            >
              {graphState?.diagnostics.length ? (
                <>
                  <ShieldAlert size={11} />
                  <span>{L('Needs fix', '待完善')}</span>
                </>
              ) : graphState?.document?.status === 'verified' ? (
                <>
                  <ShieldCheck size={11} />
                  <span>{L('Verified', '已验证')}</span>
                </>
              ) : (
                <span>{L('Unverified', '待验证')}</span>
              )}
            </span>
          )}
          {currentDoc && (
            <>
              <GlassButton size="sm" className="wf-bar-command" title={L('Suggest change','提出修改')}
                aria-label={L('Suggest change','提出修改')} icon={<CanvasAnnotationIcon />} aria-pressed={annotating} disabled={busy} onClick={()=>{
                if (annotating) {
                  closeAnnotations()
                } else {
                  setPickedNode('')
                  setPickedEdge('')
                  setReportOpen(false)
                  setAnnotating(true)
                }
              }}><span className="wf-bar-command-label">{L('Suggest change','提出修改')}</span></GlassButton>
              <GlassButton
                size="sm"
                className="wf-bar-command"
                title={L('Save', '保存')}
                aria-label={hasUnsavedChanges ? L('Save unsaved changes', '保存未保存的修改') : L('Save', '保存')}
                data-unsaved={hasUnsavedChanges || undefined}
                disabled={!graphState?.document || !!externalChange || (!fresh && !hasUnsavedChanges)}
                busy={busy}
                icon={<Save size={14} />}
                onClick={() => void runAction(handleSave)}
              >
                <span className="wf-bar-command-label">{hasUnsavedChanges ? L('Save *', '保存 *') : L('Save', '保存')}</span>
              </GlassButton>
              <GlassButton
                size="sm"
                tone="primary"
                className="wf-bar-command"
                title={L('Test run', '测试运行')}
                aria-label={L('Test run', '测试运行')}
                busy={runningVerify}
                disabled={fresh || !!externalChange || !!graphState?.diagnostics.length}
                icon={<Play size={14} />}
                onClick={() => setReportOpen(true)}
              >
                <span className="wf-bar-command-label">{L('Test run', '测试运行')}</span>
              </GlassButton>
              <GlassTooltip text={L('Export', '导出')} pos="bottom">
                <GlassIconButton
                  size="sm"
                  label={L('Export', '导出')}
                  disabled={fresh}
                  busy={busy}
                  onClick={() => void runAction(() => handleExport())}
                >
                  <Download size={14} />
                </GlassIconButton>
              </GlassTooltip>
            </>
          )}
        </div>
      </header>

      {feedback}

      {externalChange && <div className="wf-draft-banner" role="status">
        {externalChange === 'deleted'
          ? L('This workflow was deleted.', '这个工作流已删除。')
          : L('A newer workflow version is available. Your unsaved changes are still on the canvas.', '工作流已有新版，未保存的修改仍保留在画布。')}
        {externalChange === 'revision' && <button type="button" onClick={() => void runAction(async () => {
          const latest = await request<FlowDocument>('/' + encodeURIComponent(selected))
          loadDocumentIntoEditor(latest)
          setExternalChange(undefined)
        })}>{L('Discard draft and load latest version', '放弃草稿并载入新版')}</button>}
      </div>}
      {unavailable.length>0 && <div className="wf-draft-banner" role="status"><AlertTriangle size={14}/>
        {L('Required tool connection unavailable','当前缺少可用的工具连接')} · {unavailable.join(', ')}
      </div>}
      {currentDoc && (
        <div className="wf-studio-split">
          <div className="wf-canvas-pane">
            <FlowCanvas
              loadTools={loadTools}
              document={currentDoc}
              nodes={nodes}
              edges={edges}
              selectedNodeId={pickedNode}
              selectedEdgeId={pickedEdge}
              diagnostics={graphState?.diagnostics ?? []}
              states={runStates}
              onNodesEdgesChange={(n, e) => setGraph({nodes: n, edges: e})}
              onNotesChange={notes => setDoc(prev => prev && ({...prev, meta:{...prev.meta,notes}}))}
              onSelectNode={setPickedNode}
              onSelectEdge={setPickedEdge}
              onInsertStepType={handleInsertStep}
              onDeleteNode={handleDeleteNode}
              onMoveStep={handleMoveStep}
              annotations={{active: annotating, close: closeAnnotations, busy, submit: submitAnnotations}}
              L={L}
            />
          </div>

          {selectedBlock&&revisionTarget===pickedNode&&<NodeRevision key={pickedNode} flow={currentDoc} node={selectedBlock} L={L} close={()=>setRevisionTarget('')}
            toChat={instruction=>void runAction(async()=>{
              await onBuild(instruction,new File([JSON.stringify({
                workflowId:currentDoc.id,name:currentDoc.name,node:selectedBlock,
                edges:edges.filter(edge=>edge.source===pickedNode||edge.target===pickedNode),
              })],currentDoc.name+'-'+pickedNode+'.json',{type:'application/json'}))
              setRevisionTarget('')
            })}
            request={instruction=>request<NodeProposal>('/'+encodeURIComponent(currentDoc.id)+'/propose-edit',{draft:JSON.stringify({...currentDoc,status:'draft'}),nodeId:pickedNode,instruction})}
            apply={({next,nodeDescription,workflowDescription})=>{
              if(nodeDescription!==undefined||workflowDescription!==undefined)setDoc(doc=>doc&&({...doc,description:workflowDescription??doc.description,
                meta:nodeDescription===undefined?doc.meta:{...doc.meta,nodeDescriptions:{...doc.meta?.nodeDescriptions,[next.id]:nodeDescription}}}))
              setGraph(prev=>({...prev,nodes:replaceBlockInGraph(prev.nodes,next)}))
              setRevisionNumber(n=>n+1)
              setRevisionTarget('')
              setNotice(L('Changes applied to draft','已应用到当前草稿'))
            }}/>}
          <div className="wf-card-layer">
            {pickedNode && <section className="wf-floating-card" aria-label={L('Node settings','节点设置')}>
              <header><div className="wf-detail-name"><span className="wf-node-icon" data-kind={pickedStart?'start':pickedKind}><PickedIcon size={15}/></span><strong>{selectedBlock && !pickedStart && currentDoc.meta?.nodeTitles?.[pickedNode] || (selectedBlock && selectedBlock.id !== currentDoc.execution.root.id ? friendlyKindName(nodeKind(selectedBlock),L) : pickedNode.endsWith(':exit') ? L('Output','输出') : L('Workflow start','工作流开始'))}</strong></div>
                <span className="wf-node-actions">
                {selectedBlock&&!['sequence','tryCatch'].includes(selectedBlock.type)&&<GlassTooltip text={L('Edit with Agent','让 Agent 修改节点')}><GlassIconButton label={L('Edit with Agent','让 Agent 修改节点')} onClick={()=>setRevisionTarget(pickedNode)}><Sparkles size={14}/></GlassIconButton></GlassTooltip>}
                {selectedBlock&&!pickedStart&&<GlassIconButton label={L('Run this step','运行此步骤')} onClick={()=>{setTrialNode(trialNode===pickedNode?'':pickedNode);setNodeHistory(null)}}><Play size={14}/></GlassIconButton>}
                <GlassIconButton label={L('Close settings','关闭节点设置')} onClick={()=>setPickedNode('')}><X size={15}/></GlassIconButton></span>
              </header>
              <div className="wf-card-content">
                {trialNode===pickedNode&&selectedBlock?<NodeTrial key={pickedNode} document={currentDoc} block={selectedBlock} L={L} toChat={onBuild} decide={async (id,actionId)=>{
                  const result=await request<FlowRunDetail>('/approvals/'+encodeURIComponent(id)+'/decide',{approve:true,actionId})
                  const detail=await request<FlowRunDetail>('/runs/'+encodeURIComponent(result.runId))
                  setRun(detail)
                  return detail
                }} run={async (document,inputs)=>{
                  const result=await request<FlowRunDetail>('/'+encodeURIComponent(currentDoc.id)+'/run',{draft:JSON.stringify(document),inputs})
                  const detail=await request<FlowRunDetail>('/runs/'+encodeURIComponent(result.runId))
                  setRun(detail)
                  return detail
                }}/> : <>
                  <label className="wf-field">{L('Description', '描述')}
                    <TextAreaField rows={2} placeholder={L('Add description…', '添加描述…')}
                      value={currentDoc.meta?.nodeDescriptions?.[pickedNode.replace(/:exit$/,'_exit')] ?? ''}
                      onChange={e => {
                        const value = e.target.value
                        setDoc(curr => curr && ({...curr, meta: {...curr.meta, nodeDescriptions: {...curr.meta?.nodeDescriptions, [pickedNode.replace(/:exit$/,'_exit')]: value}}}))
                      }} />
                  </label>
                <nav className="wf-detail-tabs">
                  <button aria-pressed={nodeHistory!==pickedNode} onClick={()=>setNodeHistory(null)}>{L('Settings','设置')}</button>
                  <button aria-pressed={nodeHistory===pickedNode} onClick={()=>setNodeHistory(pickedNode)}>{L('Last run','上次运行')}</button>
                </nav>
                <div hidden={nodeHistory===pickedNode}>
                {selectedBlock?.type==='branch' ? <BranchSettings key={pickedNode} block={selectedBlock} flow={currentDoc} L={L} change={next=>{
                  setGraph(prev=>{
                    const remapped=prev.edges.flatMap(edge=>{
                      if(!next.routed||edge.source!==next.id||!/^\d+$/.test(edge.sourceHandle??''))return [edge]
                      const oldPort=Number(edge.sourceHandle)
                      const port=oldPort===selectedBlock.cases.length?next.cases.length:next.cases.findIndex(c=>c.block.id===selectedBlock.cases[oldPort]?.block.id)
                      return port<0?[]:[{...edge,id:[edge.source,port,edge.target].join(':'),sourceHandle:String(port)}]
                    })
                    return {nodes:replaceBlockInGraph(prev.nodes,next),edges:remapped}
                  })
                }}/> : <FlowInspector
                  key={pickedNode+revisionNumber}
                  outputOnly={pickedNode === currentDoc.execution.root.id + ':exit'}
                  block={selectedBlock?.id === currentDoc.execution.root.id ? undefined : selectedBlock}
                  document={currentDoc}
                  loadTools={loadTools}
                  validateSource={validateSource}
                  apply={(validated, toolRequirement) => {
                    if (validated.type === 'tool' && toolRequirement) {
                      setDoc(curr => {
                        if (!curr) return curr
                        const toolSlots = {...curr.requirements.toolSlots, [validated.toolSlot]: toolRequirement}
                        return {...curr, requirements: {...curr.requirements, toolSlots}, status: 'draft'}
                      })
                    }
                    setGraph(prev=>{
                      const nodes=replaceBlockInGraph(prev.nodes,validated)
                      if(validated.type!=='llm'||validated.variant!=='classifier'||!selectedBlock)return {...prev,nodes}
                      const before=getHandleLabels(selectedBlock),after=getHandleLabels(validated)
                      if(after.length>=before.length)return {...prev,nodes}
                      const edges=prev.edges.flatMap(edge=>{
                        if(edge.source!==validated.id)return [edge]
                        const index=after.indexOf(before[Number(edge.sourceHandle)]!)
                        return index<0?[]:[{...edge,sourceHandle:String(index),id:[edge.source,index,edge.target].join(':')}]
                      })
                      return {nodes,edges}
                    })
                  }}
                  updateDocMeta={(patch) => {
                    setDoc((curr) => (curr ? {...curr, ...patch, status: 'draft'} : curr))
                  }}
                  L={L}
                />}
                {selectedBlock && <section className="wf-successors">
                  <strong>{L('Next step','下一步')}</strong>
                  {[...outputPorts(selectedBlock).map(p=>({source:selectedBlock.id,sourcePort:p.id,label:friendlyEdgeLabel(p.label,L)??p.label})),
                    ...(!pickedStart && nodes.some(n=>n.data.owner===selectedBlock.id)
                      ? [{source:selectedBlock.id+':exit',sourcePort:'next',label:L('After merge','汇合后下一步')}] : [])].map(({source,sourcePort,label},_i,ports)=>{
                    const outgoing=edges.filter(e=>e.source===source&&(e.sourceHandle??'next')===sourcePort)
                    return <div className="wf-successor-group" key={source+':'+sourcePort}>
                      {ports.length>1&&<b>{label}</b>}
                      {outgoing.map(edge=>{
                        const target=nodes.find(n=>n.id===edge.target)?.data.block
                        const nextName=currentDoc.meta?.nodeTitles?.[edge.target] ?? (target?friendlyKindName(nodeKind(target),L):edge.target===currentDoc.execution.root.id+':exit'?L('Output','输出'):L('Merge','分支汇合'))
                        return <div className="wf-successor" key={edge.id}>
                          <button onClick={()=>setPickedNode(edge.target)}>{nextName}<ChevronRight size={14}/></button>
                          <button title={L('Disconnect','断开连接')} aria-label={L('Disconnect','断开连接')} onClick={()=>setGraph(prev=>({...prev,edges:prev.edges.filter(e=>e.id!==edge.id)}))}><X size={13}/></button>
                        </div>
                      })}
                      <label className="wf-next-picker"><Plus size={14}/><SelectField aria-label={L('Select next node','选择下一个节点')} value="" onChange={e=>handleInsertStep(e.target.value as StepKind,{afterNodeId:source,sourcePort})}>
                        <option disabled value="">{outgoing.length?L('Add parallel node','添加并行节点'):L('Select next node','选择下一个节点')}</option>
                        {STEP_CATALOG.map(item=><option key={item.type} value={item.type}>{L(item.enTitle,item.zhTitle)}</option>)}
                      </SelectField></label>
                    </div>
                  })}
                </section>}
                </div>
                {nodeHistory===pickedNode && <div className="wf-inspector-stack">
                  {(run?.steps??[]).filter(step=>step.nodeId===pickedNode).map((step,i)=><div key={i}>
                    <strong>{step.state}</strong>
                    <JsonTreeInspector title={L('Input','输入')} value={step.inputs}/>
                    <JsonTreeInspector title={L('Output','输出')} value={step.output}/>
                    {step.error && <p role="alert">{step.error}</p>}
                  </div>)}
                  {!run?.steps?.some(step=>step.nodeId===pickedNode) && <p>{L('No execution recorded for this node.','此节点暂无运行记录。')}</p>}
                </div>}
                </>}
              </div>
            </section>}
            {reportOpen && <section className="wf-floating-card" aria-label={L('Test run','测试运行')}>
              <header><strong>{L('Test run','测试运行')}</strong><GlassIconButton label={L('Close report','关闭测试报告')} onClick={()=>setReportOpen(false)}><X size={15}/></GlassIconButton></header>
              <div className="wf-card-content">
                <WorkflowVerifyPanel
                  document={currentDoc}
                  input={input}
                  onInputChange={setInput}
                  run={run}
                  runningVerify={runningVerify}
                  onSelectNode={setPickedNode}
                  diagnostics={graphState?.diagnostics ?? []}
                  onVerifyRun={() => void handleVerifyRun()}
                  onRunStep={() =>
                    void runAction(async () => {
                      const parsed = safeJsonParse(input)
                      if (!parsed.ok) throw Error(parsed.error)

                      await showRun(
                        await request<FlowRunDetail>('/' + encodeURIComponent(currentDoc.id) + '/run', {
                          inputs: parsed.value,
                          debug: true,
                          draft: hasUnsavedChanges ? JSON.stringify(graphState?.document) : undefined,
                        }),
                      )
                    })
                  }
                  onResumeStep={() =>
                    void runAction(async () => {
                      if (!run) return
                      const detail = await request<FlowRunDetail>('/runs/' + encodeURIComponent(run.runId) + '/resume', {})
                      await showRun(detail)
                    })
                  }
                  onDecideApproval={(approvalId, approve,actionId) =>
                    void runAction(async () => {
                      const next = await request<FlowRunDetail>('/approvals/' + encodeURIComponent(approvalId) + '/decide', {approve,actionId})
                      const detail = await request<FlowRunDetail>('/runs/' + encodeURIComponent(next.runId))
                      setRun(detail)
                      if (verifyPendingApprovalRunId === detail.runId && detail.state === 'passed') {
                        const sealedRes = await request<{verified: boolean; document: FlowDocument}>(
                          '/' + encodeURIComponent(currentDoc.id) + '/verify',
                          {runId: detail.runId},
                        )
                        if (sealedRes.verified) {
                          setDoc(curr=>curr && ({...curr,status:sealedRes.document.status,executionDigest:sealedRes.document.executionDigest}))
                          setSavedEditor(previous => {
                            const saved=JSON.parse(previous)
                            return JSON.stringify({...saved,doc:{...saved.doc,status:sealedRes.document.status,executionDigest:sealedRes.document.executionDigest}})
                          })
                          setNotice(L('Workflow verification passed.', '审批通过且流程跑通，状态已更新为「已验证」。'))
                        }
                        setVerifyPendingApprovalRunId(null)
                      }
                    })
                  }
                  L={L}
                />
              </div>
            </section>}
          </div>


        </div>
      )}

      {pendingBinding && <FlowBindingDialog
        onClose={() => {
          if (busy) return
          setPendingBinding(undefined)
          onSaved(pendingBinding.preview.document.id)
        }}
        preview={pendingBinding.preview}
        bindings={pendingBinding.bindings}
        onBindingsChange={bindings => setPendingBinding({...pendingBinding, bindings})}
        busy={busy}
        onConfirm={() => void runAction(() => bindSaved(pendingBinding.preview.document.id, pendingBinding.bindings))}
        L={L}
      />}
    </section>
  )
}
