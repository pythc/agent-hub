import { useId, useState } from 'react'
import { Check, ChevronDown, Circle, CircleAlert, CircleCheck, GitFork, ListChecks, LoaderCircle, PauseCircle, Workflow } from 'lucide-react'
import type { DirectAssistant } from '../../src/direct-harness.ts'
import { todoLevels, type TodoPlan } from './todo-model.ts'
import type { Localize } from './composer-commands.tsx'

type Step = TodoPlan['steps'][number]

export function TodoChecklist({ plan, assistants, reveal, L }: {
  plan: TodoPlan
  assistants: DirectAssistant[]
  reveal: (runId: string, id: string, opener: HTMLElement) => void
  L: Localize
}) {
  const listId = useId()
  const {steps, live} = plan
  const completed = steps.filter(step => step.state === 'completed').length
  const done = completed === steps.length
  const [toggle, setToggle] = useState({ done, open: !done })
  const open = toggle.done === done ? toggle.open : !done
  if (toggle.done !== done) setToggle({done, open})
  const labels = {
    pending: L('Pending', '待执行'), completed: L('Completed', '已完成'),
    running: live ? L('In progress', '执行中') : L('Unfinished', '未完成'), blocked: L('Blocked', '受阻'),
  }
  const byId = new Map(steps.map(step => [step.id, step.title]))
  const members = new Map(assistants.map((item, index) => [item.id, item.title || item.template || L('Assistant ', '助手 ') + (index + 1)]))
  function row(step: Step) {
    const ids = (step.assistantIds ?? (step.assistantId ? [step.assistantId] : [])).filter(id => members.has(id))
    const [assistantId] = ids
    const owner = assistantId && members.get(assistantId)
    const state = step.state
    const icon = state === 'completed' ? <Check size={15} /> : state === 'blocked' ? <CircleAlert size={15} />
      : state === 'running' ? live ? <LoaderCircle className="rp-spin" size={15} /> : <PauseCircle size={15} />
        : <Circle size={13} />
    const dependencies = step.after?.map(id => byId.get(id)).filter(Boolean)
    const action = L('View in collaboration timeline', '在协作时间线中查看')
    return <li className="chat-todo__row" key={'item:' + step.id} data-state={state} data-live={live}>
      <span className="chat-todo__icon" title={labels[state]}>{icon}</span>
      <span className="chat-todo__text" title={dependencies?.length ? L('Depends on ', '前置任务为 ') + dependencies.join(L(', ', '、')) : undefined}>
        {step.title}
      </span>
      <span className={state === 'blocked' || state === 'running' && !live ? 'chat-todo__status' : 'rp-sr-only'}>{labels[state]}</span>
      {ids.length > 1 ? <label className="chat-todo__agent">
        <Workflow size={13} aria-hidden="true"/>
        <span>{ids.length + L(' assistants', ' 名助手')}</span>
        <select value="" aria-label={action + ' · ' + step.title}
          onChange={event => reveal(plan.runId, event.currentTarget.value, event.currentTarget)}>
          <option value="" disabled hidden>{ids.length + L(' assistants', ' 名助手')}</option>
          {ids.map(id => <option key={id} value={id}>{members.get(id)}</option>)}
        </select>
        <ChevronDown size={12} aria-hidden="true"/>
      </label> : assistantId && owner && <button type="button" className="chat-todo__agent" title={owner + ' · ' + action}
        aria-label={action + ' · ' + owner} onClick={event => reveal(plan.runId, assistantId, event.currentTarget)}>
        <Workflow size={13} aria-hidden="true"/><span>{owner}</span>
      </button>}
    </li>
  }
  return <section className="chat-todo transcript-card" aria-label={L('To-do list', '任务清单')}>
    <button type="button" className="chat-todo__toggle" aria-expanded={open} aria-controls={listId}
      onClick={() => setToggle({done, open: !open})}>
      {done ? <CircleCheck size={16} aria-hidden="true"/> : <ListChecks size={16} aria-hidden="true"/>}
      <span>{L('To-do list', '任务清单')}</span>
      <span className="chat-todo__progress" aria-hidden="true"><i style={{transform:'scaleX(' + completed / steps.length + ')'}} /></span>
      <span className="chat-todo__count" aria-live="polite">{completed}/{steps.length}<span className="rp-sr-only">{L(' completed', ' 已完成')}</span></span>
      <ChevronDown size={14} aria-hidden="true"/>
    </button>
    <ol id={listId} hidden={!open}>
      {open && todoLevels(steps).map(level => level.length === 1 ? row(level[0]!) :
        <li className="chat-todo__parallel" key={'group:' + level[0]!.id}>
          <div><GitFork size={15} aria-hidden="true"/>{L('Can run in parallel', '可并行')}
            <span>{level.filter(step => step.state === 'completed').length}/{level.length}</span>
          </div>
          <ol>{level.map(row)}</ol>
        </li>)}
    </ol>
  </section>
}
