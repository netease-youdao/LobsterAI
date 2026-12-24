import { z } from 'zod';

import { NATIVE_SLIDE_LIMIT } from '../../src/shared/pptCreation/authoring';
import { contained, type Contents, fits } from './layout';
import type { FrameTransform } from './nativeDeck';
import { Kind, type TableCapacity } from './plan';
import { displayInSlot } from './templateDisplay';
import { bounds, fitCanvas, mappedText } from './templateGeometry';
import { inspectTemplate, requireTemplateCanvas, Slot, type TemplateInspection, type TemplateSlot } from './templateInventory';

const role = z.string().regex(/^(?:[a-z][a-z0-9-]{0,47})$/);
const secondImage = 'image-2';
const layout = z.strictObject({
  kind: z.enum(Kind), from: z.int().positive(), slots: z.record(role, z.string().regex(/^\d+(?:@[1-9]\d*)?$/)),
  numbered: z.boolean().default(true),
});
const mapping = z.strictObject({
  sha256: z.string().regex(/^[a-f0-9]{64}$/), reviewed: z.literal(true), allowDefaults: z.boolean().default(false),
  keep: z.array(z.string().regex(/^[MLS][1-9]\d*\/\d+(?:@[1-9]\d*)?$/)).max(500).default([]),
  decorations: z.boolean().default(false),
  layouts: z.array(layout).min(1).max(100),
});
type Layout = z.infer<typeof layout>;
interface Donor extends Layout { fields: Map<string, TemplateSlot> }

function fitFrame(frame: Contents, donor: Donor, allowDefaults: boolean, format: (s: string) => string,
  canvas: TemplateInspection['inventory'], extra: Record<string, string>, keep: Set<string>, imageFrame?: string): Contents | string {
  const text: Contents['text'] = [];
  for (const item of frame.text) {
    if (!donor.numbered && item.name === 'page-number') continue;
    const slot = donor.fields.get(item.name);
    if (!slot && allowDefaults) { text.push(item); continue; }
    if (!slot?.style) return 'missing text slot ' + item.name;
    const mapped = mappedText(item, slot, canvas);
    if (!mapped) return item.name + ' exceeds its text area or font limit';
    text.push(mapped);
  }
  for (const [id, pattern] of Object.entries(extra)) {
    const slot = canvas.pages[donor.from - 1].slots.find(s => s.id === id);
    if (!slot?.style || slot.readonly || keep.has(slot.token) || frame.text.some(item => (donor.numbered || item.name !== 'page-number') && donor.slots[item.name] === id)) {
      return 'missing, protected or already assigned field ' + id;
    }
    const mapped = mappedText({ ...text[0], name: 'field-' + id, pattern, value: format(pattern) }, slot, canvas);
    if (!mapped) return 'field ' + id + ' exceeds its text area or font limit';
    text.push(mapped);
  }
  const result: Contents = { ...frame, text };
  const scale = Math.min(canvas.width / 960, canvas.height / 540);
  if (frame.table) {
    const donorTable = donor.fields.get(Slot.Table);
    if (donorTable?.columns !== frame.table.rows[0].length || donorTable.rows! < frame.table.rows.length - 1) {
      return 'table needs ' + (frame.table.rows.length - 1) + ' rows and ' + frame.table.rows[0].length + ' columns';
    }
    const box = bounds(donorTable);
    const weights = frame.table.weights.map(width => width * box.w / frame.table!.box.w);
    const rowHeight = box.h / (donorTable.rows! + 1);
    box.h = rowHeight * frame.table.rows.length;
    const size = [frame.table.size, 18 * scale, 16 * scale, 14 * scale].filter(s => s <= frame.table!.size).find(s => frame.table!.rows.every(row =>
      row.every((cell, col) => fits(format(cell), s, weights[col] - 26, rowHeight - 7))));
    if (!size) return 'table text exceeds the available cells';
    result.table = { ...frame.table, box, weights, size };
  }
  if (frame.photo) {
    let image = donor.fields.get(Slot.Image);
    if (imageFrame) {
      const page = canvas.pages[donor.from - 1];
      const candidate = page.frames.find(f => f.id === imageFrame);
      const label = candidate && page.slots.find(s => s.id === candidate.label);
      if (!candidate || keep.has(candidate.token) || !label || keep.has(label.token) || extra[label.id] !== undefined
        || frame.text.some(item => donor.slots[item.name] === label.id)) return 'missing, protected or occupied picture frame';
      image = page.slots.find(s => s.id === candidate.id);
    }
    if (!image) return 'missing image slot';
    result.photo = { ...frame.photo, box: contained(frame.photo.image, bounds(image)) };
  }
  if (frame.companion) {
    const image = donor.fields.get(secondImage);
    if (!image) return 'missing image-2 slot for comparison';
    result.companion = { ...frame.companion, box: contained(frame.companion.image, bounds(image)) };
  }
  if (frame.chart) {
    const chart = donor.fields.get(Slot.Chart);
    if (!chart || chart.width! < 380 * scale || chart.height! < 185 * scale) return 'missing or undersized chart area';
    result.chart = { ...frame.chart, box: bounds(chart) };
  }
  return result;
}

