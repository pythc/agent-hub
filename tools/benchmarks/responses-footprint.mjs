import { createHash } from 'node:crypto'
import { Buffer } from 'node:buffer'

const bytes = value => Buffer.byteLength(value, 'utf8')
const signature = value => createHash('sha256').update(value).digest('hex')
const retained = 'Earlier steps in this assignment are retained. '

function offersRecall(tools) {
  return tools.some(tool => tool?.type === 'namespace'
    ? Array.isArray(tool.tools) && tool.tools.some(t => t?.name === 'backend_recall')
    : tool?.name === 'backend_recall')
}

/**
 * An optional observer for one sequential Responses stream. Feed it the
 * already parsed JSON object at dispatch, once per attempted request.
 * The return value contains only counts, booleans and null. Hashes of the
 * previous request stay private and are discarded on reset or replacement.
 */
export function createResponsesFootprint() {
  let previous

  function observe(request) {
    if (!request || !Array.isArray(request.input) ||
        (request.tools !== undefined && !Array.isArray(request.tools))) {
      throw new TypeError('Expected a parsed Responses request with an input array')
    }
    const { input, tools = [], instructions, prompt_cache_key: key, model } = request
    const parts = []
    let shared = 0, sharedBytes = 0, itemBytes = 0, marker = null
    for (const item of input) {
      const json = JSON.stringify(item)
      const size = bytes(json)
      const digest = signature(json)
      if (shared === parts.length && previous?.items[shared] === digest) {
        shared++
        sharedBytes += size
      }
      if (item?.role === 'developer' && typeof item.content === 'string' &&
          item.content.startsWith(retained)) marker = digest
      parts.push(digest)
      itemBytes += size
    }

    // Compare the serialized fields separately. A long common input prefix
    // does not imply a cache hit, even when the other fields are unchanged.
    const toolText = JSON.stringify(tools)
    const description = JSON.stringify(instructions ?? null)
    const next = {
      items: parts, itemBytes, marker,
      model: signature(JSON.stringify(model ?? null)),
      key: key == null ? null : signature(JSON.stringify(key)),
      tools: signature(toolText), instructions: signature(description)
    }
    const result = Object.freeze({
      items: parts.length, itemBytes,
      previousItems: previous?.items.length ?? null,
      previousBytes: previous?.itemBytes ?? null,
      sharedItems: shared, sharedBytes,
      trailingUser: input.at(-1)?.role === 'user',
      toolBytes: bytes(toolText), instructionBytes: bytes(description),
      recallOffered: offersRecall(tools),
      hasWindowMarker: marker !== null,
      markerChanged: previous ? previous.marker !== marker : null,
      cacheKeyPresent: next.key !== null,
      cacheKeyChanged: previous ? previous.key !== next.key : null,
      toolsChanged: previous ? previous.tools !== next.tools : null,
      instructionsChanged: previous ? previous.instructions !== next.instructions : null,
      modelChanged: previous ? previous.model !== next.model : null
    })
    previous = next
    return result
  }

  return Object.freeze({ observe, reset() { previous = undefined } })
}
