export interface AssetSource {
  name: string;
  kind: 'mod' | 'dir' | 'vpk';
  path: string;
}
export interface AssetRec {
  /** materials: path under materials/ without extension; models: full `models/….mdl`; sounds: path under sound/ */
  p: string;
  /** index into `sources` */
  s: number;
}
export interface AssetIndex {
  gameDir: string;
  sources: AssetSource[];
  materials: AssetRec[];
  models: AssetRec[];
  sounds: AssetRec[];
  truncated: boolean;
}
export interface ModelBounds {
  min: [number, number, number];
  max: [number, number, number];
}
export interface AssetThumb {
  w: number;
  h: number;
  /** RGBA bytes, w*h*4 */
  data: Uint8Array;
}
export interface ModelMeshData {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  groups: { start: number; count: number; material: string }[];
  materials: string[];
  min: [number, number, number];
  max: [number, number, number];
  triangles: number;
  skinCount?: number;
  bodyPartCount?: number;
}
export interface MaterialMeta {
  shader: string;
  baseTex?: string;
  baseTex2?: string;
  bumpTex?: string;
  translucent?: boolean;
  alphaTest?: boolean;
  selfIllum?: boolean;
  color?: [number, number, number];
  isBlend?: boolean;
}
