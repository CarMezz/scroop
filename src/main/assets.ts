import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { kvChildren, kvGet, parseKv, parseVmt } from '../shared/kv';
import type { AssetIndex, AssetRec, AssetSource, MaterialMeta, ModelBounds, ModelMeshData } from '../shared/assettypes';
import { parseSourceModel } from '../shared/mdl';
import { decodeVtf, Thumb } from '../shared/vtf';
export type { AssetIndex, AssetRec, AssetSource, ModelBounds, ModelMeshData };
import { VpkArchive } from './vpk';

export interface FsLike {
  exists(p: string): boolean;
  list(p: string): string[];
}
export const realFs: FsLike = {
  exists: (p) => existsSync(p),
  list: (p) => {
    try {
      return readdirSync(p);
    } catch {
      return [];
    }
  }
};

const norm = (p: string): string => p.replace(/\\/g, '/');

/**
 * Turns the `SearchPaths` block of a gameinfo.txt into real folders and VPK archives.
 * `engineRoots` are the folders that contain `hl2/`, `platform/` … (what |all_source_engine_paths| means).
 */
export function resolveSearchPaths(
  gameinfoText: string | null,
  gameDir: string,
  engineRoots: string[],
  fsx: FsLike = realFs
): { kind: 'dir' | 'vpk'; path: string; label: string }[] {
  const out: { kind: 'dir' | 'vpk'; path: string; label: string }[] = [];
  const seen = new Set<string>();
  const add = (kind: 'dir' | 'vpk', path: string, label: string): void => {
    const k = norm(path).toLowerCase();
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ kind, path, label });
  };
  const addCandidate = (c: string, label: string): void => {
    c = norm(c).replace(/\/\.$/, '').replace(/\/+$/, '');
    if (/\.vpk$/i.test(c)) {
      const stem = c.replace(/\.vpk$/i, '');
      if (fsx.exists(`${stem}_dir.vpk`)) add('vpk', `${stem}_dir.vpk`, label);
      else if (fsx.exists(c)) add('vpk', c, label);
    } else if (fsx.exists(c)) add('dir', c, label);
  };

  add('dir', gameDir, 'mod');
  let found = false;
  if (gameinfoText) {
    const root = parseKv(gameinfoText);
    const gi = kvChildren(root.find((p) => p[0].toLowerCase() === 'gameinfo')?.[1]);
    const fsys = kvChildren(kvGet(gi, 'filesystem'));
    const sp = kvChildren(kvGet(fsys, 'searchpaths'));
    for (const [key, v] of sp) {
      if (typeof v !== 'string') continue;
      const k = key.toLowerCase();
      if (!/(^|\+)(game|mod|platform|default_write_path|gamebin)/.test(k) && !/vpk/.test(v)) continue;
      if (v.includes('*') || v.includes('|appid_')) continue;
      found = true;
      const label = norm(v).split('/').pop() ?? v;
      if (v.includes('|all_source_engine_paths|')) {
        const rest = v.replace('|all_source_engine_paths|', '');
        for (const r of engineRoots) addCandidate(join(r, rest), label);
      } else if (v.includes('|gameinfo_path|')) {
        addCandidate(join(gameDir, v.replace('|gameinfo_path|', '')), label);
      } else {
        addCandidate(join(dirname(gameDir), v), label);
        for (const r of engineRoots) addCandidate(join(r, v), label);
      }
    }
  }
  if (!found) {
    // no usable gameinfo: take everything the base game ships
    for (const r of engineRoots) {
      for (const sub of ['hl2', 'platform']) {
        const d = join(r, sub);
        if (!fsx.exists(d)) continue;
        add('dir', d, sub);
        for (const f of fsx.list(d)) if (/_dir\.vpk$/i.test(f)) add('vpk', join(d, f), f);
      }
    }
  }
  return out;
}

interface FileRef {
  s: number;
  /** absolute path for loose files */
  loose?: string;
}

const WANT = /^(materials\/.+\.(vmt|vtf)|models\/.+\.(mdl|vvd|dx90\.vtx)|sound\/.+\.(wav|mp3|ogg))$/;
const MAX_FILES = 400_000;

export class AssetStore {
  private index: AssetIndex | null = null;
  private files = new Map<string, FileRef>();
  private vpks: (VpkArchive | null)[] = [];
  private thumbs = new Map<string, Thumb | null>();
  private bounds = new Map<string, ModelBounds | null>();
  private meshes = new Map<string, ModelMeshData | null>();
  private matMetaCache = new Map<string, MaterialMeta | null>();

