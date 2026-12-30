import path from 'node:path';

import { app, type BrowserWindow, type WebContents } from 'electron';

import { OfficeEditorId, type OfficeEditorSpec } from '../../shared/office/core/officeEditor';
import type { OfficeAgentToolResult, OfficePackageInfo, OfficePackageLimits } from '../../shared/office/core/officeFile';
import { SlidesAgentTool } from '../../shared/office/slides/slidesAgent';
import type { WordPanelHost } from '../ipcHandlers/wordPanel';
import type { LibraryFileAccessPolicy } from '../library/libraryFileAccess';
import { OfficeAgentBridge } from './core/officeAgentBridge';
import { type OfficeCallerCheck, registerOfficeFileHandlers } from './core/officeFileHandlers';
import { OfficeFileStore } from './core/officeFileStore';
import { type OfficeMcpStdioLaunch, resolveOfficeMcpStdioLaunch } from './core/officeMcpServer';

/** One editor's main-process side. */
export interface MainOfficeFormat<TInfo extends OfficePackageInfo = OfficePackageInfo> {
  spec: OfficeEditorSpec;
  limits: OfficePackageLimits;
  /** Validate a package and classify it; throws OfficePackageException. */
  inspect: (bytes: Uint8Array) => TInfo;
  /** Log tags, e.g. `[SheetFiles]` and `[SheetAgent]`. */
  fileLogTag: string;
  agentLogTag: string;
  /** Registers the format's own channels next to the shared file channels. */
  registerExtraHandlers?: (context: { allowed: OfficeCallerCheck; userDataPath: string }) => void;
}

export interface OfficeMcpServerOptions {
  electronNodeRuntimePath: string;
  bridgeSecret: string;
  /** The loopback bridge URL of an editor's tool route, or null while the bridge is down. */
  callbackUrl: (id: OfficeEditorId) => string | null;
}

const failure = (text: string): OfficeAgentToolResult => ({ content: [{ type: 'text', text }], isError: true });

/**
 * The Office editors' main-process side: file channels, recovery drafts, exit protection, agent
 * tool calls and the MCP servers that expose those tools, set up from the format table.
 */
export class OfficeEditing {
  private readonly agents = new Map<OfficeEditorId, OfficeAgentBridge>();
  private readonly unsafeEdits: (() => boolean)[] = [];
  private readonly formatUnsafeEdits = new Map<OfficeEditorId, () => boolean>();
  private readonly formatUnsafeListeners = new Map<OfficeEditorId, Set<(unsafe: boolean) => void>>();
  private extraTrustedContents: () => readonly WebContents[] = () => [];
  private wordPanel?: WordPanelHost;
  private capture?: LibraryFileAccessPolicy['capture'];
  private readonly invalidateOwners: (() => void)[] = [];

  constructor(private readonly formats: readonly MainOfficeFormat[]) {}

  get editors(): OfficeEditorSpec[] {
    return this.formats.map(format => format.spec);
  }

  /** Registers every editor's IPC channels; call once when the app is ready. */
  register(getMainWindow: () => BrowserWindow | null, wordPanel: WordPanelHost, capture: LibraryFileAccessPolicy['capture']): void {
    this.wordPanel = wordPanel;
    this.capture = capture;
    const userDataPath = app.getPath('userData');
    for (const format of this.formats) {
      const { spec } = format;
      const isWord = spec.id === OfficeEditorId.Word;
      const getContents = isWord ? () => wordPanel.contents : () => getMainWindow()?.webContents ?? null;
      const getExtraContents = isWord ? undefined : () => this.extraTrustedContents();
      const store = new OfficeFileStore({
        extension: spec.extension,
        maxFileBytes: format.limits.maxFileBytes,
        inspect: format.inspect,
        logTag: format.fileLogTag,
      }, path.join(userDataPath, `${spec.id}-drafts`), capture);
      let resolveOwnerForPath: ((filePath: string) => WebContents | null) | undefined;
      const agent = new OfficeAgentBridge({
        getContents,
        getExtraContents,
        resolveTarget: args => (typeof args.path === 'string' ? resolveOwnerForPath?.(args.path) ?? null : null),
        tools: spec.agent.tools.map(tool => tool.name),
        acknowledgedReadTool: spec.id === OfficeEditorId.Slides ? SlidesAgentTool.Read : undefined,
        requestChannel: spec.channels.AgentRequest,
        timeoutMs: spec.agent.timeoutMs,
        editorName: spec.editorName,
        logTag: format.agentLogTag,
      });
      const handlers = registerOfficeFileHandlers({
        channels: spec.channels, store, agent, getContents, getExtraContents, editorName: spec.editorName, logTag: format.fileLogTag,
        onUnsafeEditsChanged: unsafe => {
          const listeners = this.formatUnsafeListeners.get(spec.id);
          if (listeners) for (const listener of listeners) listener(unsafe);
        },
      });
      resolveOwnerForPath = handlers.ownerForPath;
      format.registerExtraHandlers?.({ allowed: handlers.allowed, userDataPath });
      this.agents.set(spec.id, agent);
      this.invalidateOwners.push(handlers.accountChanged);
      this.unsafeEdits.push(handlers.hasUnsafeEdits);
      this.formatUnsafeEdits.set(spec.id, handlers.hasUnsafeEdits);
    }
  }

