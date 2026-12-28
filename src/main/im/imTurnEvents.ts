import { EventEmitter } from 'node:events';

import type { CoworkRuntimeEvents } from '../libs/agentEngine/types';

const turnEvents = [
  'message', 'messageUpdate', 'permissionRequest', 'permissionResolved',
  'complete', 'error', 'sessionStopped', 'runTermination',
] as const satisfies readonly (keyof CoworkRuntimeEvents)[];

type TurnEvent = typeof turnEvents[number];
export interface ImTurnEvents {
  on<K extends TurnEvent>(event: K, listener: CoworkRuntimeEvents[K]): void;
  off<K extends TurnEvent>(event: K, listener: CoworkRuntimeEvents[K]): void;
}

/** Share one runtime listener per event across all concurrent IM conversations. */
export class ImTurnEventRouter {
  private readonly sessions = new Map<string, Set<EventEmitter>>();
  private readonly unsubscribe: Array<() => void> = [];

  constructor(private readonly runtime: ImTurnEvents) {}

  open(sessionId: string) {
    if (!this.sessions.size) {
      for (const event of turnEvents) {
        const forward = (id: string, ...args: unknown[]) => {
          const targets = this.sessions.get(id);
          if (!targets) return;
          for (const target of targets) {
            // A completed turn can still be unwinding when the runtime emits another error.
            if (target.listenerCount(event)) target.emit(event, id, ...args);
          }
        };
        this.runtime.on(event, forward);
        this.unsubscribe.push(() => this.runtime.off(event, forward));
      }
    }

    const events = new EventEmitter();
    const group = this.sessions.get(sessionId) ?? new Set<EventEmitter>();
    group.add(events);
    this.sessions.set(sessionId, group);
    const close = () => {
      if (!group.delete(events)) return;
      events.removeAllListeners();
      if (!group.size) this.sessions.delete(sessionId);
      if (!this.sessions.size) {
        for (const remove of this.unsubscribe.splice(0)) remove();
      }
    };
    return { events, close };
  }
}
