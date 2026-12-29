import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, test } from 'vitest';

const helpersUrl = pathToFileURL(
  path.resolve('dsh-bundles/lobsterai-host/plugins/agent-delegation-helpers.mjs'),
).href;
const sharedStateUrl = pathToFileURL(
  path.resolve('dsh-bundles/lobsterai-host/plugins/shared-state.mjs'),
).href;

describe('dsh agent-delegation helpers', () => {
  test('reads live DSH depth on each turn, including zero, within the desktop traversal limit', async () => {
    const { selfSubagentDepthLimit, DELEGATE_MAX_DEPTH } = await import(helpersUrl);
    let depth = 0;
    const service = { resolveMaxDepth: () => depth };
    expect(selfSubagentDepthLimit(service)).toBe(0);
    depth = 2;
    expect(selfSubagentDepthLimit(service)).toBe(2);
    depth = DELEGATE_MAX_DEPTH + 1;
    expect(selfSubagentDepthLimit(service)).toBe(DELEGATE_MAX_DEPTH);
  });

  test('resolves the generic child default separately from explicit model permissions', async () => {
    const { selfSubagentModelOptions, subagentModelChoices } = await import(helpersUrl);
    const route = { provider: 'workbench', model: 'local' };
    const settings = { defaultRoute: () => route, allowedRoutes: () => undefined };
    expect(selfSubagentModelOptions(undefined, {})).toBeUndefined();
    expect(selfSubagentModelOptions(settings, {})).toEqual(route);
    expect(() => selfSubagentModelOptions(settings, route)).toThrow();
    const enabled = { ...settings, allowedRoutes: () => [route] };
    expect(subagentModelChoices(settings)).toBe('');
    expect(subagentModelChoices(enabled)).toContain(JSON.stringify(route));
    const invalid = { allowedRoutes() { throw Object.assign(new Error(), { code: 'INVALID_MODEL_SELECTION_SETTINGS' }); } };
    expect(subagentModelChoices(invalid)).toBe('');
    expect(() => selfSubagentModelOptions(invalid, route)).toThrow();
    expect(() => selfSubagentModelOptions(enabled, { provider: route.provider })).toThrow();
    expect(() => selfSubagentModelOptions(enabled, { ...route, provider: 'other' })).toThrow();
    expect(selfSubagentModelOptions(enabled, { ...route, reasoning_effort: 'high' }))
      .toEqual({ ...route, reasoningEffort: 'high' });
  });

  test('resolveCollaborators enforces all, allowlist, disabled, enabled state, and anti-cycle ancestry', async () => {
    const { resolveCollaborators } = await import(helpersUrl);
    const agents = new Map([
      ['main', { id: 'main', name: '主 Agent', enabled: true, collaborationMode: 'all', allowAgentIds: [] }],
      ['translator', { id: 'translator', name: '翻译专家', enabled: true, collaborationMode: 'all', allowAgentIds: [] }],
      ['blog-uuid', { id: 'blog-uuid', name: '博客自动发布', enabled: true, collaborationMode: 'allowlist', allowAgentIds: ['translator', 'disabled-agent'] }],
      ['isolated', { id: 'isolated', name: '隔离专家', enabled: true, collaborationMode: 'disabled', allowAgentIds: ['main'] }],
      ['disabled-agent', { id: 'disabled-agent', name: '已停用', enabled: false, collaborationMode: 'all', allowAgentIds: [] }],
    ]);
    const order = ['main', 'translator', 'blog-uuid', 'isolated', 'disabled-agent'];

    // Default `all` mode exposes every other enabled agent in order.
    expect(resolveCollaborators(agents, order, 'translator').map((a: { id: string }) => a.id)).toEqual([
      'main',
      'blog-uuid',
      'isolated',
    ]);

    // Depth-1 anti-cycle: main -> translator cannot delegate back to main or translator.
    expect(
      resolveCollaborators(agents, order, 'translator', new Set(['main', 'translator']))
        .map((a: { id: string }) => a.id),
    ).toEqual(['blog-uuid', 'isolated']);

    // `allowlist` mode includes only enabled whitelisted targets.
    expect(resolveCollaborators(agents, order, 'blog-uuid').map((a: { id: string }) => a.id)).toEqual([
      'translator',
    ]);

    // `disabled` mode exposes nothing even if allowAgentIds still retains prior selections.
    expect(resolveCollaborators(agents, order, 'isolated')).toEqual([]);
  });

  test('resolveTargetAgentInput matches exact id, unique display name, and rejects ambiguity or unauthorized targets', async () => {
    const { resolveTargetAgentInput } = await import(helpersUrl);
    const collaborators = [
      { id: '3fa85f64-5717-4562-b3fc-2c963f66afa6', name: '博客自动发布' },
      { id: 'writer-1', name: '写作助手' },
      { id: 'writer-2', name: '写作助手' },
    ];

    expect(resolveTargetAgentInput(collaborators, '3fa85f64-5717-4562-b3fc-2c963f66afa6')).toEqual({
      ok: true,
      agent: collaborators[0],
    });
    expect(resolveTargetAgentInput(collaborators, '博客自动发布')).toEqual({
      ok: true,
      agent: collaborators[0],
    });
    expect(resolveTargetAgentInput(collaborators, '@博客自动发布')).toEqual({
      ok: true,
      agent: collaborators[0],
    });
    expect(resolveTargetAgentInput(collaborators, '写作助手')).toMatchObject({
      ok: false,
      error: expect.stringContaining('Multiple collaborator agents share the name'),
    });
    expect(resolveTargetAgentInput(collaborators, 'unknown')).toMatchObject({
      ok: false,
      error: expect.stringContaining('not available for delegation'),
    });
  });

  test('deriveDelegationChildName sanitizes non-ASCII/uppercase/reserved names, skips UUIDs, and deduplicates slugs', async () => {
    const { deriveDelegationChildName } = await import(helpersUrl);

    expect(deriveDelegationChildName({ id: 'x' }, new Set(), 'blog-publisher')).toEqual({
      ok: true,
      name: 'blog-publisher',
      explicit: true,
    });
    // Repeated valid explicit name auto-suffixes cleanly instead of colliding.
    expect(deriveDelegationChildName({ id: 'x' }, new Set(['blog-publisher']), 'blog-publisher')).toEqual({
      ok: true,
      name: 'blog-publisher-2',
      explicit: false,
    });
    // Reserved, mixed-case, underscore, and CJK names auto-sanitize instead of throwing.
    expect(deriveDelegationChildName({ id: 'x' }, new Set(), 'lead')).toEqual({
      ok: true,
      name: undefined,
      explicit: false,
    });
    expect(deriveDelegationChildName({ id: 'x' }, new Set(), 'Bad_Name')).toEqual({
      ok: true,
      name: 'bad-name',
      explicit: false,
    });
    expect(deriveDelegationChildName({ id: 'sqt-dev', name: '开发' }, new Set(), '开发')).toEqual({
      ok: true,
      name: 'sqt-dev',
      explicit: false,
    });
    expect(deriveDelegationChildName({ id: 'sqt-dev', name: '开发' }, new Set(['sqt-dev']), 'SQT_DEV')).toEqual({
      ok: true,
      name: 'sqt-dev-2',
      explicit: false,
    });

    // Custom UUID agent with Chinese name falls back to undefined (DSH auto agent-N).
    expect(deriveDelegationChildName({
      id: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
      name: '博客自动发布',
    }, new Set())).toEqual({
      ok: true,
      name: undefined,
      explicit: false,
    });

    // Preset slug deduplicates cleanly against taken sibling names.
    expect(deriveDelegationChildName(
      { id: '3fa85f64-5717-4562-b3fc-2c963f66afa6', presetId: 'blog-publisher', name: '博客自动发布' },
      new Set(['blog-publisher']),
    )).toEqual({
      ok: true,
      name: 'blog-publisher-2',
      explicit: false,
    });
  });

  test('detectUnintendedSpecialistTarget catches missing agent_id when targeting a specialist without blocking generic subtasks', async () => {
    const { detectUnintendedSpecialistTarget } = await import(helpersUrl);
    const collaborators = [
      { id: 'sqt-dev', name: '开发' },
      { id: 'cloud-uuid-1234', name: '云服务' },
      { id: 'relay-uuid-5678', name: '接力员' },
      { id: 'skill-uuid-9999', name: 'SKILL' },
      { id: 'main', name: '默认助手' },
    ];

    expect(detectUnintendedSpecialistTarget(collaborators, {
      name: '开发',
      description: '排查接口报错',
      prompt: '检查登录逻辑',
    })).toEqual(collaborators[0]);

    expect(detectUnintendedSpecialistTarget(collaborators, {
      description: '内联云服务排查部署异常',
      prompt: '检查线上容器日志',
    })).toEqual(collaborators[1]);

    expect(detectUnintendedSpecialistTarget(collaborators, {
      description: 'sqt-dev: 修复表格换行符问题',
      prompt: '检查 tables.sql',
    })).toEqual(collaborators[0]);

    expect(detectUnintendedSpecialistTarget(collaborators, {
      description: '任务交接整理',
      prompt: '请接力员汇总本轮改动并输出台账',
    })).toEqual(collaborators[2]);

    // Generic exploration / verb-led subtask should NOT be falsely blocked.
    expect(detectUnintendedSpecialistTarget(collaborators, {
      name: 'code-explorer',
      description: '检索仓库中的 SQL 迁移脚本',
      prompt: '列出 src/main 下所有建表语句',
    })).toBeNull();
    expect(detectUnintendedSpecialistTarget(collaborators, {
      description: '开发一个新的本地校验脚本',
      prompt: '在 scripts 目录下写一个小工具',
    })).toBeNull();
    // Common ASCII agent names (e.g. "SKILL") must NOT false-positive on filenames or generic prose like `SKILL.md`.
    expect(detectUnintendedSpecialistTarget(collaborators, {
      description: '分析 SKILL.md 的 frontmatter 结构',
      prompt: '读取项目里的 SKILL.md 并检查字段',
    })).toBeNull();
    expect(detectUnintendedSpecialistTarget(collaborators, {
      description: '请 SKILL 统筹本次多 Agent 协作',
      prompt: '拆分需求并协调各专家',
    })).toEqual(collaborators[3]);
    expect(detectUnintendedSpecialistTarget(collaborators, {
      description: '排查部署脚本',
      prompt: '先和 @SKILL 对齐一下方案',
    })).toEqual(collaborators[3]);
  });

  test('buildUnifiedSubagentSectionPrompt and formatRootSubagentIdentity align prompts with unified subagent', async () => {
    const {
      buildUnifiedSubagentSectionPrompt,
      DELEGATE_MAX_DEPTH,
      formatRootSubagentIdentity,
    } = await import(helpersUrl);

    expect(DELEGATE_MAX_DEPTH).toBe(4);

    const withSpecialists = buildUnifiedSubagentSectionPrompt({ hasCollaborators: true });
    expect(withSpecialists).toContain('Specialist-first collaboration');
    expect(withSpecialists).toContain('`agent_id`');

    const specialistsOnly = buildUnifiedSubagentSectionPrompt({ hasCollaborators: true, specialistsOnly: true });
    expect(specialistsOnly).toContain('explicit specialist `agent_id` is required');
    expect(specialistsOnly).not.toContain('agent_id: "self"');

    const withoutSpecialists = buildUnifiedSubagentSectionPrompt({ hasCollaborators: false });
    expect(withoutSpecialists).not.toContain('Specialist-first collaboration');

    const root = { canDelegate: true, canMessage: false, hasCollaborators: true };
    const first = formatRootSubagentIdentity('lead', root);
    expect(first).toContain('Your name is "lead"');
    expect(first).toContain('Available Specialist Agents');
    expect(first).toContain('subagent({ agent_id, description, prompt })');
    expect(first).not.toContain('send_message');
    const generic = formatRootSubagentIdentity('lead', { ...root, hasCollaborators: false });
    expect(generic).toContain('subagent({ description, prompt })');
    expect(generic).not.toContain('agent_id');
    const followUp = formatRootSubagentIdentity('lead', { ...root, canMessage: true });
    expect(followUp).toContain('send_message');
    expect(followUp).toContain('tree name');
    expect(followUp).toContain('does NOT list configured specialist agents');
    expect(followUp).not.toContain('to find your collaborator agents');
    expect(formatRootSubagentIdentity('lead', { ...root, canDelegate: false })).not.toContain('subagent(');
  });

  test('formatCollaboratorRosterPrompt renders skills, cwd, and caps inline rows cleanly', async () => {
    const { formatCollaboratorRosterPrompt } = await import(helpersUrl);
    const collaborators = [
      {
        id: 'blog-uuid',
        name: '博客自动发布',
        description: '自动把文章发布到个人 Hugo 博客',
        workingDirectory: '/Users/dev/my-blog',
        skillSummaries: [{ id: 'hugo-publish', name: 'Hugo 发布' }],
      },
      {
        id: 'video-uuid',
        name: '视频转文章',
        description: '把视频整理成图文',
        skillSummaries: [],
      },
    ];

    const full = formatCollaboratorRosterPrompt(collaborators, { maxInline: 10 });
    expect(full).toContain('`blog-uuid` (博客自动发布)');
    expect(full).toContain('[skills: Hugo 发布]');
    expect(full).toContain('[cwd: my-blog]');
    expect(full).toContain('`subagent`');
    expect(full).toContain('`agent_id`');
    expect(full).not.toContain('list_collaborator_agents');

    const capped = formatCollaboratorRosterPrompt(collaborators, { maxInline: 1 });
    expect(capped).toContain('`blog-uuid`');
    expect(capped).not.toContain('`video-uuid`');
    expect(capped).toContain('list_collaborator_agents');
  });

  test('resolveCollaboratorDescription falls back to systemPrompt and workingDirectory when description is blank', async () => {
    const { formatCollaboratorRosterPrompt, resolveCollaboratorDescription } = await import(helpersUrl);

    expect(resolveCollaboratorDescription({
      id: 'weekly',
      name: '周报助手',
      description: '',
      systemPrompt: '## 角色与规则\n- 定位：把工作记录整理为结论先行的结构化周报。',
    })).toBe('把工作记录整理为结论先行的结构化周报。');

    expect(resolveCollaboratorDescription({
      id: 'repo-agent',
      name: '项目专家',
      description: '',
      workingDirectory: '/Users/dev/my-app/',
    })).toBe('workspace: my-app');

    const prompt = formatCollaboratorRosterPrompt([
      {
        id: 'weekly',
        name: '周报助手',
        description: '',
        systemPrompt: '把工作记录整理为结论先行的结构化周报。',
        skillSummaries: [],
      },
    ]);
    expect(prompt).toContain('`weekly` (周报助手): 把工作记录整理为结论先行的结构化周报。');
  });
});

