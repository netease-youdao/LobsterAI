import { execFile, spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { delimiter } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

import { shell } from 'electron';

import { type CliConnectorId, CliConnectStage, WECOM_CONNECTOR_ID } from '../../shared/mcp/cliConnector';
import { t } from '../i18n';
import { getNodeToolEnv, resolveUserShellPathAsync } from '../libs/coworkUtil';
import { resolveNodePackageCliCommand } from '../libs/nodeRuntime';
import { cliMarketplaceProviders, windowsConnectorPreloadPath } from './cliMarketplaceProviders';

type LoginId = Exclude<CliConnectorId, 'baidu-drive'>;

function json(text: string) {
  try { return JSON.parse(text); } catch { return undefined; }
}

async function cliEnv() {
  const env = await getNodeToolEnv();
  const path = await resolveUserShellPathAsync();
  if (path) env.PATH = [env.PATH, path].filter(Boolean).join(delimiter);
  // An inherited FORCE_COLOR makes Node warn on stderr, corrupting Feishu's status JSON.
  delete env.FORCE_COLOR;
  env.NO_COLOR = '1';
  env.npm_config_loglevel = 'error';
  env.DWS_NO_SKILLS = '1';
  return env;
}

function connectorNpx(env: NodeJS.ProcessEnv) {
  const launcher = resolveNodePackageCliCommand('npx', env);
  if (process.platform === 'win32') {
    // npx starts a shell, and the provider's Node wrapper starts its native CLI.
    // windowsHide on our own spawn only applies to the first process.
    const preload = windowsConnectorPreloadPath().replace(/\\/g, '/');
    if (!launcher.shell) {
      launcher.baseArgs.unshift('--require', preload);
      return launcher;
    }
    // The system npx.cmd fallback only accepts npx arguments.
    const requirePreload = `--require="${preload}"`;
    const nodeOptions = launcher.env.NODE_OPTIONS;
    launcher.env.NODE_OPTIONS = [nodeOptions, requirePreload].filter(Boolean).join(' ');
    launcher.env.npm_config_node_options = [launcher.env.npm_config_node_options ?? nodeOptions, requirePreload].filter(Boolean).join(' ');
  }
  return launcher;
}

const statusArgs: Record<LoginId, string[]> = {
  'connector-wecom': ['auth', 'show'],
  'connector-feishu': ['auth', 'status', '--verify', '--json'],
  'connector-dingtalk': ['auth', 'status', '--format', 'json'],
};

function isAuthorized(id: LoginId, stdout: string): boolean {
  if (id === 'connector-wecom') return /^Status:\s*authorized\s*$/im.test(stdout);
  const data = json(stdout);
  return id === 'connector-dingtalk' ? data?.authenticated === true
    : data?.identities?.user?.available === true && data.identities.user.verified === true;
}

// Reading a card must never start a login or download a CLI.
export async function cliAccountConnected(id: CliConnectorId): Promise<boolean> {
  try {
    const env = await cliEnv();
    const options = { env, cwd: homedir(), timeout: 10_000, windowsHide: true };
    const exec = promisify(execFile);
    if (id === 'baidu-drive') {
      const { stdout } = await exec('bdpan', ['whoami', '--json', '--no-check-update'], options);
      const account = json(stdout);
      return account?.authenticated === true && account.has_valid_token === true;
    }
    const launcher = connectorNpx(env);
    const args = [...launcher.baseArgs, '--offline', '--no', cliMarketplaceProviders[id].pkg, ...statusArgs[id]];
    const { stdout } = await exec(launcher.command, args, { ...options, env: launcher.env, shell: launcher.shell });
    return isAuthorized(id, stdout);
  } catch {
    return false;
  }
}

// Programs and arguments are selected locally. Catalogue data cannot supply a
// binary, arguments or a URL to open. Device codes and CLI output stay local.
export async function connectCliAccount(id: LoginId, signal: AbortSignal, onProgress: (stage: CliConnectStage) => void, reauthorize = false): Promise<void> {
  const env = await cliEnv();
  if (reauthorize && id === WECOM_CONNECTOR_ID && env.WECOM_CLI_ACCESS_TOKEN?.trim()) {
    throw new Error(t('wecomExternalTokenExpired'));
  }
  const { pkg, domains } = cliMarketplaceProviders[id];
  const launcher = connectorNpx(env);
  let stage: CliConnectStage = CliConnectStage.Preparing;
  function advance(next: CliConnectStage) {
    if (signal.aborted || next <= stage) return;
    stage = next;
    onProgress(next);
  }

  async function run(args: string[], interactive = false, observeInstall = false) {
    signal.throwIfAborted();
    // Only the initial npx invocation prepares the pinned package. Keep npm
    // diagnostics separate from provider JSON and out of persistent debug logs.
    const npmArgs = observeInstall ? ['--loglevel=silly', '--color=false', '--logs-max=0'] : [];
    const child = spawn(launcher.command, [...launcher.baseArgs, ...npmArgs, '--yes', pkg, ...args], {
      cwd: homedir(), env: launcher.env, shell: launcher.shell,
      stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32',
    });
    const stop = () => {
      if (!child.pid) return;
      if (process.platform === 'win32') {
        if (child.exitCode !== null || child.signalCode !== null) return;
        spawn('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill());
      } else {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already exited */ }
      }
    };
    let stdout = '';
    let stderr = '';
    let problem: Error | undefined;
    let opened = false;
    async function offer(line: string) {
      if (opened || !interactive || signal.aborted) return;
      let link = line.trim();
      if (id === 'connector-feishu' && line.startsWith('{')) {
        const event = json(line);
        link = event?.event === 'device_authorization' ? event.verification_uri_complete : '';
      }
      if (typeof link !== 'string' || !/^https:\/\/\S+$/.test(link)) return;
      const url = new URL(link);
      if (url.username || url.password || url.port || !domains.some(domain => url.hostname === domain || url.hostname.endsWith('.' + domain))) {
        throw new Error('授权地址不属于所选服务商');
      }
      opened = true;
      if (!signal.aborted && child.exitCode === null) await shell.openExternal(url.href);
    }
    for (const stream of [child.stdout, child.stderr]) {
      const lines = createInterface({ input: stream });
      lines.on('line', line => {
        if (observeInstall && stream === child.stderr && /^npm\s/i.test(line)) {
          if (/^npm silly tarball no local data|^npm http fetch GET .*\.tgz.*\(cache miss\)/i.test(line)) {
            advance(CliConnectStage.Downloading);
          } else if (/^npm info run \S+ (?:preinstall|install|postinstall)\b|^npm silly ADD node_modules\//i.test(line)) {
            advance(CliConnectStage.Installing);
          }
          return;
        }
        if (!interactive) {
          if (stream === child.stdout && stdout.length < 128_000) stdout += line + '\n';
          if (stream === child.stderr && stderr.length < 128_000) stderr += line + '\n';
        }
        void offer(line).catch(error => { problem = error; stop(); });
      });
    }
    const code = await new Promise<number | null>((resolve, reject) => {
      const onAbort = () => {
        stop();
        reject(signal.reason);
      };
      child.once('error', error => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      });
      child.once('close', exitCode => {
        signal.removeEventListener('abort', onAbort);
        resolve(exitCode);
      });
      signal.addEventListener('abort', onAbort, { once: true });
    });
    signal.throwIfAborted();
    if (problem) throw problem;
    return { code, stdout, stderr };
  }

  const status = () => run(statusArgs[id]);
  const connected = (result: Awaited<ReturnType<typeof status>>) => result.code === 0 && isAuthorized(id, result.stdout);
  if (!reauthorize) {
    const initial = await run(statusArgs[id], false, true);
    if (connected(initial)) {
      advance(CliConnectStage.Finishing);
      return;
    }
    if (id === WECOM_CONNECTOR_ID && (initial.code !== 0 || !/^Status:\s*unauthorized\s*$/im.test(initial.stdout))) {
      throw new Error('无法确认企业微信授权状态，请检查网络或 CLI 安装后重试。');
    }
    if (id === 'connector-dingtalk' && json(initial.stdout)?.authenticated !== false) {
      throw new Error('无法确认钉钉授权状态，请检查网络或 CLI 安装后重试。');
    }
    const unconfigured = (json(initial.stderr) ?? json(initial.stdout))?.error?.subtype === 'not_configured';
    if (id === 'connector-feishu' && !unconfigured && !json(initial.stdout)?.appId) {
      throw new Error('无法确认飞书应用配置，请检查网络或 CLI 安装后重试。');
    }
    if (id === 'connector-feishu' && unconfigured) {
      advance(CliConnectStage.Authorizing);
      const config = await run(['config', 'init', '--new'], true);
      if (config.code !== 0) throw new Error('飞书应用授权未完成');
    }
  }
  advance(CliConnectStage.Authorizing);
  const loginArgs: Record<LoginId, string[]> = {
    'connector-wecom': ['auth', 'init', '--noninteractive', '--no-browser'],
    'connector-feishu': ['auth', 'login', '--json'],
    'connector-dingtalk': ['auth', 'login', '--no-browser', '--format', 'json'],
  };
  const login = await run(loginArgs[id], true);
  if (id === WECOM_CONNECTOR_ID && login.code !== 0) throw new Error(t('wecomScanIncomplete'));
  advance(CliConnectStage.Finishing);
  if (!connected(await status())) throw new Error('授权尚未完成，请检查账号状态后重试。');
}
