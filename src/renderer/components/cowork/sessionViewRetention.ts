import type { DshPermissionPreset } from '../../../shared/dshEngine/hostConstants';
import {
  BuiltinSessionViewId,
  DSH_CONTEXT_PLUGIN,
  isDshContextView,
  type SessionExtensionCatalogSnapshot,
} from '../../../shared/dshEngine/sessionExtensions';
import { isRegisteredSessionView } from './sessionExtensionViewModel';

export const SESSION_VIEW_RETAIN_MS = 180_000;
export const SessionGuestKind = {
  Trajectory: BuiltinSessionViewId.Trajectory,
  Context: DSH_CONTEXT_PLUGIN,
  Extension: 'extension',
} as const;
type SessionGuestKind = typeof SessionGuestKind[keyof typeof SessionGuestKind];

export interface SessionViewOwner {
  sessionId: string;
  dshSessionId: string;
  accountGeneration: number;
  permissionPreset?: DshPermissionPreset | null;
}

export interface SessionViewAccess {
  owner: SessionViewOwner;
  nativeChat: boolean;
  canOpenWorkbench: boolean;
  trajectory: boolean;
  catalog: SessionExtensionCatalogSnapshot;
}

export interface SessionGuest {
  kind: SessionGuestKind;
  view: string;
  mountedAt: number;
  fingerprint?: string;
  expiresAt?: number;
  prewarm?: boolean;
}

export interface SessionViewSelection {
  owner: SessionViewOwner;
  id: string;
  guests: SessionGuest[];
}

// A longer binding cannot be scoped by the sandboxed preload. Never warm a full client.
export function isSessionViewBinding(id: string | null): boolean {
  return !!id && id.length <= 256;
}

function resolveGuest(view: string, access: SessionViewAccess): Omit<SessionGuest, 'mountedAt'> | undefined {
  if (view === BuiltinSessionViewId.Chat) return;
  if (view === BuiltinSessionViewId.Trajectory) {
    return access.trajectory ? { kind: SessionGuestKind.Trajectory, view } : undefined;
  }
  const { catalog } = access;
  if (catalog.provisional || !catalog.pluginsFingerprint) return;
  if (!catalog.items.some(entry => entry.id === view && isRegisteredSessionView(entry))) return;
  const fingerprint = catalog.pluginsFingerprint;
  if (isDshContextView(view)) {
    return { kind: SessionGuestKind.Context, view, fingerprint };
  }
  return { kind: SessionGuestKind.Extension, view, fingerprint };
}

// Apply revocations during render. The owner is an identity, not just a session
// id: switching A → B → A must never resurrect the first document.
export function currentSessionView(
  selection: SessionViewSelection | undefined,
  access: SessionViewAccess | undefined,
  now: number,
): SessionViewSelection | undefined {
  if (!selection || !access || selection.owner !== access.owner) return;
  const guests = selection.guests.filter(guest => {
    if (guest.expiresAt !== undefined && guest.expiresAt <= now) return false;
    if (guest.prewarm && !access.canOpenWorkbench) return false;
    const allowed = resolveGuest(guest.view, access);
    return allowed?.kind === guest.kind && allowed.fingerprint === guest.fingerprint;
  });
  if (!guests.length) return;
  if (guests.length === selection.guests.length) return selection;
  const id = guests.some(guest => guest.view === selection.id) ? selection.id : BuiltinSessionViewId.Chat;
  return { ...selection, guests, id };
}

export function selectSessionView(
  previous: SessionViewSelection | undefined,
  access: SessionViewAccess | undefined,
  view: string,
  now: number,
  prewarm = false,
): SessionViewSelection | undefined {
  if (!access || !isSessionViewBinding(access.owner.dshSessionId)) return;
  const current = currentSessionView(previous, access, now);
  const guests = current?.guests ?? [];
  const target = resolveGuest(view, access);
  // A delayed idle timer must not let React reuse an already expired document.
  const existing = guests.find(item => item.kind === target?.kind);
  const guest = target && { ...target, mountedAt: existing?.mountedAt ?? now };
  const { owner, nativeChat } = access;
  const chat = BuiltinSessionViewId.Chat;
  if (prewarm) {
    if (!nativeChat || !access.canOpenWorkbench || !guest || guest.kind === SessionGuestKind.Extension
      || existing || guests.some(item => item.kind === SessionGuestKind.Extension)) return current;
    // Never navigate a visible context guest merely by hovering over fleet.
    return {
      owner, id: current?.id ?? chat,
      guests: [...guests, { ...guest, prewarm: true, expiresAt: now + SESSION_VIEW_RETAIN_MS }],
    };
  }
  if (!guest && view !== chat) return current;
  if (current?.id === view) return current;
  // Compatibility mode keeps its last extension mounted while in chat.
  if (!nativeChat) return { owner, id: view, guests: guest ? [guest] : guests };
  if (guest?.kind === SessionGuestKind.Extension) return { owner, id: view, guests: [guest] };

  // Keep DOM order stable. Moving a mounted <webview> can destroy its document.
  const next = guests.filter(item => item.kind !== SessionGuestKind.Extension).map(item => {
    if (item.kind === guest?.kind) return guest;
    return item.expiresAt !== undefined ? item : { ...item, expiresAt: now + SESSION_VIEW_RETAIN_MS };
  });
  if (guest && !next.includes(guest)) next.push(guest);
  return next.length ? { owner, id: view, guests: next } : undefined;
}
