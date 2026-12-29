import { expect, it } from 'vitest';
import { sessionFor } from '../src/components/workbench/fileSession';

it('restores per-thread tabs, line jumps and drafts across inspector remounts', () => {
  const a = sessionFor('a');
  a.open('src/deep/a.ts', 4);
  a.patch('src/deep/a.ts', { draft: { revision: 'old', original: 'a', text: 'b' } });
  a.open('README.md');
  a.close('README.md');
  expect(sessionFor('a').get()).toMatchObject({
    active: 'src/deep/a.ts',
    expanded: ['src/deep', 'src'],
    tabs: [{ jump: { line: 4 }, draft: { text: 'b' } }],
  });
  expect(sessionFor('b').get().tabs).toHaveLength(0);
  for (let i = 0; i < 25; i++) sessionFor('empty' + i);
  expect(sessionFor('a').dirty).toBe(true);
  a.close('src/deep/a.ts');
  expect(a.get().active).toBe('');
  expect(a.dirty).toBe(false);
});
