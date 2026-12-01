import { useEffect, useState } from 'react'
import type { ChatSessions } from '../../src/chat.ts'
import type { Localize } from './composer-commands.tsx'

type Connections = ReturnType<ChatSessions['directModels']>
export function DirectModelPicker({
  backend,
  model,
  started,
  load,
  save,
  L
}: {
  backend?: string
  model?: string
  started: boolean
  L: Localize
  load: (signal: AbortSignal) => Promise<Connections>
  save: (backend: string, model?: string) => Promise<void>
}) {
  const [connections, setConnections] = useState<Connections>([])
  const [selected, setSelected] = useState(backend ?? ''),
    [name, setName] = useState(model ?? '')
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    void load(controller.signal)
      .then(setConnections)
      .catch(() => {
        if (!controller.signal.aborted) setError(L('Connections unavailable', '无法加载模型连接'))
      })
    return () => controller.abort()
  }, [load, L])
  return (
    <div className="direct-model-options">
      <label>
        {L('Connection', '模型连接')}
        <select
          value={selected}
          onChange={(e) => {
            setSelected(e.target.value)
            setName(connections.find((c) => c.backend === e.target.value)?.model ?? '')
          }}
        >
          {connections.map((c) => (
            <option key={c.backend} value={c.backend}>
              {c.label}
            </option>
          ))}
        </select>
      </label>
      <label>
        {L('Model', '模型')}
        <input
          value={name}
          placeholder={L('Connection default', '连接默认模型')}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <button
        type="button"
        disabled={busy || !selected || !connections.length}
        onClick={async () => {
          setBusy(true)
          setError('')
          try {
            await save(selected, name.trim() || undefined)
          } catch {
            setError(L('Could not select this model', '无法选择此模型'))
          } finally {
            setBusy(false)
          }
        }}
      >
        {started
          ? L('Open a new session with this model', '用此模型新建会话')
          : L('Use this model', '使用此模型')}
      </button>
      {error && <span role="alert">{error}</span>}
    </div>
  )
}
