// A transport failure may only have the request-start event. Never treat it
// as a zero-token completion or silently drop an unreported model step.
export function metering(usage) {
  const measured = usage.filter((step) => Number.isSafeInteger(step.totalTokens))
  const observedTotal = measured.reduce((sum, step) => sum + step.totalTokens, 0)
  const missing = usage.length - measured.length
  return { total: missing || !usage.length ? null : observedTotal, observedTotal, missing }
}
