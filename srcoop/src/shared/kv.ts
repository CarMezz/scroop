/** Minimal Valve KeyValues reader (enough for gameinfo.txt and .vmt files). */
export type KvValue = string | KvPair[];
export type KvPair = [string, KvValue];

export function parseKv(text: string): KvPair[] {
  let i = 0;
  const n = text.length;

  const skipWs = (): void => {
    for (;;) {
      while (i < n && /\s/.test(text[i])) i++;
      if (text[i] === '/' && text[i + 1] === '/') {
        while (i < n && text[i] !== '\n') i++;
      } else break;
    }
  };

  const token = (): string | null => {
    skipWs();
    if (i >= n) return null;
    const c = text[i];
    if (c === '{' || c === '}') {
      i++;
      return c;
    }
    if (c === '"') {
      i++;
      let out = '';
      while (i < n && text[i] !== '"') {
        if (text[i] === '\\' && i + 1 < n && (text[i + 1] === '"' || text[i + 1] === 'n' || text[i + 1] === 't')) {
          out += text[i + 1] === 'n' ? '\n' : text[i + 1] === 't' ? '\t' : '"';
          i += 2;
        } else out += text[i++];
      }
      i++;
      return out;
    }
    let out = '';
    while (i < n && !/[\s{}"]/.test(text[i])) out += text[i++];
    return out;
  };

  const block = (): KvPair[] => {
    const pairs: KvPair[] = [];
    for (;;) {
      const key = token();
      if (key === null || key === '}') return pairs;
      if (key === '{') continue;
      let v = token();
      // conditional tags such as [$WIN32] follow the value
      skipWs();
      if (v === '{') pairs.push([key, block()]);
      else if (v === null || v === '}') {
        pairs.push([key, '']);
        if (v === '}') return pairs;
      } else {
        while (text[i] === '[') {
          const end = text.indexOf(']', i);
          i = end < 0 ? n : end + 1;
          skipWs();
        }
        pairs.push([key, v]);
        v = null;
      }
    }
  };
  return block();
}

const lc = (s: string): string => s.toLowerCase();

export function kvChildren(v: KvValue | undefined): KvPair[] {
  return Array.isArray(v) ? v : [];
}

/** First value for `key` (case-insensitive). */
export function kvGet(pairs: KvPair[], key: string): KvValue | undefined {
  const k = lc(key);
  return pairs.find((p) => lc(p[0]) === k)?.[1];
}

/** All string values for `key`, in file order. */
export function kvAllStrings(pairs: KvPair[], key: string): string[] {
  const k = lc(key);
  return pairs.filter((p) => lc(p[0]) === k && typeof p[1] === 'string').map((p) => p[1] as string);
}

export interface VmtInfo {
  shader: string;
  params: Record<string, string>;
  /** `include` of a "patch" material. */
  include?: string;
}

/** Flattens the top-level parameters of a .vmt (patch `replace`/`insert` blocks are merged in). */
export function parseVmt(text: string): VmtInfo | null {
  const root = parseKv(text);
  if (!root.length) return null;
  const [shader, body] = root[0];
  if (!Array.isArray(body)) return null;
  const params: Record<string, string> = {};
  const take = (pairs: KvPair[]): void => {
    for (const [k, v] of pairs) if (typeof v === 'string') params[lc(k)] = v;
  };
  take(body);
  let include: string | undefined;
  if (lc(shader) === 'patch') {
    include = typeof kvGet(body, 'include') === 'string' ? (kvGet(body, 'include') as string) : undefined;
    for (const sect of ['insert', 'replace']) take(kvChildren(kvGet(body, sect)));
  }
  return { shader: lc(shader), params, include };
}