  /** Scans loose folders and opens every VPK of the game. */
  build(gameDir: string, engineRoots: string[], fsx: FsLike = realFs): AssetIndex {
    this.files.clear();
    this.vpks = [];
    this.thumbs.clear();
    this.bounds.clear();
    this.meshes.clear();
    this.matMetaCache.clear();
    let text: string | null = null;
    try {
      text = readFileSync(join(gameDir, 'gameinfo.txt'), 'utf8');
    } catch {
      /* mod without gameinfo */
    }
    const paths = resolveSearchPaths(text, gameDir, engineRoots, fsx);
    const sources: AssetSource[] = [];
    let truncated = false;

    paths.forEach((sp, i) => {
      const src: AssetSource = { name: i === 0 ? 'mod' : sp.label, kind: i === 0 ? 'mod' : sp.kind, path: sp.path };
      sources.push(src);
      if (sp.kind === 'vpk') {
        try {
          const v = new VpkArchive(sp.path, (p) => WANT.test(p));
          this.vpks[i] = v;
          for (const [k] of v.entries) if (!this.files.has(k)) this.files.set(k, { s: i });
        } catch {
          this.vpks[i] = null;
        }
        return;
      }
      this.vpks[i] = null;
      for (const top of ['materials', 'models', 'sound']) {
        const stack = [join(sp.path, top)];
        while (stack.length) {
          const dir = stack.pop()!;
          let ents;
          try {
            ents = readdirSync(dir, { withFileTypes: true });
          } catch {
            continue;
          }
          for (const e of ents) {
            const full = join(dir, e.name);
            if (e.isDirectory()) stack.push(full);
            else {
              const rel = norm(full.slice(sp.path.length + 1)).toLowerCase();
              if (!WANT.test(rel) || this.files.has(rel)) continue;
              if (this.files.size >= MAX_FILES) {
                truncated = true;
                continue;
              }
              this.files.set(rel, { s: i, loose: full });
            }
          }
        }
      }
    });

    const materials: AssetRec[] = [];
    const models: AssetRec[] = [];
    const sounds: AssetRec[] = [];
    for (const [k, ref] of this.files) {
      if (k.startsWith('materials/') && k.endsWith('.vmt')) materials.push({ p: k.slice(10, -4), s: ref.s });
      else if (k.startsWith('models/') && k.endsWith('.mdl')) models.push({ p: k, s: ref.s });
      else if (k.startsWith('sound/')) sounds.push({ p: k.slice(6), s: ref.s });
    }
    const byP = (a: AssetRec, b: AssetRec): number => (a.p < b.p ? -1 : a.p > b.p ? 1 : 0);
    materials.sort(byP);
    models.sort(byP);
    sounds.sort(byP);
    this.index = { gameDir, sources, materials, models, sounds, truncated };
    return this.index;
  }

  /** Raw bytes of `materials/foo.vtf`, `models/x.mdl` … (path relative to the game root, any case). */
  readFile(rel: string, maxBytes = 16 * 1024 * 1024): Buffer | null {
    const key = norm(rel).toLowerCase();
    const ref = this.files.get(key);
    if (!ref) return null;
    if (ref.loose) {
      try {
        const b = readFileSync(ref.loose);
        return b.length > maxBytes ? b.subarray(0, maxBytes) : b;
      } catch {
        return null;
      }
    }
    return this.vpks[ref.s]?.read(key, maxBytes) ?? null;
  }

  has(rel: string): boolean {
    return this.files.has(norm(rel).toLowerCase());
  }

  /** Preview image for a material (path as in the VMF, without materials/ and .vmt). */
  thumb(matPath: string, maxDim = 128): Thumb | null {
    const dim = Math.max(64, Math.min(512, Math.round(maxDim)));
    const key = `${norm(matPath).toLowerCase()}::${dim}`;
    if (this.thumbs.has(key)) return this.thumbs.get(key)!;
    let result: Thumb | null = null;
    try {
      let rel = `materials/${norm(matPath).toLowerCase()}.vmt`;
      let base: string | undefined;
      for (let depth = 0; depth < 4 && !base; depth++) {
        const vmt = this.readFile(rel, 256 * 1024);
        if (!vmt) break;
        const info = parseVmt(vmt.toString('utf8'));
        if (!info) break;
        base = info.params['$basetexture'] ?? info.params['$hdrbasetexture'];
        if (!base && info.include) rel = norm(info.include).toLowerCase();
        else break;
      }
      if (base) {
        const vtf = this.readFile(`materials/${norm(base).toLowerCase().replace(/\.vtf$/, '')}.vtf`);
        if (vtf) result = decodeVtf(new Uint8Array(vtf.buffer, vtf.byteOffset, vtf.byteLength), dim);
      }
    } catch {
      result = null;
    }
    if (this.thumbs.size > 800) this.thumbs.delete(this.thumbs.keys().next().value as string);
    this.thumbs.set(key, result);
    return result;
  }

