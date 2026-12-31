import { zipSync } from 'fflate';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TeamSkillAction, type TeamSkillRequest } from '../../shared/enterpriseAccount/skillPolicy';
import type { EnterpriseAccountContext } from '../../shared/enterpriseAccount/types';
import * as scanner from '../libs/skillSecurity/skillSecurityScanner';
import { digest } from './teamArchive';
import { TeamSkillStore } from './teamSkillStore';

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'team-install-'));
  roots.push(root);
  const zip = (version: string) => Buffer.from(zipSync({
    'sample/SKILL.md': Buffer.from('---\nname: sample\nversion: ' + version + '\ndescription: Greeting\n---\nHello'),
    'sample/value.txt': Buffer.from(version),
  }));
  let data = zip('1');
  const skill = { id: 'sample', name: 'Sample', version: '1', description: '', department: '', releaseId: '42', sha256: digest(data) };
  const context = {
    enterpriseId: 8, memberId: 2, skillPolicy: { teamSkills: [skill], disabledOfficialIds: [] },
  } as unknown as EnterpriseAccountContext;
  const fetchWithAuth = vi.fn(async () => new Response(new Uint8Array(data)));
  const current = vi.fn(() => context);
  const changed = vi.fn();
  const build = () => new TeamSkillStore({
    userData: () => root, origin: () => 'https://test.invalid', current,
    fetchWithAuth, changed,
  });
  const store = build();
  const request = (action: TeamSkillRequest['action']) => ({
    ...skill, memberId: context.memberId, enterpriseId: context.enterpriseId, action,
  });
  const sync = (instance = store) => instance.sync({ success: true, context });
  const install = () => store.change(request(TeamSkillAction.Install));
  return { store, context, skill, sync, install, request, fetchWithAuth, build, current, changed,
    upgrade() {
      data = zip('2');
      Object.assign(skill, { version: '2', sha256: digest(data) });
    },
  };
}

