import { closeSync, openSync, readSync, existsSync, statSync } from 'node:fs';

/**
 * Read-only VPK (v1/v2) directory reader. Only the file tree is parsed up front,
 * file data is read on demand, so even multi-gigabyte archives cost nothing to open.
 */
export interface VpkEntry {
  /** lowercase path with extension, forward slashes */
  path: string;
  archive: number;
  offset: number;
  length: number;
  preloadBytes: number;
  /** absolute offset of the preload bytes inside the _dir file */
  preloadAt: number;
}

const EMBEDDED = 0x7fff;

export class VpkArchive {
  readonly entries = new Map<string, VpkEntry>();
  private base = '';
  private dataStart = 0;

  constructor(readonly dirPath: string, keep: (path: string) => boolean = () => true) {
    this.base = dirPath.replace(/_dir\.vpk$/i, '');
    const fd = openSync(dirPath, 'r');
    try {
      const head = Buffer.alloc(28);
      readSync(fd, head, 0, 28, 0);
      if (head.readUInt32LE(0) !== 0x55aa1234) throw new Error('not a VPK file');
      const version = head.readUInt32LE(4);
      if (version !== 1 && version !== 2) throw new Error(`unsupported VPK version ${version}`);
      const treeSize = head.readUInt32LE(8);
      const headerSize = version === 1 ? 12 : 28;
      this.dataStart = headerSize + treeSize;
      const tree = Buffer.alloc(treeSize);
      readSync(fd, tree, 0, treeSize, headerSize);
      this.parseTree(tree, headerSize, keep);
    } finally {
      closeSync(fd);
    }
  }

  private parseTree(buf: Buffer, treeAt: number, keep: (p: string) => boolean): void {
    let p = 0;
    const str = (): string => {
      const end = buf.indexOf(0, p);
      const s = buf.toString('latin1', p, end < 0 ? buf.length : end);
      p = (end < 0 ? buf.length : end) + 1;
      return s;
    };
    for (;;) {
      if (p >= buf.length) return;
      const ext = str();
      if (ext === '') return;
      for (;;) {
        const dir = str();
        if (dir === '') break;
        for (;;) {
          const name = str();
          if (name === '') break;
          if (p + 18 > buf.length) return;
          const preloadBytes = buf.readUInt16LE(p + 4);
          const archive = buf.readUInt16LE(p + 6);
          const offset = buf.readUInt32LE(p + 8);
          const length = buf.readUInt32LE(p + 12);
          const preloadAt = treeAt + p + 18;
          p += 18 + preloadBytes;
          const path = `${dir === ' ' ? '' : `${dir}/`}${name}${ext === ' ' ? '' : `.${ext}`}`.toLowerCase().replace(/\\/g, '/');
          if (!keep(path)) continue;
          this.entries.set(path, { path, archive, offset, length, preloadBytes, preloadAt });
        }
      }
    }
  }

  private archivePath(i: number): string {
    return `${this.base}_${String(i).padStart(3, '0')}.vpk`;
  }

  has(path: string): boolean {
    return this.entries.has(path.toLowerCase());
  }

  /** Reads up to `maxBytes` of a file. Returns null when it does not exist or cannot be read. */
  read(path: string, maxBytes = Infinity): Buffer | null {
    const e = this.entries.get(path.toLowerCase());
    if (!e) return null;
    const total = e.preloadBytes + e.length;
    const want = Math.min(total, maxBytes);
    const out = Buffer.alloc(want);
    let filled = 0;
    try {
      if (e.preloadBytes > 0) {
        const fd = openSync(this.dirPath, 'r');
        try {
          const n = Math.min(e.preloadBytes, want);
          readSync(fd, out, 0, n, e.preloadAt);
          filled = n;
        } finally {
          closeSync(fd);
        }
      }
      if (filled < want && e.length > 0) {
        const file = e.archive === EMBEDDED ? this.dirPath : this.archivePath(e.archive);
        const at = (e.archive === EMBEDDED ? this.dataStart : 0) + e.offset;
        const fd = openSync(file, 'r');
        try {
          readSync(fd, out, filled, want - filled, at);
        } finally {
          closeSync(fd);
        }
      }
    } catch {
      return null;
    }
    return out;
  }
}

export const fileSize = (p: string): number => {
  try {
    return statSync(p).size;
  } catch {
    return 0;
  }
};
export const fileExists = (p: string): boolean => existsSync(p);
