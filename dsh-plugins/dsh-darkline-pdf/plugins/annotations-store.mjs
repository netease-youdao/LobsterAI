import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { sanitizeNormalizedRects } from './citation.mjs';

const VALID_COLORS = new Set(['yellow', 'green', 'blue', 'red', 'purple']);
const VALID_AUTHORS = new Set(['user', 'agent']);
const MAX_ANNOTATIONS_PER_FILE = 1_000;

function canonicalKey(filePath) {
  try {
    return fs.realpathSync(filePath);
  } catch {
    return path.resolve(filePath);
  }
}

function sanitizeAnnotationItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  const page = Number(raw.page);
  if (!id || !Number.isInteger(page) || page < 1) return null;

  const color = VALID_COLORS.has(raw.color) ? raw.color : 'yellow';
  const author = VALID_AUTHORS.has(raw.author) ? raw.author : 'user';
  const quote = typeof raw.quote === 'string' ? raw.quote.slice(0, 4_000) : '';
  const note = typeof raw.note === 'string' && raw.note.trim() ? raw.note.trim().slice(0, 8_000) : undefined;
  const rects = sanitizeNormalizedRects(raw.rects);
  const createdAt = typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now();
  const updatedAt = typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : createdAt;

  return {
    id,
    page,
    color,
    quote,
    ...(note ? { note } : {}),
    rects,
    author,
    createdAt,
    updatedAt,
  };
}

export class AnnotationsStore {
  constructor(dirPath) {
    this.dirPath = dirPath;
  }

  storageFileFor(filePath) {
    const hash = createHash('sha256').update(canonicalKey(filePath)).digest('hex');
    return path.join(this.dirPath, `${hash}.json`);
  }

  load(filePath) {
    const target = this.storageFileFor(filePath);
    if (!fs.existsSync(target)) return { filePath, updatedAt: 0, annotations: [] };
    try {
      const raw = JSON.parse(fs.readFileSync(target, 'utf8'));
      const list = Array.isArray(raw.annotations)
        ? raw.annotations.map(sanitizeAnnotationItem).filter(Boolean).slice(0, MAX_ANNOTATIONS_PER_FILE)
        : [];
      return {
        filePath,
        updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : 0,
        annotations: list,
      };
    } catch {
      return { filePath, updatedAt: 0, annotations: [] };
    }
  }

  save(filePath, items) {
    const sanitized = (Array.isArray(items) ? items : [])
      .map(sanitizeAnnotationItem)
      .filter(Boolean)
      .slice(0, MAX_ANNOTATIONS_PER_FILE);
    const doc = { filePath, updatedAt: Date.now(), annotations: sanitized };
    fs.mkdirSync(this.dirPath, { recursive: true });
    const target = this.storageFileFor(filePath);
    const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(doc, null, 2) + '\n', 'utf8');
    fs.renameSync(temp, target);
    return doc;
  }
}
