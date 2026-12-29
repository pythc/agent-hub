/** After npm run build:workspace: node --import tsx tests/acceptance/workbench-ui.ts
 * Uses an isolated local server, a synthetic account and a real interactive shell.
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { chromium } from 'playwright-core'
import { Runtime } from '../../src/runtime.ts'
import { configSchema } from '../../src/config.ts'
import { serve } from '../../src/server.ts'

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'roppo-workbench-ui-')))
const cwd = join(dir, 'project')
mkdirSync(cwd)
const config = configSchema.parse({
  stateDir: join(dir, 'state'),
  port: 0,
  work: { sandboxDriver: process.platform === 'darwin' ? 'seatbelt' : 'bubblewrap', network: true },
  sources: [{ id: 'local', kind: 'local', cwd, allowedActors: ['operator'], workspace: { mode: 'source' } }],
})
const runtime = new Runtime(config, {
  model: {
    async run() {
      throw Error('Model calls are not expected')
    },
  },
})
const host = await serve(runtime)
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
try {
  const response = await fetch(host.url + '/account/setup', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + readFileSync(host.tokenPath, 'utf8').trim(),
      origin: host.url,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      username: 'workbench-test',
      displayName: 'Workbench test',
      password: 'Test!' + randomUUID(),
      remember: true,
    }),
  })
  assert.equal(response.status, 201)
  const cookie = response.headers.get('set-cookie')!.split(';')[0]!
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? chromium.executablePath() })
  const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1480, height: 880 } })
  const equal = cookie.indexOf('=')
  await context.addCookies([{ url: host.url, name: cookie.slice(0, equal), value: cookie.slice(equal + 1) }])
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(host.url + '/chat')
  const label = (value: string) => page.getByLabel(value, { exact: true }).last()
  const text = (value: string) => page.getByText(value, { exact: true }).last()
  await text('文件管理器').click()
  const workspace = page.waitForResponse((r) => r.url().endsWith('/workbench/explorer') && r.ok())
  await text('创建会话').click()
  const url = (await workspace).url()
  const id = url.split('/conversations/')[1]!.split('/')[0]!
  const root = runtime.direct.workspaces.manager.path(id)
  writeFileSync(join(root, 'sample.csv'), 'name,score\n"a,b",0.73\n')
  writeFileSync(join(root, 'test.py'), 'print("first")\n')
  // Only the glyph should move. Changing motion preferences must work without a reload.
  const refresh = label('刷新文件')
  const iconScale = () => refresh.locator('svg').evaluate(async (icon) => {
    await Promise.all(icon.getAnimations().map((a) => a.finished))
    const scale = getComputedStyle(icon).scale
    return scale === 'none' ? 1 : Number.parseFloat(scale)
  })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await refresh.hover()
  assert(await iconScale() > 1)
  const target = await refresh.boundingBox()
  await page.mouse.down()
  assert(await iconScale() < 1)
  assert.deepEqual(await refresh.boundingBox(), target)
  await page.mouse.up()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  assert.equal(await iconScale(), 1)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.locator('.wb-node[data-path="sample.csv"]').click()
  await text('a,b').waitFor()
  await page.locator('.wb-node[data-path="test.py"]').click()
  await page.locator('.cm-content').click()
  await page.keyboard.insertText(' draft')
  await page.locator('.wb-dirty').first().waitFor()

  // Hover alone must not move the target or resize the pane. The same point restores it.
  const inspector = page.locator('#workspace-right-inspector')
  const split = await inspector.boundingBox()
  const expand = label('放大工作台')
  const box = await expand.boundingBox()
  assert(split && box)
  const composer = await page.locator('.conversation-stage__composer textarea').elementHandle()
  assert(composer)
  const settledBackground = () => inspector.locator('.wb-maximize').evaluate(async (button) => {
    await Promise.all(button.getAnimations({ subtree: true }).map((a) => a.finished))
    return getComputedStyle(button).backgroundColor
  })
  const idleBackground = await settledBackground()
  await expand.hover()
  assert.notEqual(await settledBackground(), idleBackground)
  assert.deepEqual(await expand.boundingBox(), box)
  assert.deepEqual(await inspector.boundingBox(), split)
  for (const expanded of [true, false]) {
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    const action = label(expanded ? '还原工作台' : '放大工作台')
    await action.waitFor()
    await inspector.evaluate(async (pane) => {
      await Promise.all(pane.getAnimations().map((a) => a.finished))
    })
    assert.deepEqual(await action.boundingBox(), box)
    assert.equal(await composer.evaluate((el) => el.isConnected && !!el.closest('[inert]')), expanded)
    const current = await inspector.boundingBox()
    assert(current && current.x + current.width === split.x + split.width)
    if (expanded) assert(current.width > split.width)
    else assert.deepEqual(current, split)
    await page.mouse.move(box.x, box.y + box.height + 10)
    assert.equal(await settledBackground(), idleBackground)
  }
  assert(await composer.evaluate((el) => el.isConnected))
  assert.match(await page.locator('.cm-content').innerText(), /draft/)
  writeFileSync(join(root, 'test.py'), '# changed by another writer')
  await label('刷新文件').click()
  await text('磁盘文件已更改，草稿已保留。').waitFor()
  assert(await label('保存文件').isDisabled())
  await text('另存为').click()
  await label('工作区相对路径').fill('mine.py')
  await text('确认').click()
  await page.locator('.wb-node[data-path="mine.py"]').waitFor()
  assert.match(readFileSync(join(root, 'mine.py'), 'utf8'), /draft/)
  assert.equal(readFileSync(join(root, 'test.py'), 'utf8'), '# changed by another writer')
  await page.keyboard.press('Control+Backquote')
  await text('打开终端').click()
  await text('已连接').waitFor()
  assert(!(await page.locator('.wb-bottom').count()))
  const run = async (line: string) => {
    await page.locator('.wb-pty .xterm-screen').click()
    await page.keyboard.insertText(line)
    await page.keyboard.press('Enter')
  }
  await run("export WB_VALUE=82; printf 'same\\nsame\\n'")
  await page.waitForFunction(() => document.querySelector('.xterm-rows')?.textContent?.split('same').length === 5)
  await page.getByTitle('查找终端输出').click()
  await page.getByPlaceholder('查找', { exact: true }).fill('same')
  await page.locator('.wb-find span').filter({ hasText: '/4' }).waitFor()
  await label('关闭查找').click()
  await run('sleep 1; echo $((WB_VALUE+1))')
  await label('移到底部').click()
  await page.locator('.wb-bottom .xterm').waitFor()
  await page.waitForFunction(() => document.querySelector('.xterm-rows')?.textContent?.includes('83'))
  await page.locator('.wb-doc .cm-content').waitFor()
  await label('引用上一条输出').click()
  await text('已插入引用到输入框').waitFor()
  const draft = await page
    .locator('textarea:visible:not(.xterm-helper-textarea), [contenteditable=true]:visible:not(.cm-content)')
    .first()
    .evaluate((el) => (el as HTMLTextAreaElement).value || el.textContent || '')
  assert.match(draft, /83/)
  assert.doesNotMatch(draft, /same|WB_VALUE/)
  await label('收起终端').click()
  await page.locator('.wb-bottom').waitFor({ state: 'detached' })
  // A hidden shell can still write files. Snapshot capture must leave it running.
  const operationId = randomUUID()
  const snapshot = () => context.request.post(host.url + '/api/chat/conversations/' + id + '/checkpoints/versions', {
    headers: { origin: host.url }, data: { operationId },
  })
  const blocked = await snapshot()
  assert.equal((await blocked.json()).code, 'snapshot_busy')
  await page.keyboard.press('Control+Backquote')
  await page.locator('.wb-bottom .xterm').waitFor()
  await label('移到右侧').click()
  await text('已连接').waitFor()
  await run('echo $((WB_VALUE+2))')
  await page.waitForFunction(() => document.querySelector('.xterm-rows')?.textContent?.includes('84'))
  page.once('dialog', (d) => void d.accept())
  await label('结束终端').click()
  await text('打开终端').waitFor()
  const recovery = runtime.direct.workspaces.manager.get(id)?.checkpoint
  const saved = await snapshot()
  assert.equal(saved.status(), 200)
  const receipt = await saved.json()
  assert.equal(receipt.point, 's:' + operationId)
  assert.equal(receipt.kind, 'manual')
  assert.deepEqual(await (await snapshot()).json(), receipt)
  assert.equal(runtime.direct.workspaces.manager.get(id)?.checkpoint, recovery)
  assert.deepEqual(errors, [])
  console.log('Workbench UI passed: files, conflict recovery, terminal search, quote, docking, PTY lifetime and snapshots.')
} finally {
  await browser?.close()
  await host.shutdown()
  rmSync(dir, { recursive: true, force: true })
}
