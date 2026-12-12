import { triangleCount, vertexCount, type Mesh } from './mesh.js';

/**
 * Reduces a mesh to about `targetTriangles` triangles by quadric error edge collapse (Garland and Heckbert, 1997).
 * Each step merges the two ends of the edge whose merge moves the surface least. A merge is skipped when it would
 * make the mesh non-manifold (the link condition) or turn a neighbouring triangle over, so a closed mesh stays
 * closed. Open edges are held in place.
 *
 * `onProgress` is called now and then with the fraction of the work done.
 */
export function decimate(mesh: Mesh, targetTriangles: number, onProgress?: (fraction: number) => void): Mesh {
  return decimateTracked(mesh, targetTriangles, onProgress).mesh;
}

/**
 * {@link decimate}, also giving for each vertex of the result the input vertex it was kept from. Vertices are only
 * merged along edges, so a vertex never comes from another connected piece than the one it lands in.
 */
export function decimateTracked(
  mesh: Mesh,
  targetTriangles: number,
  onProgress?: (fraction: number) => void,
): { mesh: Mesh; source: Uint32Array } {
  const n = vertexCount(mesh);
  const m = triangleCount(mesh);
  if (m <= targetTriangles) return { mesh, source: Uint32Array.from({ length: n }, (_, i) => i) };

  const pos = Float64Array.from(mesh.positions);
  const tri = Int32Array.from(mesh.indices);
  const faceAlive = new Uint8Array(m).fill(1);
  const vertAlive = new Uint8Array(n).fill(1);
  const version = new Int32Array(n);
  const vertFaces: number[][] = Array.from({ length: n }, () => []);
  for (let f = 0; f < m; f++) for (let k = 0; k < 3; k++) vertFaces[tri[f * 3 + k]].push(f);

  // one quadric per vertex, its upper triangle: a2 ab ac ad b2 bc bd c2 cd d2
  const Q = new Float64Array(n * 10);
  const addPlane = (v: number, a: number, b: number, c: number, d: number, w: number) => {
    const q = v * 10;
    Q[q] += w * a * a; Q[q + 1] += w * a * b; Q[q + 2] += w * a * c; Q[q + 3] += w * a * d;
    Q[q + 4] += w * b * b; Q[q + 5] += w * b * c; Q[q + 6] += w * b * d;
    Q[q + 7] += w * c * c; Q[q + 8] += w * c * d; Q[q + 9] += w * d * d;
  };
  const at = (v: number): Vec => [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]];
  const normalOf = (A: Vec, B: Vec, C: Vec): Vec => {
    const u0 = B[0] - A[0], u1 = B[1] - A[1], u2 = B[2] - A[2];
    const w0 = C[0] - A[0], w1 = C[1] - A[1], w2 = C[2] - A[2];
    return [u1 * w2 - u2 * w1, u2 * w0 - u0 * w2, u0 * w1 - u1 * w0];
  };
  const edgeKey = (a: number, b: number) => (a < b ? a * n + b : b * n + a);

  const edgeFaces = new Map<number, number>();
  for (let f = 0; f < m; f++) {
    const a = tri[f * 3], b = tri[f * 3 + 1], c = tri[f * 3 + 2];
    const nr = normalOf(at(a), at(b), at(c));
    const area2 = Math.hypot(nr[0], nr[1], nr[2]);
    if (area2 > 0) {
      const x = nr[0] / area2, y = nr[1] / area2, z = nr[2] / area2;
      const d = -(x * pos[a * 3] + y * pos[a * 3 + 1] + z * pos[a * 3 + 2]);
      for (const v of [a, b, c]) addPlane(v, x, y, z, d, area2 / 2);
    }
    for (const [p, q] of [[a, b], [b, c], [c, a]]) {
      const key = edgeKey(p, q);
      edgeFaces.set(key, (edgeFaces.get(key) ?? 0) + 1);
    }
  }
  // open edges: hold them in place with a heavy plane through the edge, upright to its face
  for (let f = 0; f < m; f++) {
    const t = [tri[f * 3], tri[f * 3 + 1], tri[f * 3 + 2]];
    const nr = normalOf(at(t[0]), at(t[1]), at(t[2]));
    for (let k = 0; k < 3; k++) {
      const p = t[k];
      const q = t[(k + 1) % 3];
      if (edgeFaces.get(edgeKey(p, q)) !== 1) continue;
      const e: Vec = [pos[q * 3] - pos[p * 3], pos[q * 3 + 1] - pos[p * 3 + 1], pos[q * 3 + 2] - pos[p * 3 + 2]];
      const el = Math.hypot(e[0], e[1], e[2]) || 1;
      const pn: Vec = [e[1] * nr[2] - e[2] * nr[1], e[2] * nr[0] - e[0] * nr[2], e[0] * nr[1] - e[1] * nr[0]];
      const pl = Math.hypot(pn[0], pn[1], pn[2]) || 1;
      const x = pn[0] / pl, y = pn[1] / pl, z = pn[2] / pl;
      const d = -(x * pos[p * 3] + y * pos[p * 3 + 1] + z * pos[p * 3 + 2]);
      for (const v of [p, q]) addPlane(v, x, y, z, d, 1000 * el * el);
    }
  }
  edgeFaces.clear();

  const q = new Float64Array(10);
  const error = (x: number, y: number, z: number) =>
    q[0] * x * x + 2 * q[1] * x * y + 2 * q[2] * x * z + 2 * q[3] * x +
    q[4] * y * y + 2 * q[5] * y * z + 2 * q[6] * y + q[7] * z * z + 2 * q[8] * z + q[9];

  /** The cost of merging a and b, and where the merged vertex goes. */
  const edgeCost = (a: number, b: number): { cost: number; p: Vec } => {
    for (let i = 0; i < 10; i++) q[i] = Q[a * 10 + i] + Q[b * 10 + i];
    const A = at(a);
    const B = at(b);
    const mid: Vec = [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2, (A[2] + B[2]) / 2];
    const candidates: Vec[] = [A, B, mid];
    // the point of least error solves a 3x3 system; use it unless it lands far from the edge
    const a11 = q[0], a12 = q[1], a13 = q[2], a22 = q[4], a23 = q[5], a33 = q[7];
    const det = a11 * (a22 * a33 - a23 * a23) - a12 * (a12 * a33 - a23 * a13) + a13 * (a12 * a23 - a22 * a13);
    if (Math.abs(det) > 1e-9 * (Math.abs(a11 * a22 * a33) + 1e-30)) {
      const b1 = -q[3], b2 = -q[6], b3 = -q[8];
      const x = (b1 * (a22 * a33 - a23 * a23) - a12 * (b2 * a33 - a23 * b3) + a13 * (b2 * a23 - a22 * b3)) / det;
      const y = (a11 * (b2 * a33 - a23 * b3) - b1 * (a12 * a33 - a23 * a13) + a13 * (a12 * b3 - b2 * a13)) / det;
      const z = (a11 * (a22 * b3 - b2 * a23) - a12 * (a12 * b3 - b2 * a13) + b1 * (a12 * a23 - a22 * a13)) / det;
      const len = Math.hypot(A[0] - B[0], A[1] - B[1], A[2] - B[2]);
      if (Math.hypot(x - mid[0], y - mid[1], z - mid[2]) < len * 2) candidates.push([x, y, z]);
    }
    let best = mid;
    let bestErr = Infinity;
    for (const c of candidates) {
      const e = error(c[0], c[1], c[2]);
      if (e < bestErr) {
        bestErr = e;
        best = c;
      }
    }
    return { cost: Math.max(bestErr, 0), p: best };
  };

  const heap = new MinHeap();
  const pushEdge = (a: number, b: number) => {
    const { cost, p } = edgeCost(a, b);
    heap.push({ cost, a, b, va: version[a], vb: version[b], p });
  };
  const neighbours = (v: number): Set<number> => {
    const s = new Set<number>();
    for (const f of vertFaces[v])
      for (let k = 0; k < 3; k++) {
        const w = tri[f * 3 + k];
        if (w !== v) s.add(w);
      }
    return s;
  };

  const seen = new Set<number>();
  for (let f = 0; f < m; f++)
    for (let k = 0; k < 3; k++) {
      const a = tri[f * 3 + k];
      const b = tri[f * 3 + ((k + 1) % 3)];
      const key = edgeKey(a, b);
      if (seen.has(key)) continue;
      seen.add(key);
      pushEdge(a, b);
    }
  seen.clear();

  let faces = m;
  let steps = 0;
  while (faces > targetTriangles && heap.size > 0) {
    const e = heap.pop();
    const { a, b, p } = e;
    if (!vertAlive[a] || !vertAlive[b] || version[a] !== e.va || version[b] !== e.vb) continue;
    if (onProgress && ++steps % 20000 === 0) onProgress((m - faces) / (m - targetTriangles));

    // link condition: the vertices next to both a and b are exactly the far corners of the faces on edge ab
    const shared = vertFaces[a].filter((f) => tri[f * 3] === b || tri[f * 3 + 1] === b || tri[f * 3 + 2] === b);
    if (shared.length === 0) continue;
    const na = neighbours(a);
    const nb = neighbours(b);
    let common = 0;
    for (const w of na) if (nb.has(w)) common++;
    if (common !== shared.length) continue;

    // no neighbouring face may turn over or fold to a sliver
    let ok = true;
    for (const v of [a, b]) {
      for (const f of vertFaces[v]) {
        const t = [tri[f * 3], tri[f * 3 + 1], tri[f * 3 + 2]];
        if (t.includes(a) && t.includes(b)) continue;
        const before = normalOf(at(t[0]), at(t[1]), at(t[2]));
        const moved = t.map((x) => (x === v ? p : at(x)));
        const after = normalOf(moved[0], moved[1], moved[2]);
        const lb = Math.hypot(before[0], before[1], before[2]);
        const la = Math.hypot(after[0], after[1], after[2]);
        if (la === 0 || before[0] * after[0] + before[1] * after[1] + before[2] * after[2] < 0.2 * lb * la) {
          ok = false;
          break;
        }
      }
      if (!ok) break;
    }
    if (!ok) continue;

    // merge b into a
    for (const f of shared) {
      faceAlive[f] = 0;
      faces--;
      for (let k = 0; k < 3; k++) {
        const w = tri[f * 3 + k];
        if (w !== a && w !== b) vertFaces[w] = vertFaces[w].filter((g) => g !== f);
      }
    }
    for (const f of vertFaces[b]) {
      if (!faceAlive[f]) continue;
      for (let k = 0; k < 3; k++) if (tri[f * 3 + k] === b) tri[f * 3 + k] = a;
      vertFaces[a].push(f);
    }
    vertFaces[a] = vertFaces[a].filter((f) => faceAlive[f]);
    vertFaces[b] = [];
    vertAlive[b] = 0;
    pos.set(p, a * 3);
    for (let i = 0; i < 10; i++) Q[a * 10 + i] += Q[b * 10 + i];
    // only the edges at a changed cost; the version bump drops their old queue entries
    version[a]++;
    for (const w of neighbours(a)) pushEdge(a, w);
  }
  onProgress?.(1);

  // keep only the live faces and the vertices they use
  const remap = new Int32Array(n).fill(-1);
  const positions: number[] = [];
  const source: number[] = [];
  const indices = new Uint32Array(faces * 3);
  let o = 0;
  for (let f = 0; f < m; f++) {
    if (!faceAlive[f]) continue;
    for (let k = 0; k < 3; k++) {
      const v = tri[f * 3 + k];
      if (remap[v] < 0) {
        remap[v] = positions.length / 3;
        positions.push(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]);
        source.push(v);
      }
      indices[o++] = remap[v];
    }
  }
  return { mesh: { positions: Float64Array.from(positions), indices }, source: Uint32Array.from(source) };
}

type Vec = [number, number, number];

interface Collapse {
  cost: number;
  a: number;
  b: number;
  va: number;
  vb: number;
  p: Vec;
}

/** A binary min-heap of collapses by cost. */
class MinHeap {
  private items: Collapse[] = [];

  get size(): number {
    return this.items.length;
  }

  push(e: Collapse): void {
    const h = this.items;
    h.push(e);
    let i = h.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (h[parent].cost <= e.cost) break;
      h[i] = h[parent];
      i = parent;
    }
    h[i] = e;
  }

  pop(): Collapse {
    const h = this.items;
    const top = h[0];
    const last = h.pop()!;
    if (h.length) {
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        if (l >= h.length) break;
        const r = l + 1;
        const c = r < h.length && h[r].cost < h[l].cost ? r : l;
        if (h[c].cost >= last.cost) break;
        h[i] = h[c];
        i = c;
      }
      h[i] = last;
    }
    return top;
  }
}
