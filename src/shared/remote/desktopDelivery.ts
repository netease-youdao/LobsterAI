export const DesktopDeliveryAction = {
  List: 'list', Send: 'send',
} as const;

export const DesktopDeliveryState = {
  Available: 'available', Missing: 'missing', Changed: 'changed', Restricted: 'restricted',
  Queued: 'queued', Published: 'published', Busy: 'busy', Unavailable: 'unavailable',
  Retrying: 'retrying', Failed: 'failed',
} as const;
export type DesktopDeliveryState = typeof DesktopDeliveryState[keyof typeof DesktopDeliveryState];

export type DesktopDeliveryRequest = { expectedAccountEpoch: string } & (
  | { action: typeof DesktopDeliveryAction.List; sessionId: string; after?: string }
  | { action: typeof DesktopDeliveryAction.Send; sessionId: string; ticket: string }
);

export interface DesktopDeliveryItem {
  id: string;
  name: string;
  size: number;
  location?: string;
  state: DesktopDeliveryState;
  ticket?: string;
  reason?: string;
}

export interface DesktopDeliveryResult {
  state: DesktopDeliveryState;
  items?: DesktopDeliveryItem[];
  next?: string;
}
