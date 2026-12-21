/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

// Adapted from google-gemini/gemini-cli 84cf74b131c2fce9c57d6f7aa7fff2602149b146
// packages/core/src/services/loopDetectionService.ts and core/client.ts.
// Changes: consume Roppo model replies and return a dispatch boundary instead
// of yielding Gemini stream events. Counts belong to one task, not a process.
import { createHash } from 'node:crypto'
import type { ModelStepResult } from '../contracts/index.js'

const TOOL_CALL_LOOP_THRESHOLD = 5;
const CONTENT_LOOP_THRESHOLD = 10;
const CONTENT_CHUNK_SIZE = 50;
const MAX_HISTORY_LENGTH = 5000;

export class GeminiLoopDetector {
  private toolCallHistory: string[] = []
  private streamContentHistory = ''
  private contentStats = new Map<string, number[]>()
  private lastContentIndex = 0
  private inCodeBlock = false
  private detectedCount = 0

  observe(reply: ModelStepResult, chunks?: readonly number[]) {
    // The upstream Markdown checks depend on the actual event boundaries.
    let offset = 0
    for (const length of chunks ?? [reply.text.length]) {
      const content = reply.text.slice(offset, offset + length)
      offset += length
      if (!content || !this.checkContentLoop(content)) continue
      return this.detected(0, 'content', `Repeating content detected: "${this.streamContentHistory.substring(Math.max(0, this.lastContentIndex - 20), this.lastContentIndex + CONTENT_CHUNK_SIZE).trim()}..."`)
    }
    for (const [index, call] of reply.calls.entries()) {
      this.resetContentTracking()
      let args: object
      try { args = JSON.parse(call.arguments) } catch { continue } // Existing invalid JSON handling owns this case.
      if (this.checkToolCallLoop({ name: call.name, args })) {
        return this.detected(index, 'tool', `Repeated tool call: ${call.name} with arguments ${JSON.stringify(args)}`)
      }
    }
  }

  private detected(index: number, type: 'content' | 'tool' | 'model', detail: string) {
    const count = ++this.detectedCount
    const feedbackText = `System: Potential loop detected. Details: ${detail || 'Repetitive patterns identified'}. Please take a step back and confirm you're making forward progress. If not, take a step back, analyze your previous actions and rethink how you're approaching the problem. Avoid repeating the same tool calls or responses without new results.`;
    return { index, type, count, feedbackText }
  }

  modelMatch(detail: string) {
    return this.detected(0, 'model', detail)
  }

  private getToolCallKey(toolCall: { name: string; args: object }): string {
    const argsString = JSON.stringify(toolCall.args);
    const keyString = `${toolCall.name}:${argsString}`;
    return createHash('sha256').update(keyString).digest('hex');
  }

  private checkToolCallLoop(toolCall: { name: string; args: object }): boolean {
    const key = this.getToolCallKey(toolCall);
    this.toolCallHistory.push(key);

    const maxRequiredLength = 5 * TOOL_CALL_LOOP_THRESHOLD;
    if (this.toolCallHistory.length > maxRequiredLength) {
      this.toolCallHistory = this.toolCallHistory.slice(-maxRequiredLength);
    }

    const n = this.toolCallHistory.length;
    const R = TOOL_CALL_LOOP_THRESHOLD; // 5

    // Check for repeating patterns of cycle length k from 1 to 5
    for (let k = 1; k <= 5; k++) {
      const requiredLength = k * R;
      if (n >= requiredLength) {
        const cycle = this.toolCallHistory.slice(-k);
        let isPatternMatch = true;

        for (let i = 0; i < requiredLength; i++) {
          const indexFromEnd = requiredLength - i;
          const actualKey = this.toolCallHistory[n - indexFromEnd];
          const expectedKey = cycle[i % k];
          if (actualKey !== expectedKey) {
            isPatternMatch = false;
            break;
          }
        }

        if (isPatternMatch) {
          return true;
        }
      }
    }

    return false;
  }

