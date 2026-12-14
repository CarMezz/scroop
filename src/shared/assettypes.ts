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
