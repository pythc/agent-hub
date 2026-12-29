import type { Element, ElementContent, Root, Text } from 'hast';

export const fadeDuration = 320;
const graphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter() : undefined;
type Batch = { from: number; to: number; at: number };
export type StreamFrame = { source: string; batches: Batch[]; finished: boolean };

// The renderer always gets the latest complete snapshot. Only the short-lived
// paint information is buffered, never the text displayed or copied by the user.
export function streamFrame(previous: StreamFrame | undefined, source: string, status: string | undefined,
  now: number): StreamFrame | undefined {
  const finished = status === 'complete';
  if (status !== 'streaming' && !(finished && previous)) return;
  if (previous?.source === source && previous.finished === finished) return previous;

  let start = previous?.source.length ?? 0;
  const appended = !previous || source.startsWith(previous.source);
  // A reconnect, a correction or an interrupted turn must not replay old paragraphs.
  if (!appended || previous?.finished || source.length - start > 256 || (!previous && source.length > 64)) {
    return finished ? undefined : { source, batches: [], finished };
  }

  const batches = previous?.batches.filter(batch => now - batch.at < fadeDuration) ?? [];
  if (source.length > start) {
    // A delta may finish a grapheme (accent, emoji sequence, surrogate pair).
    // Keep the whole glyph in the batch where it first appeared.
    const prior = start && graphemes?.segment(source).containing(start - 1);
    if (prior) start = prior.index + prior.segment.length;
    const last = batches.at(-1);
    if (last && last.to !== start) batches[batches.length - 1] = { ...last, to: start };
    if (source.length > start) batches.push({ from: start, to: source.length, at: now });
  }
  if (finished && !batches.length) return;
  return { source, batches, finished };
}

// Rehype runs after Markdown parsing. Keep markup, links and syntax intact, and
// decorate only literal source ranges. Synthesized text (e.g. math) has no such mapping.
export function fadeText(frame: StreamFrame) {
  const { source, batches } = frame;
  const first = batches[0]?.from ?? source.length;
  function split(offset: number, end: number): ElementContent[] {
    const parts: ElementContent[] = [];
    if (offset < first) parts.push({ type: 'text', value: source.slice(offset, first) });
    for (const batch of batches) {
      const left = Math.max(offset, batch.from);
      const right = Math.min(end, batch.to);
      if (right <= left) continue;
      const text: Text = { type: 'text', value: source.slice(left, right) };
      parts.push(text.value.trim() ? {
        type: 'element', tagName: 'mark', properties: { dataStreamAt: batch.at }, children: [text],
      } : text);
    }
    return parts;
  }
  function visit(parent: Root | Element) {
    // Walk the tail backwards so that a splice doesn't invalidate the next index.
    for (let i = parent.children.length - 1; i >= 0; i--) {
      const node = parent.children[i]!;
      const end = node.position?.end.offset;
      if (end !== undefined && end <= first) break;
      const offset = node.position?.start.offset;
      if (node.type === 'element' && node.tagName === 'pre') {
        // Fenced code has a synthetic trailing newline and no text-node offsets.
        // Only decorate it when its body maps exactly to the source.
        const code = node.children[0];
        if (offset === undefined || code?.type !== 'element' || code.tagName !== 'code') continue;
        const content = code.children[0];
        const start = source.indexOf('\n', offset) + 1;
        if (content?.type !== 'text' || !content.value.endsWith('\n') || start <= offset) continue;
        const body = content.value.slice(0, -1);
        const stop = start + body.length;
        if (stop > first && end !== undefined && stop <= end && source.startsWith(body, start)) {
          code.children = [...split(start, stop), { type: 'text', value: '\n' }];
        }
      } else if (node.type === 'element' && node.tagName !== 'code') {
        visit(node);
      } else if (node.type === 'text' && offset !== undefined && end !== undefined && source.slice(offset, end) === node.value) {
        parent.children.splice(i, 1, ...split(offset, end));
      }
    }
  }
  return () => visit;
}

// The copy button reads the whole code block, including any fading suffix.
export function codeText(code: Element): string {
  return code.children.map(child => {
    const node = child.type === 'element' ? child.children[0] : child;
    return node?.type === 'text' ? node.value : '';
  }).join('').replace(/\n$/, '');
}
