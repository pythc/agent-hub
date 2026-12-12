import test from 'node:test'
import assert from 'node:assert/strict'
import { toolSummary, findTools } from '../dist/index.js'

test('toolSummary keeps the first sentence whole when dots appear inside words', () => {
  assert.equal(
    toolSummary('Read a Word (.docx) document. Supply one of filePath or attachmentId.'),
    'Read a Word (.docx) document.')
  assert.equal(
    toolSummary('Read an Excel (.xlsx) document. Supply one of filePath.'),
    'Read an Excel (.xlsx) document.')
  assert.equal(toolSummary('No sentence end at all'), 'No sentence end at all')
  assert.equal(toolSummary('First sentence! Second one follows.'), 'First sentence!')
  assert.equal(toolSummary('读取工具说明。后续说明紧随其后'), '读取工具说明。')
})

test('findTools ranks an exact tool name above description-only matches', () => {
  const tools = [
    { name: 'latex_build', description: 'Compile a LaTeX paper. Then direct_deliver the PDF.' },
    { name: 'direct_read', description: 'Read UTF-8 text.' },
  ]
  assert.equal(findTools(tools, 'direct_read')[0].name, 'direct_read')
})
