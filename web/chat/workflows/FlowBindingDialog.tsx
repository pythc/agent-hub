import {Check} from 'lucide-react'
import {SelectField} from '../../ui/controls.tsx'
import {GlassButton, GlassModal} from '../lumina/LuminaPrimitives.tsx'
import type {Labels} from './FlowCanvas.tsx'
import {FlowBindingFields, bindingsComplete, type BindingChoices, type ImportPreviewPayload} from './FlowBindingFields.tsx'

export function FlowBindingDialog({
  onClose,
  preview,
  bindings,
  onBindingsChange,
  busy,
  onConfirm,
  L,
}: {
  onClose: () => void
  preview: ImportPreviewPayload
  bindings: BindingChoices
  onBindingsChange: (next: BindingChoices) => void
  busy: boolean
  onConfirm: () => void
  L: Labels
}) {
  const allMapped = bindingsComplete(preview.suggestions, bindings)

  return (
    <GlassModal
      open
      onClose={onClose}
      closeLabel={L('Close capability setup', '关闭能力配置')}
      title={L('Configure workflow connections', '配置工作流连接')}
      width="lg"
    >
      <div className="wf-dialog-stack">
        <p className="wf-muted-text">
          {L(
            `“${preview.document.name}” is saved. Configure the missing connections before running it.`,
            `已保存「${preview.document.name}」。运行前请补全本机连接。`,
          )}
        </p>
        <FlowBindingFields Select={SelectField} suggestions={preview.suggestions} value={bindings} change={onBindingsChange} L={L} />

        <div className="wf-btn-row wf-btn-row-end">
          <GlassButton tone="secondary" onClick={onClose} disabled={busy}>
            {L('Set up later', '稍后配置')}
          </GlassButton>
          <GlassButton tone="primary" disabled={!allMapped} busy={busy} icon={<Check size={14} />} onClick={onConfirm}>
            <span>{L('Save connections', '保存连接')}</span>
          </GlassButton>
        </div>
      </div>
    </GlassModal>
  )
}
