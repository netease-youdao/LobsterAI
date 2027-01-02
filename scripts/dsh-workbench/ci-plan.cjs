// Run on the Linux planning job. Read the PR merge tree, never execute its
// package scripts or install dependencies to decide which runners to request.
const { execFileSync } = require('node:child_process');
const { appendFileSync } = require('node:fs');
const { matchesGlob } = require('node:path');
const { isDeepStrictEqual } = require('node:util');

const Tier = Object.freeze({ None: 'none', Linux: 'linux', Windows: 'windows', Regression: 'regression', Full: 'full' });
const WorkflowEvent = Object.freeze({ PullRequest: 'pull_request', Push: 'push', Manual: 'workflow_dispatch' });
const WindowsSmoke = Object.freeze({ Sessions: 'windows_sessions', Recovery: 'windows_recovery' });

// Balanced against runs 52469060685, 52480112826 and 52484960930. The UI shard
// also runs foundation E2E, so it gets less desktop time. Keep comparison
// pairs together: each baseline belongs to one Electron environment.
const windowsRegression = Object.freeze({
  windows_ui: ['sessions', 'native-chat', 'conversation-original', 'conversation', 'appearance', 'panels-original', 'panels'],
  windows_history: ['history-pages', 'daily', 'stability', 'recovery', 'performance-empty'],
  windows_office: ['word', 'office-original', 'office', 'office-recovery', 'documents', 'delivery', 'media', 'rollback'],
  windows_services: ['plugins', 'lifecycle', 'business', 'plan', 'byok', 'accounts', 'companion', 'boundaries'],
});

const runtime = [
  'package*.json', '.npmrc', 'dsh-bundles/**', 'scripts/*dsh*', 'tests/dsh*.test.ts',
  'src/main/libs/dsh*.ts', 'src/main/libs/dsh/**', 'src/main/libs/agentEngine/dsh*.ts',
  'src/main/libs/agentEngine/dsh*/**', 'src/main/libs/attachments/dsh*.ts',
  'src/main/im/dsh*.ts', 'src/main/im/imApprovalRelay*.ts', 'src/shared/dshEngine/**',
];

const desktop = [
  'scripts/dsh-workbench/**', 'scripts/e2e-dsh-foundation.cjs',
  'scripts/setup-mingit.js', 'scripts/*dsh*win*', 'scripts/nsis-installer.nsh',
  'tests/windowsInstallerContract.test.ts', 'tests/dshWin*.test.ts', 'tests/dshWorkbench*.test.ts',
  'src/main/libs/agentEngine/*[Ww]indows*.ts', 'src/main/migration/legacyOpenClawMigrator*.ts',
  'src/main/ipcHandlers/dshHost/**', 'src/main/dsh*Preload*.ts', 'src/main/desktopCompanion/**',
  'src/main/libs/dsh/*{Desktop,desktop,Workbench,workbench,Windows,cua,preview,userTerminal}*.ts',
  'src/main/libs/dsh/{chatSurface,nativeCast*}.ts', 'src/renderer/services/nativeCast*.ts', 'src/shared/computerUse/**',
  'src/main/remote/workbenchRemoteContinuation*.ts', 'src/shared/dshEngine/workbench*.ts',
  'src/shared/cowork/userAttachmentLines.ts', 'src/renderer/utils/userMessageFileAttachments*.ts',
  'src/renderer/components/dsh/**', 'src/renderer/components/Sidebar.tsx',
  'src/renderer/components/agentSidebar/**', 'src/renderer/components/Toast*.ts*', 'src/renderer/index.css',
  'src/renderer/components/cowork/{UserMessageFileAttachments,CoworkSessionDetail,AssistantMessageItem}.tsx',
  'src/renderer/components/cowork/fileAttachmentPresentation.ts',
  'src/renderer/components/cowork/{AssistantTurnBlock,conversationExportCapture,conversationSearch}*.ts*',
  'src/renderer/components/cowork/*ConversationSearch.ts*', 'src/renderer/components/cowork/CoworkPromptInput.tsx',
  'src/renderer/components/cowork/{*PageFileDrop*,pageFileDrop*,usePromptDraftSelection}.ts*',
  'src/renderer/services/attachmentIntake*.ts', 'src/renderer/services/workbench*.ts',
  // Keep cross-platform smoke coverage for platform-specific edits.
  'build/entitlements*.plist', 'build/icons/mac/**', 'resources/node-runtime/darwin/**',
  'scripts/**/*.{m,mm,swift}', 'src/**/*.{m,mm,swift}', 'scripts/notarize.js', 'scripts/*mac-*', 'tests/*Mac*.test.ts',
  '{src,scripts,tests,resources}/**/{mac[A-Z]*,*[Mm]ac[Oo][Ss]*,*[Dd]arwin*,*-mac.*,*-mac@*}',
  '{src,scripts,tests,resources}/**/{mac,macos,darwin}/**',
];

