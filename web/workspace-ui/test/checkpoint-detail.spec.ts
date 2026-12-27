import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { CheckpointDetail } from '../src/components/CheckpointDetail';
import type { CheckpointRecord } from '../src/data/harness';

// Interface preferences subscribe to browser storage. Keep the Chinese labels
// while testing the actual inspector markup outside a browser.
vi.mock('../src/live/interfaceText', () => ({ useUiText: () => (label: string) => label }));

function render(point: CheckpointRecord, readOnly = false) {
  return renderToStaticMarkup(createElement(CheckpointDetail, { conversation: 'source chat', point, readOnly }));
}

it('links available files in their originating conversation and keeps inherited or legacy entries read-only', () => {
  const point: CheckpointRecord = {
    id: 'm:files', at: 5, kind: 'edit', label: 'Summary', text: 'Summary',
    files: ['input.md', 'old.ts', 'output.md', 'new.ts'],
    links: [
      { kind: 'attachment', id: 'file id', name: 'input.md' },
      { kind: 'patch', id: 'revision', name: 'new.ts' },
      { kind: 'delivery', id: 'delivery', name: 'output.md' },
    ],
  };
  const original = render(point);
  expect(original).toContain('href="/api/chat/conversations/source%20chat/attachments/file%20id"');
  expect(original).toContain('download="input.md"');
  expect(original).toContain('查看改动');
  expect(original).toContain('查看交付');
  expect(original).toContain('old.ts');
  expect(original.match(/<button /g)).toHaveLength(2);

  const inherited = render(point, true);
  for (const file of point.files!) expect(inherited).toContain(file);
  expect(inherited).not.toMatch(/<button |<a |href=|查看改动|下载附件|查看交付/);
});

it('shows permission results, duration and returned counts without opening source calls from inherited history', () => {
  const point: CheckpointRecord = {
    id: 't:read', at: 5, kind: 'tool', label: 'a.txt', text: 'a.txt', duration: 57,
    tool: { name: 'direct_read', state: 'completed', receipt: { kind: 'bytes', count: 0 } },
  };
  const original = render(point);
  for (const text of ['成功', '57 ms', '0 字节', 'direct_read', '查看调用']) expect(original).toContain(text);
  const inherited = render({ ...point, tool: { name: 'direct_read', state: 'failed', permission: 'denied' } }, true);
  expect(inherited).toContain('未获批准');
  expect(inherited).not.toMatch(/查看调用|<button |成功/);
});

it('explains a partial native batch in both source and inherited details', () => {
  const point: CheckpointRecord = {
    id: 't:batch', at: 5, kind: 'tool', label: 'batch', text: 'batch', duration: 39,
    tool: { name: 'opencode/webfetch_batch', state: 'completed' },
    nativeBatch: { completed: 3, failed: 2, skipped: 1 },
  };
  for (const inherited of [true, false]) {
    const output = render(point, inherited);
    expect(output).toContain('data-tone="warning">部分完成');
    for (const label of ['3 成功', '2 失败', '1 跳过']) expect(output).toContain(label);
    expect(output.includes('查看调用')).toBe(!inherited);
  }
});

it('distinguishes missing duration from measured zero and uses the call timeline units', () => {
  const point: CheckpointRecord = {
    id: 't:tool', at: 5, kind: 'tool', label: 'read', text: 'read',
    tool: { name: 'router_read', state: 'completed' },
  };
  for (const inherited of [true, false]) {
    expect(render({ ...point, duration: 0 }, inherited)).toContain('0 ms');
    expect(render({ ...point, duration: 12_340 }, inherited)).toContain('12.34 秒');
    for (const tool of [
      { name: 'router_read', state: 'interrupted' }, { name: 'opencode/webfetch', state: 'completed' },
    ] as const) {
      const output = render({ ...point, tool }, inherited);
      expect(output).toContain(tool.state === 'interrupted' ? '已中断' : '成功');
      expect(output).not.toMatch(/\d (ms|s|min|秒|分)/);
    }
  }
});
