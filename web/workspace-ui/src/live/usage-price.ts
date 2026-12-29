/** All three user-entered rates are USD per million tokens. */
export type UnitRates = { input: number; cached?: number; output: number };
type Counts = {
  inputTokens: number | null;
  cachedInputTokens: number | null;
  outputTokens: number | null;
  partial: boolean;
};

function validCount(value: number | null): value is number {
  return value !== null && Number.isSafeInteger(value) && value >= 0;
}

/** Cached input is part of total input. Never charge the same tokens twice.
 * At one uniform input rate the cached count does not affect the estimate. */
export function estimatedCost(usage: Counts, rates: UnitRates): number | null {
  const { inputTokens: input, cachedInputTokens: cached, outputTokens: output } = usage;
  const cacheRate = rates.cached === undefined ? rates.input : rates.cached;
  if (usage.partial !== false || !validCount(input) || !validCount(output) ||
      [rates.input, rates.output, cacheRate].some(n => !Number.isFinite(n) || n < 0)) return null;
  if (cached === null ? cacheRate !== rates.input : !validCount(cached) || cached > input) return null;
  const hit = cached ?? 0;
  const amount = ((input - hit) * rates.input + hit * cacheRate + output * rates.output) / 1_000_000;
  return Number.isFinite(amount) ? amount : null;
}

const dollars = new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 6,
});
export function formatEstimatedCost(amount: number | null) {
  if (amount === null || amount < 0 || !Number.isFinite(amount)) return '—';
  return amount > 0 && amount < .000001 ? '<$0.000001' : dollars.format(amount);
}