const inlinePlan = z.object({
  template: mapping.omit({ layouts: true, allowDefaults: true }),
  pages: z.array(z.object({
    kind: z.enum(Kind), templatePage: z.int().positive(), titleSlot: z.string().optional(),
  })).min(1).max(NATIVE_SLIDE_LIMIT),
});

/** The caller reviews the digest and fixed artwork. Infer only unambiguous destinations,
 * never carry example values or match on customer text. A full profile remains available. */
export function bindTemplate(bytes: Uint8Array, input: unknown) {
  const source = inspectTemplate(bytes);
  const parsed = inlinePlan.safeParse(input);
  if (!parsed.success) throw new Error('Provide reviewed template settings and templatePage for each slide, or use --profile.');
  const { template, pages } = parsed.data;
  const layouts = pages.map(({ kind, templatePage: from, titleSlot }) => {
    const page = source.inventory.pages[from - 1];
    const title = titleSlot ?? page?.suggestedTitle;
    if (!page || !title) throw new Error('Choose a visible title slot on template page ' + from);
    const slots: Record<string, string> = { title };
    // Only auto-bind unique, named text boxes. Ordinary boxes are addressed through fields.
    for (const s of page.slots) {
      if (!s.style || !s.role || !role.safeParse(s.role).success || s.role === 'title' || s.id === title
        || s.readonly || template.keep.includes(s.token) || page.slots.some(other => other !== s && other.role === s.role)) continue;
      slots[s.role] = s.id;
    }
    for (const field of [Slot.Chart, Slot.Table, Slot.Image]) {
      const candidates = page.slots.filter(s => s.role === field && !s.readonly && !template.keep.includes(s.token));
      if (candidates.length === 1) slots[field] = candidates[0].id;
    }
    return { kind, from, slots, numbered: false };
  });
  const { template: _settings, ...plan } = input as Record<string, unknown>;
  const clean = (plan.pages as Record<string, unknown>[]).map(({ titleSlot: _title, ...p }) => p);
  for (const rule of layouts) {
    if (layouts.some(l => l.kind === rule.kind && l.from === rule.from && l.slots.title !== rule.slots.title)) {
      throw new Error('Use a consistent title slot for each layout.');
    }
  }
  return { plan: { ...plan, pages: clean }, template: mapTemplate(source, { ...template, layouts }) };
}

export function prepareTemplate(bytes: Uint8Array, recipe: unknown) {
  return mapTemplate(inspectTemplate(bytes), recipe);
}

