import type {ComponentType, SelectHTMLAttributes} from 'react'
import type {FlowDocument} from '../../../src/flow-contract.ts'
import type {Labels} from './FlowCanvas.tsx'

export interface ImportSuggestions {
  models: Record<string, string[]>
  tools: Record<string, string[]>
  connectors: Record<string, string[]>
}

export interface ImportPreviewPayload {
  document: FlowDocument
  risks: string[]
  suggestions: ImportSuggestions
}

export type BindingChoices = {
  modelBindings: Record<string, {backendId: string}>
  toolBindings: Record<string, {connection: string}>
  connectorBindings: Record<string, string>
}

export function prefillBindings(preview: ImportPreviewPayload, mode: 'first' | 'unique'): BindingChoices {
  const match = (list: string[]) => list.length === 1 || (mode === 'first' && list.length > 0)
  return {
    modelBindings: Object.fromEntries(
      Object.entries(preview.suggestions.models).flatMap(([slot, list]) => (match(list) ? [[slot, {backendId: list[0]}]] : [])),
    ),
    toolBindings: Object.fromEntries(
      Object.entries(preview.suggestions.tools).flatMap(([slot, list]) => (match(list) ? [[slot, {connection: list[0]}]] : [])),
    ),
    connectorBindings: Object.fromEntries(
      Object.entries(preview.suggestions.connectors).flatMap(([slot, list]) => (match(list) ? [[slot, list[0]]] : [])),
    ),
  }
}

export function bindingsComplete({models, tools, connectors}: ImportSuggestions, bindings: BindingChoices) {
  return Object.entries(models).every(([key, ids]) => ids.includes(bindings.modelBindings[key]?.backendId)) &&
    Object.entries(tools).every(([key, ids]) => ids.includes(bindings.toolBindings[key]?.connection)) &&
    Object.entries(connectors).every(([key, ids]) => ids.includes(bindings.connectorBindings[key]))
}

export function FlowBindingFields({
  Select = 'select',
  suggestions,
  value,
  change,
  L,
}: {
  Select?: 'select' | ComponentType<SelectHTMLAttributes<HTMLSelectElement>>
  suggestions: ImportSuggestions
  value: BindingChoices
  change: (v: BindingChoices) => void
  L: Labels
}) {
  const groups = [
    {key: 'models' as const, label: L('Model connections', '模型匹配')},
    {key: 'tools' as const, label: L('Tools & MCP', '工具匹配')},
    {key: 'connectors' as const, label: L('Workspace sources', '数据来源匹配')},
  ]

  return (
    <div className="wf-binding-grid">
      {groups.map(({key: group, label}) => {
        const entries = Object.entries(suggestions[group])
        if (!entries.length) return null
        return (
          <div key={group} className="wf-binding-group">
            <h4>{label}</h4>
            {entries.map(([slot, items]) => {
              const selected =
                group === 'models'
                  ? value.modelBindings[slot]?.backendId
                  : group === 'tools'
                    ? value.toolBindings[slot]?.connection
                    : value.connectorBindings[slot]
              return (
                <label key={group + slot} className="wf-field">
                  <span>{slot}</span>
                  <Select
                    value={selected ?? ''}
                    disabled={!items.length}
                    onChange={(e) => {
                      const id = e.target.value
                      if (group === 'models') change({...value, modelBindings: {...value.modelBindings, [slot]: {backendId: id}}})
                      if (group === 'tools') change({...value, toolBindings: {...value.toolBindings, [slot]: {connection: id}}})
                      if (group === 'connectors') change({...value, connectorBindings: {...value.connectorBindings, [slot]: id}})
                    }}
                  >
                    <option value="">
                      {items.length ? L('Select option…', '请选择本机配置…') : L('Not configured on this host', '本机暂无可用项，请先在设置中配置')}
                    </option>
                    {items.map((item) => (
                      <option key={item} value={item}>
                        {item}
                      </option>
                    ))}
                  </Select>
                </label>
              )
            })}
          </div>
        )
      })}
    </div>
  )
}
