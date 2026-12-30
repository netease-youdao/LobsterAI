import { ViewCard } from '../../../shared/dshEngine/viewCard';

type Data = Record<string, unknown>;
const record = (value: unknown): value is Data => !!value && typeof value === 'object' && !Array.isArray(value);
const label = (value: unknown) => typeof value === 'string' ? value.trim().slice(0, 512) : '';

function find(node: unknown, action: string, depth = 0): Data | undefined {
  if (!record(node) || depth > 24) return;
  if (node.id === action) return node;
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      const match = find(child, action, depth + 1);
      if (match) return match;
    }
  }
}

// Summarize only replies admitted through PreviewCard. Ordinary typed JSON,
// even if it looks like an answer, must remain visible as written.
export function viewAnswer(text: string, request: unknown, t: (key: string) => string) {
  if (typeof request !== 'string' || !request.startsWith(ViewCard.RequestPrefix) || text.length > 65_536) return;
  let data: unknown;
  try { data = JSON.parse(text); } catch { return; }
  if (!record(data) || data.kind !== ViewCard.Answer || data.tool !== ViewCard.Tool
    || !Array.isArray(data.views) || !Array.isArray(data.answers) || data.views.length !== 1 || data.answers.length !== 1) return;
  const [card] = data.views;
  const [answer] = data.answers;
  if (!record(card) || !record(answer) || !record(answer.values) || typeof card.id !== 'string'
    || card.id !== answer.id || request !== ViewCard.RequestPrefix + card.id || typeof answer.action !== 'string') return;
  const node = find(card.view, answer.action);
  if (!node) return;
  const values = answer.values;
  let summary = t(values.canceled ? 'dshViewCancelled' : 'dshViewSubmitted');
  if (typeof values.confirmed === 'boolean') {
    summary = values.confirmed ? label(node.confirmLabel) || t('dshViewConfirmed')
      : label(node.cancelLabel) || t('dshViewDeclined');
  } else if (Array.isArray(values.selected)) {
    summary = values.selected.map(label).filter(Boolean).join(', ') || summary;
  } else if (record(values.fields) && Array.isArray(node.fields)) {
    const fields = values.fields;
    const items = node.fields.filter(record).map(field => {
      const value = typeof field.id === 'string' && !field.readOnly ? label(fields[field.id]) : '';
      return value ? [label(field.label) || label(field.id), value].join(' ') : '';
    });
    summary = items.filter(Boolean).join(' · ') || summary;
  }
  return [label(card.title), summary].filter(Boolean).join(' · ');
}
