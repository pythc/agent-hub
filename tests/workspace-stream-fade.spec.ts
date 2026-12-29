import type { Element, Root } from 'hast';
import { describe, expect, it } from 'vitest';
import { codeText, fadeDuration, fadeText, streamFrame } from '../web/workspace-ui/src/components/preserved/stream-fade.ts';

const point = (offset: number) => ({ line: 1, column: offset + 1, offset });
const position = (from: number, to: number) => ({ start: point(from), end: point(to) });
const start = (text: string) => streamFrame(undefined, text, 'streaming', 0)!;

describe('workspace streaming Markdown', () => {
  it('fades the received batches together without queuing characters or restarting unchanged text', () => {
    const first = start('研究');
    const next = streamFrame(first, '研究的第一步', 'streaming', 80)!;
    expect(next.batches).toEqual([{ from: 0, to: 2, at: 0 }, { from: 2, to: 6, at: 80 }]);
    expect(streamFrame(next, next.source, 'streaming', 125)).toBe(next);
    const final = streamFrame(next, next.source + '。', 'complete', fadeDuration)!;
    expect(final.batches).toEqual([{ from: 2, to: 6, at: 80 }, { from: 6, to: 7, at: fadeDuration }]);
    expect(streamFrame(final, final.source, 'complete', 400)).toBe(final);
    expect(streamFrame(undefined, final.source, 'complete', 500)).toBeUndefined();
  });

  it('drops effects on interruption, history, replacement and catch-up snapshots', () => {
    const first = start('草稿');
    for (const state of ['failed', 'interrupted', undefined]) {
      expect(streamFrame(first, first.source, state, 60)).toBeUndefined();
    }
    expect(streamFrame(first, '已更正', 'complete', 60)).toBeUndefined();
    const reset = streamFrame(first, '另一个答案', 'streaming', 80)!;
    expect(reset.batches).toEqual([]);
    const large = start('文字'.repeat(8000));
    expect(large.batches).toEqual([]);
    expect(streamFrame(large, large.source + '新', 'streaming', 140)?.batches).toEqual([{ from: 16000, to: 16001, at: 140 }]);
    expect(streamFrame(first, first.source + large.source, 'streaming', 90)?.batches).toEqual([]);
  });

  it('does not split an emoji, surrogate pair or combining mark across masks', () => {
    for (const [prefix, rest] of [['👩', '‍💻'], ['\ud83d', '\ude42'], ['e', '\u0301']] as const) {
      const first = start(prefix);
      const next = streamFrame(first, prefix + rest + ' ok', 'streaming', 90)!;
      expect(next.batches.map(b => next.source.slice(b.from, b.to))).toEqual([prefix + rest, ' ok']);
      expect(first.batches[0]?.to).toBe(prefix.length);
    }
  });

  it('keeps the stable prefix, respects markup offsets, and leaves escaped text untouched', () => {
    const frame = streamFrame(start('已有'), '已有内容**加粗**&amp;', 'streaming', 500)!;
    const root: Root = { type: 'root', children: [
      { type: 'text', value: '已有内容', position: position(0, 4) },
      { type: 'element', tagName: 'strong', properties: {}, position: position(4, 10),
        children: [{ type: 'text', value: '加粗', position: position(6, 8) }] },
      { type: 'text', value: '&', position: position(10, 15) },
    ] };
    fadeText(frame)()(root);
    expect(root.children).toMatchObject([
      { type: 'text', value: '已有' },
      { tagName: 'mark', children: [{ value: '内容' }] },
      { tagName: 'strong', children: [{ tagName: 'mark', children: [{ value: '加粗' }] }] },
      { type: 'text', value: '&' },
    ]);
  });

  it('keeps the whole code block available to copy even while the tail fades', () => {
    const source = '~~~js\nconst n = 42;\nconsole.log(n)';
    const frame = streamFrame(start(source.slice(0, 20)), source, 'streaming', 400)!;
    const code: Element = { type: 'element', tagName: 'code', properties: {},
      children: [{ type: 'text', value: source.slice(6) + '\n' }] };
    const pre: Element = { type: 'element', tagName: 'pre', properties: {},
      children: [code], position: position(0, source.length) };
    fadeText(frame)()({ type: 'root', children: [pre] });
    expect(code.children.some(child => child.type === 'element')).toBe(true);
    expect(codeText(code)).toBe(source.slice(6));
  });
});
