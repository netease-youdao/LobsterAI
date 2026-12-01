import type Database from 'better-sqlite3';
import { ipcMain } from 'electron';

import { AgentId } from '../../../shared/agent/constants';
import { CoworkIpcChannel } from '../../../shared/cowork/constants';
import type { RemoteOwner } from '../../../shared/remote/constants';
import { type LobsterMemoryService, sanitizeAgentId } from '../../memory/lobsterMemoryService';
import {
  createManagedMemoryEntry,
  type CreateMemoryEntryOptions,
  deleteManagedMemoryEntries,
  deleteManagedMemoryEntry,
  type DeleteMemoryEntriesOptions,
  type DeleteMemoryEntryOptions,
  getManagedMemoryStats,
  listManagedMemoryEntries,
  type ListMemoryEntriesOptions,
  readManagedMemoryRaw,
  updateManagedMemoryEntry,
  type UpdateMemoryEntryOptions,
  writeManagedMemoryRaw,
} from '../../memory/memoryManagementService';

interface MemoryHandlerDeps {
  getService(): LobsterMemoryService;
  getDatabase(): Database.Database | null;
  getOwner(): RemoteOwner | null;
  assertAccess(agentId: string): void;
  assertWriteAllowed(agentId: string): void;
}

export function registerCoworkMemoryHandlers(deps: MemoryHandlerDeps): void {
  ipcMain.handle(
    CoworkIpcChannel.MemoryListEntries,
    async (_event, input?: ListMemoryEntriesOptions) => {
      try {
        const agentId = sanitizeAgentId(input?.agentId || AgentId.Main);
        deps.assertAccess(agentId);
        const entries = listManagedMemoryEntries(
          deps.getService(),
          deps.getDatabase(),
          input ?? {}, deps.getOwner(),
        );
        return { success: true, entries };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to list memory entries',
        };
      }
    },
  );
  ipcMain.handle(
    CoworkIpcChannel.MemoryCreateEntry,
    async (_event, input: CreateMemoryEntryOptions) => {
      try {
        const agentId = sanitizeAgentId(input?.agentId || AgentId.Main);
        deps.assertAccess(agentId);
        deps.assertWriteAllowed(agentId);
        const entry = createManagedMemoryEntry(
          deps.getService(),
          deps.getDatabase(),
          input, deps.getOwner(),
        );
        return { success: true, entry };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to create memory entry',
        };
      }
    },
  );
  ipcMain.handle(
    CoworkIpcChannel.MemoryUpdateEntry,
    async (_event, input: UpdateMemoryEntryOptions) => {
      try {
        const agentId = sanitizeAgentId(input?.agentId || AgentId.Main);
        deps.assertAccess(agentId);
        deps.assertWriteAllowed(agentId);
        if (!input?.text) {
          return { success: false, error: 'Memory text is required' };
        }
        const entry = updateManagedMemoryEntry(
          deps.getService(),
          deps.getDatabase(),
          input, deps.getOwner(),
        );
        if (!entry) {
          return { success: false, error: 'Memory entry not found' };
        }
        return { success: true, entry };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to update memory entry',
        };
      }
    },
  );
  ipcMain.handle(
    CoworkIpcChannel.MemoryDeleteEntry,
    async (_event, input: DeleteMemoryEntryOptions) => {
      try {
        const agentId = sanitizeAgentId(input?.agentId || AgentId.Main);
        deps.assertAccess(agentId);
        deps.assertWriteAllowed(agentId);
        const success = deleteManagedMemoryEntry(
          deps.getService(),
          deps.getDatabase(),
          input, deps.getOwner(),
        );
        return success ? { success: true } : { success: false, error: 'Memory entry not found' };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to delete memory entry',
        };
      }
    },
  );
  ipcMain.handle(
    CoworkIpcChannel.MemoryDeleteEntries,
    async (_event, input: DeleteMemoryEntriesOptions) => {
      try {
        const agentId = sanitizeAgentId(input?.agentId || AgentId.Main);
        deps.assertAccess(agentId);
        deps.assertWriteAllowed(agentId);
        const deletedCount = deleteManagedMemoryEntries(
          deps.getService(),
          deps.getDatabase(),
          input, deps.getOwner(),
        );
        return { success: true, deletedCount };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to delete memory entries',
        };
      }
    },
  );
  ipcMain.handle(
    CoworkIpcChannel.MemoryReadRaw,
    async (_event, options?: { agentId?: string }) => {
      try {
        const agentId = sanitizeAgentId(options?.agentId || AgentId.Main);
        deps.assertAccess(agentId);
        const content = readManagedMemoryRaw(deps.getService(), options);
        return { success: true, content };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to read memory file',
        };
      }
    },
  );
  ipcMain.handle(
    CoworkIpcChannel.MemoryWriteRaw,
    async (_event, input: { content: string; agentId?: string }) => {
      try {
        const agentId = sanitizeAgentId(input?.agentId || AgentId.Main);
        deps.assertAccess(agentId);
        deps.assertWriteAllowed(agentId);
        if (typeof input?.content !== 'string') {
          return { success: false, error: 'Memory content is required' };
        }
        writeManagedMemoryRaw(deps.getService(), input);
        return { success: true };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to write memory file',
        };
      }
    },
  );
  ipcMain.handle(
    CoworkIpcChannel.MemoryGetStats,
    async (_event, options?: { agentId?: string }) => {
      try {
        const agentId = sanitizeAgentId(options?.agentId || AgentId.Main);
        deps.assertAccess(agentId);
        const stats = getManagedMemoryStats(
          deps.getService(),
          deps.getDatabase(),
          options, deps.getOwner(),
        );
        return { success: true, stats };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to get memory stats',
        };
      }
    },
  );
}
