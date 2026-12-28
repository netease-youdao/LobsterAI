import { createHash } from 'node:crypto';

import { CoworkSessionSource } from '../../../shared/cowork/constants';
import { WorkbenchOffice, type WorkbenchPreferences } from '../../../shared/dshEngine/workbench';

// Re-run the native plugin, access, rollback and Office suites before changing
// this version. A different runtime must fall back to the existing renderer.
export const WORKBENCH_RUNTIME = '0.4.0-rc.1';

export interface WorkbenchRelease {
  platforms: readonly NodeJS.Platform[];
  sources: readonly CoworkSessionSource[];
  internalScopes: readonly string[];
  basisPoints: number;
}

const development: WorkbenchRelease = {
  platforms: ['darwin', 'linux', 'win32'],
  sources: [CoworkSessionSource.Desktop],
  internalScopes: [],
  basisPoints: 10_000,
};

// Release policy lives in main. Neither local storage nor an environment
// variable can enroll a new platform or account in an installed build.
const packaged: WorkbenchRelease = {
  platforms: [],
  sources: [],
  internalScopes: [],
  basisPoints: 0,
};

const desktopCua: WorkbenchRelease = {
  ...development,
  platforms: ['darwin', 'win32'],
};

export interface WorkbenchEnvironment {
  packaged: boolean;
  builtinCua?: boolean;
  disabled: boolean;
  platform: NodeJS.Platform;
  version: string;
  runtime: string | null;
  device: string;
  account: string;
}

export function workbenchCohort(
  env: WorkbenchEnvironment,
  release = env.packaged ? (env.builtinCua ? desktopCua : packaged) : development,
) {
  if (env.disabled || !env.account || !env.device || !env.version || env.runtime !== WORKBENCH_RUNTIME
    || !release.platforms.includes(env.platform) || !release.sources.length) return null;
  const identity = JSON.stringify([env.device, env.account, env.platform, env.packaged]);
  const digest = createHash('sha256').update(identity).digest();
  const bucket = digest.readUInt32BE(0) % 10_000;
  if (!release.internalScopes.includes(env.account)
    && (!Number.isInteger(release.basisPoints) || release.basisPoints > 10_000 || bucket >= release.basisPoints)) return null;
  const scope = createHash('sha256').update(JSON.stringify([identity, env.version, env.runtime])).digest('hex');
  return { scope, sources: release.sources };
}

const formats = Object.values(WorkbenchOffice);

function parsePreference(value: unknown, scope: string): WorkbenchPreferences | null {
  const state = value as Partial<WorkbenchPreferences> | null;
  // Older profiles include the retired trial switch. Keep their Office
  // choices, but never use or persist that flag to select the renderer.
  if (state?.scope !== scope || !Array.isArray(state.office)
    || state.office.length > formats.length || !state.office.every(format => formats.includes(format))) return null;
  return { scope, office: formats.filter(format => state.office?.includes(format)) };
}

interface PreferenceStore {
  environment: () => WorkbenchEnvironment;
  read: (key: string) => unknown;
  write: (key: string, state: WorkbenchPreferences) => void;
}

export class WorkbenchRollout {
  private grant?: { scope: string; sources: readonly CoworkSessionSource[] };

  constructor(private readonly store: PreferenceStore) {}

  // Reading slot metadata doesn't enable a preview or grant session access.
  canReadPluginCatalog(): boolean {
    const env = this.store.environment();
    return !env.disabled && Boolean(env.account) && env.runtime === WORKBENCH_RUNTIME;
  }

  preferences(update?: unknown): WorkbenchPreferences | null {
    const cohort = workbenchCohort(this.store.environment());
    if (!cohort) {
      this.grant = undefined;
      return null;
    }
    const { scope } = cohort;
    const key = 'dsh_workbench_' + scope;
    if (this.grant?.scope !== scope) this.grant = undefined;
    if (update !== undefined) {
      const next = parsePreference(update, scope);
      if (!next) return null;
      this.store.write(key, next);
      return next;
    }
    const selection = parsePreference(this.store.read(key), scope) ?? { scope, office: [...formats] };
    this.grant ??= cohort;
    return selection;
  }

  // Capture once per operation. Disabling and re-enabling must not bring a
  // stale callback back to life, even under the same account and runtime.
  capture() {
    const cohort = workbenchCohort(this.store.environment());
    const current = this.grant;
    if (!current || cohort?.scope !== current.scope) {
      this.grant = undefined;
      return null;
    }
    return {
      current: () => this.grant === current,
      allows: (source?: CoworkSessionSource | null) => current.sources.includes(source ?? CoworkSessionSource.Desktop),
    };
  }
}
