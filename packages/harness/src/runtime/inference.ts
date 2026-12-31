import type { RunFeedback } from './feedback.js'
import { setTimeout as wait } from 'node:timers/promises'
import type {
  Json,
  JsonObject,
  ModelProvider,
  ModelStepResult,
  ModelUsage,
  RunCommand,
  RunOptions,
} from '../contracts/index.js'
import { modelUsage } from '../contracts/usage.js'
import { ModelProviderError } from '../providers/errors.js'
import type { ToolDispatch } from '../tools/dispatch.js'
import { ModelBudgetError, type budget } from './budget.js'
import type { ExecutionLog } from './journal.js'
import { fitModelContext, type ContextView, type Project } from './model-context.js'
import { checkCalls, errorMessage, taskErrorMessage } from './registry.js'
import { reportInstruction, ObjectiveBudgetExhausted } from './work-objective.js'

interface InferenceContext {
  taskId: string
  turn: number
  provider: ModelProvider
  signal: AbortSignal
  contextBytes?: number
  reserveParent: boolean
  taskLimit?: number
  project: Project
  authorize(): Promise<void>
  expose(view: ContextView): void
  notes: RunCommand[]
  seen: Set<string>
  key: string
  saved?: JsonObject
}

function reportingView(view: ContextView, evidence?: string): ContextView {
  const messages = [...view.messages,{role:'user' as const,content:[reportInstruction,evidence].filter(Boolean).join('\n')}]
  const tools: ContextView['tools'] = []
  const serializedBytes = Buffer.byteLength(JSON.stringify({messages,tools}))
  if (view.receipt) return {...view,messages,tools,receipt:{...view.receipt,afterBytes:serializedBytes}}
  return {...view,messages,tools,serializedBytes}
}

type RetryPolicy = Required<NonNullable<RunOptions['modelRetry']>>

function retryDelay(error: ModelProviderError, attempt: number, retry: RetryPolicy) {
  const backoff = Math.min(retry.maxDelayMs, retry.baseDelayMs * 2 ** (attempt - 1))
  return Math.max(
    error.details.retryAfterMs ?? 0,
    error.category === 'context_length' ? 0 : Math.floor(backoff * (0.5 + Math.random() * 0.5)),
  )
}

