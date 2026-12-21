/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

// Adapted from google-gemini/gemini-cli 84cf74b131c2fce9c57d6f7aa7fff2602149b146,
// packages/core/src/context/chatCompressionService.ts. Structural wire types,
// strict index assertions and a null-prototype copy for arbitrary JSON keys.
export type Part = {
  text?: string
  inlineData?: { data: string }
  functionResponse?: { name?: string; response?: Record<string, unknown>; parts?: Part[] }
}
export type Content = { role: string; parts?: Part[] }

/**
 * Number of recent tool response turns that must be preserved at full fidelity.
 */
export const RECENT_TURNS_PROTECTED = 3;

/**
 * Tools that retrieve file content, documentation, or search results whose outputs
 * are essential for multi-step reasoning and must be exempted from collapsing into snippets.
 */
export const RETRIEVAL_TOOL_NAMES_EXEMPT_FROM_COLLAPSE: ReadonlySet<string> =
  new Set([
    'read_file',
    'read_many_files',
    'get_internal_docs',
    'read_mcp_resource',
    'grep',
    'rip_grep',
    'glob',
    'search_file_content',
    'find_files',
  ]);

export function isExemptRetrievalTool(
  toolName?: string,
  exemptTools: ReadonlySet<string> = RETRIEVAL_TOOL_NAMES_EXEMPT_FROM_COLLAPSE,
): boolean {
  if (!toolName) {
    return false;
  }
  const normalized = toolName.toLowerCase();
  if (exemptTools.has(normalized)) {
    return true;
  }
  return (
    normalized.endsWith('read_file') ||
    normalized.endsWith('read_files') ||
    normalized.endsWith('read_many_files') ||
    normalized.endsWith('read_resource')
  );
}

export const COLLAPSED_FUNCTION_RESPONSE_MAX_BYTES = 2048; // 2 KB

/**
 * Maximum cumulative bytes of older retrieval tool outputs (beyond the recent protected
 * turns) that may remain uncollapsed before older retrieval turns are also collapsed.
 */
export const MAX_EXEMPT_RETRIEVAL_HISTORY_BYTES = 64 * 1024; // 64 KB

/**
 * History byte size threshold at which older function responses are collapsed
 * even if estimated token counts have not yet reached the model compression threshold.
 */
export const COLLAPSE_HISTORY_BYTE_THRESHOLD = 256 * 1024; // 256 KB

/** Minimum bytes to reclaim before rewriting history for memory pressure alone. */
export const COLLAPSE_MIN_RECLAIMABLE_BYTES = 128 * 1024;

export interface CollapseOlderFunctionResponsesOptions {
  maxBytesPerOldResponse?: number;
  segmenter?: Intl.Segmenter;
  protectedTurns?: number;
  exemptTools?: ReadonlySet<string>;
  minReclaimableBytes?: number;
}

const OMITTED_BINARY_MESSAGE =
  '[Binary content omitted from previous turn to conserve memory]';

function formatCollapsedOutputMarker(omittedBytes: number): string {
  return `\n... [Tool output collapsed from previous turn: ${omittedBytes} bytes omitted to conserve memory] ...`;
}

const COLLAPSED_OUTPUT_MARKER_REGEX =
  /\n\.\.\. \[Tool output collapsed from previous turn: (\d+) bytes omitted to conserve memory\] \.\.\.$/;

function calculateFunctionResponsePartsByteSize(
  parts?: readonly Part[],
): number {
  let bytes = 0;
  for (const part of parts ?? []) {
    if (typeof part?.text === 'string') {
      bytes += Buffer.byteLength(part.text, 'utf8');
    }
    if (part?.inlineData?.data) {
      bytes += Buffer.byteLength(part.inlineData.data, 'utf8');
    }
  }
  return bytes;
}

/**
 * Computes the total byte size of text and payload content across all turns in history.
 */
export function calculateHistoryByteSize(history: readonly Content[]): number {
  let bytes = 0;
  for (const turn of history) {
    if (turn.parts) {
      for (const part of turn.parts) {
        if (part.text) {
          bytes += Buffer.byteLength(part.text, 'utf8');
        }
        if (part.functionResponse?.response) {
          const resp = part.functionResponse.response;
          if (typeof resp === 'string') {
            bytes += Buffer.byteLength(resp, 'utf8');
          } else if (typeof resp === 'object' && resp !== null) {
            try {
              bytes += Buffer.byteLength(JSON.stringify(resp), 'utf8');
            } catch {
              // ignore JSON errors
            }
          }
        }
        bytes += calculateFunctionResponsePartsByteSize(
          part.functionResponse?.parts,
        );
        if (part.inlineData?.data) {
          bytes += Buffer.byteLength(part.inlineData.data, 'utf8');
        }
      }
    }
  }
  return bytes;
}

