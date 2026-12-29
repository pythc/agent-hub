export interface EditBlock {
  oldText: string;
  newText: string;
  startLine?: number;
  endLine?: number;
}

export interface EditApproval {
  id: string;
  path: string;
  revision: string;
  notice?: string;
  details: { label: string; value: string }[];
  change: string;
  blocks?: EditBlock[];
}

function validBlock(value: unknown): value is EditBlock {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  if (typeof item.oldText !== 'string' || typeof item.newText !== 'string') return false;
  return Object.entries(item).every(([field, text]) => field === 'oldText' || field === 'newText' ||
    (['startLine', 'endLine'].includes(field) && typeof text === 'number' && Number.isSafeInteger(text) && text > 0));
}

/** Old summaries can end halfway through a string. Never infer missing text or
 * discard an unknown field to make the change look complete. */
export function editPreview(change: string): EditBlock[] | undefined {
  try {
    const values: unknown = JSON.parse(change);
    if (Array.isArray(values) && values.length && values.length <= 48 && values.every(validBlock)) return values;
  } catch { /* Request the full projection on demand. */ }
}

export function matchesEdit(original: EditApproval, loaded?: EditApproval) {
  return !!loaded?.blocks && loaded.id === original.id && loaded.path === original.path &&
    loaded.revision === original.revision && loaded.change.startsWith(original.change);
}

// Preserve line breaks and tabs. Make directional controls and CR visible.
export const visibleProposal = (text: string) => text.replace(/[\u0000-\u0008\u000B-\u001F\u007F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g,
  c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
