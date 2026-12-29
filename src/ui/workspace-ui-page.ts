import {readFileSync} from 'node:fs'

const root = new URL('../../dist/workspace-ui/', import.meta.url)
export const workspaceAssetsPath = '/workspace-ui/assets/'

export function workspaceUiPage() {
  try { return readFileSync(new URL('index.html', root), 'utf8') }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

const mediaTypes: Record<string, string> = {
  js: 'text/javascript',
  mjs: 'text/javascript',
  css: 'text/css',
  json: 'application/json',
  png: 'image/png',
  svg: 'image/svg+xml',
  webp: 'image/webp',
  ico: 'image/x-icon',
  ttf: 'font/ttf',
  woff: 'font/woff',
  woff2: 'font/woff2',
}

export function workspaceUiAsset(name: string) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(name)) return
  const type = mediaTypes[name.split('.').at(-1) ?? '']
  if (!type) return
  try { return {type, bytes: readFileSync(new URL('assets/' + name, root))} }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}
