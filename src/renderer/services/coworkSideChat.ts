import type { CoworkStagedAttachmentInput } from '../../shared/attachments/types';
import type { CoworkImageAttachmentPayload } from '../../shared/cowork/imageAttachments';
import type { CoworkSelectedTextSnippet } from '../../shared/cowork/selectedText';
import type {
  CoworkSideChat,
  CoworkSideChatPermissionResult,
  CoworkSideChatSummary,
} from '../../shared/cowork/sideChat';
import { store } from '../store';
import { captureAccountContext } from '../store/accountSessionBoundary';
import {
  addSideChatPermission,
  appendSideChatMessage,
  clearSideChatComposer,
  closeSideChatTab,
  openSideChatTab,
  removeSideChat,
  resolveSideChatPermission,
  setSideChatDetail,
  setSideChatSelectedTextSnippets,
  setSideChatStatus,
  setSideChatSummaries,
  updateSideChatMessage,
  upsertSideChatSummary,
} from '../store/slices/sideChatSlice';

type SideChatBridge = NonNullable<typeof window.electron.cowork.sideChat>;

export const captureSideChatAccount = () => captureAccountContext(() => store.getState().auth);

class CoworkSideChatService {
  private listenersInitialized = false;
  private cleanups: Array<() => void> = [];

  private get bridge() {
    return window.electron?.cowork?.sideChat;
  }

  private async request<T>(send: (bridge: SideChatBridge) => Promise<T>): Promise<T | undefined> {
    const bridge = this.bridge;
    if (!bridge) return undefined;
    const current = captureSideChatAccount();
    const response = await send(bridge);
    return current() ? response : undefined;
  }

  initListeners(): void {
    if (this.listenersInitialized) return;
    const bridge = this.bridge;
    if (!bridge) return;
    this.listenersInitialized = true;

    const hasParent = (parentSessionId: string) => {
      const { cowork, sideChat } = store.getState();
      return cowork.currentSession?.id === parentSessionId
        || sideChat.summariesByParent[parentSessionId] !== undefined
        || cowork.sessions.some(session => session.id === parentSessionId);
    };
    this.cleanups.push(
      bridge.onStreamMessage((event) => {
        if (!hasParent(event.parentSessionId)) return;
        const state = store.getState();
        const isCurrentParent = state.cowork.currentSessionId === event.parentSessionId;
        const isActiveSideChat = state.sideChat.activeTabIdByParent[event.parentSessionId] === event.sideChatId;
        const isPanelOpen = state.artifact.isPanelOpen;
        store.dispatch(appendSideChatMessage({
          parentSessionId: event.parentSessionId,
          sideChatId: event.sideChatId,
          message: event.message,
          markUnread: !(isCurrentParent && isPanelOpen && isActiveSideChat),
        }));
      }),
      bridge.onStreamMessageUpdate((event) => {
        if (!hasParent(event.parentSessionId)) return;
        store.dispatch(updateSideChatMessage({
          sideChatId: event.sideChatId,
          messageId: event.messageId,
          content: event.content,
          metadata: event.metadata,
        }));
      }),
      bridge.onStreamStatus((event) => {
        if (!hasParent(event.parentSessionId)) return;
        store.dispatch(setSideChatStatus({
          parentSessionId: event.parentSessionId,
          sideChatId: event.sideChatId,
          status: event.status,
          error: event.error,
        }));
      }),
      bridge.onStreamMetaChanged((event) => {
        if (!hasParent(event.parentSessionId)) return;
        if (event.deleted) {
          store.dispatch(removeSideChat({
            parentSessionId: event.parentSessionId,
            sideChatId: event.sideChat.id,
          }));
          return;
        }
        store.dispatch(upsertSideChatSummary({
          parentSessionId: event.parentSessionId,
          sideChat: event.sideChat,
        }));
      }),
      bridge.onStreamPermission((request) => {
        if (!hasParent(request.parentSessionId)) return;
        store.dispatch(addSideChatPermission(request));
      }),
      bridge.onStreamPermissionResolved((event) => {
        if (!hasParent(event.parentSessionId)) return;
        store.dispatch(resolveSideChatPermission({
          sideChatId: event.sideChatId,
          requestId: event.requestId,
        }));
      }),
    );
  }

  destroyListeners(): void {
    for (const cleanup of this.cleanups) {
      cleanup();
    }
    this.cleanups = [];
    this.listenersInitialized = false;
  }

  async loadList(parentSessionId: string): Promise<CoworkSideChatSummary[]> {
    this.initListeners();
    if (!this.bridge) return [];
    const response = await this.request(bridge => bridge.list({ parentSessionId }));
    if (!response?.success || !Array.isArray(response.sideChats)) {
      return [];
    }
    store.dispatch(setSideChatSummaries({
      parentSessionId,
      sideChats: response.sideChats,
    }));
    return response.sideChats;
  }

