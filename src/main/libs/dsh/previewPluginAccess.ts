import { realpathSync } from 'node:fs';
import path from 'node:path';

import { DshPermissionPreset } from '../../../shared/dshEngine/hostConstants';
import { DshChildEvent, record } from './dshSubagentHistory';
import { WorkbenchEditorLinks } from './workbenchEditorLinks';
import { workbenchOriginMatches } from './workbenchPolicy';

const CONTROL = /^\/_dsh\/([a-z0-9_-]+)\/([a-z0-9_-]+)\/([a-zA-Z0-9_.-]{32,2048})\/(launch|refresh)$/;
const Method = { Read: 'GET', Post: 'POST', Close: 'DELETE' } as const;
const Operation = { Launch: 'launch', Refresh: 'refresh' } as const;
const denied = () => new Response(null, { status: 403 });
const MAX_AGE = 30 * 60_000;

export interface PluginScope {
  sessionId: string;
  current: () => boolean;
  events: (beforeSeq?: number) => Promise<Record<string, unknown>>;
  writable: (file: string) => boolean;
}

export function writablePluginFile(file: string, cwd: string, preset?: DshPermissionPreset | null): boolean {
  if (!path.isAbsolute(file) || !path.isAbsolute(cwd) || !preset || preset === DshPermissionPreset.ReadOnly) return false;
  try {
    const relative = path.relative(realpathSync(cwd), realpathSync(file));
    return !!relative && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
  } catch {
    return false;
  }
}

// Accept a capability only from a successful Host tool result. Neither prompt
// text, tool arguments, model-visible output nor a URL supplied by a tab grants access.
export async function pluginSource(scope: PluginScope, pathname: string): Promise<string | undefined> {
  const route = CONTROL.exec(pathname);
  if (!route) return;
  const field = route[4] + 'Url';
  let before: number | undefined;
  for (let i = 0; i < 5 && scope.current(); i++) {
    const page = await scope.events(before);
    if (!scope.current() || !Array.isArray(page.records) || !page.records.length) return;
    const events = page.records.map(row => record(record(row).event));
    for (const event of events) {
      if (event.type !== DshChildEvent.ToolResult) continue;
      const data = record(event.data);
      if (record(data.message).isError !== false) continue;
      for (const [key, value] of Object.entries(record(data.meta))) {
        if (!key.startsWith('$')) continue;
        const grant = record(value);
        const source = grant.sourcePath;
        if (typeof source !== 'string' || record(grant.document).path !== source) continue;
        if (Object.values(grant).some(item => record(item)[field] === pathname) && scope.writable(source)) return source;
      }
    }
    const seq = events[0].seq;
    if (typeof seq !== 'number' || seq <= 1 || (before !== undefined && seq >= before)) return;
    before = seq;
  }
}

interface Lease {
  evidence: string;
  source: string;
  expires: number;
  frame?: string;
  token?: string;
  endpoints: Map<string, string>;
}

// Per confirmed mount. Only the Host can exchange a tool's signed URL for
// exact control endpoints and a temporary, token-bound loopback frame.
export class PreviewPluginAccess {
  private readonly leases = new Set<Lease>();
  constructor(
    private readonly origin: string,
    private readonly scope: PluginScope,
    private readonly successors = new Map<string, string>(),
    private readonly saved = new WorkbenchEditorLinks(),
  ) {}

  // Saving can rotate a signed URL. Retain only an association to the
  // original tool result for this tab. Recheck that result on every reopen.
  private key(pathname: string) {
    return this.scope.sessionId + '\0' + pathname;
  }

  private savedLaunch(evidence: string, source: string) {
    const next = this.saved.latest(this.scope.sessionId, this.documentKey(evidence, source));
    if (!next || next === evidence || CONTROL.exec(next)?.[4] !== Operation.Launch) return;
    return this.remember(evidence, next) ? next : undefined;
  }

  // During rollback the original client still displays immutable tool cards.
  // Only exchange the exact launch request for the same session and editor.
  async historyLaunch(url: string, body: Buffer) {
    const target = new URL(url);
    if (target.origin !== this.origin || target.search || target.hash
      || CONTROL.exec(target.pathname)?.[4] !== Operation.Launch || body.byteLength > 4096) return;
    const request = record(JSON.parse(body.toString('utf8')));
    if (request.sessionId !== this.scope.sessionId || Object.keys(request).length !== 1) return;
    const source = await pluginSource(this.scope, target.pathname);
    if (!source || !this.scope.current() || !this.scope.writable(source)) return;
    const next = this.savedLaunch(target.pathname, source);
    if (next) return this.origin + next;
  }

  // One tool turn can issue several independent links to the same document.
  // Every one must pass pluginSource() before it can follow a subsequent save.
  private documentKey(evidence: string, source: string) {
    const route = CONTROL.exec(evidence);
    let file = path.normalize(source);
    try {
      file = realpathSync(source);
    } catch {
      // A virtual file can have a stable path without a physical inode.
    }
    return JSON.stringify([route?.[1], route?.[2], file]);
  }

  private remember(evidence: string, value: unknown) {
    const original = CONTROL.exec(evidence);
    const next = typeof value === 'string' ? CONTROL.exec(value) : null;
    if (!original || !next || next[1] !== original[1] || next[2] !== original[2]) return false;
    this.successors.set(this.key(next[0]), evidence);
    if (this.successors.size > 128) {
      const first = this.successors.keys().next();
      if (!first.done) this.successors.delete(first.value);
    }
    return true;
  }

  private live(lease: Lease) {
    if (lease.expires > Date.now() && this.scope.current() && this.scope.writable(lease.source)) return true;
    this.leases.delete(lease);
    return false;
  }

