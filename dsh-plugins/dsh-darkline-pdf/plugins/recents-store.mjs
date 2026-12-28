import fs from 'node:fs';
import path from 'node:path';

const MAX_RECENTS = 12;

function sanitizeEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const filePath = typeof raw.filePath === 'string' ? path.resolve(raw.filePath.trim()) : '';
  if (!filePath || !filePath.toLowerCase().endsWith('.pdf')) return null;
  const fileName = typeof raw.fileName === 'string' && raw.fileName.trim()
    ? raw.fileName.trim()
    : path.basename(filePath);
  const folderName = typeof raw.folderName === 'string' && raw.folderName.trim()
    ? raw.folderName.trim()
    : path.basename(path.dirname(filePath)) || path.dirname(filePath);
  const pageCount = Number.isInteger(raw.pageCount) && raw.pageCount > 0 ? raw.pageCount : undefined;
  const fileSize = typeof raw.fileSize === 'number' && Number.isFinite(raw.fileSize) && raw.fileSize >= 0
    ? raw.fileSize
    : undefined;
  const openedAt = typeof raw.openedAt === 'number' && Number.isFinite(raw.openedAt)
    ? raw.openedAt
    : Date.now();
  return {
    filePath,
    fileName,
    folderName,
    ...(pageCount !== undefined ? { pageCount } : {}),
    ...(fileSize !== undefined ? { fileSize } : {}),
    openedAt,
  };
}

export class RecentsStore {
  constructor(dataDir) {
    this.filePath = path.join(dataDir, 'recents.json');
  }

  readRaw() {
    try {
      if (!fs.existsSync(this.filePath)) return [];
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      if (!Array.isArray(parsed)) return [];
      return parsed.map(sanitizeEntry).filter(Boolean);
    } catch {
      return [];
    }
  }

  writeRaw(entries) {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(entries.slice(0, MAX_RECENTS), null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  list() {
    const entries = this.readRaw().filter(entry => {
      try {
        return fs.existsSync(entry.filePath) && fs.statSync(entry.filePath).isFile();
      } catch {
        return false;
      }
    });
    return entries.sort((a, b) => b.openedAt - a.openedAt).slice(0, MAX_RECENTS);
  }

  touch(targetFilePath, meta = {}) {
    const normalized = path.resolve(targetFilePath);
    const existing = this.readRaw().filter(e => e.filePath !== normalized);
    let fileSize = meta.fileSize;
    if (fileSize === undefined) {
      try {
        fileSize = fs.statSync(normalized).size;
      } catch {
        // Ignore stat error
      }
    }
    const entry = sanitizeEntry({
      filePath: normalized,
      fileName: path.basename(normalized),
      folderName: path.basename(path.dirname(normalized)) || path.dirname(normalized),
      pageCount: meta.pageCount,
      fileSize,
      openedAt: Date.now(),
    });
    if (!entry) return this.list();
    const next = [entry, ...existing].slice(0, MAX_RECENTS);
    try {
      this.writeRaw(next);
    } catch {
      // Best-effort persistence
    }
    return next;
  }

  remove(targetFilePath) {
    const normalized = path.resolve(targetFilePath);
    const next = this.readRaw().filter(e => e.filePath !== normalized);
    try {
      this.writeRaw(next);
    } catch {
      // Best-effort persistence
    }
    return this.list();
  }
}