  /** Loads all 6 faces of a Source skybox (supports standard & HDR skybox names). */
  skybox(skyname: string): Record<'ft' | 'bk' | 'up' | 'dn' | 'rt' | 'lf', Thumb> | null {
    const sky = norm(skyname).replace(/[^\w-]/g, '').toLowerCase();
    if (!sky) return null;
    const faces = ['ft', 'bk', 'up', 'dn', 'rt', 'lf'] as const;
    const out = {} as Record<(typeof faces)[number], Thumb>;
    for (const f of faces) {
      const th = this.thumb(`skybox/${sky}${f}`, 512) ?? this.thumb(`skybox/${sky}hdr${f}`, 512);
      if (!th) return null;
      out[f] = th;
    }
    return out;
  }

  /** Axis-aligned hull of a model (Source units), from the .mdl header. */
  modelBounds(mdl: string): ModelBounds | null {
    const key = norm(mdl).toLowerCase();
    if (this.bounds.has(key)) return this.bounds.get(key)!;
    let res: ModelBounds | null = null;
    const b = this.readFile(key, 160);
    if (b && b.length >= 128 && b.toString('latin1', 0, 4) === 'IDST') {
      res = {
        min: [b.readFloatLE(104), b.readFloatLE(108), b.readFloatLE(112)],
        max: [b.readFloatLE(116), b.readFloatLE(120), b.readFloatLE(124)]
      };
      if (res.min.some((v) => !Number.isFinite(v)) || res.max.some((v) => !Number.isFinite(v))) res = null;
    }
    this.bounds.set(key, res);
    return res;
  }

  /** Parses VMT metadata ($basetexture, $basetexture2, $bumpmap, $translucent, $alphatest, $selfillum, WorldVertexTransition). */
  materialMeta(matPath: string): MaterialMeta | null {
    const key = norm(matPath).toLowerCase().replace(/\.vmt$/, '');
    if (this.matMetaCache.has(key)) return this.matMetaCache.get(key)!;
    let res: MaterialMeta | null = null;
    try {
      let rel = `materials/${key}.vmt`;
      let shader = '';
      const merged: Record<string, string> = {};
      for (let depth = 0; depth < 4; depth++) {
        const buf = this.readFile(rel, 256 * 1024);
        if (!buf) break;
        const info = parseVmt(buf.toString('utf8'));
        if (!info) break;
        if (!shader || shader === 'patch') shader = info.shader;
        for (const [k, v] of Object.entries(info.params)) {
          if (!(k in merged)) merged[k] = v;
        }
        if (info.include) rel = norm(info.include).toLowerCase();
        else break;
      }
      if (shader) {
        let color: [number, number, number] | undefined;
        const cStr = merged['$color'] ?? merged['$color2'];
        if (cStr) {
          const nums = cStr.replace(/[\[\]{}]/g, '').trim().split(/\s+/).map(Number);
          if (nums.length >= 3 && nums.every(Number.isFinite)) {
            const scale = nums.some((n) => n > 1.5) ? 1 / 255 : 1;
            color = [nums[0] * scale, nums[1] * scale, nums[2] * scale];
          }
        }
        res = {
          shader,
          ...(merged['$basetexture'] ? { baseTex: norm(merged['$basetexture']).toLowerCase().replace(/\.vtf$/, '') } : {}),
          ...(merged['$basetexture2'] ? { baseTex2: norm(merged['$basetexture2']).toLowerCase().replace(/\.vtf$/, '') } : {}),
          ...(merged['$bumpmap'] ? { bumpTex: norm(merged['$bumpmap']).toLowerCase().replace(/\.vtf$/, '') } : {}),
          ...(merged['$translucent'] === '1' ? { translucent: true } : {}),
          ...(merged['$alphatest'] === '1' ? { alphaTest: true } : {}),
          ...(merged['$selfillum'] === '1' ? { selfIllum: true } : {}),
          ...(color ? { color } : {}),
          ...(shader === 'worldvertextransition' ? { isBlend: true } : {})
        };
      }
    } catch {
      res = null;
    }
    if (this.matMetaCache.size > 1000) this.matMetaCache.delete(this.matMetaCache.keys().next().value as string);
    this.matMetaCache.set(key, res);
    return res;
  }

