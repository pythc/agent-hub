import { MascotVariant } from '../components/BlobMascot';
import { ChatMessageItem } from './bots';

export type ApprovalMode = 'ask' | 'full';
export type { SendShortcut as SendShortcutMode } from '../../../shared/send-shortcut';
export type ReasoningEffort =
  | 'enabled'
  | 'budget'
  | 'none'
  | 'minimal'
  | 'low'
  | 'medium'
  | 'high'
  | 'xhigh'
  | 'max'
  | 'ultra';

export interface ModelConnection {
  id: string;
  label: string;
  defaultModel: string;
  models: Array<{
    id: string;
    contextWindow: number;
    badge?: string;
    efforts: ReasoningEffort[];
    supportsMaxTokens?: boolean;
    mandatory?: boolean;
  }>;
}

export const EFFORT_LABELS: Record<ReasoningEffort, string> = {
  enabled: '开启',
  budget: '自定义',
  none: '关闭',
  minimal: '最少',
  low: '低',
  medium: '中等',
  high: '高',
  xhigh: '超高',
  max: '极高',
  ultra: 'Ultra',
};

const englishEfforts: Record<ReasoningEffort, string> = {
  enabled: 'On', budget: 'Custom', none: 'Off', minimal: 'Minimal', low: 'Low',
  medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max', ultra: 'Ultra',
};

export function formatEffortLabel(effort: ReasoningEffort | null, language: 'zh' | 'en' = 'zh'): string {
  if (language === 'en') return effort === null ? 'Model default' : englishEfforts[effort];
  return effort === null ? '模型默认' : EFFORT_LABELS[effort];
}

export interface DirectProject {
  id: string;
  label: string;
  cwd: string;
  branch: string;
}

export interface ChatSkillItem {
  id: string;
  name: string;
  description: string;
  source: string;
  promptHint: string;
}

export interface ScheduledTaskItem {
  id: string;
  title: string;
  cron: string;
  target: string;
  enabled: boolean;
  lastRun: string;
}

export interface ConnectorItem {
  id: string;
  name: string;
  category: string;
  connected: boolean;
  statusText: string;
  latencyMs: number;
}

export interface ContextComposition {
  system: number;
  tools: number;
  memory: number;
  conversation: number;
  attachments: number;
  toolOutput: number;
  reasoning: number;
}

export interface ContextUsageSnapshot {
  activity?: string | null;
  previous?: boolean;
  preflight?: boolean;
  compaction?: import('../../../../src/usage-contract').ContextCompaction;
  capacitySource?: import('../../../../src/usage-contract').ContextWindowSource;
  model: string;
  inputTokens: number | null;
  cachedInputTokens: number | null;
  capacity: number;
  composition?: ContextComposition;
  budget?: {
    bytes: number;
    reservedBytes: number;
    maxBytes: number;
  };
  teamActors?: Array<{
    id: string;
    name: string;
    role: string;
    model: string;
    inputTokens: number;
    cachedInputTokens: number | null;
    capacity: number;
    preflight?: boolean;
    startedAt?: number;
    composition?: ContextComposition;
    taskLabel: string;
  }>;
}

export function contextWindowLabel(source: ContextUsageSnapshot['capacitySource']) {
  if (source === 'muse-code') return 'Muse Code 参考窗口';
  if (source === 'input-limit') return '模型输入上限';
  if (source === 'catalog') return '模型目录窗口';
  return undefined;
}

export interface AttachedFileItem {
  id: string;
  name: string;
  sizeBytes: number;
  path?: string;
  file?: File;
  previewUrl?: string;
  conversationId?: string;
}

export interface QuotedMessageRef {
  messageId: string;
  origin?: 'self' | 'remote';
  role: 'user' | 'bot';
  speaker: string;
  text: string;
}

export interface CheckpointRecord {
  id: string;
  kind: 'user' | 'assistant' | 'tool' | 'edit' | 'delivery' | 'handoff';
  tool?: {
    name: string;
    action?: string;
    trace?: { kind: string; label?: string };
    state: 'running' | 'completed' | 'failed' | 'interrupted';
    permission?: 'pending' | 'denied' | 'uncertain' | 'cancelled';
    receipt?: { kind: 'files' | 'matches' | 'bytes'; count: number } | { kind: 'shell'; jobId: string };
  };
  duration?: number;
  nativeBatch?: import('../live/call-details').CallDetail['nativeBatch'];
  links?: Array<{ kind: 'patch' | 'delivery' | 'attachment'; id: string; name: string }>;
  speaker?: string;
  label: string;
  text: string;
  at: number;
  files?: string[];
  parentId?: string;
  branchTitle?: string;
  branchThreadId?: string;
  branches?: Array<{ threadId: string; title: string; at: number }>;
}

export interface CommitRecord {
  hash: string;
  title: string;
  author: string;
  at: number;
  files: Array<{ path: string; added: number; removed: number }>;
}

export interface WorkspaceThread {
  id: string;
  title: string;
  updatedAt: number;
  project?: string;
  projectBranch?: string;
  executionMode: 'direct' | 'team';
  forkedFrom?: { threadId: string; checkpointLabel: string };
  mascotVariant: MascotVariant;
  messages: ChatMessageItem[];
  usage: ContextUsageSnapshot;
  checkpoints: CheckpointRecord[];
}

export interface WorkspaceFileEntry {
  path: string;
  language: string;
  size: string;
  changed?: boolean;
  lines: string[];
}

export interface FileDiffSummary {
  file: string;
  patchId?: string;
  binary?: boolean;
  added: number;
  removed: number;
  lines: Array<{ num: number; kind: 'ctx' | 'add' | 'del'; code: string }>;
}
