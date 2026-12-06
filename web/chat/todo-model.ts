import type { ChatSessions } from '../../src/chat.ts'

export type TodoPlan = ReturnType<ChatSessions['view']>['publicPlans'][number]
type Step = TodoPlan['steps'][number]

// History pages overlap at run boundaries. A missing board in a refreshed run
// is authoritative too: removing its last item removes the card.
export function mergeTodoHistory(previous: TodoPlan[], current: TodoPlan[], olderRuns: Set<string>, refreshedRuns: Set<string>) {
  const visible = new Set(current.filter(plan => plan.todo).map(plan => plan.runId))
  // The current snapshot also includes every live board outside its page.
  const retained = previous.filter(plan => plan.todo && olderRuns.has(plan.runId) &&
    !refreshedRuns.has(plan.runId) && !visible.has(plan.runId))
  return [...retained.map(plan => plan.live ? {...plan, live: false} : plan), ...current]
}

// Render independent tasks at the same depth together. Depth describes the plan,
// never how many agents actually ran or whether they ran concurrently.
export function todoLevels(steps: Step[]) {
  const levels: Step[][] = []
  const remaining = new Set(steps.map(step => step.id))
  while (remaining.size) {
    const level = steps.filter(step => remaining.has(step.id) && !step.after?.some(id => remaining.has(id)))
    if (!level.length) {
      // Preserve individual rows if an older snapshot has malformed dependencies.
      for (const step of steps) if (remaining.has(step.id)) levels.push([step])
      break
    }
    levels.push(level)
    for (const step of level) remaining.delete(step.id)
  }
  return levels
}
