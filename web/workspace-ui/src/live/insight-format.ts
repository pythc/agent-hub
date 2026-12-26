import type { PromptSample } from '../../../../src/chat-insight-contract';

const grouped = new Intl.NumberFormat('en-US', {maximumFractionDigits: 1});
export const amount = (n?: number | null) => n == null ? '—' : grouped.format(n);
export const rate = (percent: number) => {
  if (percent > 0 && percent < 0.05) return '<0.1%';
  if (percent > 99.95 && percent < 100) return '>99.9%';
  return amount(percent) + '%';
};

export function duration(ms: number | null, t: (text: string) => string) {
  if (ms === null) return '—';
  if (ms < 1000) return amount(ms) + ' ' + t('毫秒');
  if (ms < 60_000) return Number((ms / 1000).toFixed(2)) + ' ' + t('秒');
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return minutes + ' ' + t('分') + ' ' + seconds % 60 + ' ' + t('秒');
  return Math.floor(minutes / 60) + ' ' + t('时') + ' ' + minutes % 60 + ' ' + t('分');
}

export function inputDelta(samples: readonly PromptSample[], index: number) {
  const current = samples[index], previous = samples[index - 1];
  if (!previous || !current || previous.step + 1 !== current.step) return;
  const delta = current.input - previous.input;
  return (delta > 0 ? '+' : '') + amount(delta);
}