const core = [
  '.github/workflows/dsh-workbench.yml', 'scripts/dsh-workbench/ci-plan.cjs',
  'scripts/dsh-patches/**', 'scripts/{build,pack,sync}-dsh-runtime*.cjs', 'scripts/dsh-runtime-host.cjs',
  'scripts/dsh-dev-bundles.cjs',
  'src/main/libs/agentEngine/dshRuntimeAdapter.ts', 'src/main/libs/dsh/{dshBootstrap,dshHostManager}.ts',
  'electron-builder.json', 'scripts/electron-builder-*.cjs', 'patches/*electron*',
];

function pins(file, manifest) {
  if (file === 'package.json') {
    return [manifest.dsh, ...['electron', 'electron-builder'].map(name =>
      manifest.devDependencies?.[name] ?? manifest.dependencies?.[name])];
  }
  return ['electron', 'electron-builder'].map(name => manifest.packages['node_modules/' + name]);
}

function classify(files, manifestAt, event = WorkflowEvent.PullRequest) {
  const touches = patterns => files.some(file => patterns.some(pattern => matchesGlob(file, pattern)));
  // Run the whole desktop suite on the integration branch, before tagging.
  const coreTier = event === WorkflowEvent.Push ? Tier.Regression : Tier.Windows;
  if (touches(core)) return coreTier;
  for (const file of ['package.json', 'package-lock.json']) {
    if (files.includes(file) && !isDeepStrictEqual(
      pins(file, manifestAt(file, true)), pins(file, manifestAt(file, false)),
    )) return coreTier;
  }
  if (touches(desktop)) return Tier.Windows;
  return touches(runtime) ? Tier.Linux : Tier.None;
}

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
}

function changedTier(env, readGit = git) {
  // Both parents come from the tested commit. A webhook can describe a
  // different base, and the PR file count is not a limit on a local git diff.
  const [head, base, source] = readGit('rev-list', '-1', '--parents', 'HEAD').trim().split(' ');
  if (!base || head !== env.GITHUB_SHA) throw new Error('Missing revision or first parent');
  if (env.GITHUB_EVENT_NAME === WorkflowEvent.PullRequest) {
    if (!source || !/^refs\/pull\/\d+\/merge$/.test(env.GITHUB_REF)) throw new Error('Missing PR merge parents');
  } else if (env.GITHUB_EVENT_NAME !== WorkflowEvent.Push || base !== env.BEFORE_SHA) {
    throw new Error('Previous push tip unavailable');
  }
  // A rename out of a monitored directory must also match the deleted path.
  const paths = readGit('diff', '--name-only', '--no-renames', '-z', base, 'HEAD', '--').split('\0').filter(Boolean);
  if (!paths.length) throw new Error('Empty change list');
  console.log('Comparing', paths.length, 'paths against', base);
  const manifestAt = (file, before) => JSON.parse(readGit('show', (before ? base : 'HEAD') + ':' + file));
  return classify(paths, manifestAt, env.GITHUB_EVENT_NAME);
}

function shards(tier) {
  if (tier === Tier.None) return [];
  if (tier === Tier.Windows) return [Tier.Linux, ...Object.values(WindowsSmoke)];
  return tier === Tier.Linux ? [Tier.Linux] : [Tier.Linux, ...Object.keys(windowsRegression)];
}

if (require.main === module) {
  const env = process.env;
  let tier = Tier.Regression;
  if (env.EXTENDED === 'true') tier = Tier.Full;
  else if (env.GITHUB_EVENT_NAME !== WorkflowEvent.Manual) {
    try {
      tier = changedTier(env);
    } catch (error) {
      console.warn('::warning::Unable to verify the complete diff. Running Linux and the full Windows suite.');
      console.log('Reason:', error.name, error.message.split('\n')[0].slice(0, 120));
    }
  }
  const matrix = shards(tier);
  console.log('DSH plan', tier, matrix);
  appendFileSync(env.GITHUB_OUTPUT, 'tier=' + tier + '\nshards=' + JSON.stringify(matrix) + '\n');
}

module.exports = { WorkflowEvent, Tier, WindowsSmoke, windowsRegression, changedTier, classify, shards };
