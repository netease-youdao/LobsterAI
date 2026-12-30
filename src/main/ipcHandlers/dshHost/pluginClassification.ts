// Pure Node helpers for classifying DSH bundle capabilities (native host vs
// hybrid vs DSH Web-only / theme skins) and enriching live `pluginManager`
// bundle snapshots into LobsterAI's plugin list contract.
//
// Zero Electron imports — directly unit-testable under Node Vitest.

import * as fs from 'fs';
import * as path from 'path';

import {
  DshPluginApplicationStatus,
  DshPluginAvailability,
  DshPluginHealth,
  DshPluginSurface,
  DshPluginUpdateKind,
  DshPluginUpdateOutcomeKind,
} from '../../../shared/dshEngine/hostConstants';
import type {
  DshLocalizedText,
  DshPluginBundleInfo,
  DshPluginChangeResult,
  DshPluginIncompatibleInfo,
  DshPluginInventory,
  DshPluginUpdateResult,
} from '../../libs/dsh/dshTypertClient';
import { pluginHealth } from '../../libs/dsh/pluginHealth';
import type { PluginUi } from '../../libs/dsh/pluginSlots';
import {
  type DshProfilePluginInfo,
  isManagedDshBundle,
} from './pluginOperations';
export interface LocalizedTextMap {
  en?: string;
  zh?: string;
}

export interface DshEnrichedPluginEntry extends DshProfilePluginInfo, PluginUi {
  version?: string;
  title?: LocalizedTextMap;
  description?: LocalizedTextMap;
  icon?: string;
  official?: boolean;
  availability?: DshPluginAvailability;
  update?: DshPluginUpdateKind;
  source?: string;
  removable?: boolean;
  surface: DshPluginSurface;
  isThemePlugin: boolean;
  modules?: string[];
  errorCode?: string;
  errorMessage?: string;
  rowCount?: number;
  activeRowCount?: number;
  health?: DshPluginHealth;
}

export interface DshPluginSurfaceClassification {
  surface: DshPluginSurface;
  hasHostCapability: boolean;
  hasWebClient: boolean;
  isThemePlugin: boolean;
  heuristicOnly?: boolean;
}

export interface DshPluginInspectResult {
  ok: boolean;
  status?: 'accepted' | 'refused';
  kind?: 'registry' | 'path' | 'git' | 'tarball';
  name?: string;
  version?: string;
  description?: string;
  bundle?: boolean | null;
  registry?: string | null;
  host?: string;
  problem?: string;
  reason?: string;
  registries?: Array<string | null>;
  surface?: DshPluginSurface;
  isThemePlugin?: boolean;
  heuristicOnly?: boolean;
  error?: string;
}

export interface DshPluginMutationOutcome {
  ok: boolean;
  application?: DshPluginApplicationStatus;
  restartRequired?: boolean;
  restartReason?: string;
  stage?: 'install' | 'enable' | 'remove';
  changed?: boolean;
  enabled?: boolean;
  bundle?: string;
  version?: string;
  errorCode?: string;
  failureKind?: string;
  failedAt?: 'registry' | 'spec-host';
  error?: string;
  pendingBuilds?: string[];
  approvedBuilds?: string[];
  registries?: Array<string | null>;
  incompatible?: DshPluginIncompatibleInfo[];
  exitCode?: number | null;
  output?: string;
  logPath?: string;
  stdout?: string;
  stderr?: string;
  plugins: DshEnrichedPluginEntry[];
}

export interface DshPluginUpdateOutcome {
  ok: boolean;
  outcome: DshPluginUpdateOutcomeKind;
  from: string;
  to: string;
  step?: 'check' | 'remove' | 'install';
  application?: DshPluginApplicationStatus;
  restartRequired?: boolean;
  restartReason?: string;
  errorCode?: string;
  failureKind?: string;
  failedAt?: 'registry' | 'spec-host';
  error?: string;
  pendingBuilds?: string[];
  incompatible?: DshPluginIncompatibleInfo[];
  output?: string;
  logPath?: string;
  restored?: boolean;
  restoreApplication?: DshPluginApplicationStatus;
  restoreError?: string;
  plugins: DshEnrichedPluginEntry[];
}

const THEME_SERVICE_PACKAGE = '@deepseek-ai/dsh-client-ui-theme';
const THEME_HINT_PATTERN =
  /\b(?:theme|themes|skin|skins|palette|color-?scheme|dark-?mode|light-?mode)\b|皮肤|主题|配色|换肤/i;
