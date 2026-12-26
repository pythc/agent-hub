import { expect, it } from 'vitest';
import { estimatedCost, formatEstimatedCost } from '../src/live/usage-price';

const usage = { inputTokens: 1_000_000, cachedInputTokens: 600_000, outputTokens: 100_000, partial: false };
const rates = { input: 2, output: 10 };

it('applies per-million rates once and treats cached input as part of input', () => {
  expect(estimatedCost(usage, rates)).toBe(3);
  expect(estimatedCost(usage, { ...rates, cached: .5 })).toBeCloseTo(2.1);
  expect(estimatedCost(usage, { ...rates, cached: 0 })).toBeCloseTo(1.8);
  expect(estimatedCost(usage, { input: 0, output: 0 })).toBe(0);
  const missing = { ...usage, cachedInputTokens: null };
  expect(estimatedCost(missing, rates)).toBe(3);
  expect(estimatedCost(missing, { ...rates, cached: 2 })).toBe(3);
  expect(estimatedCost(missing, { ...rates, cached: 0 })).toBeNull();
});

it('never substitutes zero for an unknown, incomplete, invalid or inconsistent total', () => {
  for (const change of [
    { partial: true }, { inputTokens: null }, { outputTokens: null }, { outputTokens: 1.1 },
    { cachedInputTokens: -1 }, { cachedInputTokens: 1_000_001 }, { inputTokens: Number.MAX_VALUE },
  ]) expect(estimatedCost({ ...usage, ...change }, rates)).toBeNull();
  for (const rate of [-1, Infinity, NaN, Number.MAX_VALUE]) {
    expect(estimatedCost(usage, { input: rate, output: 0 })).toBeNull();
    expect(estimatedCost(usage, { ...rates, cached: rate })).toBeNull();
  }
  expect(formatEstimatedCost(null)).toBe('—');
  expect(formatEstimatedCost(0)).toBe('$0.00');
  expect(formatEstimatedCost(.00000001)).toBe('<$0.000001');
  expect(formatEstimatedCost(.375)).toBe('$0.375');
});