  private lookup(url: URL, method: string) {
    for (const lease of this.leases) {
      if (lease.expires <= Date.now()) {
        this.leases.delete(lease);
        continue;
      }
      const matches = url.origin === this.origin
        ? lease.endpoints.get(url.pathname) === method && !url.search
        : lease.frame === url.origin && (method === Method.Read || (method === Method.Post && !!lease.token));
      if (matches) return lease;
    }
  }

  accepts(request: { url: string; method: string }) {
    const url = new URL(request.url);
    if (url.protocol !== 'http:' || url.username || url.password || url.hash) return false;
    return (url.origin === this.origin && !url.search && request.method === Method.Post && CONTROL.test(url.pathname))
      || !!this.lookup(url, request.method);
  }

  async handle(request: Request, forward: (replacement?: Request) => Promise<Response>): Promise<Response> {
    try {
      if (!this.accepts(request)) return denied();
      const url = new URL(request.url);
      const existing = this.lookup(url, request.method);
      if (existing && !this.live(existing)) return denied();
      if (url.origin !== this.origin) {
        if (!existing) return denied();
        if (request.method === Method.Post) {
          // Only the child daemon's own frame can exercise its write token.
          const token = existing.token;
          if (!token || !workbenchOriginMatches(request.referrer, url.origin)) return denied();
          let authenticated = request.headers.get('authorization') === 'Bearer ' + token;
          request.headers.forEach((value, name) => {
            if (/^x-[a-z0-9-]+-token$/.test(name) && value === token) authenticated = true;
          });
          if (!authenticated) return denied();
        }
        return forward();
      }
      const sender = request.headers.get('origin') ?? request.referrer;
      if (!workbenchOriginMatches(sender, this.origin)) return denied();
      const route = CONTROL.exec(url.pathname);
      if (!route) {
        if (!existing) return denied();
        const response = await forward();
        if (request.method === Method.Close && response.ok) this.leases.delete(existing);
        if (request.method === Method.Post && response.ok && response.headers.get('content-type')?.includes('application/json')) {
          const body = record(await response.clone().json());
          if (!this.live(existing)) return denied();
          for (const part of [body, ...Object.values(body).map(record)]) {
            if (!this.remember(existing.evidence, part.launchUrl)) continue;
            this.remember(existing.evidence, part.refreshUrl);
            if (body.ok === true && url.pathname.endsWith('/save') && typeof part.launchUrl === 'string'
              && CONTROL.exec(part.launchUrl)?.[4] === Operation.Launch) {
              this.saved.remember(this.scope.sessionId, this.documentKey(existing.evidence, existing.source), part.launchUrl);
            }
          }
        }
        return response;
      }

      const evidence = this.successors.get(this.key(url.pathname)) ?? url.pathname;
      const source = await pluginSource(this.scope, evidence);
      if (!source) return denied();
      const input = record(await request.clone().json());
      const prefix = '/_dsh/' + route[1] + '/' + route[2] + '/';
      const launch = route[4] === Operation.Launch;
      if (launch ? (input.sessionId !== this.scope.sessionId || Object.keys(input).length !== 1)
        : (input.sourcePath !== source || input.launchUrl !== prefix + route[3] + '/' + Operation.Launch)) return denied();
      if (!this.scope.current() || !this.scope.writable(source)) return denied();
      // A historical card may still have the original link after a save.
      // Substitute only the issuing editor's signed successor. The host
      // verifies expiry and document revision before opening the editor.
      const next = launch && url.pathname === evidence ? this.savedLaunch(evidence, source) : undefined;
      let replacement: Request | undefined;
      if (next) {
        const headers = new Headers(request.headers);
        headers.delete('content-length');
        replacement = new Request(this.origin + next, {
          method: Method.Post, headers, body: JSON.stringify({ sessionId: this.scope.sessionId }),
          referrer: request.referrer, signal: request.signal,
        });
      }
      const response = await forward(replacement);
      if (!response.ok) return response;
      const result = record(await response.clone().json());
      const lease: Lease = { evidence, source, expires: Date.now() + MAX_AGE, endpoints: new Map() };
      if (!this.live(lease)) return denied();
      if (!launch) {
        return CONTROL.exec(String(result.launchUrl))?.[4] === Operation.Launch && this.remember(evidence, result.launchUrl)
          ? response : denied();
      }
      const id = result.sessionId;
      if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{20,128}$/.test(id)) return denied();
      const root = prefix + 'session/' + id;
      for (const [key, value] of Object.entries(result)) {
        if (typeof value !== 'string' || !key.endsWith('Url')) continue;
        if (key === 'closeUrl' && value === root) lease.endpoints.set(root, Method.Close);
        if (value.startsWith(root + '/') && /^[a-z0-9_-]+$/.test(value.slice(root.length + 1))) {
          lease.endpoints.set(value, Method.Post);
        }
      }
      if (typeof result.iframeUrl === 'string') {
        const frame = new URL(result.iframeUrl);
        if (frame.protocol !== 'http:' || frame.hostname !== '127.0.0.1' || Number(frame.port) < 1024
          || frame.username || frame.password || frame.origin === this.origin) return denied();
        lease.frame = frame.origin;
        if (typeof result.token === 'string' && result.token.length >= 16 && result.token.length <= 4096) {
          lease.token = result.token;
        }
      }
      for (const prior of this.leases) if (prior.expires <= Date.now()) this.leases.delete(prior);
      if (this.leases.size >= 16) return denied();
      this.leases.add(lease);
      return response;
    } catch {
      // Never log capability URLs, document bodies, or session secrets.
      return denied();
    }
  }
}
