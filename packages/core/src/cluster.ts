import { bounds, triangleCount, type Mesh } from './mesh.js';

/**
 * A rough, fast reduction for previews: snaps vertices to a grid, merges the vertices in each grid cell, and drops
 * triangles that fold to a line. Takes a fraction of the time of {@link decimate}, but the result can have holes and
 * stray faces, so it's for looking at, not for an OBJ. Returns the mesh unchanged when it's already small enough.
 */
export function clusterSimplify(mesh: Mesh, targetTriangles: number): Mesh {
  if (triangleCount(mesh) <= targetTriangles) return mesh;
  const { min, max } = bounds(mesh);
  const span = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]) || 1;
  // a surface crossing n cells each way keeps very roughly n * n triangles; start fine and coarsen until it fits
  let cells = Math.max(4, Math.round(Math.sqrt(targetTriangles) * 1.5));
  for (let attempt = 0; ; attempt++) {
    const result = cluster(mesh, min, span / cells, cells + 1);
    if (triangleCount(result) <= targetTriangles * 1.25 || attempt === 8 || cells <= 4) return result;
    cells = Math.max(4, Math.floor(cells * 0.75));
  }
}

function cluster(mesh: Mesh, min: number[], cell: number, perAxis: number): Mesh {
  const p = mesh.positions;
  const n = p.length / 3;
  const cellOf = new Uint32Array(n);
  const ids = new Map<number, number>();
  const sums: number[] = [];
  const counts: number[] = [];
  for (let v = 0; v < n; v++) {
    const ix = Math.min(perAxis - 1, Math.floor((p[v * 3] - min[0]) / cell));
    const iy = Math.min(perAxis - 1, Math.floor((p[v * 3 + 1] - min[1]) / cell));
    const iz = Math.min(perAxis - 1, Math.floor((p[v * 3 + 2] - min[2]) / cell));
    const key = ix + perAxis * (iy + perAxis * iz);
    let id = ids.get(key);
    if (id === undefined) {
      id = counts.length;
      ids.set(key, id);
      sums.push(0, 0, 0);
      counts.push(0);
    }
    sums[id * 3] += p[v * 3];
    sums[id * 3 + 1] += p[v * 3 + 1];
    sums[id * 3 + 2] += p[v * 3 + 2];
    counts[id]++;
    cellOf[v] = id;
  }

  const positions = new Float64Array(sums.length);
  for (let id = 0; id < counts.length; id++)
    for (let k = 0; k < 3; k++) positions[id * 3 + k] = sums[id * 3 + k] / counts[id];

  const idx = mesh.indices;
  const indices: number[] = [];
  for (let t = 0; t < idx.length; t += 3) {
    const a = cellOf[idx[t]], b = cellOf[idx[t + 1]], c = cellOf[idx[t + 2]];
    if (a !== b && b !== c && a !== c) indices.push(a, b, c);
  }
  return { positions, indices: Uint32Array.from(indices) };
}
