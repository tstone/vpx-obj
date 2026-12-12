/** A point or direction: x, y, z. */
export type Vec3 = [number, number, number];

/**
 * An indexed triangle mesh: `positions` holds x, y, z for each vertex and `indices` holds three vertex numbers for each
 * triangle, counter-clockwise seen from outside.
 */
export interface Mesh {
  positions: Float64Array;
  indices: Uint32Array;
}

export function triangleCount(mesh: Mesh): number {
  return mesh.indices.length / 3;
}

export function vertexCount(mesh: Mesh): number {
  return mesh.positions.length / 3;
}

export function bounds(mesh: Mesh): { min: Vec3; max: Vec3 } {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3)
    for (let k = 0; k < 3; k++) {
      if (p[i + k] < min[k]) min[k] = p[i + k];
      if (p[i + k] > max[k]) max[k] = p[i + k];
    }
  return { min, max };
}

/** Width, depth and height of the bounding box. */
export function extent(mesh: Mesh): Vec3 {
  const { min, max } = bounds(mesh);
  return [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
}

/** One mesh holding all the given meshes' triangles. Vertices aren't welded across meshes. */
export function mergeMeshes(meshes: Mesh[]): Mesh {
  if (meshes.length === 1) return meshes[0];
  const positions = new Float64Array(meshes.reduce((n, m) => n + m.positions.length, 0));
  const indices = new Uint32Array(meshes.reduce((n, m) => n + m.indices.length, 0));
  let pv = 0;
  let pi = 0;
  for (const m of meshes) {
    positions.set(m.positions, pv);
    const base = pv / 3;
    for (let i = 0; i < m.indices.length; i++) indices[pi + i] = m.indices[i] + base;
    pv += m.positions.length;
    pi += m.indices.length;
  }
  return { positions, indices };
}

/** Builds a mesh, welding vertices with exactly the same coordinates and dropping triangles with a repeated vertex. */
export class MeshBuilder {
  private positions: number[] = [];
  private indices: number[] = [];
  private ids = new Map<string, number>();

  vertex(x: number, y: number, z: number): number {
    const key = `${x},${y},${z}`;
    let id = this.ids.get(key);
    if (id === undefined) {
      id = this.positions.length / 3;
      this.ids.set(key, id);
      this.positions.push(x, y, z);
    }
    return id;
  }

  triangle(a: number, b: number, c: number): void {
    if (a !== b && b !== c && a !== c) this.indices.push(a, b, c);
  }

  build(): Mesh {
    return { positions: Float64Array.from(this.positions), indices: Uint32Array.from(this.indices) };
  }
}

/** Splits a mesh into its connected pieces, largest (by triangle count) first. */
export function splitConnected(mesh: Mesh): Mesh[] {
  const n = vertexCount(mesh);
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (a: number): number => {
    while (parent[a] !== a) a = parent[a] = parent[parent[a]];
    return a;
  };
  const idx = mesh.indices;
  for (let t = 0; t < idx.length; t += 3) {
    const a = find(idx[t]);
    for (let k = 1; k < 3; k++) {
      const b = find(idx[t + k]);
      if (a !== b) parent[b] = a;
    }
  }

  const groups = new Map<number, number[]>();
  for (let t = 0; t < idx.length; t += 3) {
    const root = find(idx[t]);
    let list = groups.get(root);
    if (!list) groups.set(root, (list = []));
    list.push(t / 3);
  }

  const remap = new Int32Array(n).fill(-1);
  const pieces = [...groups.values()].sort((a, b) => b.length - a.length);
  return pieces.map((tris) => {
    const positions: number[] = [];
    const indices = new Uint32Array(tris.length * 3);
    tris.forEach((t, i) => {
      for (let k = 0; k < 3; k++) {
        const v = idx[t * 3 + k];
        if (remap[v] < 0) {
          remap[v] = positions.length / 3;
          positions.push(mesh.positions[v * 3], mesh.positions[v * 3 + 1], mesh.positions[v * 3 + 2]);
        }
        indices[i * 3 + k] = remap[v];
      }
    });
    // vertices belong to one piece only, so the remap needs no reset between pieces
    return { positions: Float64Array.from(positions), indices };
  });
}

/** Reverses the winding of every triangle, which turns the mesh inside out. */
export function flipWinding(mesh: Mesh): Mesh {
  const indices = mesh.indices.slice();
  for (let t = 0; t < indices.length; t += 3) {
    const b = indices[t + 1];
    indices[t + 1] = indices[t + 2];
    indices[t + 2] = b;
  }
  return { positions: mesh.positions, indices };
}