  setExtraTrustedContentsProvider(provider: () => readonly WebContents[]): void {
    this.extraTrustedContents = provider;
  }

  accountChanged(): void {
    for (const invalidate of this.invalidateOwners) invalidate();
  }

  /** Whether any editor holds edits that are not safely on disk yet. */
  hasUnsafeEdits(): boolean {
    return this.unsafeEdits.some(hasUnsafeEdits => hasUnsafeEdits());
  }

  hasFormatUnsafeEdits(id: OfficeEditorId): boolean {
    return this.formatUnsafeEdits.get(id)?.() ?? false;
  }

  onFormatUnsafeEditsChanged(id: OfficeEditorId, listener: (unsafe: boolean) => void): () => void {
    let set = this.formatUnsafeListeners.get(id);
    if (!set) {
      set = new Set();
      this.formatUnsafeListeners.set(id, set);
    }
    set.add(listener);
    return () => { set?.delete(listener); };
  }

  hasWordUnsafeEdits(): boolean {
    return this.hasFormatUnsafeEdits(OfficeEditorId.Word);
  }

  onWordUnsafeEditsChanged(listener: (unsafe: boolean) => void): () => void {
    return this.onFormatUnsafeEditsChanged(OfficeEditorId.Word, listener);
  }

  /** Runs an agent tool against the document open in the editor. */
  async callTool(id: OfficeEditorId, tool: string, args: Record<string, unknown>): Promise<OfficeAgentToolResult> {
    if (typeof args.path !== 'string') return failure('A document path is required.');
    let access;
    try { access = this.capture?.(args.path); }
    catch { return failure('The requested document is unavailable.'); }
    if (id === OfficeEditorId.Word && this.wordPanel) {
      try { await this.wordPanel.prepare(); }
      catch { return failure('The LobsterAI Word editor could not start. Try opening the document again.'); }
    }
    const agent = this.agents.get(id);
    if (agent) {
      try {
        access?.assertAllowed();
        const result = await agent.call(tool, args);
        access?.assertAllowed();
        return result;
      } catch { return failure('The requested document is unavailable.'); }
    }
    const editorName = this.formats.find(format => format.spec.id === id)?.spec.editorName ?? 'Office';
    return failure(`The LobsterAI ${editorName} editor is not ready yet.`);
  }

  /** The MCP servers exposing the editors' tools, by server name; an editor without a bridge URL is left out. */
  mcpServers(baseDir: string, options: OfficeMcpServerOptions): Record<string, OfficeMcpStdioLaunch> {
    const servers: Record<string, OfficeMcpStdioLaunch> = {};
    for (const { spec, agentLogTag } of this.formats) {
      const bridgeUrl = options.callbackUrl(spec.id);
      if (!bridgeUrl) continue;
      try {
        servers[spec.agent.serverName] = resolveOfficeMcpStdioLaunch(baseDir, spec, {
          electronNodeRuntimePath: options.electronNodeRuntimePath,
          bridgeUrl,
          bridgeSecret: options.bridgeSecret,
        });
      } catch (error) {
        // The editor tools are optional; never let them break the rest of the config sync.
        console.warn(`${agentLogTag} Could not prepare the ${spec.editorName} MCP server:`, error);
      }
    }
    return servers;
  }
}
