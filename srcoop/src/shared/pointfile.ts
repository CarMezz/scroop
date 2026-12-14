import type { V3 } from './types';

/** Parses a vbsp leak file (`.lin` / `.pts`): one `x y z` point per line, Source coordinates. */
export function parsePointfile(text: string): V3[] {
  const out: V3[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.trim().split(/[\s,]+/).map(Number);
    if (m.length >= 3 && m.slice(0, 3).every((n) => Number.isFinite(n))) out.push([m[0], m[1], m[2]]);
  }
  return out;
}
