import { DatabaseSync } from 'node:sqlite'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
export const src = (p) => import(pathToFileURL(resolve(process.cwd(), 'src', p + '.ts')))
const { SubscriptionAccounts } = await src('backends/subscription'),
  { ApiModel } = await src('backends/api'),
  { backendDefinition } = await src('backend-config')
const state = process.env.ROPPO_BENCH_STATE
if (!state || !process.env.ROPPO_BENCH_BACKEND)
  throw Error(
    'Select a signed-in Roppo backend and its state directory explicitly. This benchmark uses real model quota.',
  )
const [arm, sample, path] = process.argv.slice(2)
if (!['A', 'B'].includes(arm) || !/^(0|[1-9]\d*)$/.test(sample) || Number(sample) > 35 || !path)
  throw Error('Supply A or B, a sample number 0-35, and a JSONL output path.')
const accounts = new SubscriptionAccounts(state)
const db = new DatabaseSync(join(state, 'state.sqlite'), { readOnly: true })
const config = JSON.parse(
  db.prepare("select body from records where kind='settings' and id='current'").get().body,
).config
db.close()
const id = process.env.ROPPO_BENCH_BACKEND,
  raw = config.backends[id]
const d = backendDefinition.parse(raw)
if (
  !d.subscription?.backgroundAuthorized ||
  d.model !== 'gpt-6.2-sol' ||
  d.baseUrl.replace(/\/$/, '') !== 'https://api.openai.com/v1' ||
  d.kind !== 'openai-responses' ||
  !accounts.signedInSubject(d.subscription.account)
)
  throw Error('Expected the configured, signed-in Responses account')
export function model() {
  const rows = new Map(),
    store = {
      get: (k, id) => structuredClone(rows.get(k + ':' + id)),
      put: (k, id, v) => rows.set(k + ':' + id, structuredClone(v)),
    }
  const api = new ApiModel(id, { ...d, maxSteps: 24, maxToolCalls: 45 }, store, 240000, () =>
    accounts.credential(d.subscription.account),
  )
  return { api, principal: d.subscription.owner, store }
}