const defaultGraphemeSegmenter = new Intl.Segmenter(undefined, {
  granularity: 'grapheme',
});

/**
 * Collapses detailed logs in older functionResponse payloads from completed previous turns.
 * The most recent N tool response turns (default 3) and recent retrieval tools (within
 * MAX_EXEMPT_RETRIEVAL_HISTORY_BYTES) are preserved intact for immediate context fidelity
 * and multi-step reasoning.
 */
export function collapseOlderFunctionResponses(
  history: Content[],
  maxBytesOrOptions?: number | CollapseOlderFunctionResponsesOptions,
  segmenter?: Intl.Segmenter,
  protectedTurns?: number,
  exemptTools?: ReadonlySet<string>,
): Content[];
export function collapseOlderFunctionResponses(
  history: readonly Content[],
  maxBytesOrOptions?: number | CollapseOlderFunctionResponsesOptions,
  segmenter?: Intl.Segmenter,
  protectedTurns?: number,
  exemptTools?: ReadonlySet<string>,
): readonly Content[];
export function collapseOlderFunctionResponses(
  history: readonly Content[],
  maxBytesOrOptions?: number | CollapseOlderFunctionResponsesOptions,
  segmenter: Intl.Segmenter = defaultGraphemeSegmenter,
  protectedTurns: number = RECENT_TURNS_PROTECTED,
  exemptTools: ReadonlySet<string> = RETRIEVAL_TOOL_NAMES_EXEMPT_FROM_COLLAPSE,
): readonly Content[] {
  const options =
    maxBytesOrOptions !== null && typeof maxBytesOrOptions === 'object'
      ? maxBytesOrOptions
      : { maxBytesPerOldResponse: maxBytesOrOptions };
  const {
    maxBytesPerOldResponse = COLLAPSED_FUNCTION_RESPONSE_MAX_BYTES,
    segmenter: graphemeSegmenter = segmenter,
    protectedTurns: turnsToProtect = protectedTurns,
    exemptTools: retrievalTools = exemptTools,
    minReclaimableBytes = 0,
  } = options;

  // Find all indices of user messages that contain functionResponse
  const toolIndices: number[] = [];
  for (let i = 0; i < history.length; i++) {
    if (
      history[i]!.role === 'user' &&
      history[i]!.parts?.some((p) => !!p.functionResponse)
    ) {
      toolIndices.push(i);
    }
  }

  if (toolIndices.length <= turnsToProtect) {
    return history;
  }

  // The last N tool indices represent recent tool turns that must be protected.
  // Only prior tool indices are older completed turns eligible for collapsing.
  const cutoffToolIndex =
    toolIndices[toolIndices.length - turnsToProtect] ?? history.length;

  // Prioritize preserving the most recent older retrieval tool turns up to MAX_EXEMPT_RETRIEVAL_HISTORY_BYTES.
  let remainingExemptBytes = MAX_EXEMPT_RETRIEVAL_HISTORY_BYTES;
  const preservedExemptTurns = new Set<number>();
  for (let i = cutoffToolIndex - 1; i >= 0; i--) {
    if (remainingExemptBytes <= 0) {
      break;
    }
    const turn = history[i]!;
    if (turn.role !== 'user' || !turn.parts) {
      continue;
    }
    const hasExemptPart = turn.parts.some(
      (p) =>
        p.functionResponse &&
        isExemptRetrievalTool(p.functionResponse.name, retrievalTools),
    );
    if (!hasExemptPart) {
      continue;
    }
    const turnBytes = calculateHistoryByteSize([turn]);
    if (turnBytes <= remainingExemptBytes) {
      preservedExemptTurns.add(i);
      remainingExemptBytes -= turnBytes;
    } else {
      remainingExemptBytes = 0;
      break;
    }
  }

  let bytesReclaimed = 0;
  const collapseString = (str: string): string => {
    const totalBytes = Buffer.byteLength(str, 'utf8');
    if (totalBytes <= maxBytesPerOldResponse) {
      return str;
    }

    // Older versions appended the marker after filling the preview budget.
    const markerMatch = COLLAPSED_OUTPUT_MARKER_REGEX.exec(str);
    if (
      markerMatch &&
      Number(markerMatch[1]) > 0 &&
      Buffer.byteLength(str.slice(0, markerMatch.index), 'utf8') <=
        maxBytesPerOldResponse
    ) {
      return str;
    }

    const maxMarkerBytes = Buffer.byteLength(
      formatCollapsedOutputMarker(totalBytes),
      'utf8',
    );
    const previewBytes = Math.max(0, maxBytesPerOldResponse - maxMarkerBytes);
    let preview = '';
    let currentBytes = 0;

    if (previewBytes > 0) {
      for (const { segment } of graphemeSegmenter.segment(str)) {
        const segmentBytes = Buffer.byteLength(segment, 'utf8');
        if (currentBytes + segmentBytes > previewBytes) {
          break;
        }
        preview += segment;
        currentBytes += segmentBytes;
      }
    }

    const omittedBytes = totalBytes - currentBytes;
    const collapsed = preview + formatCollapsedOutputMarker(omittedBytes);
    if (Buffer.byteLength(collapsed, 'utf8') >= totalBytes) {
      return str;
    }
    return collapsed;
  };

  const collapseValue = (val: unknown): unknown => {
    if (typeof val === 'string') {
      return collapseString(val);
    }

    if (Array.isArray(val)) {
      let arrayModified = false;
      const newVal = val.map((item) => {
        const collapsed = collapseValue(item);
        if (collapsed !== item) {
          arrayModified = true;
        }
        return collapsed;
      });
      return arrayModified ? newVal : val;
    }

    if (typeof val === 'object' && val !== null) {
      const proto: unknown = Object.getPrototypeOf(val);
      if (proto !== Object.prototype && proto !== null) {
        return val;
      }

      let objModified = false;
      const copy: Record<string, unknown> = Object.create(null);
      for (const [k, v] of Object.entries(val)) {
        const collapsed = collapseValue(v);
        if (collapsed !== v) {
          objModified = true;
        }
        copy[k] = collapsed;
      }
      return objModified ? copy : val;
    }

    return val;
  };

  let modified = false;
  const newHistory = history.map((content, idx) => {
    // Only process older tool response turns before the protected recent window
    if (idx >= cutoffToolIndex || content.role !== 'user' || !content.parts) {
      return content;
    }

    let partsModified = false;
    const newParts = content.parts.map((part) => {
      if (part.inlineData) {
        partsModified = true;
        return {
          text: OMITTED_BINARY_MESSAGE,
        };
      }

      if (!part.functionResponse) {
        return part;
      }

      const hasNestedParts = Boolean(part.functionResponse.parts?.length);

      // Exempt retrieval and file reading tools from text collapsing while within the exempt byte budget,
      // but still strip any nested multimodal inlineData parts from older turns.
      if (
        isExemptRetrievalTool(part.functionResponse.name, retrievalTools) &&
        preservedExemptTurns.has(idx)
      ) {
        if (hasNestedParts) {
          partsModified = true;
          const { parts: _parts, ...cleanFunctionResponse } =
            part.functionResponse;
          return {
            ...part,
            functionResponse: cleanFunctionResponse,
          };
        }
        return part;
      }

      const resp: unknown = part.functionResponse.response;
      const newResp = resp !== undefined ? collapseValue(resp) : resp;

      if (newResp !== resp || hasNestedParts) {
        partsModified = true;
        const { parts: _parts, ...cleanFunctionResponse } =
          part.functionResponse;
        return {
          ...part,
          functionResponse:
            newResp !== undefined
              ? {
                  ...cleanFunctionResponse,
                  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
                  response: newResp as Record<string, unknown>,
                }
              : cleanFunctionResponse,
        };
      }

      return part;
    });

    if (partsModified) {
      modified = true;
      const updatedTurn = { ...content, parts: newParts };
      if (minReclaimableBytes > 0) {
        bytesReclaimed +=
          calculateHistoryByteSize([content]) -
          calculateHistoryByteSize([updatedTurn]);
      }
      return updatedTurn;
    }
    return content;
  });

  return !modified || bytesReclaimed < minReclaimableBytes
    ? history
    : newHistory;
}
