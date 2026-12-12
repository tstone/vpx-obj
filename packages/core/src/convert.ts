import { checkMesh, type MeshCheck } from './check.js';
import { decimateTracked } from './decimate.js';
import { bounds, extent, flipWinding, mergeMeshes, triangleCount, vertexCount, type Mesh, type Vec3 } from './mesh.js';
import type { Model } from './model.js';
import { writeObj } from './obj.js';

/** Millimetres in one VPX unit: a pinball (1 1/16 inch) is 50 VPU across. */
export const MM_PER_VPU = 0.53975;

/** The triangle count models are reduced to unless asked otherwise. VPX struggles well before 250,000. */
export const DEFAULT_MAX_TRIANGLES = 30000;

export interface ConvertOptions {
  /** Which parts to convert (0-based), merged into one mesh. All of them when left out. */
  parts?: number[];
  /** Reduce to at most this many triangles. 0 keeps them all. Default {@link DEFAULT_MAX_TRIANGLES}. */
  maxTriangles?: number;
  /** Scale on top of the printed size. Default 1. Ignored when `fit` is given. */
  scale?: number;
  /** Scale so that one dimension of the result is this many VPX units. */
  fit?: { dimension: 'width' | 'depth' | 'height'; size: number };
  /**
   * Turn the model before anything else, in degrees about the X, Y and Z axes, in that order. X runs to the
   * player's right, Y away from the player, Z up; a positive angle turns counter-clockwise looking down the axis
   * toward the origin, so a positive Z turns the model counter-clockwise seen from above.
   */
  rotate?: Vec3;
  /** Written as a comment at the top of the OBJ. */
  comment?: string;
  /** Called during the slow steps with what's going on and the fraction of it done. */
  onProgress?: (stage: string, fraction: number) => void;
}

export interface ConvertResult {
  /** The OBJ file's text. */
  obj: string;
  /**
   * The converted mesh in table space: VPX units, right-handed, Z up, the player toward -Y, centered on X and Y with
   * its base at Z = 0. For previews; the OBJ holds the same mesh turned for VPX's import.
   */
  mesh: Mesh;
  /** Width, depth and height in VPX units. */
  size: Vec3;
  triangles: number;
  vertices: number;
  sourceTriangles: number;
  /** The scale applied on top of the printed size. */
  scale: number;
  check: MeshCheck;
  /** The faces pointed inward and were turned outward. */
  flipped: boolean;
  /** For each vertex of `mesh`, the part (an index into the model's parts) it belongs to. */
  vertexPart: Uint32Array;
  /**
   * Where the model's millimetre space lands in `mesh`'s table space: p' = matrix * p + offset, with `matrix`
   * 3x3 by rows. Places other parts of the model (in a preview, say) the way the converted ones were placed.
   */
  transform: { matrix: number[]; offset: Vec3 };
}

/** Converts parts of a model to an OBJ for a VPX primitive, imported at Size 1. */
export function convert(model: Model, options: ConvertOptions = {}): ConvertResult {
  const chosen = options.parts ?? model.parts.map((_, i) => i);
  if (chosen.length === 0) throw new Error('No parts chosen');
  for (const i of chosen)
    if (!Number.isInteger(i) || i < 0 || i >= model.parts.length)
      throw new Error(`There is no part ${i + 1}: the model has ${model.parts.length}`);
  const progress = options.onProgress ?? (() => {});

  let mesh = mergeMeshes(chosen.map((i) => model.parts[i].mesh));
  // merging keeps each part's vertices together, in order
  let vertexPart = new Uint32Array(vertexCount(mesh));
  let at = 0;
  for (const i of chosen) {
    const count = vertexCount(model.parts[i].mesh);
    vertexPart.fill(i, at, at + count);
    at += count;
  }
  const sourceTriangles = triangleCount(mesh);
  const turn = rotation(options.rotate ?? [0, 0, 0]);
  mesh = transform(mesh, turn, 1 / MM_PER_VPU);

  const maxTriangles = options.maxTriangles ?? DEFAULT_MAX_TRIANGLES;
  if (maxTriangles > 0 && sourceTriangles > maxTriangles) {
    progress('Reducing triangles', 0);
    const reduced = decimateTracked(mesh, maxTriangles, (f) => progress('Reducing triangles', f));
    mesh = reduced.mesh;
    const before = vertexPart;
    vertexPart = Uint32Array.from(reduced.source, (v) => before[v]);
  }

  // scale after reducing, so a fitted size comes out exact
  let scale = options.scale ?? 1;
  if (options.fit) {
    const axis = { width: 0, depth: 1, height: 2 }[options.fit.dimension];
    const current = extent(mesh)[axis];
    if (!(options.fit.size > 0)) throw new Error('The size to fit must be more than 0');
    if (current === 0) throw new Error(`The model has no ${options.fit.dimension} to scale`);
    scale = options.fit.size / current;
  }
  if (!(scale > 0)) throw new Error('The scale must be more than 0');
  const { min, max } = bounds(mesh);
  const s = scale;
  const offset: Vec3 = [-((min[0] + max[0]) / 2) * s, -((min[1] + max[1]) / 2) * s, -min[2] * s];
  mesh = transform(mesh, [s, 0, 0, 0, s, 0, 0, 0, s], 1, offset);

  let check = checkMesh(mesh);
  const flipped = check.closed && check.volume < 0;
  if (flipped) {
    mesh = flipWinding(mesh);
    check = checkMesh(mesh);
  }

  progress('Writing OBJ', 0);
  const size = extent(mesh);
  const obj = writeObj(mesh, options.comment);
  return {
    obj,
    mesh,
    size,
    triangles: triangleCount(mesh),
    vertices: vertexCount(mesh),
    sourceTriangles,
    scale,
    check,
    flipped,
    vertexPart,
    transform: { matrix: turn.map((x) => (x * s) / MM_PER_VPU), offset },
  };
}

/** Row-major 3x3 rotation: X first, then Y, then Z. */
function rotation([x, y, z]: Vec3): number[] {
  const r = (d: number) => (d * Math.PI) / 180;
  const [cx, sx, cy, sy, cz, sz] = [Math.cos(r(x)), Math.sin(r(x)), Math.cos(r(y)), Math.sin(r(y)), Math.cos(r(z)), Math.sin(r(z))];
  const Rx = [1, 0, 0, 0, cx, -sx, 0, sx, cx];
  const Ry = [cy, 0, sy, 0, 1, 0, -sy, 0, cy];
  const Rz = [cz, -sz, 0, sz, cz, 0, 0, 0, 1];
  return mul3(Rz, mul3(Ry, Rx));
}

function mul3(a: number[], b: number[]): number[] {
  const r = new Array<number>(9);
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++) r[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
  return r;
}

/** p' = M * p * scale + offset. M must not mirror: the winding is kept. */
function transform(mesh: Mesh, m: number[], scale: number, offset: Vec3 = [0, 0, 0]): Mesh {
  const p = mesh.positions;
  const out = new Float64Array(p.length);
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i], y = p[i + 1], z = p[i + 2];
    out[i] = (m[0] * x + m[1] * y + m[2] * z) * scale + offset[0];
    out[i + 1] = (m[3] * x + m[4] * y + m[5] * z) * scale + offset[1];
    out[i + 2] = (m[6] * x + m[7] * y + m[8] * z) * scale + offset[2];
  }
  return { positions: out, indices: mesh.indices };
}
