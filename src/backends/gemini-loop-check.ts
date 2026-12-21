/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

// Adapted from Gemini CLI 84cf74b131c2fce9c57d6f7aa7fff2602149b146,
// services/loopDetectionService.ts and config/defaultModelConfigs.ts.
// The host supplies a Gemini JSON transport. Do not forward provider state,
// private reasoning, attachments or tools to a different model.
import type { Message, JsonObject } from '#roppo-harness'

const LLM_LOOP_CHECK_HISTORY_COUNT = 20;

/**
 * The number of turns that must pass in a single prompt before the LLM-based loop check is activated.
 */
const LLM_CHECK_AFTER_TURNS = 30;

/**
 * The default interval, in number of turns, at which the LLM-based loop check is performed.
 * This value is adjusted dynamically based on the LLM's confidence.
 */
const DEFAULT_LLM_CHECK_INTERVAL = 10;

/**
 * The minimum interval for LLM-based loop checks.
 * This is used when the confidence of a loop is high, to check more frequently.
 */
const MIN_LLM_CHECK_INTERVAL = 5;

/**
 * The maximum interval for LLM-based loop checks.
 * This is used when the confidence of a loop is low, to check less frequently.
 */
const MAX_LLM_CHECK_INTERVAL = 15;

/**
 * The confidence threshold above which the LLM is considered to have detected a loop.
 */
const LLM_CONFIDENCE_THRESHOLD = 0.9;


const LOOP_DETECTION_SYSTEM_PROMPT = `You are a diagnostic agent that determines whether a conversational AI assistant is stuck in an unproductive loop. Analyze the conversation history (and, if provided, the original user request) to make this determination.

## What constitutes an unproductive state

An unproductive state requires BOTH of the following to be true:
1. The assistant has exhibited a repetitive pattern over at least 5 consecutive model actions (tool calls or text responses, counting only model-role turns).
2. The repetition produces NO net change or forward progress toward the user's goal.

Specific patterns to look for:
- **Alternating cycles with no net effect:** The assistant cycles between the same actions (e.g., edit_file → run_build → edit_file → run_build) where each iteration applies the same edit and encounters the same error, making zero progress. Note: alternating between actions is only a loop if the arguments and outcomes are substantively identical each cycle. If the assistant is modifying different code or getting different errors, that is debugging progress, not a loop.
- **Semantic repetition with identical outcomes:** The assistant calls the same tool with semantically equivalent arguments (same file, same line range, same content) multiple times consecutively, and each call produces the same outcome. This does NOT include build/test commands that are re-run after making code changes between invocations — re-running a build to verify a fix is normal workflow.
- **Stuck reasoning:** The assistant produces multiple consecutive text responses that restate the same plan, question, or analysis without taking any new action or making a decision. This does NOT include command output that happens to contain repeated status lines or warnings.

## What is NOT an unproductive state

You MUST distinguish repetitive-looking but productive work from true loops. The following are examples of forward progress and must NOT be flagged:

- **Cross-file batch operations:** A series of tool calls with the same tool name but targeting different files (different file paths in the arguments). For example, adding license headers to 20 files, or running the same refactoring across multiple modules.
- **Incremental same-file edits:** Multiple edits to the same file that target different line ranges, different functions, or different text content (e.g., adding docstrings to functions one by one).
- **Sequential processing:** A series of read or search operations on different files/paths to gather information.
- **Retry with variation:** Re-attempting a failed operation with modified arguments or a different approach.

## Argument analysis (critical)

When evaluating tool calls, you MUST compare the **arguments** of each call, not just the tool name. Pay close attention to:
- **File paths:** Different file paths mean different targets — this is distinct work, not repetition.
- **Line numbers and text content:** Different line ranges or different old_string/new_string values indicate distinct edits.
- **Search queries and patterns:** Different search terms indicate information gathering, not looping.

A loop exists only when the same tool is called with semantically equivalent arguments repeatedly, indicating no forward progress.

## Using the original user request

If the original user request is provided, use it to contextualize the assistant's behavior. If the request implies a batch or multi-step operation (e.g., "update all files", "refactor every module", "add tests for each function"), then repetitive tool calls with varying arguments are expected and should weigh heavily against flagging a loop.`;

