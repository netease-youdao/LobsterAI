import { ViewCard } from '../../../shared/dshEngine/viewCard';
import type { PreviewActions } from './previewTransport';

export const CardRoute = '/api/deep-view';
export const CardOperation = { Pending: 'pending', Dismiss: 'dismiss', Reply: 'reply' } as const;

interface PendingView {
  id: string;
  callId?: string;
  title: string;
  view: Record<string, unknown>;
}

const allowed = new Set<string>(Object.values(CardOperation));
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 256 && !value.includes('\0');
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

export function validCardOperation(input: unknown) {
  if (!record(input) || !identifier(input.sessionId) || typeof input.op !== 'string' || !allowed.has(input.op)) return false;
  if (input.op !== CardOperation.Reply) return Object.keys(input).length === 2;
  return identifier(input.viewId) && identifier(input.action) && record(input.values)
    && Object.keys(input).length === 5;
}

const CardNode = {
  Confirm: 'confirm', Form: 'form', Options: 'options', Submit: 'submit',
  Number: 'number', Slider: 'slider', Toggle: 'toggle', Choice: 'choice',
} as const;
type Node = Record<string, unknown>;
const records = (value: unknown): Node[] => Array.isArray(value) ? value.filter(record) : [];
const only = (values: Node, key?: string) => Object.keys(values).every(name => name === 'inputs' || name === key);

function validInput(node: Node, value: unknown): boolean {
  switch (node.type) {
    case CardNode.Toggle:
      return typeof value === 'boolean';
    case CardNode.Choice:
      return records(node.options).some(option => (option.value ?? option.label) === value);
    case CardNode.Slider:
    case CardNode.Number:
      return typeof value === 'number' && Number.isFinite(value)
        && (typeof node.min !== 'number' || value >= node.min) && (typeof node.max !== 'number' || value <= node.max);
    default:
      return false;
  }
}

function validAnswer(node: Node, values: Node): boolean {
  switch (node.type) {
    case CardNode.Submit:
      return only(values);
    case CardNode.Confirm:
      return only(values, 'confirmed') && typeof values.confirmed === 'boolean';
    case CardNode.Options: {
      const selected = values.selected;
      const options = new Set(records(node.options).map(option => option.label));
      return only(values, 'selected') && Array.isArray(selected) && selected.length > 0
        && (node.multi === true || selected.length === 1) && new Set(selected).size === selected.length
        && selected.every(value => typeof value === 'string' && options.has(value));
    }
    case CardNode.Form: {
      if (values.canceled === true) return only(values, 'canceled') && typeof node.cancelLabel === 'string';
      const fields = records(node.fields);
      return only(values, 'fields') && record(values.fields)
        && Object.entries(values.fields).every(([key, value]) => {
          const field = fields.find(item => item.id === key);
          return !!field && typeof value === 'string' && value.length <= 2000
            && (!field.readOnly || (field.value ?? '') === value);
        });
    }
    default:
      return false;
  }
}

export function validCardAnswer(view: Node, action: string, values: Node): boolean {
  const nodes = new Map<string, Node>();
  const visit = (node: Node, depth: number): boolean => {
    if (depth > 24) return false;
    if (identifier(node.id)) {
      if (nodes.has(node.id)) return false;
      nodes.set(node.id, node);
    }
    return records(node.children).every(child => visit(child, depth + 1));
  };
  if (!visit(view, 0)) return false;
  const target = nodes.get(action);
  if (!target || !validAnswer(target, values)) return false;
  if (values.inputs === undefined) return true;
  return record(values.inputs) && Object.entries(values.inputs).every(([key, value]) => {
    const input = nodes.get(key);
    return !!input && validInput(input, value);
  });
}

// Deep View 0.1 sends answers straight to agent.followup. Only the read and
// dismiss operations may reach that route. Resolve the original card on the
// Host and submit the answer through the same Cowork path as a typed message.
export class PreviewCard {
  private readonly answering = new Set<string>();

  async handle(
    request: Request,
    forward: (replacement?: Request) => Promise<Response>,
    actions: PreviewActions | undefined,
    current: (id: string) => boolean,
  ) {
    const denied = () => new Response(null, { status: 403 });
    const body = await request.clone().json().catch((): null => null);
    if (!actions || !validCardOperation(body) || !current(body.sessionId)) return denied();
    const { sessionId, viewId, action, values, op } = body;
    if (op !== CardOperation.Reply) {
      if (op === CardOperation.Dismiss && this.answering.has(sessionId)) return denied();
      const response = await forward();
      return current(sessionId) ? response : denied();
    }
    if (this.answering.has(sessionId)) return denied();
    this.answering.add(sessionId);
    try {
      const headers = new Headers(request.headers);
      headers.delete('content-length');
      const pending = await forward(new Request(request, {
        headers, body: JSON.stringify({ op: CardOperation.Pending, sessionId }),
      }));
      const response = await pending.json();
      const card: PendingView | undefined = response?.ok ? response.value : undefined;
      if (!card || !current(sessionId) || card.id !== viewId || !/^[\w.-]{1,128}$/.test(card.id)
        || !record(card.view) || !validCardAnswer(card.view, action, values)) return denied();
      const text = JSON.stringify({
        kind: ViewCard.Answer, tool: ViewCard.Tool, callId: card.callId ?? card.id,
        views: [{ id: card.id, title: card.title, view: card.view }],
        answers: [{ id: card.id, action, values }],
      });
      if (text.length > 65_536) return denied();
      await actions.prompt({ sessionId, requestId: ViewCard.RequestPrefix + card.id, content: [{ type: 'text', text }] }, false);
      return current(sessionId) ? Response.json({ ok: true, value: true }) : denied();
    } catch {
      return denied();
    } finally {
      this.answering.delete(sessionId);
    }
  }
}
