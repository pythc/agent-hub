// Optional stateless, non-streaming Responses API adapter. No implicit host or account.
import assert from 'node:assert/strict'

export const modelId = process.env.LAB_MODEL
const endpoint = new URL(process.env.LAB_RESPONSES_URL)
assert(endpoint.protocol === 'https:' ||
       (endpoint.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(endpoint.hostname)))

export async function complete(instructions, input) {
  const headers = {'content-type':'application/json'}
  if (process.env.LAB_API_KEY) headers.authorization = 'Bearer ' + process.env.LAB_API_KEY
  const response = await fetch(endpoint, {
    method:'POST', redirect:'error', headers,
    signal:AbortSignal.timeout(105000),
    body:JSON.stringify({model:modelId, instructions, input, tools:[], store:false, stream:false}),
  })
  if (!response.ok) throw Error('response status ' + response.status)
  const body = await response.json()
  if (body.status !== 'completed' || !Array.isArray(body.output)) throw Error('incomplete response')
  return body.output.filter(o=>o.type==='message').flatMap(o=>o.content ?? [])
    .filter(c=>c.type==='output_text').map(c=>c.text).join('').trim()
}
