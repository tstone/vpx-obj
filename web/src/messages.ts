import type { ConvertOptions, MeshCheck, Vec3 } from 'vpx-obj-core';

/** Messages between the page and the worker that reads and converts models. */
export type ToWorker =
  | { type: 'load'; name: string; bytes: ArrayBuffer }
  | { type: 'convert'; options: Omit<ConvertOptions, 'onProgress'> };

export type FromWorker =
  | { type: 'loaded'; format: 'stl' | '3mf'; parts: PartInfo[]; previews: PartPreview[] }
  | { type: 'progress'; stage: string; fraction: number }
  | {
      type: 'converted';
      obj: string;
      positions: Float32Array;
      indices: Uint32Array;
      /** For each vertex, the part it belongs to. */
      vertexPart: Uint32Array;
      /** Places a part's preview (millimetres) where the converted parts landed: p' = matrix * p + offset. */
      transform: { matrix: number[]; offset: Vec3 };
      summary: Summary;
    }
  | { type: 'error'; message: string };

export interface PartInfo {
  name: string;
  triangles: number;
  sizeMm: Vec3;
}

/** A rough copy of one part, in millimetres as printed, to show before converting and to place unconverted parts. */
export interface PartPreview {
  positions: Float32Array;
  indices: Uint32Array;
}

export interface Summary {
  size: Vec3;
  triangles: number;
  sourceTriangles: number;
  scale: number;
  check: MeshCheck;
  flipped: boolean;
}