const LOOP_DETECTION_SCHEMA: JsonObject = {
  type: 'object',
  properties: {
    unproductive_state_analysis: {
      type: 'string',
      description:
        'Your reasoning on if the conversation is looping without forward progress.',
    },
    unproductive_state_confidence: {
      type: 'number',
      description:
        'A number between 0.0 and 1.0 representing your confidence that the conversation is in an unproductive state.',
    },
  },
  required: ['unproductive_state_analysis', 'unproductive_state_confidence'],
};


type Query = (model: string, messages: Message[], schema: JsonObject) => Promise<JsonObject | undefined>

export class GeminiLoopCheck {
  private lastCheckTurn = 0
  private llmCheckInterval = DEFAULT_LLM_CHECK_INTERVAL

  due(turn: number) {
    return turn >= LLM_CHECK_AFTER_TURNS && turn - this.lastCheckTurn >= this.llmCheckInterval
  }

  async check(turn: number, prompt: string, history: readonly Message[], query: Query) {
    this.lastCheckTurn = turn
    // Gemini groups all parallel function replies into one user content.
    const turns: Message[][] = []
    for (let i = history.length - 1; i >= 0 && turns.length < LLM_LOOP_CHECK_HISTORY_COUNT; i--) {
      const item = history[i]!
      if (item.role === 'tool') {
        const end = i + 1
        while (i && history[i - 1]!.role === 'tool') i--
        const results: Message[] = []
        for (const message of history.slice(i, end)) {
          if (message.role === 'tool') results.push({ role: 'tool', content: message.content, callId: message.callId })
        }
        turns.unshift(results)
      } else if (item.role === 'assistant') {
        turns.unshift([{ role: 'assistant', calls: item.calls, content: item.content }])
      } else if (item.role === 'user') {
        turns.unshift([{ role: 'user', content: item.content }])
      }
    }
    const isCall = (item?: Message) => item?.role === 'assistant' && item.calls.length > 0
    while (isCall(turns.at(-1)?.[0])) turns.pop()
    while (turns[0]?.[0]?.role === 'tool') turns.shift()
    const recent = turns.flat()
    if (!prompt && isCall(recent[0])) recent.unshift({ role: 'user', content: 'Recent conversation history:' })
    const taskPrompt = `Please analyze the conversation history to determine the possibility that the conversation is stuck in a repetitive, non-productive state. Consider the original user request when evaluating whether repeated tool calls represent legitimate batch work or an actual loop. Provide your response in the requested JSON format.`;
    const messages: Message[] = [
      {role:'system', content: LOOP_DETECTION_SYSTEM_PROMPT},
      ...(prompt ? [{role:'user' as const,content:'<original_user_request>\n'+prompt+'\n</original_user_request>'}] : []),
      ...recent, {role:'user',content:taskPrompt},
    ]
    for (const model of ['gemini-3-flash-preview', 'gemini-3-pro-preview']) {
      const result = await query(model, messages, LOOP_DETECTION_SCHEMA)
      const confidence = result?.unproductive_state_confidence
      if (typeof confidence !== 'number' || !Number.isFinite(confidence)) return
      if (confidence < LLM_CONFIDENCE_THRESHOLD) {
        this.llmCheckInterval = Math.round(MIN_LLM_CHECK_INTERVAL +
          (MAX_LLM_CHECK_INTERVAL - MIN_LLM_CHECK_INTERVAL) * (1 - confidence))
        return
      }
      if (model === 'gemini-3-pro-preview')
        return typeof result?.unproductive_state_analysis === 'string' ? result.unproductive_state_analysis : ''
    }
  }
}
