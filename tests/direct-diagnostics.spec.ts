import { expect, it } from 'vitest'
import ts from 'typescript'
import { DirectRunFacts } from '../src/direct-run-facts.ts'
import { DirectDiagnostics, type Diagnostic } from '../src/direct-diagnostics.ts'
const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
const scope = { taskId: 'a', runId: 'one', attemptId: 'a1', root: true, turn: 0 }
const sample = (line: number, severity = 1): Diagnostic => ({
  range: { start: { line, character: 0 } },
  severity,
  message: 'problem ' + line,
})

it('observes a real TypeScript language service without a workspace scan, then discards revoked results', async () => {
  const text = 'const total: number = "bad"'
  const service = ts.createLanguageService({
    getCompilationSettings: () => ({ noLib: true, noResolve: true }),
    getScriptFileNames: () => ['a.ts'],
    getScriptVersion: () => '1',
    getScriptSnapshot: (path) => (path === 'a.ts' ? ts.ScriptSnapshot.fromString(text) : undefined),
    getCurrentDirectory: () => '',
    getDefaultLibFileName: () => '',
    fileExists: (path) => path === 'a.ts',
    readFile: (path) => (path === 'a.ts' ? text : undefined),
  })
  let allowed = true
  const f = new DirectRunFacts({
    diagnostics: {
      current: (doc) => allowed && doc.revision === 'r1',
      async pull(doc) {
        const items = service.getSemanticDiagnostics(doc.path).map((d) => ({
          range: { start: d.file!.getLineAndCharacterOfPosition(d.start!) },
          code: d.code,
          severity: 1,
          message: ts.flattenDiagnosticMessageText(d.messageText, ' '),
        }))
        return { revision: doc.revision, items }
      },
    },
  })
  try {
    f.diagnostics!.changed('a', 'a.ts', 'r1')
    const read = (agentId?: string) => f.feedback('one', agentId)!.extensions![0]!.beforeModel!(scope) || []
    expect(read('a')).toEqual([])
    await tick()
    const facts = read('a')
    expect(facts[0]?.summary).toContain('2322')
    expect(read()).toEqual([])
    expect(read('b')).toEqual([])
    allowed = false
    expect(facts[0]!.current!()).toBe(false)
    expect(read('a')).toEqual([])
  } finally {
    f.diagnostics!.close()
    service.dispose()
  }
})

it('rejects stale replies, cancels superseded work, ranks and caps diagnostic observations', async () => {
  const signals: AbortSignal[] = []
  const d = new DirectDiagnostics({
    current: () => true,
    async pull(doc, signal) {
      signals.push(signal)
      await tick()
      return {
        revision: doc.path === 'other' ? 'wrong' : doc.revision,
        items: [sample(0, 2), sample(11), ...Array.from({ length: 14 }, (_, i) => sample(i + 1))],
      }
    },
  })
  const read = () => d.extension().beforeModel!(scope) || []
  d.changed(undefined, 'file', 'r1')
  await Promise.resolve()
  d.changed(undefined, 'file', 'r2')
  d.changed(undefined, 'other', 'r1')
  await tick()
  await tick()
  expect(signals[0]!.aborted).toBe(true)
  expect(read()).toHaveLength(10)
  expect(read().every((f) => f.revision === 'r2')).toBe(true)
  expect(read()[0]!.summary).toContain('problem 1')
  for (const key of ['a', 'b', 'c']) d.changed(undefined, key, 'r3')
  await tick()
  await tick()
  expect(read()).toHaveLength(30)
  d.close()
  expect(read()).toEqual([])
})