describe('resolveSessionContext delegated specialist & cold resume support', () => {
  test('resolves depth-1 and cold-resumed depth-2 delegated specialists with live parent traceId', async () => {
    const { resolveSessionContext } = await import(sharedStateUrl);
    const liveHeaders = new Map([
      // Depth-1 agent is offline (cold resume of depth-2 grandchild!)
      ['child-2', { origin: 'subagent', parentSession: 'child-1' }],
    ]);
    const ctx = {
      get: () => ({
        get: (id: string) => (liveHeaders.has(id) ? { session: { header: liveHeaders.get(id) } } : undefined),
      }),
    };
    const state = {
      sessionContexts: new Map([
        ['root-dsh', {
          agentId: 'main',
          coworkSessionId: 'cw-root',
          traceId: 'trace-turn-5',
          workspaceDir: '/root/cwd',
          executionMode: 'auto',
          permissionPreset: 'workspace-write',
        }],
      ]),
      agents: new Map([
        ['translator', {
          id: 'translator',
          name: '翻译专家',
          allowedSkillIds: ['baoyu-post-to-wechat'],
          systemPrompt: 'Translator soul',
        }],
        ['blog-publisher', {
          id: 'blog-publisher',
          name: '博客自动发布',
          allowedSkillIds: ['hugo-publish'],
          systemPrompt: 'Blog publisher soul',
          workingDirectory: '/Users/dev/blog',
        }],
      ]),
      delegatedChildAgents: new Map([
        ['child-1', {
          targetAgentId: 'translator',
          parentDshSessionId: 'root-dsh',
          rootCoworkSessionId: 'cw-root',
        }],
        ['child-2', {
          targetAgentId: 'blog-publisher',
          parentDshSessionId: 'child-1',
          rootCoworkSessionId: 'cw-root',
        }],
      ]),
    };

    expect(resolveSessionContext(ctx, state, 'child-2')).toEqual({
      agentId: 'blog-publisher',
      coworkSessionId: 'cw-root',
      traceId: 'trace-turn-5',
      workspaceDir: '/Users/dev/blog',
      allowedSkillIds: ['hugo-publish'],
      customSystemPrompt: 'Blog publisher soul',
      executionMode: 'auto',
      permissionPreset: 'workspace-write',
    });

    // Deleted target agent falls back gracefully without crashing.
    state.agents.delete('blog-publisher');
    expect(resolveSessionContext(ctx, state, 'child-2')).toEqual({
      agentId: 'blog-publisher',
      coworkSessionId: 'cw-root',
      traceId: 'trace-turn-5',
      workspaceDir: '/root/cwd',
      allowedSkillIds: null,
      executionMode: 'auto',
      permissionPreset: 'workspace-write',
    });
  });
});
