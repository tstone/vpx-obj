import { vertexCount, type Mesh } from './mesh.js';

/** Faces meeting at a sharper angle than this keep a hard edge; flatter ones are shaded smooth. */
const CREASE_COS = Math.cos((40 * Math.PI) / 180);

/**
 * Writes a mesh as OBJ text for VPX's primitive import.
 *
 * The mesh is in table space: VPX units, right-handed, Z up, the player toward -Y. VPX's import (with "Convert
 * coordinate system" on, its default) negates Z, so vertices are written turned 180 degrees about X, as
 * (x, -y, -z). The import then lands them as (x, -y, z) in VPX's own left-handed space, Y toward the player:
 * upright and not mirrored. A rotation keeps the winding, so faces stay as they are.
 *
 * VPX refuses an OBJ without texture coordinates, so each face gets box-projected UVs (along the axis its normal
 * points most along), and normals are averaged across faces flatter than 40 degrees.
 */
export function writeObj(mesh: Mesh, comment?: string): string {
  const nv = vertexCount(mesh);
  const v = new Float64Array(nv * 3);
  for (let i = 0; i < nv; i++) {
    v[i * 3] = mesh.positions[i * 3];
    v[i * 3 + 1] = -mesh.positions[i * 3 + 1];
    v[i * 3 + 2] = -mesh.positions[i * 3 + 2];
  }
  const idx = mesh.indices;
  const nt = idx.length / 3;

  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < v.length; i += 3)
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], v[i + k]);
      max[k] = Math.max(max[k], v[i + k]);
    }
  const ext = max.map((x, k) => x - min[k] || 1);

  const fn = new Float64Array(nt * 3);
  for (let t = 0; t < nt; t++) {
    const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
    const u0 = v[b] - v[a], u1 = v[b + 1] - v[a + 1], u2 = v[b + 2] - v[a + 2];
    const w0 = v[c] - v[a], w1 = v[c + 1] - v[a + 1], w2 = v[c + 2] - v[a + 2];
    const x = u1 * w2 - u2 * w1, y = u2 * w0 - u0 * w2, z = u0 * w1 - u1 * w0;
    const l = Math.hypot(x, y, z) || 1;
    fn[t * 3] = x / l;
    fn[t * 3 + 1] = y / l;
    fn[t * 3 + 2] = z / l;
  }
  const facesAt: number[][] = Array.from({ length: nv }, () => []);
  for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) facesAt[idx[t * 3 + k]].push(t);

  const normals = new Table('vn');
  const uvs = new Table('vt');
  const faceLines: string[] = new Array(nt);
  const corner: string[] = ['', '', ''];
  for (let t = 0; t < nt; t++) {
    const fx = fn[t * 3], fy = fn[t * 3 + 1], fz = fn[t * 3 + 2];
    const ax = Math.abs(fx), ay = Math.abs(fy), az = Math.abs(fz);
    const axis = ax >= ay && ax >= az ? 0 : ay >= az ? 1 : 2;
    const [u, w] = axis === 0 ? [1, 2] : axis === 1 ? [0, 2] : [0, 1];
    for (let k = 0; k < 3; k++) {
      const vi = idx[t * 3 + k];
      let nx = 0, ny = 0, nz = 0;
      for (const g of facesAt[vi]) {
        if (fx * fn[g * 3] + fy * fn[g * 3 + 1] + fz * fn[g * 3 + 2] < CREASE_COS) continue;
        nx += fn[g * 3];
        ny += fn[g * 3 + 1];
        nz += fn[g * 3 + 2];
      }
      const l = Math.hypot(nx, ny, nz) || 1;
      const ni = normals.add(`${(nx / l).toFixed(4)} ${(ny / l).toFixed(4)} ${(nz / l).toFixed(4)}`);
      const su = (v[vi * 3 + u] - min[u]) / ext[u];
      const sv = 1 - (v[vi * 3 + w] - min[w]) / ext[w];
      const ti = uvs.add(`${su.toFixed(5)} ${sv.toFixed(5)}`);
      corner[k] = `${vi + 1}/${ti}/${ni}`;
    }
    faceLines[t] = `f ${corner[0]} ${corner[1]} ${corner[2]}`;
  }

  const lines: string[] = [];
  if (comment) for (const line of comment.split('\n')) lines.push(`# ${line}`);
  lines.push('o mesh');
  for (let i = 0; i < v.length; i += 3) lines.push(`v ${v[i].toFixed(4)} ${v[i + 1].toFixed(4)} ${v[i + 2].toFixed(4)}`);
  return [...lines, ...uvs.lines, ...normals.lines, ...faceLines].join('\n') + '\n';
}

/** OBJ lines of one kind, numbered from 1, each value written once. */
class Table {
  readonly lines: string[] = [];
  private ids = new Map<string, number>();

  constructor(private prefix: string) {}

  add(value: string): number {
    let id = this.ids.get(value);
    if (id === undefined) {
      id = this.lines.length + 1;
      this.ids.set(value, id);
      this.lines.push(`${this.prefix} ${value}`);
    }
    return id;
  }
}
