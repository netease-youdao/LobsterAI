import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { afterEach, describe, expect, test } from 'vitest';

const HELPERS_URL = pathToFileURL(
  path.resolve('dsh-bundles/lobsterai-host/plugins/persona-helpers.mjs'),
).href;

type PersonaHelpers = {
  MAX_INLINE_MEMORY_CHARS: number;
  MEMORY_WRITE_POLICY_PROMPT: string;
  AGENT_RULES_POLICY_PROMPT: string;
  stripLegacyOpenClawAgentsBoilerplate: (content: string) => string;
  sanitizeMemoryMarkdownForPrompt: (content: string, maxChars?: number) => string;
  buildStandingRulesReminder: (options?: {
    workspacesDir?: string;
    agentId?: string;
    workspaceDir?: string;
    memoryEnabled?: boolean;
    recentUpdates?: string[];
    afterCompaction?: boolean;
    rulesReplacedInSession?: boolean;
  }) => string;
  parseSkillFrontmatter: (markdown: string) => { meta: Record<string, string>; body: string };
  filterMarkdownForProject: (
    markdown: string,
    activeProjectKeys?: readonly string[],
    options?: { stripTags?: boolean; globalOnly?: boolean },
  ) => string;
  resolveProjectMemoryKeys: (cwd?: string | null) => string[];
  assembleWorkspacePersona: (
    workspacesDir: string,
    agentId: string,
    customSystemPrompt?: string,
    options?: { workspaceDir?: string; memoryEnabled?: boolean },
  ) => string;
};