const WEB_UI_ONLY_NAME_PATTERN = /(?:^|[/-])(?:client-ui|web-ui|web-theme|ui-theme|ui-skin)(?:[/-]|$)/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function readJsonFileSafe(filePath: string): Record<string, unknown> | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function normalizeLocalizedText(value: DshLocalizedText | undefined): LocalizedTextMap | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? { en: trimmed, zh: trimmed } : undefined;
  }
  if (!isRecord(value)) return undefined;
  const en = typeof value.en === 'string' && value.en.trim() ? value.en.trim() : undefined;
  const zh = typeof value.zh === 'string' && value.zh.trim()
    ? value.zh.trim()
    : (typeof value['zh-CN'] === 'string' && value['zh-CN'].trim() ? value['zh-CN'].trim() : undefined);
  if (!en && !zh) return undefined;
  return {
    ...(en ? { en } : {}),
    ...(zh ? { zh } : {}),
  };
}

/**
 * Extracts an npm package name from a Cordis module specifier
 * (e.g. `@scope/pkg/subpath` -> `@scope/pkg`, `pkg/subpath` -> `pkg`).
 * Returns null for relative (`./...`), builtin (`cordis:...`), or empty specs.
 */
export function extractPackageNameFromModule(moduleName: string): string | null {
  const trimmed = moduleName.trim();
  if (!trimmed || trimmed.startsWith('.') || trimmed.startsWith('/') || trimmed.includes(':')) {
    return null;
  }
  const parts = trimmed.split('/');
  if (trimmed.startsWith('@')) {
    return parts.length >= 2 && parts[0] && parts[1] ? `${parts[0]}/${parts[1]}` : null;
  }
  return parts[0] || null;
}

function readPackageFromRoots(
  pkgName: string,
  nodeModulesRoots: readonly string[],
): { dir: string; manifest: Record<string, unknown> } | null {
  const segments = pkgName.split('/');
  for (const root of nodeModulesRoots) {
    const dir = path.join(root, ...segments);
    const manifest = readJsonFileSafe(path.join(dir, 'package.json'));
    if (manifest) return { dir, manifest };
  }
  return null;
}

// Manifest fields are descriptive hints for install/offline presentation only.
// A web client can register any number of views after loading, including none.
function inspectPackageManifestSurface(manifest: Record<string, unknown>) {
  const dsh = isRecord(manifest.dsh) ? manifest.dsh : null;
  const client = dsh && isRecord(dsh.client) ? dsh.client : null;
  const hasWebClient = client?.platform === 'web';
  const hasHostCapability = !hasWebClient || Boolean(manifest.main || (isRecord(manifest.exports) && manifest.exports['.']));
  const isThemePlugin = !hasHostCapability && THEME_HINT_PATTERN.test(String(manifest.name ?? ''));
  return { hasWebClient, hasHostCapability, isThemePlugin };
}

export function detectThemeOrWebUiHint(
  name?: string,
  description?: string,
): DshPluginSurfaceClassification {
  const textName = (name ?? '').trim();
  const textDesc = (description ?? '').trim();
  const isTheme = THEME_HINT_PATTERN.test(textName) || THEME_HINT_PATTERN.test(textDesc);
  if (isTheme) {
    return {
      surface: DshPluginSurface.WebOnly,
      hasHostCapability: false,
      hasWebClient: true,
      isThemePlugin: true,
      heuristicOnly: true,
    };
  }
  if (WEB_UI_ONLY_NAME_PATTERN.test(textName)) {
    return {
      surface: DshPluginSurface.WebOnly,
      hasHostCapability: false,
      hasWebClient: true,
      isThemePlugin: false,
      heuristicOnly: true,
    };
  }
  return {
    surface: DshPluginSurface.Native,
    hasHostCapability: true,
    hasWebClient: false,
    isThemePlugin: false,
    heuristicOnly: true,
  };
}

/**
 * Classifies whether a DSH bundle provides native Host capabilities, a hybrid
 * of Host + DSH Web panel, or web-only UI. These are presentation hints.
 * Only a runtime slot registration can supply a navigation target.
 */