function mapTemplate(source: TemplateInspection, recipe: unknown) {
  requireTemplateCanvas(source);
  const profile = mapping.parse(recipe);
  const { inventory } = source;
  if (inventory.sha256 !== profile.sha256) throw new Error('The template changed after review. Inspect it again.');
  // Preserved backgrounds accumulate as layouts are used. Only the caller's
  // protected slots should prevent reusing a reviewed frame on another slide.
  const protectedSlots = new Set(profile.keep);
  const keep = new Set(protectedSlots);
  const valid = new Set([...inventory.audit.backgrounds, ...inventory.decorations.map(d => d.token), ...inventory.pages.filter(p => !p.hidden).flatMap(p => p.slots.map(s => s.token))]);
  for (const token of keep) if (!valid.has(token)) throw new Error('Unknown protected template object.');
  const layouts: Donor[] = profile.layouts.map(rule => {
    const page = inventory.pages[rule.from - 1];
    if (!page || page.hidden || !Object.keys(rule.slots).length || new Set(Object.values(rule.slots)).size !== Object.keys(rule.slots).length) {
      throw new Error('Choose a visible donor with separate slots.');
    }
    const fields = new Map<string, TemplateSlot>();
    for (const [name, id] of Object.entries(rule.slots)) {
      const slot = page.slots.find(s => s.id === id);
      const picture = name === Slot.Image || name === secondImage;
      if (!slot || slot.readonly || keep.has(slot.token) || (picture ? slot.role !== Slot.Image || !slot.ratio
        : slot.columns || slot.ratio || slot.role === Slot.Chart ? slot.role !== name : !slot.style)) {
        throw new Error('The requested slot is protected, ambiguous or incompatible: ' + name);
      }
      fields.set(name, slot);
    }
    return { ...rule, fields };
  });
  const capacity: TableCapacity = page => {
    const options = layouts.filter(rule => rule.kind === Kind.Table && (!page.templatePage || rule.from === page.templatePage)).map(rule => rule.fields.get(Slot.Table));
    if (!options.length && profile.allowDefaults) return;
    const counts = options.filter(slot => slot?.columns === page.rows[0].length).map(slot => slot!.rows ?? 0);
    if (!counts.length) throw new Error('No template table with ' + page.rows[0].length + ' columns.');
    return Math.max(...counts);
  };
  const selected = new Map<number, number>();
  const painted = new Map<number, Set<string>>();
  const transform: FrameTransform = (original, index, plan) => {
    const frame = fitCanvas(original, inventory);
    const page = plan.pages[index];
    const { kind, templatePage, fields, display } = page;
    const imageFrame = page.kind === Kind.Section ? page.image?.frame : undefined;
    const candidates = layouts.filter(l => l.kind === kind && (!templatePage || l.from === templatePage));
    if (!candidates.length && !templatePage && profile.allowDefaults) return frame;
    const reasons: string[] = [];
    const score = (d: Donor) => (d.fields.get(Slot.Table)?.rows ?? 0) - d.fields.size / 100;
    for (const donor of candidates.sort((a, b) => score(a) - score(b))) {
      let result = fitFrame(frame, donor, profile.allowDefaults, plan.format, inventory, fields ?? {}, protectedSlots, imageFrame);
      if (typeof result === 'string') {
        reasons.push('template page ' + donor.from + ' — ' + result);
        continue;
      }
      if (display) {
        const slot = inventory.pages[donor.from - 1].slots.find(s => s.id === display.slot);
        if (!slot?.style || slot.readonly || keep.has(slot.token) || result.text.some(t => donor.slots[t.name] === display.slot)) {
          throw new Error('Choose one unused, editable text box for display on slide ' + (index + 1));
        }
        result = displayInSlot(result, display, slot, Math.min(inventory.width / 960, inventory.height / 540), plan.format);
        if (typeof result === 'string') {
          reasons.push('template page ' + donor.from + ' — ' + result);
          continue;
        }
      }
      if (profile.decorations) {
        for (const token of inventory.pages[donor.from - 1].staticShapes) keep.add(token);
        const ids = result.text.map(t => donor.slots[t.name]).filter(Boolean);
        painted.set(index + 1, new Set([...ids, ...Object.keys(fields ?? {}), ...(display ? [display.slot] : [])]));
      }
      selected.set(index + 1, donor.from);
      return result;
    }
    const details = reasons.length ? reasons.slice(0, 5).join(' / ') : 'missing layout for ' + kind;
    throw new Error('No compatible template slots for slide ' + (index + 1) + '. ' + details);
  };
  transform.canvas = { width: inventory.width, height: inventory.height };
  return { source, keep, capacity, transform, selected, painted };
}

export type PreparedTemplate = ReturnType<typeof prepareTemplate>;