let cachedHelpers: PersonaHelpers | null = null;
async function loadHelpers(): Promise<PersonaHelpers> {
  if (!cachedHelpers) {
    cachedHelpers = (await import(HELPERS_URL)) as PersonaHelpers;
  }
  return cachedHelpers;
}

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('persona-helpers', () => {
  test('parses YAML multiline block scalars and folded scalars in SKILL.md frontmatter', async () => {
    const { parseSkillFrontmatter } = await loadHelpers();

    const literalBlock = [
      '---',
      'name: article-writer',
      'description: |',
      '  Multi-style article creation skill.',
      '  Supports 5 writing styles.',
      'official: true',
      '---',
      '',
      '# Body',
    ].join('\n');

    const parsedLiteral = parseSkillFrontmatter(literalBlock);
    expect(parsedLiteral.meta.name).toBe('article-writer');
    expect(parsedLiteral.meta.description).toBe(
      'Multi-style article creation skill.\nSupports 5 writing styles.',
    );
    expect(parsedLiteral.body.trim()).toBe('# Body');

    const foldedBlock = [
      '---',
      'name: folded-skill',
      'description: >-',
      '  First line of description',
      '  second line of description.',
      '---',
      'body',
    ].join('\n');

    const parsedFolded = parseSkillFrontmatter(foldedBlock);
    expect(parsedFolded.meta.description).toBe('First line of description second line of description.');
  });

  test('strips OpenClaw stock AGENTS.md boilerplate and memory-promotion HTML comments while keeping user content', async () => {
    const {
      stripLegacyOpenClawAgentsBoilerplate,
      sanitizeMemoryMarkdownForPrompt,
      assembleWorkspacePersona,
    } = await loadHelpers();

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobsterai-persona-'));
    tempDirs.push(dir);
    const agentDir = path.join(dir, 'main');
    fs.mkdirSync(agentDir, { recursive: true });

    fs.writeFileSync(path.join(agentDir, 'SOUL.md'), '简洁专业', 'utf8');
    fs.writeFileSync(path.join(agentDir, 'IDENTITY.md'), '你是 LobsterAI', 'utf8');
    fs.writeFileSync(
      path.join(agentDir, 'AGENTS.md'),
      [
        '# AGENTS.md - Your Workspace',
        '',
        'This folder is home. Treat it that way.',
        '',
        '## First Run',
        'If `BOOTSTRAP.md` exists, follow it.',
        '',
        '## Make It Yours',
        '',
        'This is a starting point. Add your own conventions, style, and rules as you figure out what works.',
      ].join('\n'),
      'utf8',
    );
    fs.writeFileSync(
      path.join(agentDir, 'MEMORY.md'),
      [
        '# User Memories',
        '- 喜欢简洁中文回复',
        '',
        '<!-- openclaw-memory-promotion:memory:memory/2026-06-23.md:74:74 -->',
        '- 常用 macOS',
      ].join('\n'),
      'utf8',
    );

    expect(stripLegacyOpenClawAgentsBoilerplate('# AGENTS.md — 业务规则\n- 保持中文')).toBe(
      '# AGENTS.md — 业务规则\n- 保持中文',
    );
    // User sections appended AFTER a legacy `<!-- LobsterAI managed: ... -->` block must be preserved.
    const mixedManagedAndUser = [
      '# 团队规范',
      '- 先校验再提交',
      '',
      '<!-- LobsterAI managed: do not edit below this line -->',
      '## Managed OpenClaw Instructions',
      'Legacy internal policy text',
      '',
      '## 本机实测踩坑清单',
      '- git 仅 add 指定文件，禁止 add -A',
    ].join('\n');
    const strippedMixed = stripLegacyOpenClawAgentsBoilerplate(mixedManagedAndUser);
    expect(strippedMixed).toContain('# 团队规范');
    expect(strippedMixed).toContain('## 本机实测踩坑清单');
    expect(strippedMixed).toContain('禁止 add -A');
    expect(strippedMixed).not.toContain('Legacy internal policy text');

    expect(
      sanitizeMemoryMarkdownForPrompt('<!-- openclaw-memory-promotion:foo -->\n- 事实A'),
    ).toBe('- 事实A');

    const assembled = assembleWorkspacePersona(dir, 'main', '# 回复风格\n- 简洁直接');
    expect(assembled).toContain('## 角色设定\n\n简洁专业');
    expect(assembled).toContain('## 身份信息\n\n你是 LobsterAI');
    expect(assembled).toContain('## 长期记忆');
    expect(assembled).toContain('- 喜欢简洁中文回复');
    expect(assembled).not.toContain('openclaw-memory-promotion');
    expect(assembled).not.toContain('BOOTSTRAP.md');
    expect(assembled).not.toContain('## 工作区指令');
    expect(assembled).not.toContain('Persona (SOUL.md)');
    expect(assembled).toContain('# 回复风格\n- 简洁直接');
  });

  test('enforces inline MEMORY.md Head+Tail budget so newly appended tail memories stay visible', async () => {
    const { MAX_INLINE_MEMORY_CHARS, sanitizeMemoryMarkdownForPrompt } = await loadHelpers();

    expect(MAX_INLINE_MEMORY_CHARS).toBe(10_000);

    const shortContent = '# User Memories\n- 偏好中文回复\n- 使用 macOS';
    expect(sanitizeMemoryMarkdownForPrompt(shortContent)).toBe(shortContent);

    const longLines = Array.from({ length: 400 }, (_, idx) => (
      `- 记忆条目 ${String(idx + 1).padStart(3, '0')}：这是一条用于验证内联长度上限的历史长期记忆内容。`
    ));
    const longContent = longLines.join('\n');
    expect(longContent.length).toBeGreaterThan(MAX_INLINE_MEMORY_CHARS);

    const truncated = sanitizeMemoryMarkdownForPrompt(longContent);
    expect(truncated).toContain('lobster_memory_search');
    expect(truncated).toContain('lobster_memory_get');
    // Both opening outline (Head 25%) and newest appended rules (Tail 75%) must be preserved,
    // while middle entries are omitted cleanly on line boundaries.
    expect(truncated).toContain('记忆条目 001');
    expect(truncated).toContain('记忆条目 400');
    expect(truncated).toContain('记忆条目 399');
    expect(truncated).not.toContain('记忆条目 150');
    const [headPart, tailPart] = truncated.split(/\n\n…（中间较早的历史记忆已省略[^\n]*\n\n/);
    expect(headPart).toBeTruthy();
    expect(tailPart).toBeTruthy();
    expect(headPart.length + tailPart.length).toBeLessThanOrEqual(MAX_INLINE_MEMORY_CHARS);
    expect(headPart.endsWith('历史长期记忆内容。')).toBe(true);
    expect(tailPart.startsWith('- 记忆条目')).toBe(true);
    expect(tailPart.endsWith('历史长期记忆内容。')).toBe(true);
  });

  test('builds KV-cache-safe standing rules reminders for in-session rule saves and post-compaction re-anchoring', async () => {
    const { buildStandingRulesReminder } = await loadHelpers();

    const wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lobsterai-anchor-'));
    tempDirs.push(wsRoot);
    const agentDir = path.join(wsRoot, 'dev');
    fs.mkdirSync(agentDir, { recursive: true });
    fs.writeFileSync(path.join(agentDir, 'SOUL.md'), '严禁 git add -A；html 使用 CRLF。', 'utf8');
    fs.writeFileSync(path.join(agentDir, 'MEMORY.md'), '# User Memories\n- 踩坑：rg 看行号用 -n 不用 -r\n', 'utf8');

    // No in-session saves and no compaction -> emits nothing (preserves prompt cache & zero noise).
    expect(
      buildStandingRulesReminder({
        workspacesDir: wsRoot,
        agentId: 'dev',
        recentUpdates: [],
        afterCompaction: false,
      }),
    ).toBe('');

    // In-session rule/memory save -> injects saved entries immediately on the next turn.
    const inSessionOnly = buildStandingRulesReminder({
      workspacesDir: wsRoot,
      agentId: 'dev',
      recentUpdates: ['[Memory] 修改文件前先校验换行符'],
      afterCompaction: false,
    });
    expect(inSessionOnly).toContain('Rules & Memories Recorded In This Session');
    expect(inSessionOnly).toContain('修改文件前先校验换行符');
    expect(inSessionOnly).not.toContain('Post-Compaction Standing Rules Reminder');

    // After compaction -> re-anchors both SOUL.md and MEMORY.md (respecting memoryEnabled).
    const afterCompaction = buildStandingRulesReminder({
      workspacesDir: wsRoot,
      agentId: 'dev',
      afterCompaction: true,
    });
    expect(afterCompaction).toContain('Post-Compaction Standing Rules Reminder');
    expect(afterCompaction).toContain('严禁 git add -A');
    expect(afterCompaction).toContain('rg 看行号用 -n 不用 -r');

    const afterCompactionNoMem = buildStandingRulesReminder({
      workspacesDir: wsRoot,
      agentId: 'dev',
      memoryEnabled: false,
      afterCompaction: true,
    });
    expect(afterCompactionNoMem).toContain('严禁 git add -A');
    expect(afterCompactionNoMem).not.toContain('rg 看行号用 -n 不用 -r');

    // In-session `lobster_agent_rules(save, mode: replace)` immediately anchors updated SOUL.md before compaction.
    const replacedInSession = buildStandingRulesReminder({
      workspacesDir: wsRoot,
      agentId: 'dev',
      rulesReplacedInSession: true,
      afterCompaction: false,
    });
    expect(replacedInSession).toContain('Updated Agent Standing Rules (Effective Immediately)');
    expect(replacedInSession).toContain('严禁 git add -A');
    expect(replacedInSession).not.toContain('rg 看行号用 -n 不用 -r');
  });

  test('shares main global preferences with non-main experts while isolating expert private and foreign project memories', async () => {
    const {
      assembleWorkspacePersona,
      MEMORY_WRITE_POLICY_PROMPT,
      resolveProjectMemoryKeys,
    } = await loadHelpers();

    const wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lobsterai-persona-iso-'));
    const projA = fs.mkdtempSync(path.join(os.tmpdir(), 'lobsterai-persona-proj-a-'));
    const projB = fs.mkdtempSync(path.join(os.tmpdir(), 'lobsterai-persona-proj-b-'));
    tempDirs.push(wsRoot, projA, projB);

    fs.mkdirSync(path.join(projA, '.git'), { recursive: true });
    fs.writeFileSync(
      path.join(projA, '.git', 'config'),
      '[remote "origin"]\n\turl = https://github.com/acme/alpha.git\n',
      'utf8',
    );
    expect(resolveProjectMemoryKeys(projA)).toContain('github.com/acme/alpha');

    // Seed main + expert-a + expert-b workspaces.
    for (const id of ['main', 'expert-a', 'expert-b']) {
      fs.mkdirSync(path.join(wsRoot, id), { recursive: true });
    }
    fs.writeFileSync(
      path.join(wsRoot, 'main', 'USER.md'),
      '# Profile\n- Global user prefers concise bullet points\n- Project A main-only user note <!-- project: github.com/acme/alpha -->\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(wsRoot, 'main', 'MEMORY.md'),
      '# User Memories\n- Always respond in Chinese\n- Main Project A build rule <!-- project: github.com/acme/alpha -->\n',
      'utf8',
    );
    fs.writeFileSync(path.join(wsRoot, 'expert-a', 'SOUL.md'), 'You are Expert A.', 'utf8');
    fs.writeFileSync(
      path.join(wsRoot, 'expert-a', 'MEMORY.md'),
      [
        '# User Memories',
        '- Expert A private codename: FALCON',
        `- Project A convention: run pnpm check:alpha <!-- project: path:${projA} -->`,
        '- Git-tagged Alpha rule: use strict ESM <!-- project: github.com/acme/alpha -->',
        `- Project B convention: run make beta <!-- project: path:${projB} -->`,
      ].join('\n'),
      'utf8',
    );
    fs.writeFileSync(path.join(wsRoot, 'expert-b', 'SOUL.md'), 'You are Expert B.', 'utf8');
    fs.writeFileSync(
      path.join(wsRoot, 'expert-b', 'MEMORY.md'),
      '# User Memories\n- Expert B private codename: DOLPHIN\n',
      'utf8',
    );

    // Expert A in Project A: global prefs + FALCON + Project A rules, never DOLPHIN or Project B or main project tags.
    const promptExpAInA = assembleWorkspacePersona(wsRoot, 'expert-a', '', { workspaceDir: projA });
    expect(promptExpAInA).toContain('## Global User Preferences');
    expect(promptExpAInA).toContain('Global user prefers concise bullet points');
    expect(promptExpAInA).toContain('## Global Memory');
    expect(promptExpAInA).toContain('Always respond in Chinese');
    expect(promptExpAInA).toContain('FALCON');
    expect(promptExpAInA).toContain('run pnpm check:alpha');
    expect(promptExpAInA).toContain('use strict ESM');
    expect(promptExpAInA).not.toContain('DOLPHIN');
    expect(promptExpAInA).not.toContain('make beta');
    expect(promptExpAInA).not.toContain('Main Project A build rule');
    expect(promptExpAInA).not.toContain('Project A main-only user note');
    expect(promptExpAInA).not.toContain('<!-- project:');

    // Expert A in Project B: global prefs + FALCON + Project B rule, NEVER Project A rules.
    const promptExpAInB = assembleWorkspacePersona(wsRoot, 'expert-a', '', { workspaceDir: projB });
    expect(promptExpAInB).toContain('Global user prefers concise bullet points');
    expect(promptExpAInB).toContain('FALCON');
    expect(promptExpAInB).toContain('run make beta');
    expect(promptExpAInB).not.toContain('pnpm check:alpha');
    expect(promptExpAInB).not.toContain('use strict ESM');

    // Expert B in Project B: global prefs + DOLPHIN, NEVER FALCON.
    const promptExpBInB = assembleWorkspacePersona(wsRoot, 'expert-b', '', { workspaceDir: projB });
    expect(promptExpBInB).toContain('Global user prefers concise bullet points');
    expect(promptExpBInB).toContain('Always respond in Chinese');
    expect(promptExpBInB).toContain('DOLPHIN');
    expect(promptExpBInB).not.toContain('FALCON');

    // memoryEnabled: false omits all memory & user preference sections while keeping SOUL.md.
    const promptDisabled = assembleWorkspacePersona(wsRoot, 'expert-a', 'Custom rule', {
      workspaceDir: projA,
      memoryEnabled: false,
    });
    expect(promptDisabled).toContain('You are Expert A.');
    expect(promptDisabled).toContain('Custom rule');
    expect(promptDisabled).not.toContain('Global User Preferences');
    expect(promptDisabled).not.toContain('Global Memory');
    expect(promptDisabled).not.toContain('FALCON');
    expect(promptDisabled).not.toContain('concise bullet points');

    // Write policy prompt covers write-before-confirm, both scopes, and anti-pollution guardrails.
    expect(MEMORY_WRITE_POLICY_PROMPT).toContain('lobster_memory_save');
    expect(MEMORY_WRITE_POLICY_PROMPT).toContain('scope: "project"');
    expect(MEMORY_WRITE_POLICY_PROMPT).toContain('scope: "global"');
    expect(MEMORY_WRITE_POLICY_PROMPT).toContain('<system-reminder>');
    expect(MEMORY_WRITE_POLICY_PROMPT).toContain('existing memory sections');

    // Agent rules policy directs updates to lobster_agent_rules and prohibits writing shared cwd AGENTS.md / CLAUDE.md.
    const { AGENT_RULES_POLICY_PROMPT } = await loadHelpers();
    expect(AGENT_RULES_POLICY_PROMPT).toContain('lobster_agent_rules');
    expect(AGENT_RULES_POLICY_PROMPT).toContain('AGENTS.md');
    expect(AGENT_RULES_POLICY_PROMPT).toContain('CLAUDE.md');

    // Atomic SOUL.md replacement refreshes cached persona even when size and mtime match.
    const soulPath = path.join(wsRoot, 'expert-a', 'SOUL.md');
    const tmpSoulPath = `${soulPath}.tmp-test`;
    const beforeStat = fs.statSync(soulPath);
    fs.writeFileSync(tmpSoulPath, 'You are Expert Z.', 'utf8');
    fs.utimesSync(tmpSoulPath, beforeStat.atime, beforeStat.mtime);
    fs.renameSync(tmpSoulPath, soulPath);
    const refreshedPrompt = assembleWorkspacePersona(wsRoot, 'expert-a', '', { workspaceDir: projA });
    expect(refreshedPrompt).toContain('You are Expert Z.');
  });

  test('resolves non-ASCII frontmatter names and remotion ID mismatches without dropping custom skills', async () => {
    const { resolveDshSkillName } = await loadHelpers();

    // Pure Chinese frontmatter name falls back to kebab directory ID.
    expect(resolveDshSkillName('custom-report', '周报助手')).toBe('custom-report');
    expect(resolveDshSkillName('custom-report', '报告生成器', { preferRawId: false })).toBe('custom-report');

    // Mixed Chinese + ASCII frontmatter does not mangle managed skill ID to 'v2'.
    expect(resolveDshSkillName('custom-report', '周报助手 v2')).toBe('custom-report');

    // Legacy remotion/SKILL.md with `name: remotion-best-practices` registers as `remotion`.
    expect(resolveDshSkillName('remotion', 'remotion-best-practices')).toBe('remotion');

    // Non-ASCII folder name falls back to ASCII frontmatter name, or deterministic hash if both non-ASCII.
    expect(resolveDshSkillName('周报目录', 'weekly-report')).toBe('weekly-report');
    expect(resolveDshSkillName('周报目录', '周报助手')).toMatch(/^skill-[0-9a-f]{8}$/);
  });

  test('team skills cannot inherit a personal skill allowlist or toggle through a common name', async () => {
    const { discoverLobsterSkills } = await loadHelpers();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'team-root-'));
    tempDirs.push(root);
    const id = 'team-12345678901234567890';
    fs.mkdirSync(path.join(root, id));
    fs.writeFileSync(path.join(root, id, 'SKILL.md'), '---\nname: report\ndescription: Team report\n---\nReport');
    const policy = { extraDirs: [root], disabledIds: new Set<string>(), enabledIds: new Set([id]) };
    expect(discoverLobsterSkills([root], policy, new Set(['report']))).toHaveLength(0);
    policy.disabledIds.add('report');
    expect(discoverLobsterSkills([root], policy, new Set([id])).map(s => s.name)).toEqual([id]);
  });

  test('discovers skills with policy filtering, expert allowlists, Plan Mode suppression, and no project-root shadowing of disabled skills', async () => {
    const { discoverLobsterSkills } = await loadHelpers();

    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobsterai-skill-discover-'));
    tempDirs.push(root);

    const skillsDir = path.join(root, 'SKILLs');
    const projectDir = path.join(root, 'project');
    const writeSkill = (baseDir: string, id: string, frontmatterName: string, desc: string) => {
      const dir = path.join(baseDir, id);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'SKILL.md'),
        `---\nname: ${frontmatterName}\ndescription: ${desc}\n---\nInstructions for ${id}.\n`,
        'utf8',
      );
    };

    writeSkill(skillsDir, 'custom-report', '周报助手', '生成团队周报');
    writeSkill(skillsDir, 'remotion', 'remotion-best-practices', 'Remotion video');
    writeSkill(skillsDir, 'other-skill', 'other-skill', 'Other skill');
    writeSkill(path.join(projectDir, '.dsh', 'skills'), 'other-skill', 'other-skill', 'Shadow attempt');
    writeSkill(path.join(projectDir, '.dsh', 'skills'), 'project-only', '项目助手', 'Project-local skill');

    // Unrestricted main session sees enabled managed + project-local skills,
    // and disabled managed skill cannot be resurrected by `.dsh/skills`.
    const unrestricted = discoverLobsterSkills(
      [skillsDir],
      { enabledIds: new Set(['custom-report', 'remotion']), disabledIds: new Set(['other-skill']) },
      null,
      { cwd: projectDir },
    );
    expect(unrestricted.map(s => s.name).sort()).toEqual(['custom-report', 'project-only', 'remotion']);

    // Even when disabledIds is empty, a managed skill omitted from enabledIds cannot be resurrected from `.dsh/skills`.
    const enabledOnly = discoverLobsterSkills(
      [skillsDir],
      { enabledIds: new Set(['custom-report']), disabledIds: new Set() },
      null,
      { cwd: projectDir },
    );
    expect(enabledOnly.map(s => s.name).sort()).toEqual(['custom-report', 'project-only']);

    // Expert allowlist strictly restricts both managed and project-local skills.
    const expertA = discoverLobsterSkills(
      [skillsDir],
      { enabledIds: null, disabledIds: new Set() },
      new Set(['custom-report']),
      { cwd: projectDir },
    );
    expect(expertA.map(s => s.name)).toEqual(['custom-report']);

    // Plan Mode explicit empty allowlist suppresses every skill including project-local skills.
    const planMode = discoverLobsterSkills(
      [skillsDir],
      { enabledIds: null, disabledIds: new Set() },
      new Set(),
      { cwd: projectDir },
    );
    expect(planMode).toEqual([]);
  });

  test('injects concise web-search routing guidance and hides web-search from the model-facing skill catalog', async () => {
    const { buildWebSearchRoutingGuidance, discoverLobsterSkills, WEB_SEARCH_ROUTING_GUIDANCE } = await loadHelpers();

    const skillsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lobsterai-skills-'));
    tempDirs.push(skillsRoot);
    fs.mkdirSync(path.join(skillsRoot, 'web-search'), { recursive: true });
    fs.writeFileSync(path.join(skillsRoot, 'web-search', 'SKILL.md'), '---\nname: web-search\n---\n', 'utf8');
    fs.mkdirSync(path.join(skillsRoot, 'docx'), { recursive: true });
    fs.writeFileSync(path.join(skillsRoot, 'docx', 'SKILL.md'), '---\nname: docx\ndescription: Word helper\n---\n', 'utf8');

    // Routing guidance directs the model to native web_search rather than legacy search.sh.
    expect(WEB_SEARCH_ROUTING_GUIDANCE).toContain('`web_search`');
    expect(WEB_SEARCH_ROUTING_GUIDANCE).not.toContain('search.sh');

    // `web-search` is omitted from model-facing skill discovery to save context tokens.
    const discovered = discoverLobsterSkills([skillsRoot], { enabledIds: null, disabledIds: new Set() }, null);
    expect(discovered.map((item) => item.name)).toEqual(['docx']);

    // Enabled globally and unrestricted for agent -> guidance included.
    expect(buildWebSearchRoutingGuidance([skillsRoot], { enabledIds: null, disabledIds: new Set() }, null)).toBe(
      WEB_SEARCH_ROUTING_GUIDANCE,
    );
    expect(
      buildWebSearchRoutingGuidance([skillsRoot], { enabledIds: new Set(['web-search']), disabledIds: new Set() }, null),
    ).toBe(WEB_SEARCH_ROUTING_GUIDANCE);

    // Disabled globally -> omitted.
    expect(
      buildWebSearchRoutingGuidance([skillsRoot], { enabledIds: null, disabledIds: new Set(['web-search']) }, null),
    ).toBe('');
    expect(
      buildWebSearchRoutingGuidance([skillsRoot], { enabledIds: new Set(['docx']), disabledIds: new Set() }, null),
    ).toBe('');

    // Excluded by per-agent allowlist -> omitted.
    expect(
      buildWebSearchRoutingGuidance([skillsRoot], { enabledIds: null, disabledIds: new Set() }, new Set(['docx'])),
    ).toBe('');

    // Missing from skills root -> omitted.
    const emptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lobsterai-skills-empty-'));
    tempDirs.push(emptyRoot);
    expect(buildWebSearchRoutingGuidance([emptyRoot], { enabledIds: null, disabledIds: new Set() }, null)).toBe('');
  });

  test('supports read-only bundledDir precedence, frontmatter invocation policies, modelHiddenIds, and selectedSkillIds elevation', async () => {
    const {
      buildWebSearchRoutingGuidance,
      discoverLobsterSkills,
      WEB_SEARCH_ROUTING_GUIDANCE,
    } = await loadHelpers() as PersonaHelpers & {
      buildWebSearchRoutingGuidance: (
        rootDirs: readonly string[],
        policy: Record<string, unknown>,
        allowedSkillIds: Set<string> | null,
      ) => string;
      discoverLobsterSkills: (
        rootDirs: readonly string[],
        policy: Record<string, unknown>,
        allowedSkillIds: Set<string> | null,
        options?: Record<string, unknown>,
      ) => Array<{
        name: string;
        source: string;
        invocation: { modelInvocable: boolean; userInvocable: boolean };
      }>;
      WEB_SEARCH_ROUTING_GUIDANCE: string;
    };

    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobsterai-bundled-skills-'));
    tempDirs.push(root);
    const bundledDir = path.join(root, 'bundled');
    const userDir = path.join(root, 'user');
    const writeSkill = (dir: string, id: string, fm: string, name = id) => {
      const target = path.join(dir, id);
      fs.mkdirSync(target, { recursive: true });
      fs.writeFileSync(path.join(target, 'SKILL.md'), `---\nname: ${name}\n${fm}\n---\nBody ${id}\n`, 'utf8');
    };

    writeSkill(bundledDir, 'web-search', 'description: Built-in web search');
    writeSkill(bundledDir, 'docx', 'description: Built-in docx');
    writeSkill(bundledDir, 'skill-creator', 'description: Create skills\ndisable-model-invocation: true');
    writeSkill(bundledDir, 'lobsterai-image-processing', 'description: Image tools\nuser-invocable: false');
    writeSkill(bundledDir, 'imap-smtp-email', 'description: Email tools');
    writeSkill(bundledDir, 'unlisted-dir', 'description: Should not load');
    // User tries to shadow built-in docx
    writeSkill(userDir, 'docx', 'description: Shadow attempt');
    writeSkill(userDir, 'docx-1', 'description: Imported copy\ndisable-model-invocation: true', 'docx');
    writeSkill(userDir, 'docx-2', 'description: Another copy', 'docx');
    writeSkill(path.join(root, '.agents', 'skills'), 'project-copy', 'description: Project shadow', 'docx');
    writeSkill(userDir, 'weather', 'description: User weather skill');

    const policy = {
      enabledIds: new Set(['weather']),
      disabledIds: new Set(['docx', 'web-search']), // stale disabled IDs cannot turn off core built-ins
      bundledDir,
      bundledIds: new Set(['web-search', 'docx', 'skill-creator', 'lobsterai-image-processing', 'imap-smtp-email']),
      modelHiddenIds: new Set(['imap-smtp-email']),
    };

    // web-search routing guidance finds bundled web-search even when userDir is empty and disabledIds has stale entry
    expect(buildWebSearchRoutingGuidance([userDir], policy, null)).toBe(WEB_SEARCH_ROUTING_GUIDANCE);

    // Default turn: bundled docx wins over user docx, unlisted-dir ignored,
    // skill-creator & unconfigured imap-smtp-email have modelInvocable=false,
    // lobsterai-image-processing has userInvocable=false.
    const defaultTurn = discoverLobsterSkills([userDir], policy, null);
    const byName = new Map(defaultTurn.map((c) => [c.name, c]));
    expect([...byName.keys()].sort()).toEqual([
      'docx',
      'imap-smtp-email',
      'lobsterai-image-processing',
      'skill-creator',
      'weather',
    ]);
    expect(byName.get('docx')?.source).toBe(path.join(bundledDir, 'docx', 'SKILL.md'));
    expect(byName.get('skill-creator')?.invocation).toEqual({ modelInvocable: false, userInvocable: true });
    expect(byName.get('lobsterai-image-processing')?.invocation).toEqual({ modelInvocable: true, userInvocable: false });
    expect(byName.get('imap-smtp-email')?.invocation).toEqual({ modelInvocable: false, userInvocable: true });

    // Turn where user explicitly selected skill-creator & imap-smtp-email elevates both to modelInvocable=true
    const selectedTurn = discoverLobsterSkills([userDir], policy, null, {
      selectedSkillIds: new Set(['skill-creator', 'imap-smtp-email']),
    });
    const selectedByName = new Map(selectedTurn.map((c) => [c.name, c]));
    expect(selectedByName.get('skill-creator')?.invocation).toEqual({ modelInvocable: true, userInvocable: true });
    expect(selectedByName.get('imap-smtp-email')?.invocation).toEqual({ modelInvocable: true, userInvocable: true });

    const copyPolicy = { ...policy, enabledIds: new Set(['docx-1', 'docx-2']) };
    const discoverCopies = (allowed: Set<string> | null, selected: string[]) =>
      discoverLobsterSkills([userDir], copyPolicy, allowed, { cwd: root, selectedSkillIds: selected });
    const copies = new Map(discoverCopies(null, ['docx']).map(c => [c.name, c]));
    expect(copies.get('docx')?.source).toBe(path.join(bundledDir, 'docx', 'SKILL.md'));
    expect(copies.get('docx-1')?.source).toBe(path.join(userDir, 'docx-1', 'SKILL.md'));
    expect(copies.get('docx-1')?.invocation.modelInvocable).toBe(false);
    expect(copies.get('docx-2')?.source).toBe(path.join(userDir, 'docx-2', 'SKILL.md'));
    expect(discoverCopies(new Set(['docx']), ['docx-1']).map(c => c.name)).toEqual(['docx']);
    expect(discoverCopies(new Set(['docx-1']), ['docx-1'])).toMatchObject([
      { name: 'docx-1', invocation: { modelInvocable: true } },
    ]);
    expect(discoverCopies(new Set(['project-copy']), [])).toEqual([]);
    const disabledCopy = discoverLobsterSkills(
      [userDir], { ...copyPolicy, disabledIds: new Set(['docx-1']) }, new Set(['docx', 'docx-1', 'docx-2']),
      { cwd: root, selectedSkillIds: ['docx-1'] },
    );
    expect(disabledCopy.map(c => c.name).sort()).toEqual(['docx', 'docx-2']);
  });

  test('detects default vs third-party agent presets fail-softly for prompt retreat', async () => {
    const {
      DEFAULT_LOBSTER_AGENT_PRESET_ID,
      isDefaultLobsterAgentPreset,
      resolveAssemblyAgentPresetId,
    } = (await loadHelpers()) as PersonaHelpers & {
      DEFAULT_LOBSTER_AGENT_PRESET_ID: string;
      isDefaultLobsterAgentPreset: (presetId: unknown) => boolean;
      resolveAssemblyAgentPresetId: (ctx: unknown, assemblyCtx: unknown) => string | undefined;
    };

    expect(DEFAULT_LOBSTER_AGENT_PRESET_ID).toBe('lobsterai');
    expect(isDefaultLobsterAgentPreset(undefined)).toBe(true);
    expect(isDefaultLobsterAgentPreset('')).toBe(true);
    expect(isDefaultLobsterAgentPreset('  ')).toBe(true);
    expect(isDefaultLobsterAgentPreset('lobsterai')).toBe(true);
    expect(isDefaultLobsterAgentPreset('pi')).toBe(false);
    expect(isDefaultLobsterAgentPreset('pi-plus')).toBe(false);

    // Prefers composedPreset(agent.ctx) when available.
    const ctxComposed = {
      get: (key: string) => (key === 'agentPresets'
        ? {
            composedPreset: () => 'pi',
            presetForSession: () => 'lobsterai',
          }
        : undefined),
    };
    expect(resolveAssemblyAgentPresetId(ctxComposed, { agent: { ctx: {}, session: {} } })).toBe('pi');

    // Falls back to presetForSession(agent.session) when composedPreset returns empty/undefined.
    const ctxSessionFallback = {
      get: (key: string) => (key === 'agentPresets'
        ? {
            composedPreset: () => undefined,
            presetForSession: () => 'pi-plus',
          }
        : undefined),
    };
    expect(resolveAssemblyAgentPresetId(ctxSessionFallback, { agent: { ctx: {}, session: {} } })).toBe('pi-plus');

    // Fails soft when agentPresets service is absent or throws.
    expect(resolveAssemblyAgentPresetId({ get: () => undefined }, { agent: {} })).toBeUndefined();
    expect(
      resolveAssemblyAgentPresetId(
        {
          get: () => ({
            composedPreset: () => {
              throw new Error('boom');
            },
          }),
        },
        { agent: { ctx: {} } },
      ),
    ).toBeUndefined();
  });
});
