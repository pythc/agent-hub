import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ChatAttachment } from './chat-attachments.ts'
import { imagePreviewMime } from './chat-images.ts'
import { chatUploadLimits, maxInlineImageBytes } from './execution-limits.ts'
import type { Runtime } from './runtime.ts'
import { siteHostname } from './tool-sites.ts'

interface ImageAsset {
  id: string
  kind: 'browser-screenshot' | 'chat-upload' | 'chat-tool-image'
  conversationId: string
  runId?: string
  ticketId?: string
  path: string
  name: string
  bytes: number
  mime?: string
  previewType?: string
  state?: string
  createdAt?: number
  url?: string
}

type Origin = { conversationId: string; runId: string; ticketId?: string }
const imageData = /^data:image\/(png|jpeg|webp|gif);base64,/
const captureTools = new Set(['browser_control', 'workspace_browser', 'desktop_control'])
const imageMimeTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const validId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i

export class ChatToolImages {
  constructor(private host: Runtime) {}

  private asset(conversationId: string, id: string) {
    const asset = this.host.store.get<ImageAsset>('asset', id)
    if (asset?.conversationId !== conversationId || this.host.memory.cleanup.blocked('asset', id, asset)) return
    if (asset.kind === 'browser-screenshot') return { ...asset, mime: 'image/png' }
    if (asset.kind === 'chat-upload' && asset.state === 'ready' && asset.previewType && imageMimeTypes.has(asset.previewType))
      return { ...asset, mime: asset.previewType }
    if (asset.kind === 'chat-tool-image' && asset.mime && imageMimeTypes.has(asset.mime)) return { ...asset, mime: asset.mime }
  }

  describe(conversationId: string, id: string): (ChatAttachment & { thumbnailUrl: string }) | undefined {
    const asset = this.asset(conversationId, id)
    if (!asset?.mime) return
    const url = '/api/chat/conversations/' + conversationId + '/process-images/' + id
    return { id, name: asset.name, bytes: asset.bytes, mimeType: asset.mime, url, previewUrl: url + '?preview=1', thumbnailUrl: url + '?thumbnail=1' }
  }

  open(conversationId: string, id: string) {
    const asset = this.asset(conversationId, id)
    if (!asset?.mime) return
    const file = lstatSync(asset.path, { throwIfNoEntry: false })
    if (file?.isFile() && file.size === asset.bytes) return { ...asset, mime: asset.mime }
  }

  private captureAsset(call: Origin, id: unknown) {
    if (typeof id !== 'string' || !validId.test(id)) return
    const asset = this.asset(call.conversationId, id)
    if (asset?.id !== id || asset.kind !== 'browser-screenshot' || asset.runId !== call.runId ||
        asset.ticketId !== (call.ticketId ?? 'direct:' + call.runId)) return
    return asset
  }

  capture(call: Origin & {name: string; analysisImageIds?: string[]}) {
    if (!captureTools.has(call.name) || call.analysisImageIds?.length !== 1) return
    const asset = this.captureAsset(call,call.analysisImageIds[0])
    if (!asset) return
    const site = siteHostname(asset.url)
    return { id:asset.id, ...(site && {site}) }
  }

  record(callId: string, name: string, args: unknown, items: readonly { type: string; text?: string; imageUrl?: string }[]) {
    const inline = items.filter(item => item.type === 'inputImage' && item.imageUrl)
    const isCapture = captureTools.has(name)
    if (!isCapture && !inline.length) return
    const call = this.host.store.get<Origin>('chat-call', callId)
    if (!call || this.host.memory.cleanup.blocked('chat-call', callId, call)) return
    if (isCapture) {
      const text = items.find(item => item.type === 'inputText')?.text
      let id: unknown
      try { id = text && JSON.parse(text)?.screenshot?.id }
      catch { /* A capture can also return an inline image without a receipt. */ }
      const asset = this.captureAsset(call,id)
      if (asset) return [asset.id]
    }
    if (!inline.length) return
    const start = args && typeof args === 'object' ? args as Record<string, unknown> : undefined
    const reference = name === 'direct_attachment' ? start?.id
      : (name === 'resource_read' || name === 'router_read') ? start?.resource : undefined
    if (typeof reference === 'string') {
      const id = reference.startsWith('asset/') ? reference.slice(6) : reference
      if (validId.test(id) && this.asset(call.conversationId, id)) return [id]
    }

    let remaining = maxInlineImageBytes
    const images: string[] = []
    for (const item of inline.slice(0, chatUploadLimits.maxFiles)) {
      const url = item.imageUrl!, prefix = imageData.exec(url)?.[0]
      if (!prefix || url.length - prefix.length > Math.ceil(remaining / 3) * 4) continue
      const bytes = Buffer.from(url.slice(prefix.length), 'base64')
      const mime = imagePreviewMime(bytes)
      if (!mime || bytes.length > remaining) continue
      const id = randomUUID(), extension = mime.slice(6).replace('jpeg', 'jpg')
      const name = '工具图片-' + (images.length + 1) + '.' + extension
      const directory = join(this.host.config.stateDir, 'assets', id), path = join(directory, name)
      try {
        mkdirSync(directory, { recursive: true, mode: 0o700 })
        writeFileSync(path, bytes, { mode: 0o400, flag: 'wx' })
        const asset: ImageAsset = { id, kind: 'chat-tool-image', conversationId: call.conversationId,
          runId: call.runId, ticketId: call.ticketId, path, name, bytes: bytes.length, mime, createdAt: Date.now() }
        this.host.store.put('asset', id, asset)
      } catch (error) {
        rmSync(directory, { recursive: true, force: true })
        throw error
      }
      remaining -= bytes.length
      images.push(id)
    }
    return images.length ? images : undefined
  }
}