export function classifyBundleSurface(options: {
  name?: string;
  description?: string;
  rows?: ReadonlyArray<{ rowId?: string; moduleName: string }>;
  profileDir?: string;
  runtimeDir?: string;
  localDir?: string;
}): DshPluginSurfaceClassification {
  const nodeModulesRoots: string[] = [];
  if (options.localDir) {
    nodeModulesRoots.push(path.join(options.localDir, 'node_modules'));
  }
  if (options.profileDir) {
    nodeModulesRoots.push(path.join(options.profileDir, 'node_modules'));
  }
  if (options.runtimeDir) {
    nodeModulesRoots.push(path.join(options.runtimeDir, 'node_modules'));
  }

  const bundleManifest = options.localDir
    ? readJsonFileSafe(path.join(options.localDir, 'package.json'))
    : options.name ? readPackageFromRoots(options.name, nodeModulesRoots)?.manifest : undefined;

  let hasHostCapability = false;
  let hasWebClient = false;
  let isThemePlugin = false;
  let inspectedConcreteRows = false;
  for (const rowSpec of options.rows ?? []) {
    const trimmed = rowSpec.moduleName.trim();
    if (!trimmed || trimmed.startsWith('cordis:')) continue;
    inspectedConcreteRows = true;

    const pkgName = extractPackageNameFromModule(trimmed);
    const manifest = pkgName ? readPackageFromRoots(pkgName, nodeModulesRoots)?.manifest : bundleManifest;
    if (manifest) {
      const info = inspectPackageManifestSurface(manifest);
      hasWebClient ||= info.hasWebClient;
      hasHostCapability ||= info.hasHostCapability;
      isThemePlugin ||= info.isThemePlugin;
    } else if (WEB_UI_ONLY_NAME_PATTERN.test(trimmed)) {
      hasWebClient = true;
      if (THEME_HINT_PATTERN.test(trimmed)) isThemePlugin = true;
    } else {
      hasHostCapability = true;
    }
  }

  if (!inspectedConcreteRows && bundleManifest) {
    const selfInfo = inspectPackageManifestSurface(bundleManifest);
    if (selfInfo.hasWebClient) {
      hasWebClient = true;
      hasHostCapability = selfInfo.hasHostCapability;
      isThemePlugin = selfInfo.isThemePlugin;
      inspectedConcreteRows = true;
    } else {
      // For offline display, only the manifest is available.
      const depNames = Object.keys(
        isRecord(bundleManifest.dependencies) ? bundleManifest.dependencies : {},
      );
      if (depNames.includes(THEME_SERVICE_PACKAGE)) {
        hasWebClient = true;
        isThemePlugin = true;
        inspectedConcreteRows = true;
      }
    }
  }

  if (!inspectedConcreteRows) {
    return detectThemeOrWebUiHint(options.name, options.description);
  }

  return {
    surface: !hasWebClient ? DshPluginSurface.Native :
      hasHostCapability ? DshPluginSurface.Hybrid : DshPluginSurface.WebOnly,
    hasHostCapability,
    hasWebClient,
    isThemePlugin: !hasHostCapability && isThemePlugin,
  };
}

function readLocalPackageLocaleMeta(pkgDir: string): {
  title?: LocalizedTextMap;
  description?: LocalizedTextMap;
  version?: string;
} {
  const pkg = readJsonFileSafe(path.join(pkgDir, 'package.json'));
  const version = typeof pkg?.version === 'string' && pkg.version.trim() ? pkg.version.trim() : undefined;
  const fallbackDesc = typeof pkg?.description === 'string' && pkg.description.trim()
    ? pkg.description.trim()
    : undefined;

  const enLocale = readJsonFileSafe(path.join(pkgDir, 'locale', 'en.json'));
  const zhLocale = readJsonFileSafe(path.join(pkgDir, 'locale', 'zh.json'));
  const enMeta = enLocale && isRecord(enLocale.meta) ? enLocale.meta : null;
  const zhMeta = zhLocale && isRecord(zhLocale.meta) ? zhLocale.meta : null;

  const titleEn = typeof enMeta?.title === 'string' && enMeta.title.trim() ? enMeta.title.trim() : undefined;
  const titleZh = typeof zhMeta?.title === 'string' && zhMeta.title.trim() ? zhMeta.title.trim() : undefined;
  const descEn = typeof enMeta?.description === 'string' && enMeta.description.trim()
    ? enMeta.description.trim()
    : fallbackDesc;
  const descZh = typeof zhMeta?.description === 'string' && zhMeta.description.trim()
    ? zhMeta.description.trim()
    : undefined;

  return {
    ...(version ? { version } : {}),
    ...(titleEn || titleZh ? { title: { ...(titleEn ? { en: titleEn } : {}), ...(titleZh ? { zh: titleZh } : {}) } } : {}),
    ...(descEn || descZh ? { description: { ...(descEn ? { en: descEn } : {}), ...(descZh ? { zh: descZh } : {}) } } : {}),
  };
}

