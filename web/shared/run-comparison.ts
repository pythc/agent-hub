/** Owner-scoped measurements with no tool arguments, provider requests or model traces. */
export interface ComparisonRow {
  conversationId: string;
  runId: string;
  at: number;
  title: string;
  conversation: string;
  mode: 'direct' | 'team';
  origin: 'initial' | 'continuation' | 'project' | 'branch' | 'remote' | 'other';
  state: 'complete' | 'working' | 'waiting' | 'failed' | 'cancelled' | 'unknown';
  version?: string;
  budgetMs?: number;
  /** Direct model timeout, separate from the outer request deadline. */
  modelBudgetMs?: number;
  permission?: 'ask' | 'full';
  /** Opaque within a host session. Only plain messages can be grouped by input.
   * Matching recorded settings do not imply identical external state or context. */
  question?: string;
  steered?: true;
  conditions?: string;
  models: string[];
  modelsIncomplete: boolean;
  toolCount: number;
  failedTools: number;
  mixedTools?: number;
  unknownTools?: number;
  deniedTools?: number;
  cancelledTools?: number;
  tools: {
    name: string;
    count: number;
    failed: number;
    mixed?: number;
    unknown?: number;
    denied?: number;
    cancelled?: number;
    measured: number;
    activeMs: number | null;
  }[];
  /** Current overall goal verdicts only. Missing means no readable current verdict. */
  acceptance?: { passed: number; failed: number; other: number };
  truncated: boolean;
  elapsedMs: number | null;
  approvals: number;
  waitingMs: number | null;
  retries: number | null;
  reviews: { approved: number; denied: number; pending: number };
  deliveries: number;
  tokens: {
    totalTokens: number | null;
    inputTokens: number | null;
    cachedInputTokens: number | null;
    outputTokens: number | null;
    partial: boolean;
  };
}

export interface ComparisonPage {
  rows: ComparisonRow[];
  next?: string;
}
