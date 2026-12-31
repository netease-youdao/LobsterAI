import { type BuiltinComputerUse, CuaPreviewIssue } from '../../../shared/computerUse/constants';
import { KitStoreKey } from '../../../shared/kit/constants';
import { SKILL_STATE_KEY } from '../../../shared/skills/constants';
import {
  CUA_PREFERENCE_KEY,
  legacyComputerUseEnabled,
} from '../../computerUse/legacyPreference';
import type { CuaPaths } from './cuaExperiment';
import type { DshTypertClient } from './dshTypertClient';

interface Storage {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

const namespace = 'ui-cua';
const accountKey = 'dsh_cua_grant_owner';
type Client = Pick<DshTypertClient, 'call'>;
interface Applications {
  allowedApps: { id: string }[];
  blockedApps: { id: string }[];
}

interface Namespace {
  ns: string;
  value: { enabled: boolean };
  revision: number;
}

export class CuaSettings {
  private readonly kv: Storage;

  private readonly account?: () => string;

  private readonly previewIssue?: CuaPreviewIssue;

  constructor(kv: Storage, account?: () => string, transport?: CuaPaths, castDisabled = false) {
    this.kv = kv;
    this.account = account;
    if (castDisabled) this.previewIssue = CuaPreviewIssue.Disabled;
    else if (transport && !transport.native) {
      this.previewIssue = transport.invalidTransport ? CuaPreviewIssue.Invalid : CuaPreviewIssue.Missing;
    }
  }

  // Used only as the managed bundle default. DSH's saved user layer wins.
  initialEnabled(): boolean {
    try {
      const saved = this.kv.get(CUA_PREFERENCE_KEY);
      if (saved !== null) return JSON.parse(saved) === true;
      const kits = JSON.parse(this.kv.get(KitStoreKey.Installed) ?? '{}');
      if (!kits || typeof kits !== 'object' || Array.isArray(kits)) return false;
      const state = JSON.parse(this.kv.get(SKILL_STATE_KEY) ?? '{}');
      if (!state || typeof state !== 'object') return false;
      const enabled = legacyComputerUseEnabled(kits, state);
      this.kv.set(CUA_PREFERENCE_KEY, JSON.stringify(enabled));
      return enabled;
    } catch {
      console.warn('[DshCua] Could not read legacy preference, keeping Computer Use off');
      return false;
    }
  }

  // Account changes stop the old Host first. Never hand its remembered
  // grants to a new account. When off, the official permission service is
  // unmounted, so defer cleanup until the provider can be started again.
  async bindAccount(client: Client, activating = false) {
    const next = this.account?.();
    if (!next) return;
    const previous = this.kv.get(accountKey);
    if (previous === next) return;
    if (previous) {
      if (!activating && !(await this.access(client, () => true)).enabled) return;
      const applications = () => client.call<Applications>('cuaAccess/applications', {}, AbortSignal.timeout(5000));
      const { allowedApps, blockedApps } = await applications();
      for (const { id } of allowedApps) await client.call('cuaAccess/revoke', { id });
      for (const { id } of blockedApps) await client.call('cuaAccess/retryApproval', { id });
      if ((await applications()).allowedApps.length) throw new Error('Computer Use grants still active');
    }
    if (next !== this.account?.()) throw new Error('Computer Use account changed');
    this.kv.set(accountKey, next);
  }

  async access(client: Client, current: () => boolean, enabled?: boolean): Promise<BuiltinComputerUse> {
    const { namespaces, writable } = await client.call<{ namespaces: Namespace[]; writable: boolean }>(
      'settings/describe', {}, AbortSignal.timeout(8000),
    );
    let row = namespaces.find(item => item.ns === namespace);
    if (!current() || typeof row?.value?.enabled !== 'boolean') throw new Error('Computer Use settings unavailable');
    if (enabled !== undefined) {
      if (!writable || !Number.isInteger(row.revision)) throw new Error('Computer Use settings read-only');
      row = await client.call<Namespace>('settings/mutate', {
        ns: namespace, ops: [{ op: 'set', path: ['enabled'], value: enabled }], expectedRevision: row.revision,
      }, AbortSignal.timeout(8000));
      if (!current() || row.ns !== namespace || row.value?.enabled !== enabled) throw new Error('Computer Use setting changed');
      if (enabled) {
        try {
          await this.bindAccount(client, true);
        } catch (error) {
          if (current()) await this.access(client, current, false);
          throw error;
        }
      }
      this.kv.set(CUA_PREFERENCE_KEY, JSON.stringify(enabled));
    }
    return { enabled: row.value.enabled, writable, previewIssue: this.previewIssue };
  }
}