  /** Decodes a VTF directly by its path under `materials/` (no extension needed). */
  thumbForVtf(vtfPath: string, maxDim = 256): Thumb | null {
    const dim = Math.max(64, Math.min(512, Math.round(maxDim)));
    const clean = norm(vtfPath).toLowerCase().replace(/^materials\//, '').replace(/\.vtf$/, '');
    const key = `vtf::${clean}::${dim}`;
    if (this.thumbs.has(key)) return this.thumbs.get(key)!;
    let result: Thumb | null = null;
    try {
      const vtf = this.readFile(`materials/${clean}.vtf`);
      if (vtf) result = decodeVtf(new Uint8Array(vtf.buffer, vtf.byteOffset, vtf.byteLength), dim);
    } catch {
      result = null;
    }
    if (this.thumbs.size > 800) this.thumbs.delete(this.thumbs.keys().next().value as string);
    this.thumbs.set(key, result);
    return result;
  }

  /** Parses full LOD0 triangle geometry (.mdl + .vvd + .dx90.vtx) supporting `skin` and `body`. */
  modelMesh(mdl: string, skin = 0, body = 0): ModelMeshData | null {
    const baseKey = norm(mdl).toLowerCase();
    const s = Math.max(0, Math.floor(skin));
    const b = Math.max(0, Math.floor(body));
    const key = `${baseKey}::${s}::${b}`;
    if (this.meshes.has(key)) return this.meshes.get(key)!;
    let res: ModelMeshData | null = null;
    try {
      const stem = baseKey.replace(/\.mdl$/, '');
      const mdlBuf = this.readFile(`${stem}.mdl`, 8 * 1024 * 1024);
      const vvdBuf = this.readFile(`${stem}.vvd`, 16 * 1024 * 1024);
      const vtxBuf = this.readFile(`${stem}.dx90.vtx`, 16 * 1024 * 1024);
      if (mdlBuf && vvdBuf && vtxBuf) {
        res = parseSourceModel(
          new Uint8Array(mdlBuf.buffer, mdlBuf.byteOffset, mdlBuf.byteLength),
          new Uint8Array(vvdBuf.buffer, vvdBuf.byteOffset, vvdBuf.byteLength),
          new Uint8Array(vtxBuf.buffer, vtxBuf.byteOffset, vtxBuf.byteLength),
          { skin: s, body: b }
        );
      }
    } catch {
      res = null;
    }
    if (this.meshes.size > 160) this.meshes.delete(this.meshes.keys().next().value as string);
    this.meshes.set(key, res);
    return res;
  }

  sound(path: string): Buffer | null {
    return this.readFile(`sound/${norm(path)}`, 12 * 1024 * 1024);
  }
}

/**
 * Reads a single text resource (e.g. `resource/clientscheme.res`, `scripts/hudlayout.res`)
 * from base-game search paths (skipping the mod dir itself so we patch donor files cleanly).
 */
export function readDonorResource(gameDir: string, engineRoots: string[], rel: string): string | null {
  const target = norm(rel).replace(/^\/+/, '').toLowerCase();
  let text: string | null = null;
  try {
    text = readFileSync(join(gameDir, 'gameinfo.txt'), 'utf8');
  } catch {
    /* mod without gameinfo */
  }
  const paths = resolveSearchPaths(text, gameDir, engineRoots);
  for (let i = 1; i < paths.length; i++) {
    const sp = paths[i];
    if (sp.kind === 'dir') {
      const full = join(sp.path, target);
      if (existsSync(full)) {
        try {
          return readFileSync(full, 'utf8');
        } catch {
          continue;
        }
      }
      // Case-insensitive fallback for Linux
      if (process.platform !== 'win32') {
        try {
          let cur = sp.path;
          let ok = true;
          for (const seg of target.split('/')) {
            const hit = readdirSync(cur).find((e) => e.toLowerCase() === seg);
            if (!hit) {
              ok = false;
              break;
            }
            cur = join(cur, hit);
          }
          if (ok && existsSync(cur)) return readFileSync(cur, 'utf8');
        } catch {
          /* continue */
        }
      }
    } else if (sp.kind === 'vpk') {
      try {
        const v = new VpkArchive(sp.path, (p) => p === target);
        const buf = v.read(target, 4 * 1024 * 1024);
        if (buf) return buf.toString('utf8');
      } catch {
        continue;
      }
    }
  }
  return null;
}
