import type { DesktopTurnUsage } from './DesktopTurnCredits';
import type { ReplyAvailability, ToolBlock, ToolState } from './ToolCalls';
export interface HomeAttachment {
  id: string;
  uri: string;
  fileName?: string;
  label: string;
  image: boolean;
}

interface ReplyModel { displayName?:string }
export interface ConversationMessage extends ReplyAvailability {
  turnUsage?:DesktopTurnUsage;
  inputModel?:ReplyModel;
  messageId: string;
  revision?:string;
  commandId?:string;
  type?:string;
  createdAt?: string;
  runId?: string;
  role: string;
  status?: string;
  text?: string;
  blocks?: ToolBlock[];
  attachments?: HomeAttachment[];
}

// Matches the cloudMessage text projection in Android's CloudWorkspace.kt.
export function visibleText(message: ConversationMessage): string {
  return message.text || (message.blocks ?? [])
    .filter((block: ToolBlock) => block.type !== 'thinking' && block.text !== undefined)
    .map((block: ToolBlock) => block.text ?? '').join('\n');
}

export function cloudCopyText(message:ConversationMessage,referenced:boolean,runStatus?:string):string {
  if (referenced) return '';
  if (message.role === 'user') return visibleText(message).trim();
  if (message.role !== 'assistant' || runStatus && !['failed','cancelled','succeeded'].includes(runStatus)) return '';
  return visibleText(message).trim();
}

export interface DeletionGuard { version:string; runId?:string|null }
export const conversationPageMaxWidth = 840;
export interface LocalConversation {
  isForked?:boolean;
  deletionGuard?:DeletionGuard;
  controlVersion?:string;
  preview?:string;
  deviceHostName?:string;
  statusLabel?:string;
  deviceId?: string;
  deviceName?: string;
  agentId?: string;
  agentName?: string;
  agentIcon?: string;
  runFinishedAt?:string;
  runStatusVersion?:string;
  agentVersion?:string;
  agentKind?:string;
  agentState?:string;
  runId?: string;
  updatedAt?: string;
  runStatus?: string;
  id: string;
  title: string;
  messages: ConversationMessage[];
  tools?: ToolState[];
}