// RC.1 omits metadata and registrations when the package fails its version
// check. Only use the matching local install for the settings label. Never
// derive runnable slots from a client which the Host refused to import.
function rejectedBundleMeta(profileDir: string, bundle: DshPluginBundleInfo) {
  if (!bundle.installed || !/^(?:@[\w-][\w.-]*\/)?[\w-][\w.-]*$/.test(bundle.name)) return;
  const pkg = readPackageFromRoots(bundle.name, [path.join(profileDir, 'node_modules')]);
  if (!pkg || pkg.manifest.name !== bundle.name || pkg.manifest.version !== bundle.version) return;
  return readLocalPackageLocaleMeta(pkg.dir);
}

/**
 * Merges live DSH `pluginManager/listBundles` results (when available) with
 * profile manifest fallback entries into LobsterAI's enriched plugin list.
 * Uninstalled & disabled DSH optional/on-demand catalog bundles are excluded
 * from the installed view so users only see what they actually installed plus
 * LobsterAI's managed core bundles (hidden in a collapsed section by the UI).
 */
export function buildEnrichedPluginEntries(options: {
  liveBundles?: readonly DshPluginBundleInfo[] | null;
  inventory?: DshPluginInventory;
  fallbackPlugins: readonly DshProfilePluginInfo[];
  profileDir: string;
  runtimeDir?: string;
}): DshEnrichedPluginEntry[] {
  const fallbackByName = new Map(options.fallbackPlugins.map((item) => [item.name, item]));

  if (options.liveBundles && options.liveBundles.length > 0) {
    const entries: DshEnrichedPluginEntry[] = [];
    const seen = new Set<string>();

    for (const bundle of options.liveBundles) {
      const managed = isManagedDshBundle(bundle.name);
      // Skip uninstalled & disabled DSH optional/catalog/unused-app bundles in Installed view.
      if (!bundle.installed && !bundle.enabled) {
        continue;
      }
      seen.add(bundle.name);

      const fallback = fallbackByName.get(bundle.name);
      const rejected = bundle.error?.code === 'incompatible-version';
      const local = rejected && fallback && !managed ? rejectedBundleMeta(options.profileDir, bundle) : undefined;
      const title = normalizeLocalizedText(bundle.meta?.title) ?? local?.title;
      const description =
        normalizeLocalizedText(bundle.meta?.description)
        ?? local?.description
        ?? (bundle.description?.trim() ? { en: bundle.description.trim() } : undefined);

      const surfaceInfo: DshPluginSurfaceClassification = managed || rejected
        ? {
            surface: DshPluginSurface.Native,
            hasHostCapability: managed,
            hasWebClient: false,
            isThemePlugin: false,
          }
        : classifyBundleSurface({
            name: bundle.name,
            description: bundle.description ?? description?.en ?? description?.zh,
            rows: bundle.rows,
            profileDir: options.profileDir,
            runtimeDir: options.runtimeDir,
          });

      entries.push({
        name: bundle.name,
        specifier: fallback?.specifier ?? bundle.source ?? 'bundled',
        managed,
        enabled: bundle.enabled,
        ...(bundle.version ? { version: bundle.version } : {}),
        ...(title ? { title } : {}),
        ...(description ? { description } : {}),
        ...(bundle.meta?.icon ? { icon: bundle.meta.icon } : {}),
        official: bundle.official,
        availability: bundle.availability as DshPluginAvailability,
        ...(bundle.update ? { update: bundle.update as DshPluginUpdateKind } : {}),
        ...(bundle.source ? { source: bundle.source } : {}),
        removable: !managed && bundle.removable,
        surface: surfaceInfo.surface,
        isThemePlugin: surfaceInfo.isThemePlugin,
        ...(!managed && !rejected ? { modules: bundle.rows.map(row => row.moduleName) } : {}),
        ...(bundle.error?.code ? { errorCode: bundle.error.code } : {}),
        ...(bundle.error?.diagnostic ? { errorMessage: bundle.error.diagnostic } : {}),
        rowCount: bundle.rows.length,
        ...pluginHealth(bundle, options.inventory),
      });
    }

    // Preserve any fallback entries missing from liveBundles (e.g. broken manifest rows).
    for (const fallback of options.fallbackPlugins) {
      if (seen.has(fallback.name)) continue;
      entries.push(enrichFallbackEntry(fallback, options.profileDir, options.runtimeDir));
    }

    return entries;
  }

  return options.fallbackPlugins.map((entry) =>
    enrichFallbackEntry(entry, options.profileDir, options.runtimeDir),
  );
}

