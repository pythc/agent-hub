import type { RunInsights } from './chat-insight-contract.ts'

/** A named subset cannot identify all models in a turn, even if every call
 * supplied accurate token counters. Keep the counters independent. */
export function comparisonModels({usage, truncated}: RunInsights) {
  const names = usage.models.flatMap(item => item.model?.trim() ? [item.model] : [])
  return {
    models: [...new Set(names)].sort(),
    modelsIncomplete: truncated || usage.modelsTruncated || !names.length || names.length !== usage.models.length,
  }
}
