import type { QuestionCard } from '../live/request-cards';
import { MascotVariant } from '../components/BlobMascot';
import { PreservedProcessEntry } from '../components/preserved/ThinkingActivityCard';

export interface ChoiceOption {
  key: string;
  label: string;
  description?: string;
  followUpBubbles: string[][];
}

export interface InlineChoiceCardData {
  id: string;
  question: string;
  selectedKey: string | null;
  options: ChoiceOption[];
}

export interface TurnProcessBlock {
  running?: boolean;
  elapsedSeconds?: number;
  duration?: import('../live/call-summary').ProcessDuration;
  entries: PreservedProcessEntry[];
}

export interface ChatMessageAttachment {
  delivery?: { conversationId: string; deliveryId: string };
  id?: string;
  name: string;
  sizeLabel: string;
  url?: string;
  previewUrl?: string;
  thumbnailUrl?: string;
  isImage?: boolean;
}

import type { WorkflowResult } from '../live/contracts';
export interface ChatMessageItem {
  turnInput?: { runId: string; state: 'queued' | 'received' | 'entered' };
  methodReceipt?: import('../live/contracts').MethodReceipt;
  workflowPreviews?: { id: string; name: string }[];
  workflowResults?: WorkflowResult[];
  id: string;
  renderKey?: string;
  role: 'user' | 'bot';
  createdAt?: number;
  privateChat?: { roomId: string; peerId: string; peerName: string; outgoing: boolean; createdAt: number };
  /** Original message source, including Markdown whitespace. */
  text?: string;
  streamStatus?: string;
  /** Paragraphs used by the bundled demo conversations and cards. */
  paragraphs?: string[];
  /** Optional sender badge for multi-bot group thread (草台班子) */
  senderName?: string;
  remotePeer?: true;
  senderVariant?: MascotVariant;
  mentions?: string[];
  deliveryStatus?: { pending: number; incomplete: string[] };
  /** Preserved original Thinking + Tool Execution + Web Search block */
  processActivity?: TurnProcessBlock;
  /** Roppo-styled inline interactive choice card */
  choiceCard?: InlineChoiceCardData;
  questionCard?: QuestionCard;
  systemPermission?: import('../live/contracts').SystemPermissionCard & { conversationId: string };
  /** Roppo-styled inline code diff or approval card */
  diffCard?: {
    runId: string;
    scope: string;
    changes: import('../../../../src/worker-patch.ts').WorkerFilePatch[];
  };
  approvalCard?: {
    id: string;
    title: string;
    command: string;
    scope: string;
    blocked?: boolean;
    edit?: import('../live/edit-approval').EditApproval;
    status?: 'pending' | 'approved' | 'rejected';
  };
  /** Optional quoted message block from /ref */
  quote?: {
    messageId?: string;
    origin?: 'self' | 'remote' | 'unavailable';
    speaker: string;
    text: string;
  };
  /** Optional attached files from /attach */
  attachments?: ChatMessageAttachment[];
  imageShares?: Array<{ id: string; files: ChatMessageAttachment[] }>;
  /** Optional interactive plan card triggered by /plan */
  planCard?: {
    id: string;
    title: string;
    steps: string[];
    planId?: string;
    confirmed?: boolean;
  };
  /** Set on bubbles auto-appended by a choice card, so re-picking or resetting replaces them */
  choiceFollowUpFor?: string;
}

export interface RoutineTask {
  id: string;
  title: string;
  enabled: boolean;
  scheduleHint?: string;
}

export interface KnowledgeItem {
  id: string;
  title: string;
  meta: string;
  tag: string;
}

export const agentDisplayName = 'roppo';

export interface BotProfile {
  id: string;
  name: string;
  conversationTitle?: string;
  displayTitle?: string;
  variant: MascotVariant;
  isCoordinator?: boolean;
  forkedFrom?: { conversation: string; point: string };
  statusPopoverText?: string;
  preview: string;
  updatedAt?: number;
  computerStatus: 'running' | 'sleeping';
  computerTask: string;
  routines: RoutineTask[];
  knowledge: KnowledgeItem[];
  messages: ChatMessageItem[];
  quickPrompts: string[];
}