function enrichFallbackEntry(
  entry: DshProfilePluginInfo,
  profileDir: string,
  runtimeDir?: string,
): DshEnrichedPluginEntry {
  if (entry.managed) {
    return {
      ...entry,
      removable: false,
      surface: DshPluginSurface.Native,
      isThemePlugin: false,
    };
  }

  const pkgDir = path.join(profileDir, 'node_modules', ...entry.name.split('/'));
  const localMeta = fs.existsSync(pkgDir) ? readLocalPackageLocaleMeta(pkgDir) : {};
  const surfaceInfo = classifyBundleSurface({
    name: entry.name,
    description: localMeta.description?.en ?? localMeta.description?.zh,
    profileDir,
    runtimeDir,
  });

  return {
    ...entry,
    health: entry.enabled ? DshPluginHealth.Unverified : DshPluginHealth.Disabled,
    ...localMeta,
    removable: true,
    surface: surfaceInfo.surface,
    isThemePlugin: surfaceInfo.isThemePlugin,
  };
}

/**
 * Validates that a `<webview>` URL targets the live loopback DSH host origin
 * before allowing it to bind to the authenticated `persist:dsh-ecosystem` partition.
 */
export function isAllowedDshEmbedWebviewUrl(
  rawUrl: string | null | undefined,
  dshOrigin: string | null | undefined,
): boolean {
  if (!rawUrl || !dshOrigin) return false;
  try {
    const target = new URL(rawUrl.trim());
    const allowed = new URL(dshOrigin.trim());
    if (target.protocol !== 'http:' && target.protocol !== 'https:') return false;
    return target.origin === allowed.origin;
  } catch {
    return false;
  }
}

export function normalizePluginChangeOutcome(
  result: DshPluginChangeResult,
  plugins: DshEnrichedPluginEntry[],
): DshPluginMutationOutcome {
  const application = result.application as DshPluginApplicationStatus;
  const ok =
    application === DshPluginApplicationStatus.Applied
    || application === DshPluginApplicationStatus.RestartRequired
    || application === DshPluginApplicationStatus.Overridden;
  const restartRequired = application === DshPluginApplicationStatus.RestartRequired;
  const incompatible = result.error?.incompatible ?? result.packageResult?.incompatible;
  const output = result.packageResult?.output?.trim() || undefined;
  const errorMessage =
    !ok
      ? (result.error?.diagnostic
        || (result.error?.code ? `Plugin operation failed (${result.error.code})` : undefined)
        || (result.packageResult?.kind ? `Package operation failed (${result.packageResult.kind})` : undefined)
        || output)
      : undefined;

  return {
    ok,
    application,
    restartRequired,
    ...(result.restartReason ? { restartReason: result.restartReason } : {}),
    stage: result.stage,
    changed: result.changed,
    ...(typeof result.enabled === 'boolean' ? { enabled: result.enabled } : {}),
    ...(result.bundle ? { bundle: result.bundle } : {}),
    ...(result.version ? { version: result.version } : {}),
    ...(result.error?.code ? { errorCode: result.error.code } : {}),
    ...(result.packageResult?.kind ? { failureKind: result.packageResult.kind } : {}),
    ...(result.failedAt ? { failedAt: result.failedAt } : {}),
    ...(errorMessage ? { error: errorMessage } : {}),
    ...(result.pendingBuilds && result.pendingBuilds.length > 0
      ? { pendingBuilds: result.pendingBuilds }
      : {}),
    ...(result.approvedBuilds && result.approvedBuilds.length > 0
      ? { approvedBuilds: result.approvedBuilds }
      : {}),
    ...(result.registries && result.registries.length > 0
      ? { registries: [...result.registries] }
      : {}),
    ...(incompatible && incompatible.length > 0 ? { incompatible } : {}),
    ...(result.packageResult?.exitCode !== undefined
      ? { exitCode: result.packageResult.exitCode }
      : {}),
    ...(output ? { output } : {}),
    ...(result.packageResult?.logPath ? { logPath: result.packageResult.logPath } : {}),
    plugins,
  };
}

function isFailedApplication(application: string | undefined): boolean {
  return (
    application === DshPluginApplicationStatus.Failed
    || application === DshPluginApplicationStatus.Cancelled
  );
}

