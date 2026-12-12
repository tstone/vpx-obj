import { vertexCount, type Mesh } from './mesh.js';

/** How sound a mesh is. */
export interface MeshCheck {
  /** Edges with a face on one side only: holes in the surface. */
  openEdges: number;
  /** Edges that two faces run the same way along: faces wound inconsistently, or more than two faces on an edge. */
  badEdges: number;
  /** No open or bad edges: the mesh is a closed surface. */
  closed: boolean;
  /** Enclosed volume, cubic units. Negative when the faces point inward. Only meaningful for a closed mesh. */
  volume: number;
}

export function checkMesh(mesh: Mesh): MeshCheck {
  const n = vertexCount(mesh);
  const p = mesh.positions;
  const idx = mesh.indices;
  const directed = new Map<number, number>();
  let volume = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    volume +=
      p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) -
      p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) +
      p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
    for (let k = 0; k < 3; k++) {
      const key = idx[t + k] * n + idx[t + ((k + 1) % 3)];
      directed.set(key, (directed.get(key) ?? 0) + 1);
    }
  }
  let openEdges = 0;
  let badEdges = 0;
  for (const [key, count] of directed) {
    if (count > 1) badEdges++;
    const from = Math.floor(key / n);
    const to = key - from * n;
    if (!directed.has(to * n + from)) openEdges++;
  }
  return { openEdges, badEdges, closed: openEdges === 0 && badEdges === 0, volume: volume / 6 };
}