describe('team skill installation', () => {
  it('disposes silently on quit without deleting the installation or reopening the store', async () => {
    const { store, sync, install, request, build, fetchWithAuth, current, changed } = fixture();
    await sync();
    await install();
    const { root, runtimeId } = store.active[0];
    const pending = store.change(request(TeamSkillAction.Disable));
    changed.mockClear();
    current.mockClear();
    store.dispose();
    store.dispose();
    expect(fs.existsSync(root)).toBe(false);
    expect(store.active).toEqual([]);
    expect((await pending).success).toBe(false);
    expect((await sync()).success).toBe(false);
    expect((await install()).success).toBe(false);
    expect(await store.canRunSelection([runtimeId], sync)).toBe(false);
    expect(current).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();

    const next = build();
    await sync(next);
    expect(next.active[0].runtimeId).toBe(runtimeId);
    expect(fetchWithAuth).toHaveBeenCalledTimes(1);
    changed.mockClear();
    next.reset();
    expect(changed).toHaveBeenCalledOnce();
  });

  it('invalidates a download in progress on shutdown without publishing or installing it', async () => {
    const { store, sync, install, fetchWithAuth, build, current, changed } = fixture();
    await sync();
    const fetch = fetchWithAuth.getMockImplementation()!;
    fetchWithAuth.mockImplementationOnce(async () => {
      store.dispose();
      current.mockClear();
      return fetch();
    });
    expect((await install()).success).toBe(false);
    expect(current).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
    expect((await sync(build())).context?.teamInstalls).toEqual([]);
  });

  it('ignores scan results arriving after the account database closes', async () => {
    const { store, sync, install, current, changed } = fixture();
    await sync();
    vi.spyOn(scanner, 'scanSkillSecurity').mockImplementationOnce(async () => {
      store.dispose();
      current.mockClear();
      return { riskLevel: 'low' } as Awaited<ReturnType<typeof scanner.scanSkillSecurity>>;
    });
    expect((await install()).success).toBe(false);
    expect(current).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
    expect(store.active).toEqual([]);
  });

  it('defers cleanup of a locked runtime file until restart without losing the installation', async () => {
    const { store, sync, install, changed, build, fetchWithAuth } = fixture();
    await sync();
    await install();
    const { root, runtimeId } = store.active[0];
    changed.mockClear();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const removal = vi.spyOn(fs, 'rmSync').mockImplementationOnce(() => {
      throw Object.assign(new Error('File in use'), { code: 'EBUSY' });
    });
    store.dispose();
    removal.mockRestore();
    expect(warn).toHaveBeenCalledWith('[TeamSkills] Runtime cleanup deferred until restart');
    expect(store.active).toEqual([]);
    expect(changed).not.toHaveBeenCalled();
    expect(fs.existsSync(root)).toBe(true);
    const next = build();
    await sync(next);
    expect(fs.existsSync(root)).toBe(false);
    expect(next.active[0].runtimeId).toBe(runtimeId);
    expect(fetchWithAuth).toHaveBeenCalledOnce();
  });

  it('downloads scoped bytes, restores on restart and removes local copies', async () => {
    const { store, sync, install, fetchWithAuth, build, request } = fixture();
    await sync();
    expect(await install()).toMatchObject({ success: true });
    expect(fetchWithAuth).toHaveBeenCalledWith('https://test.invalid/api/enterprise/8/v2/skills/42/versions/1/download', expect.anything());
    const { root, runtimeId } = store.active[0];
    expect(fs.readFileSync(path.join(root, runtimeId, 'value.txt'), 'utf8')).toBe('1');
    store.reset();
    expect(fs.existsSync(root)).toBe(false);
    const next = build();
    await sync(next);
    expect(next.active[0].runtimeId).toBe(runtimeId);
    expect(fetchWithAuth).toHaveBeenCalledTimes(1);
    await next.change(request(TeamSkillAction.Remove));
    expect((await sync(build())).context?.teamInstalls).toEqual([]);
  });

  it('isolates memberships, revokes stale versions and keeps a disabled upgrade disabled', async () => {
    const { store, context, sync, install, request, upgrade } = fixture();
    await sync();
    await install();
    const first = store.active[0];
    context.memberId++;
    expect((await sync()).context?.teamInstalls).toEqual([]);
    expect(fs.existsSync(first.root)).toBe(false);
    context.memberId--;
    await sync();
    await store.change(request(TeamSkillAction.Disable));
    upgrade();
    await sync();
    expect(await install()).toMatchObject({ success: true });
    expect(store.active).toHaveLength(0);
    await store.change(request(TeamSkillAction.Enable));
    const { root, runtimeId } = store.active[0];
    expect(fs.readFileSync(path.join(root, runtimeId, 'value.txt'), 'utf8')).toBe('2');
    context.skillPolicy!.teamSkills = [];
    await sync();
    expect(fs.existsSync(root)).toBe(false);
    expect((await install()).success).toBe(false);
  });

  it('does not run an obsolete version or install a corrupt upgrade', async () => {
    const { store, sync, install, upgrade, fetchWithAuth } = fixture();
    await sync();
    await install();
    upgrade();
    await sync();
    expect(store.active).toHaveLength(0);
    fetchWithAuth.mockResolvedValueOnce(new Response('corrupt'));
    await expect(install()).rejects.toThrow('integrity');
    expect((await sync()).context?.teamInstalls?.[0].skill.version).toBe('1');
    await install();
    expect(store.active[0].skill.version).toBe('2');
  });

  it('rejects an in-flight download after logout or lost access', async () => {
    const { store, sync, install, context, fetchWithAuth } = fixture();
    await sync();
    const fetch = fetchWithAuth.getMockImplementation()!;
    fetchWithAuth.mockImplementationOnce(async () => {
      store.reset();
      return fetch();
    });
    expect((await install()).success).toBe(false);
    await sync();
    await install();
    await store.sync({ success: false, context });
    expect(store.active).toHaveLength(0);
  });

  it('restores current metadata and repairs a missing runtime directory from the verified archive', async () => {
    const { store, sync, install, build, skill, fetchWithAuth } = fixture();
    await sync();
    await install();
    store.reset();
    skill.name = 'Updated title';
    const next = build();
    await sync(next);
    expect(next.active[0].skill.name).toBe(skill.name);
    fs.rmSync(next.active[0].root, { recursive: true });
    await sync(next);
    const entry = next.active[0];
    expect(fs.existsSync(path.join(entry.root, entry.runtimeId, 'SKILL.md'))).toBe(true);
    expect(fetchWithAuth).toHaveBeenCalledTimes(1);
  });

  it('leaves a corrupt cached package inactive and supports a clean reinstall', async () => {
    const { store, sync, install, skill } = fixture();
    await sync();
    await install();
    const base = path.dirname(path.dirname(store.active[0].root));
    store.reset();
    const owner = fs.readdirSync(base).find(name => /^[a-f0-9]{64}$/.test(name))!;
    fs.writeFileSync(path.join(base, owner, digest(skill.id), skill.sha256 + '.zip'), 'invalid');
    await sync();
    expect(store.active).toHaveLength(0);
    await install();
    expect(store.active).toHaveLength(1);
  });

  it('rechecks a selected team skill at dispatch, but never fetches for unrelated turns', async () => {
    const { store, sync, install, context } = fixture();
    const refresh = vi.fn(() => sync());
    expect(await store.canRunSelection(undefined, refresh)).toBe(true);
    expect(await store.canRunSelection(['personal', 'team-report'], refresh)).toBe(true);
    expect(refresh).not.toHaveBeenCalled();
    await sync();
    await install();
    const selected = [store.active[0].runtimeId];
    expect(await store.canRunSelection(selected, refresh)).toBe(true);
    context.skillPolicy!.teamSkills = [];
    expect(await store.canRunSelection(selected, refresh)).toBe(false);
    expect(store.active).toEqual([]);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('fails closed on a stale draft without a verified account response', async () => {
    const { store, context, sync, install } = fixture();
    await sync();
    await install();
    const selected = [store.active[0].runtimeId];
    expect(await store.canRunSelection(selected, async () => ({ success: false, context }))).toBe(false);
    expect(await store.canRunSelection(selected, async () => {
      store.reset();
      return { success: true, context };
    })).toBe(false);
  });

  it('rejects stale or foreign requests before downloading', async () => {
    const { store, sync, request, fetchWithAuth } = fixture();
    await sync();
    const input = request(TeamSkillAction.Install);
    for (const changes of [{ enterpriseId: 12 }, { memberId: 99 }, { version: '3' },
      { id: 'other' }, { releaseId: '999' }, { sha256: '0'.repeat(64) }]) {
      expect((await store.change({ ...input, ...changes })).success).toBe(false);
    }
    expect(fetchWithAuth).not.toHaveBeenCalled();
  });

  it('does not activate a package when permission changes while it downloads', async () => {
    const { store, sync, context, install, fetchWithAuth } = fixture();
    await sync();
    const fetch = fetchWithAuth.getMockImplementation()!;
    fetchWithAuth.mockImplementationOnce(async () => {
      context.skillPolicy!.teamSkills = [];
      return fetch();
    });
    expect((await install()).success).toBe(false);
    expect(store.active).toEqual([]);
    expect((await sync()).context?.teamInstalls).toEqual([]);
  });

  it('rejects an API error masquerading as a successful download', async () => {
    const { store, sync, install, fetchWithAuth } = fixture();
    await sync();
    fetchWithAuth.mockResolvedValueOnce(Response.json({ code: 403 }));
    await expect(install()).rejects.toThrow('unavailable');
    expect(store.active).toEqual([]);
  });

  it('rejects a mismatched manifest even with the expected checksum', async () => {
    const { skill, sync, install, fetchWithAuth } = fixture();
    const wrong = zipSync({ 'SKILL.md': Buffer.from('---\nname: other\n---\nHello') });
    skill.sha256 = digest(Buffer.from(wrong));
    fetchWithAuth.mockResolvedValueOnce(new Response(new Uint8Array(wrong)));
    await sync();
    await expect(install()).rejects.toThrow('identity');
  });

  it('blocks high risk, and requires a release-bound confirmation at medium risk', async () => {
    const { store, sync, install, request, upgrade } = fixture();
    await sync();
    const scan = vi.spyOn(scanner, 'scanSkillSecurity');
    const report = { riskLevel: 'high' } as Awaited<ReturnType<typeof scanner.scanSkillSecurity>>;
    scan.mockResolvedValueOnce(report).mockResolvedValue({ ...report, riskLevel: 'medium' });
    expect(await install()).toMatchObject({ success: false, blocked: true });
    const review = await install();
    expect(review.confirmation).toBeTruthy();
    upgrade();
    await sync();
    const newer = await store.change({ ...request(TeamSkillAction.Install), confirmation: review.confirmation });
    expect(newer.success).toBe(false);
    expect(newer.confirmation).not.toBe(review.confirmation);
    expect(store.active).toHaveLength(0);
    expect((await store.change({
      ...request(TeamSkillAction.Install), confirmation: newer.confirmation, installDisabled: true,
    })).success).toBe(true);
    expect((await sync()).context?.teamInstalls?.[0].enabled).toBe(false);
    expect(store.active).toHaveLength(0);
  });
});