function extractChangeErrorMessage(change: DshPluginChangeResult): string | undefined {
  return (
    change.error?.diagnostic
    || (change.error?.code ? `Plugin operation failed (${change.error.code})` : undefined)
    || (change.packageResult?.kind ? `Package operation failed (${change.packageResult.kind})` : undefined)
    || change.packageResult?.output?.trim()
    || undefined
  );
}

export function normalizePluginUpdateOutcome(
  raw: DshPluginUpdateResult,
  plugins: DshEnrichedPluginEntry[],
): DshPluginUpdateOutcome {
  const result = raw.result;
  const application = result.application as DshPluginApplicationStatus;
  const resultFailed = isFailedApplication(application);
  const restore = raw.restore;
  const restoreApplication = restore
    ? (restore.application as DshPluginApplicationStatus)
    : undefined;
  const restoreFailed = restore !== undefined && isFailedApplication(restoreApplication);

  let ok = false;
  let outcome: DshPluginUpdateOutcomeKind;
  if (raw.step === 'check') {
    outcome = DshPluginUpdateOutcomeKind.CheckRefused;
  } else if (raw.step === 'remove') {
    outcome = DshPluginUpdateOutcomeKind.RemoveFailed;
  } else if (!resultFailed) {
    ok = true;
    outcome =
      application === DshPluginApplicationStatus.RestartRequired
        ? DshPluginUpdateOutcomeKind.RestartRequired
        : DshPluginUpdateOutcomeKind.Applied;
  } else if (!restore) {
    outcome = DshPluginUpdateOutcomeKind.InstallFailedKept;
  } else if (restoreFailed) {
    outcome = DshPluginUpdateOutcomeKind.InstallFailedBroken;
  } else {
    outcome = DshPluginUpdateOutcomeKind.InstallFailedRestored;
  }

  const restartRequired = ok && application === DshPluginApplicationStatus.RestartRequired;
  const incompatible = result.error?.incompatible ?? result.packageResult?.incompatible;
  const failedOutput = [result, restore]
    .map((change) => (change && isFailedApplication(change.application) ? change.packageResult?.output?.trim() : undefined))
    .find((text) => Boolean(text));
  const logPath =
    result.packageResult?.logPath
    ?? (restoreFailed ? restore?.packageResult?.logPath : undefined);
  const errorMessage = !ok ? extractChangeErrorMessage(result) : undefined;
  const restoreError = restoreFailed && restore ? extractChangeErrorMessage(restore) : undefined;

  return {
    ok,
    outcome,
    from: raw.from,
    to: raw.to,
    step: raw.step,
    application,
    restartRequired,
    ...(result.restartReason ? { restartReason: result.restartReason } : {}),
    ...(result.error?.code ? { errorCode: result.error.code } : {}),
    ...(result.packageResult?.kind ? { failureKind: result.packageResult.kind } : {}),
    ...(result.failedAt ? { failedAt: result.failedAt } : {}),
    ...(errorMessage ? { error: errorMessage } : {}),
    ...(result.pendingBuilds && result.pendingBuilds.length > 0
      ? { pendingBuilds: result.pendingBuilds }
      : {}),
    ...(incompatible && incompatible.length > 0 ? { incompatible } : {}),
    ...(failedOutput ? { output: failedOutput } : {}),
    ...(logPath ? { logPath } : {}),
    ...(restore !== undefined ? { restored: !restoreFailed } : {}),
    ...(restoreApplication ? { restoreApplication } : {}),
    ...(restoreError ? { restoreError } : {}),
    plugins,
  };
}

/**
 * Validates an optional npm registry override (`http:` or `https:` URL with no
 * credentials, whitespace, or control characters). Returns `null` when omitted
 * or explicitly `null`, `false` when invalid.
 */
export function validateOptionalRegistryUrl(raw: unknown): string | null | false {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/[\s\x00-\x1f\x7f]/.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    return parsed.href;
  } catch {
    return false;
  }
}

export function resolveLocalPathIfExists(spec: string): string | null {
  const trimmed = spec.trim();
  let candidate: string | null = null;
  if (trimmed.startsWith('file:')) {
    candidate = trimmed.slice('file:'.length);
  } else if (trimmed.startsWith('link:')) {
    candidate = trimmed.slice('link:'.length);
  } else if (path.isAbsolute(trimmed)) {
    candidate = trimmed;
  }
  if (!candidate) return null;
  try {
    const stat = fs.statSync(candidate);
    return stat.isDirectory() ? candidate : null;
  } catch {
    return null;
  }
}
