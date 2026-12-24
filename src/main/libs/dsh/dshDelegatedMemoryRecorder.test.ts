import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { SubagentRunStatusValue } from '../../../shared/cowork/constants';
import { LobsterMemoryService } from '../../memory/lobsterMemoryService';
import type { SubagentRunWithParent } from '../../subagentRunStore';
import {
  DshDelegatedMemoryRecorder,
  extractDelegatedResultSummary,
  formatDelegatedDailyMemoryLine,
} from './dshDelegatedMemoryRecorder';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createMemoryService(): LobsterMemoryService {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-delegated-mem-'));
  tempDirs.push(dir);
  return new LobsterMemoryService(dir);
}

function makeRun(overrides: Partial<SubagentRunWithParent> = {}): SubagentRunWithParent {
  return {
    id: 'dsh:child-1',
    parentSessionId: 'cw-parent',
    sessionKey: 'dsh:child-1',
    childCoworkSessionId: null,
    agentId: 'blog-publisher',
    task: 'Publish the translated DSH architecture post to my blog',
    label: '发布《DSH 架构解析》到博客',
    status: SubagentRunStatusValue.Done,
    createdAt: new Date(2026, 11, 21, 14, 15, 0).getTime(),
    endedAt: new Date(2026, 11, 21, 14, 20, 0).getTime(),
    parentAgentId: 'translator',
    parentTitle: '翻译并发布技术文章',
    parentUpdatedAt: new Date(2026, 11, 21, 14, 21, 0).getTime(),
    callerAgentId: 'translator',
    rootAgentId: 'translator',
    promotedSessionId: null,
    updatedAt: new Date(2026, 11, 21, 14, 20, 0).getTime(),
    ...overrides,
  };
}

describe('DshDelegatedMemoryRecorder', () => {
  test('formats concise daily memory lines stripping code fences and preserving URLs', () => {
    const summary = extractDelegatedResultSummary([
      { id: '1', type: 'user', content: 'Publish post', timestamp: 1 },
      { id: '2', type: 'assistant', content: 'thinking...', timestamp: 2, metadata: { isThinking: true } },
      {
        id: '3',
        type: 'assistant',
        content: '## 发布完成\n```bash\ngit push origin main\n```\n已成功发布到 https://blog.example.com/posts/dsh-arch',
        timestamp: 3,
      },
    ]);
    expect(summary).toContain('https://blog.example.com/posts/dsh-arch');
    expect(summary).not.toContain('git push');

    const line = formatDelegatedDailyMemoryLine({
      callerAgentName: '翻译 Agent',
      taskTitle: '发布《DSH 架构解析》到博客',
      resultSummary: summary,
      timestamp: new Date(2026, 11, 21, 14, 20, 0).getTime(),
    });
    expect(line).toBe(
      '- [14:20] [协作委派] 受「翻译 Agent」委派完成「发布《DSH 架构解析》到博客」：发布完成 已成功发布到 https://blog.example.com/posts/dsh-arch',
    );
  });

  test('writes cross-agent delegated completion into target agent daily memory with FTS5 search and strict idempotency', async () => {
    const memoryService = createMemoryService();
    const recordedIds = new Set<string>();
    const run = makeRun();
    const recorder = new DshDelegatedMemoryRecorder({
      memoryService,
      isMemoryEnabled: () => true,
      getAgentName: (id) => (id === 'translator' ? '翻译 Agent' : id),
      getRunWithParent: () => run,
      getSubTaskHistory: async () => [
        { id: 'u1', type: 'user', content: '发布文章', timestamp: 1 },
        { id: 'a1', type: 'assistant', content: '已发布至 https://blog.example.com/posts/dsh-arch', timestamp: 2 },
      ],
      markDailyMemoryRecorded: (id) => {
        if (recordedIds.has(id)) return false;
        recordedIds.add(id);
        return true;
      },
    });

    const first = await recorder.recordIfEligible('cw-parent', run.id);
    const second = await recorder.recordIfEligible('cw-parent', run.id);
    expect(first).toBe(true);
    expect(second).toBe(false);

    const hits = memoryService.search('blog-publisher', 'dsh-arch', 10);
    expect(hits).toHaveLength(1);
    expect(hits[0].relPath).toBe('memory/2026-12-21.md');
    expect(hits[0].snippet).toContain('翻译 Agent');

    const raw = memoryService.readMemorySnippet('blog-publisher', 'memory/2026-12-21.md', 1, 50);
    expect(raw?.match(/\[协作委派\]/g)).toHaveLength(1);
  });

  test('skips same-agent subagents, disabled memory, and non-done runs', async () => {
    const memoryService = createMemoryService();
    const appendSpy = vi.spyOn(memoryService, 'appendDailyNote');
    const makeRecorder = (run: SubagentRunWithParent, memoryEnabled = true) => new DshDelegatedMemoryRecorder({
      memoryService,
      isMemoryEnabled: () => memoryEnabled,
      getAgentName: (id) => id,
      getRunWithParent: () => run,
      getSubTaskHistory: async () => [{ id: 'a1', type: 'assistant', content: 'done', timestamp: 2 }],
      markDailyMemoryRecorded: () => true,
    });

    // Same-agent depth-1 subagent
    expect(await makeRecorder(makeRun({ agentId: 'translator', callerAgentId: 'translator', rootAgentId: 'translator' }))
      .recordIfEligible('cw-parent', 'dsh:child-1')).toBe(false);
    // Same-agent depth-2 worker under delegated translator
    expect(await makeRecorder(makeRun({ agentId: 'translator', callerAgentId: 'translator', rootAgentId: 'main' }))
      .recordIfEligible('cw-parent', 'dsh:child-1')).toBe(false);
    // Memory disabled
    expect(await makeRecorder(makeRun(), false).recordIfEligible('cw-parent', 'dsh:child-1')).toBe(false);
    // Still running
    expect(await makeRecorder(makeRun({ status: SubagentRunStatusValue.Running }))
      .recordIfEligible('cw-parent', 'dsh:child-1')).toBe(false);
    expect(appendSpy).not.toHaveBeenCalled();
  });
});