export function inferenceRunner(
  log: ExecutionLog,
  meter: ReturnType<typeof budget>,
  slots: ToolDispatch,
  maxInput: number,
  emit: (id: string, type: string, data: JsonObject) => void,
  attemptId: (id: string) => string,
  retry: RetryPolicy,
  options: Pick<RunOptions, 'onText' | 'onTextReset' | 'loopDetection' | 'objective' | 'requestId'>,
  feedback?: RunFeedback,
) {
  return async (ctx: InferenceContext): Promise<ModelStepResult> => {
    const { taskId, turn, provider, signal, key, saved } = ctx
    if (saved?.reply) {
      await ctx.authorize()
      ctx.expose(ctx.project(saved.targetBytes as number | undefined))
      const reply = saved.reply as unknown as ModelStepResult
      checkCalls(reply.calls, ctx.seen, maxInput)
      feedback?.delivered(taskId,saved.delivered as {key:string;digest:string}[]|undefined)
      return reply
    }
    const epoch = attemptId(taskId),
      retryKey = 'model-attempt/' + taskId + '/' + turn
    const history = log.read(retryKey)
    const prior = history?.epoch === epoch ? history : undefined
    let target = prior?.targetBytes as number | undefined
    let rejectedInput = prior?.rejectedInput as number | undefined
    let nextAt = Number(prior?.nextAt ?? 0)
    let prepared: Awaited<ReturnType<typeof fitModelContext>> | undefined
    if (prior?.terminal) throw new Error(String(prior.terminal))
    if (
      typeof prior?.step === 'number' &&
      prior.nextAt === undefined &&
      Number(prior.attempt) < retry.maxAttempts
    ) {
      emit(taskId, 'model.output_discarded', { round: turn, step: prior.step, reason: 'interrupted_attempt' })
      options.onTextReset?.(taskId, prior.step)
      if (options.onText && !options.onTextReset)
        throw new Error('Interrupted model stream requires an output reset before recovery')
    }
    for (let attempt = Number(prior?.attempt ?? 0) + 1; attempt <= retry.maxAttempts; attempt++) {
      signal.throwIfAborted()
      if (nextAt > Date.now()) await wait(nextAt - Date.now(), undefined, { signal })
      let reportOnly = false
      let project = ctx.project
      if (options.objective) {
        await ctx.authorize()
        reportOnly = options.objective.admit(`${options.requestId}/${taskId}/${turn}/${attempt}`) === 'report'
        if (reportOnly) {
          const evidence = await options.objective.closingEvidence?.()
          project = size => reportingView(ctx.project(size),evidence)
        }
        // The shared allowance and currently readable evidence can change between attempts.
        prepared = undefined
      }
      const update=feedback && !reportOnly ? feedback.prepare(taskId,turn) : undefined
      let included=false
      if(feedback)prepared=undefined
      if(update){
        const original=project
        project=targetBytes=>{
          const view=original(targetBytes)
          const messages=[...view.messages,{role:'user' as const,content:update.text}]
          const bytes=Buffer.byteLength(JSON.stringify({messages,tools:view.tools}))
          included=bytes <= Math.min(targetBytes ?? Infinity,ctx.contextBytes || Infinity)
          if(!included)return view
          update.check()
          return view.receipt ? {...view,messages,receipt:{...view.receipt,afterBytes:bytes}}
            : {...view,messages,serializedBytes:bytes}
        }
      }
      if (!prepared) {
        // A host counter can transmit the candidate. Cached retry measurements need only the dispatch check.
        if (provider.measure) await ctx.authorize()
        update?.check()
        try {
          prepared = await fitModelContext(provider, project, signal, target, rejectedInput)
        } catch (error) {
          emit(taskId, 'model.admission_rejected', {
            round: turn,
            provider: provider.id,
            error: errorMessage(error),
            ...(error instanceof ModelProviderError && error.diagnostic()),
          })
          if (!(error instanceof ModelProviderError) || !error.retryable || attempt === retry.maxAttempts)
            throw error
          const delay = retryDelay(error, attempt, retry)
          if (delay > retry.maxDelayMs) throw error
          nextAt = Date.now() + delay
          log.commit(
            retryKey,
            {
              epoch,
              attempt,
              nextAt,
              ...(target !== undefined && { targetBytes: target }),
              ...(rejectedInput !== undefined && { rejectedInput }),
            },
            {
              taskId,
              type: 'model.retry_scheduled',
              data: {
                attemptId: epoch,
                round: turn,
                attempt,
                phase: 'measurement',
                reason: error.category,
                nextAt,
                delayMs: delay,
              },
            },
          )
          continue
        }
      }
      let { view, measurement, targetBytes, bytes, inputSize } = prepared
      const plan: JsonObject = { epoch, attempt, ...(targetBytes !== undefined && { targetBytes }) }
      let emitted = false
      let step = 0
      try {
        const response = await slots.run(true, async () => {
          await ctx.authorize()
          signal.throwIfAborted()
          if(included)update?.check()
          const admit = () => meter.admit(
            provider, view.messages, view.tools, ctx.reserveParent, taskId, ctx.taskLimit, measurement,
          )
          let held: ReturnType<typeof admit>
          try {
            held = admit()
          } catch (error) {
            // Optional facts must not prevent a request that fits without them.
            // A rejected quote hasn't reserved a step. Measure the plain request afresh.
            if (!included || !(error instanceof ModelBudgetError) ||
                (error.reason !== 'token_budget' && error.reason !== 'cost_budget')) throw error
            included = false
            const plain = await fitModelContext(provider, ctx.project, signal, target, rejectedInput)
            await ctx.authorize()
            signal.throwIfAborted()
            view = plain.view
            measurement = plain.measurement
            bytes = plain.bytes
            inputSize = plain.inputSize
            targetBytes = plain.targetBytes
            if (targetBytes !== undefined) plan.targetBytes = targetBytes
            else delete plan.targetBytes
            held = admit()
          }
          const { messages, tools } = view
          step = held.step
          const inference = {
            startedAtMs: Date.now(),
            attemptId: epoch,
            step,
            round: turn,
            provider: provider.id,
            attempt,
            ...(measurement?.input && {
              inputTokens: measurement.input.tokens,
              inputCountKind: measurement.input.kind,
            }),
            ...(measurement?.wireBytes !== undefined && { wireBytes: measurement.wireBytes }),
          }
          log.commit(retryKey, { ...plan, step }, { taskId, type: 'model.started', data: inference })
          const started = performance.now()
          let usage: ModelUsage | undefined
          try {
            const chunks: string[] | undefined = options.loopDetection === 'gemini' ? [] : undefined
            const reply = await provider.step({
              messages, tools,
              ...(included && update && {runtimeObservation:update.text}),
              ...(reportOnly && {reportOnly:true}),
              signal,
              onText:
                options.onText &&
                ((delta) => {
                  if (delta) {
                    emitted = true
                    chunks?.push(delta)
                  }
                  options.onText!(delta, taskId, step)
                }),
            })
            usage = modelUsage(reply.usage)
            if (reportOnly && reply.calls.length) throw new ObjectiveBudgetExhausted()
            signal.throwIfAborted()
            if (
              typeof reply.text !== 'string' ||
              Buffer.byteLength(reply.text) > maxInput ||
              !Array.isArray(reply.calls)
            )
              throw new Error('Invalid model response')
            if (!reply.calls.length && !reply.text.trim())
              throw new Error('Model returned an empty final answer')
            checkCalls(reply.calls, ctx.seen, maxInput)
            meter.settle(held, usage, reply.calls.length)
            log.commit(
              key,
              {
                reply: JSON.parse(JSON.stringify(reply)),
                ...(included && update && {delivered:update.marks}),
                ...(chunks?.length && chunks.join('') === reply.text && {textChunks: chunks.map(s => s.length)}),
                notes: ctx.notes as unknown as Json,
                ...(targetBytes !== undefined && { targetBytes }),
              },
              {
                taskId,
                type: 'model.completed',
                data: {
                  ...inference,
                  calls: reply.calls.length,
                  ...(included && update && {feedbackItems:update.marks.length}),
                  durationMs: Math.round(performance.now() - started),
                  ...(ctx.notes.length && { consumedCommands: ctx.notes.map((note) => note.id) }),
                  ...(usage && { usage }),
                },
              },
            )
            feedback?.delivered(taskId,included ? update?.marks : undefined)
            feedback?.observe(taskId,'afterModel',{turn,calls:reply.calls.length,usage})
            return reply
          } catch (error) {
            if (error instanceof ModelProviderError && error.details.usage) {
              usage = modelUsage(error.details.usage)
              meter.settle(held, usage, 0)
            }
            emit(taskId, signal.aborted ? 'model.cancelled' : 'model.failed', {
              ...inference,
              durationMs: Math.round(performance.now() - started),
              error: errorMessage(error),
              ...(error instanceof ModelProviderError && {
                ...error.diagnostic(),
                partialOutput: emitted || !!error.details.partialOutput,
              }),
              ...(usage && { usage }),
            })
            throw error
          }
        })
        ctx.expose(view)
        return response
      } catch (error) {
        signal.throwIfAborted()
        if (!step && error instanceof ModelBudgetError)
          emit(taskId, 'model.admission_rejected', {
            round: turn,
            provider: provider.id,
            category: 'budget',
            reason: error.reason,
            error: error.message,
          })
        if (!step || !(error instanceof ModelProviderError)) throw error
        if (emitted) {
          emit(taskId, 'model.output_discarded', { step, round: turn, attempt })
          options.onTextReset?.(taskId, step)
        }
        const compact = error.category === 'context_length'
        const delay = retryDelay(error, attempt, retry)
        if (
          attempt === retry.maxAttempts ||
          (!compact && !error.retryable) ||
          delay > retry.maxDelayMs ||
          (emitted && !options.onTextReset)
        ) {
          log.commit(retryKey, { ...plan, terminal: taskErrorMessage(error) })
          throw error
        }
        nextAt = Date.now() + delay
        target = compact ? Math.max(1, Math.floor(bytes / 2)) : targetBytes
        rejectedInput = compact ? inputSize : undefined
        if (compact) prepared = undefined
        log.commit(
          retryKey,
          {
            ...plan,
            nextAt,
            ...(target !== undefined && { targetBytes: target }),
            ...(rejectedInput !== undefined && { rejectedInput }),
          },
          {
            taskId,
            type: 'model.retry_scheduled',
            data: {
              attemptId: epoch,
              round: turn,
              step,
              attempt,
              nextAt,
              delayMs: delay,
              reason: error.category,
            },
          },
        )
      }
    }
    throw new Error('Model retry attempt budget exhausted for this turn')
  }
}