  /**
   * Detects content loops by analyzing streaming text for repetitive patterns.
   *
   * The algorithm works by:
   * 1. Appending new content to the streaming history
   * 2. Truncating history if it exceeds the maximum length
   * 3. Analyzing content chunks for repetitive patterns using hashing
   * 4. Detecting loops when identical chunks appear frequently within a short distance
   * 5. Disabling loop detection within code blocks to prevent false positives,
   *    as repetitive code structures are common and not necessarily loops.
   */
  private checkContentLoop(content: string): boolean {
    // Different content elements can often contain repetitive syntax that is not indicative of a loop.
    // To avoid false positives, we detect when we encounter different content types and
    // reset tracking to avoid analyzing content that spans across different element boundaries.
    const numFences = (content.match(/```/g) ?? []).length;
    const hasTable = /(^|\n)\s*(\|.*\||[|+-]{3,})/.test(content);
    const hasListItem =
      /(^|\n)\s*[*-+]\s/.test(content) || /(^|\n)\s*\d+\.\s/.test(content);
    const hasHeading = /(^|\n)#+\s/.test(content);
    const hasBlockquote = /(^|\n)>\s/.test(content);
    const isDivider = /^[+-_=*\u2500-\u257F]+$/.test(content);

    if (
      numFences ||
      hasTable ||
      hasListItem ||
      hasHeading ||
      hasBlockquote ||
      isDivider
    ) {
      // Reset tracking when different content elements are detected to avoid analyzing content
      // that spans across different element boundaries.
      this.resetContentTracking();
    }

    const wasInCodeBlock = this.inCodeBlock;
    this.inCodeBlock =
      numFences % 2 === 0 ? this.inCodeBlock : !this.inCodeBlock;
    if (wasInCodeBlock || this.inCodeBlock || isDivider) {
      return false;
    }

    this.streamContentHistory += content;

    this.truncateAndUpdate();
    return this.analyzeContentChunksForLoop();
  }

  /**
   * Truncates the content history to prevent unbounded memory growth.
   * When truncating, adjusts all stored indices to maintain their relative positions.
   */
  private truncateAndUpdate(): void {
    if (this.streamContentHistory.length <= MAX_HISTORY_LENGTH) {
      return;
    }

    // Calculate how much content to remove from the beginning
    const truncationAmount =
      this.streamContentHistory.length - MAX_HISTORY_LENGTH;
    this.streamContentHistory =
      this.streamContentHistory.slice(truncationAmount);
    this.lastContentIndex = Math.max(
      0,
      this.lastContentIndex - truncationAmount,
    );

    // Update all stored chunk indices to account for the truncation
    for (const [hash, oldIndices] of this.contentStats.entries()) {
      const adjustedIndices = oldIndices
        .map((index) => index - truncationAmount)
        .filter((index) => index >= 0);

      if (adjustedIndices.length > 0) {
        this.contentStats.set(hash, adjustedIndices);
      } else {
        this.contentStats.delete(hash);
      }
    }
  }

  /**
   * Analyzes content in fixed-size chunks to detect repetitive patterns.
   *
   * Uses a sliding window approach:
   * 1. Extract chunks of fixed size (CONTENT_CHUNK_SIZE)
   * 2. Hash each chunk for efficient comparison
   * 3. Track positions where identical chunks appear
   * 4. Detect loops when chunks repeat frequently within a short distance
   */
  private analyzeContentChunksForLoop(): boolean {
    while (this.hasMoreChunksToProcess()) {
      // Extract current chunk of text
      const currentChunk = this.streamContentHistory.substring(
        this.lastContentIndex,
        this.lastContentIndex + CONTENT_CHUNK_SIZE,
      );
      const chunkHash = createHash('sha256').update(currentChunk).digest('hex');

      if (this.isLoopDetectedForChunk(currentChunk, chunkHash)) {
        return true;
      }

      // Move to next position in the sliding window
      this.lastContentIndex++;
    }

    return false;
  }

  private hasMoreChunksToProcess(): boolean {
    return (
      this.lastContentIndex + CONTENT_CHUNK_SIZE <=
      this.streamContentHistory.length
    );
  }

  /**
   * Determines if a content chunk indicates a loop pattern.
   *
   * Loop detection logic:
   * 1. Check if we've seen this hash before (new chunks are stored for future comparison)
   * 2. Verify actual content matches to prevent hash collisions
   * 3. Track all positions where this chunk appears
   * 4. A loop is detected when the same chunk appears CONTENT_LOOP_THRESHOLD times
   *    within a small average distance (≤ 5 * chunk size)
   */
  private isLoopDetectedForChunk(chunk: string, hash: string): boolean {
    const existingIndices = this.contentStats.get(hash);

    if (!existingIndices) {
      this.contentStats.set(hash, [this.lastContentIndex]);
      return false;
    }

    if (!this.isActualContentMatch(chunk, existingIndices[0]!)) {
      return false;
    }

    existingIndices.push(this.lastContentIndex);

    if (existingIndices.length < CONTENT_LOOP_THRESHOLD) {
      return false;
    }

    // Analyze the most recent occurrences to see if they're clustered closely together
    const recentIndices = existingIndices.slice(-CONTENT_LOOP_THRESHOLD);
    const totalDistance =
      recentIndices[recentIndices.length - 1]! - recentIndices[0]!;
    const averageDistance = totalDistance / (CONTENT_LOOP_THRESHOLD - 1);
    const maxAllowedDistance = CONTENT_CHUNK_SIZE * 5;

    if (averageDistance > maxAllowedDistance) {
      return false;
    }

    // Verify that the sequence is actually repeating, not just sharing a common prefix.
    // For a true loop, the text between occurrences of the chunk (the period) should be highly repetitive.
    const periods = new Set<string>();
    for (let i = 0; i < recentIndices.length - 1; i++) {
      periods.add(
        this.streamContentHistory.substring(
          recentIndices[i]!,
          recentIndices[i + 1]!,
        ),
      );
    }

    // If the periods are mostly unique, it's a list of distinct items with a shared prefix.
    // A true loop will have a small number of unique periods (usually 1, sometimes 2 or 3).
    // We use Math.floor(CONTENT_LOOP_THRESHOLD / 2) as a safe threshold.
    if (periods.size > Math.floor(CONTENT_LOOP_THRESHOLD / 2)) {
      return false;
    }

    return true;
  }

  /**
   * Verifies that two chunks with the same hash actually contain identical content.
   * This prevents false positives from hash collisions.
   */
  private isActualContentMatch(
    currentChunk: string,
    originalIndex: number,
  ): boolean {
    const originalChunk = this.streamContentHistory.substring(
      originalIndex,
      originalIndex + CONTENT_CHUNK_SIZE,
    );
    return originalChunk === currentChunk;
  }

  private resetContentTracking(resetHistory = true): void {
    if (resetHistory) {
      this.streamContentHistory = '';
    }
    this.contentStats.clear();
    this.lastContentIndex = 0;
  }

}
