import { expect, it } from 'vitest'
import { writeTodos } from '#roppo-harness'
import { parseTeamTemplate, teamPrompt } from '../src/direct-team-template.ts'

const source = `
id: auto-research
name: 自动科研团队
root:
  id: coordinator
  description: 统筹研究、协调团队
  todo:
    - { id: scope, title: 明确研究范围 }
    - { id: research, title: 组织领域调研, after: [scope] }
  instructions: |
    结合进展调整计划。
  tools: [direct_search]
  children:
    - id: researcher
      description: 检索文献和综合证据
      todo:
        - { id: search, title: 检索与筛选学术文献 }
        - { id: synthesis, title: 综合证据 }
      backendId: local
      model: research-model
      skills: [literature]
      instructions: 查找有原始证据支持的结论。
      children:
        - id: paper_reader
          description: 提取论文证据
          todo: [{ id: read, title: 阅读论文并提取贡献 }]
          instructions: 根据问题选择阅读深度。
`

it('accepts the same role tree in YAML and JSON, with IDs local to each parent', () => {
  const team = parseTeamTemplate(source)
  const child = team.root.children[0]!
  expect(child).toMatchObject({ backendId: 'local', model: 'research-model', skills: ['literature'] })
  expect(child.children[0]!.children).toEqual([])
  team.root.children.push({ ...child, id: 'reviewer' })
  expect(parseTeamTemplate(JSON.stringify(team))).toEqual(team)
  team.root.children.push(child)
  expect(() => parseTeamTemplate(JSON.stringify(team))).toThrow(/Duplicate child role/)
})

it('gives each depth its own editable seed, role instructions and direct members only', () => {
  const root = parseTeamTemplate(source).root
  const child = root.children[0]!, grandchild = child.children[0]!
  for (const node of [root, child, grandchild]) {
    const prompt = teamPrompt(node, undefined)
    expect(prompt).toContain(JSON.stringify({ items: node.todo }))
    expect(prompt.indexOf('todo_write')).toBeLessThan(prompt.indexOf(node.todo[0]!.title))
    expect(prompt.indexOf(node.todo[0]!.title)).toBeLessThan(prompt.indexOf(node.instructions))
    expect(prompt).toContain('never gates')
    expect(prompt).toContain('without a template')
    for (const member of node.children) {
      expect(prompt).toContain(member.description)
      expect(prompt).not.toContain(member.instructions)
      expect(prompt).not.toContain(member.todo[0]!.title)
    }
  }
  const prompt = teamPrompt(root, undefined)
  expect(prompt).not.toContain(grandchild.id)
  expect(prompt).toContain('Optional tool suggestions: direct_search')
  expect(teamPrompt(undefined, undefined)).toContain('Create your own Todo')
})

it('can offer a checklist without instructing the agent to initialize it',()=>{
  const template=parseTeamTemplate('optionalTodos: true\n'+source)
  expect(template.optionalTodos).toBe(true)
  const {root}=template,options={optionalTodos:true}
  for(const node of [root, root.children[0], undefined]){
    const initial=teamPrompt(node,undefined,true,options)
    expect(initial).toContain('A Todo is optional')
    expect(initial).not.toMatch(/initialize with|Create your own Todo|Maintain your own Todo/)
    if(node)expect(initial).toContain(JSON.stringify({items:node.todo}))
    const progress=writeTodos(undefined,{items:[{id:'x',title:'Private',status:'completed'}]})
    const resume=teamPrompt(node,progress,true,options)
    expect(resume).toContain('1/1 completed')
    expect(resume).not.toContain('Private')
    expect(resume).not.toContain('Optional checklist suggestions')
    expect(teamPrompt(node,undefined,false,options)).not.toMatch(/todo_write|todo_read/)
  }
  const staged={...root,stages:[{role:root.children[0]!.id,todo:root.todo[0]!.id}]}
  expect(teamPrompt(staged,undefined,true,options)).toEqual(teamPrompt(staged,undefined))
  expect(teamPrompt(staged,undefined,true,options)).toContain('Keep the stage Todo IDs')
  expect(()=>parseTeamTemplate('optionalTodos: "true"\n'+source)).toThrow(/optionalTodos/)
})

it('reports compact progress for existing boards, even after all items have been removed', () => {
  const root = parseTeamTemplate(source).root
  const progress = writeTodos(undefined, { items: [{ id: 'new', title: '用户更新后的标题', status: 'completed' }] })
  const cleared = writeTodos(progress, { remove: ['new'] })
  for (const node of [root, root.children[0], undefined]) {
    const prompt = teamPrompt(node, progress)
    expect(prompt).toContain('1/1 completed')
    expect(prompt).toContain('todo_read')
    expect(prompt).not.toContain('用户更新后的标题')
    if (node) expect(prompt).not.toContain(node.todo[0]!.title)
    expect(teamPrompt(node, cleared)).toContain('0/0 completed')
    expect(teamPrompt(node, cleared)).not.toContain('initial Todo')
  }
})

it.each([
  ['missing role todo', source.replace('todo: [{ id: read, title: 阅读论文并提取贡献 }]', '')],
  ['empty seed', source.replace('[{ id: read, title: 阅读论文并提取贡献 }]', '[]')],
  ['duplicate Todo IDs', source.replace('id: synthesis', 'id: search')],
  ['cyclic dependencies', source.replace('after: [scope]', 'after: [research]')],
  ['unknown dependencies', source.replace('after: [scope]', 'after: [other]')],
  ['pre-completed work', source.replace('id: read,', 'id: read, status: completed,')],
  ['unknown fields', source.replace('id: paper_reader', 'exec: test\n          id: paper_reader')],
  ['duplicate keys', source.replace('id: coordinator', 'id: extra\n  id: coordinator')],
  ['aliases', source.replace('root:', 'root: &parent').replace('tools: [direct_search]', 'tools: *parent')],
  ['tags', source.replace('name: ', 'name: !!str ')],
  ['multiple documents', source + '\n---\nx: 1'],
  ['excessive bytes', source + '# ' + '字'.repeat(43_000)],
])('rejects %s', (_, raw) => {
  expect(() => parseTeamTemplate(raw)).toThrow()
})