  async loadDetail(sideChatId: string): Promise<CoworkSideChat | null> {
    this.initListeners();
    if (!this.bridge) return null;
    const response = await this.request(bridge => bridge.get({ sideChatId }));
    if (!response?.success || !response.sideChat) {
      return null;
    }
    store.dispatch(setSideChatDetail({
      sideChat: response.sideChat,
      pendingPermissions: response.pendingPermissions ?? [],
    }));
    return response.sideChat;
  }

  async createSideChat(options: {
    parentSessionId: string;
    title?: string;
    forkedFromMessageId?: string | null;
    initialSnippets?: CoworkSelectedTextSnippet[];
    openTab?: boolean;
  }): Promise<CoworkSideChat | null> {
    this.initListeners();
    if (!this.bridge) return null;
    const response = await this.request(bridge => bridge.create({
      parentSessionId: options.parentSessionId,
      title: options.title,
      forkedFromMessageId: options.forkedFromMessageId ?? null,
    }));
    if (!response?.success || !response.sideChat) {
      return null;
    }
    store.dispatch(setSideChatDetail({ sideChat: response.sideChat, pendingPermissions: [] }));
    if (options.initialSnippets && options.initialSnippets.length > 0) {
      store.dispatch(setSideChatSelectedTextSnippets({
        sideChatId: response.sideChat.id,
        snippets: options.initialSnippets,
      }));
    }
    if (options.openTab !== false) {
      store.dispatch(openSideChatTab({
        parentSessionId: options.parentSessionId,
        sideChatId: response.sideChat.id,
        activate: true,
      }));
    }
    return response.sideChat;
  }

  async sendMessage(options: {
    parentSessionId: string;
    sideChatId: string;
    prompt: string;
    displayPrompt?: string;
    selectedTextSnippets?: CoworkSelectedTextSnippet[];
    imageAttachments?: CoworkImageAttachmentPayload[];
    stagedAttachments?: CoworkStagedAttachmentInput[];
    modelOverride?: string | null;
    thinkingLevel?: string | null;
  }): Promise<{ success: boolean; error?: string }> {
    this.initListeners();
    if (!this.bridge) {
      return { success: false, error: 'Side chat bridge unavailable' };
    }
    const response = await this.request(bridge => bridge.sendMessage(options));
    if (response?.success) {
      store.dispatch(clearSideChatComposer(options.sideChatId));
    }
    return response ?? { success: false };
  }

  async stop(parentSessionId: string, sideChatId: string): Promise<boolean> {
    if (!this.bridge) return false;
    const response = await this.request(bridge => bridge.stop({ parentSessionId, sideChatId }));
    return response?.success ?? false;
  }

  async rename(parentSessionId: string, sideChatId: string, title: string): Promise<boolean> {
    if (!this.bridge) return false;
    const response = await this.request(bridge => bridge.rename({ parentSessionId, sideChatId, title }));
    if (response?.success && response.sideChat) {
      store.dispatch(upsertSideChatSummary({ parentSessionId, sideChat: response.sideChat }));
      return true;
    }
    return false;
  }

  async delete(parentSessionId: string, sideChatId: string): Promise<boolean> {
    if (!this.bridge) return false;
    const response = await this.request(bridge => bridge.delete({ parentSessionId, sideChatId }));
    if (response?.success) {
      store.dispatch(removeSideChat({ parentSessionId, sideChatId }));
      return true;
    }
    return false;
  }

  async promote(parentSessionId: string, sideChatId: string): Promise<{ success: boolean; sessionId?: string; error?: string }> {
    if (!this.bridge) {
      return { success: false, error: 'Side chat bridge unavailable' };
    }
    const response = await this.request(bridge => bridge.promote({ parentSessionId, sideChatId }));
    if (response?.success) {
      store.dispatch(closeSideChatTab({ parentSessionId, sideChatId }));
    }
    return response ?? { success: false };
  }

  async respondPermission(options: {
    parentSessionId: string;
    sideChatId: string;
    requestId: string;
    result: CoworkSideChatPermissionResult;
  }): Promise<boolean> {
    if (!this.bridge) return false;
    const response = await this.request(bridge => bridge.respondPermission(options));
    if (response?.success) {
      store.dispatch(resolveSideChatPermission({
        sideChatId: options.sideChatId,
        requestId: options.requestId,
      }));
    }
    return response?.success ?? false;
  }
}

export const coworkSideChatService = new CoworkSideChatService();
