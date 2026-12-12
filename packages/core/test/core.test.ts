import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  checkMesh,
  clusterSimplify,
  convert,
  decimate,
  extent,
  MM_PER_VPU,
  readModel,
  triangleCount,
  type Mesh,
} from '../src/index.js';

/** An axis-aligned box from (x0, y0, z0) to (x1, y1, z1), faces outward. */
function box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): Mesh {
  const positions = Float64Array.from([
    x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0,
    x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1,
  ]);
  // prettier-ignore
  const indices = Uint32Array.from([
    0, 2, 1, 0, 3, 2, // bottom
    4, 5, 6, 4, 6, 7, // top
    0, 1, 5, 0, 5, 4, // front (-Y)
    2, 3, 7, 2, 7, 6, // back
    1, 2, 6, 1, 6, 5, // right
    3, 0, 4, 3, 4, 7, // left
  ]);
  return { positions, indices };
}

/** A sphere of the given radius split into many triangles, faces outward. */
function sphere(radius: number, rings: number, segments: number): Mesh {
  const positions: number[] = [0, 0, radius];
  for (let r = 1; r < rings; r++) {
    const phi = (Math.PI * r) / rings;
    for (let s = 0; s < segments; s++) {
      const theta = (2 * Math.PI * s) / segments;
      positions.push(radius * Math.sin(phi) * Math.cos(theta), radius * Math.sin(phi) * Math.sin(theta), radius * Math.cos(phi));
    }
  }
  positions.push(0, 0, -radius);
  const ring = (r: number, s: number) => 1 + (r - 1) * segments + (s % segments);
  const bottom = positions.length / 3 - 1;
  const indices: number[] = [];
  for (let s = 0; s < segments; s++) {
    indices.push(0, ring(1, s), ring(1, s + 1));
    for (let r = 1; r < rings - 1; r++) {
      indices.push(ring(r, s), ring(r + 1, s), ring(r + 1, s + 1));
      indices.push(ring(r, s), ring(r + 1, s + 1), ring(r, s + 1));
    }
    indices.push(bottom, ring(rings - 1, s + 1), ring(rings - 1, s));
  }
  return { positions: Float64Array.from(positions), indices: Uint32Array.from(indices) };
}

function binaryStl(...meshes: Mesh[]): Uint8Array {
  const count = meshes.reduce((n, m) => n + triangleCount(m), 0);
  const bytes = new Uint8Array(84 + count * 50);
  const view = new DataView(bytes.buffer);
  view.setUint32(80, count, true);
  let o = 84;
  for (const m of meshes)
    for (let t = 0; t < m.indices.length; t += 3) {
      for (let k = 0; k < 3; k++)
        for (let a = 0; a < 3; a++) view.setFloat32(o + 12 + k * 12 + a * 4, m.positions[m.indices[t + k] * 3 + a], true);
      o += 50;
    }
  return bytes;
}

function textStl(mesh: Mesh): Uint8Array {
  const lines = ['solid test'];
  for (let t = 0; t < mesh.indices.length; t += 3) {
    lines.push('  facet normal 0 0 0', '    outer loop');
    for (let k = 0; k < 3; k++) {
      const v = mesh.indices[t + k] * 3;
      lines.push(`      vertex ${mesh.positions[v]} ${mesh.positions[v + 1]} ${mesh.positions[v + 2]}`);
    }
    lines.push('    endloop', '  endfacet');
  }
  lines.push('endsolid test');
  return strToU8(lines.join('\n'));
}

function meshXml(mesh: Mesh): string {
  const v: string[] = [];
  for (let i = 0; i < mesh.positions.length; i += 3)
    v.push(`<vertex x="${mesh.positions[i]}" y="${mesh.positions[i + 1]}" z="${mesh.positions[i + 2]}"/>`);
  const t: string[] = [];
  for (let i = 0; i < mesh.indices.length; i += 3)
    t.push(`<triangle v1="${mesh.indices[i]}" v2="${mesh.indices[i + 1]}" v3="${mesh.indices[i + 2]}"/>`);
  return `<mesh><vertices>${v.join('')}</vertices><triangles>${t.join('')}</triangles></mesh>`;
}

describe('readModel', () => {
  it('reads a binary STL and splits it into pieces, largest first', () => {
    const model = readModel(binaryStl(box(0, 0, 0, 10, 10, 10), sphere(5, 8, 8)));
    expect(model.format).toBe('stl');
    expect(model.parts.map((p) => p.triangles)).toEqual([8 * 8 * 2 - 16, 12]);
    expect(model.parts[1].sizeMm).toEqual([10, 10, 10]);
  });

  it('reads a text STL and welds its corners', () => {
    const model = readModel(textStl(box(0, 0, 0, 1, 2, 3)));
    expect(model.parts).toHaveLength(1);
    expect(model.parts[0].mesh.positions.length / 3).toBe(8);
    expect(checkMesh(model.parts[0].mesh).closed).toBe(true);
  });

  it('reads a 3MF with components in another file, and leaves out negative parts', () => {
    const root = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="centimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06">
 <resources>
  <object id="3" type="model">
   <components>
    <component p:path="/3D/Objects/object_1.model" objectid="1" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>
    <component p:path="/3D/Objects/object_1.model" objectid="2" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>
   </components>
  </object>
  <object id="4" name="Mirrored &amp; moved" type="model">${meshXml(box(0, 0, 0, 1, 1, 1))}</object>
 </resources>
 <build>
  <item objectid="3" transform="1 0 0 0 1 0 0 0 1 5 5 0"/>
  <item objectid="4" transform="-1 0 0 0 1 0 0 0 1 0 0 0"/>
 </build>
</model>`;
    const objects = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="centimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
 <resources>
  <object id="1" type="model">${meshXml(box(0, 0, 0, 2, 2, 2))}</object>
  <object id="2" type="model">${meshXml(box(0, 0, 0, 1, 1, 1))}</object>
 </resources>
</model>`;
    const settings = `<?xml version="1.0" encoding="UTF-8"?>
<config>
  <object id="3">
    <metadata key="name" value="Tower"/>
    <part id="1" subtype="normal_part"><metadata key="name" value="body"/></part>
    <part id="2" subtype="negative_part"><metadata key="name" value="cutter"/></part>
  </object>
</config>`;
    const rels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
 <Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>`;
    const zip = zipSync({
      '_rels/.rels': strToU8(rels),
      '3D/3dmodel.model': strToU8(root),
      '3D/Objects/object_1.model': strToU8(objects),
      'Metadata/model_settings.config': strToU8(settings),
    });

    const model = readModel(zip, 'test.3mf');
    expect(model.format).toBe('3mf');
    expect(model.parts.map((p) => p.name)).toEqual(['Tower', 'Mirrored & moved']);
    // the negative part is left out; centimetres become millimetres
    expect(model.parts[0].triangles).toBe(12);
    expect(model.parts[0].sizeMm).toEqual([20, 20, 20]);
    // the mirrored item still faces outward
    const mirrored = checkMesh(model.parts[1].mesh);
    expect(mirrored.closed).toBe(true);
    expect(mirrored.volume).toBeCloseTo(1000);
  });

  it('refuses a file that is neither', () => {
    expect(() => readModel(strToU8('hello'), 'x.stl')).toThrow(/No triangles/);
  });
});

describe('decimate', () => {
  it('keeps a sphere closed, near its volume, at the triangle count asked for', () => {
    const ball = sphere(10, 60, 80);
    const before = checkMesh(ball);
    const reduced = decimate(ball, 1000);
    const after = checkMesh(reduced);
    expect(triangleCount(reduced)).toBeLessThanOrEqual(1000);
    expect(triangleCount(reduced)).toBeGreaterThan(900);
    expect(after.closed).toBe(true);
    expect(Math.abs(after.volume / before.volume - 1)).toBeLessThan(0.02);
  });

  it('leaves a mesh already under the target alone', () => {
    const cube = box(0, 0, 0, 1, 1, 1);
    expect(decimate(cube, 100)).toBe(cube);
  });
});

describe('convert', () => {
  const model = readModel(binaryStl(box(0, 0, 0, 10 * MM_PER_VPU, 20 * MM_PER_VPU, 30 * MM_PER_VPU)));

  it('sizes the model in VPX units, centered, with its base at Z = 0', () => {
    const result = convert(model);
    result.size.forEach((s, i) => expect(s).toBeCloseTo([10, 20, 30][i], 4));
    expect(result.check.closed).toBe(true);
    const z = result.mesh.positions.filter((_, i) => i % 3 === 2);
    expect(Math.min(...z)).toBeCloseTo(0);
    const x = result.mesh.positions.filter((_, i) => i % 3 === 0);
    expect(Math.min(...x)).toBeCloseTo(-5);
  });

  it('scales to fit a height', () => {
    const result = convert(model, { fit: { dimension: 'height', size: 150 } });
    expect(result.scale).toBeCloseTo(5);
    expect(result.size[2]).toBeCloseTo(150);
    expect(result.size[0]).toBeCloseTo(50);
  });

  it('turns the model about Z', () => {
    const result = convert(model, { rotate: [0, 0, 90] });
    expect(result.size[0]).toBeCloseTo(20);
    expect(result.size[1]).toBeCloseTo(10);
  });

  it('turns inside-out faces outward', () => {
    const cube = box(0, 0, 0, 1, 1, 1);
    const inverted = { positions: cube.positions, indices: cube.indices.slice() };
    for (let t = 0; t < inverted.indices.length; t += 3)
      [inverted.indices[t + 1], inverted.indices[t + 2]] = [inverted.indices[t + 2], inverted.indices[t + 1]];
    const result = convert(readModel(binaryStl(inverted)));
    expect(result.flipped).toBe(true);
    expect(result.check.volume).toBeGreaterThan(0);
  });

  it('writes an OBJ turned for VPX: Z negated, with UVs and normals', () => {
    const { obj } = convert(model, { comment: 'test' });
    const lines = obj.split('\n');
    expect(lines[0]).toBe('# test');
    const v = lines.filter((l) => l.startsWith('v ')).map((l) => l.split(' ').slice(1).map(Number));
    expect(v).toHaveLength(8);
    // base at file Z = 0, the top at -30: VPX's import negates Z back to up
    expect(Math.max(...v.map((p) => p[2]))).toBeCloseTo(0);
    expect(Math.min(...v.map((p) => p[2]))).toBeCloseTo(-30);
    expect(lines.some((l) => l.startsWith('vt '))).toBe(true);
    expect(lines.some((l) => l.startsWith('vn '))).toBe(true);
    expect(lines.filter((l) => l.startsWith('f '))).toHaveLength(12);
    expect(lines.find((l) => l.startsWith('f '))).toMatch(/^f \d+\/\d+\/\d+ \d+\/\d+\/\d+ \d+\/\d+\/\d+$/);
  });

  it('rejects a part number it does not have', () => {
    expect(() => convert(model, { parts: [3] })).toThrow(/no part 4/);
  });

  it('reduces to the triangle count asked for', () => {
    const ball = readModel(binaryStl(sphere(10, 40, 40)));
    expect(convert(ball, { maxTriangles: 500 }).triangles).toBeLessThanOrEqual(500);
    expect(extent(ball.parts[0].mesh)[2]).toBeCloseTo(20);
  });
});

describe('part tracking', () => {
  const twoBoxes = readModel(binaryStl(box(0, 0, 0, 10, 10, 10), sphere(5, 30, 30)));

  it('says which part each vertex came from, through reducing', () => {
    const result = convert(twoBoxes, { maxTriangles: 300 });
    const parts = new Set(result.vertexPart);
    expect(parts).toEqual(new Set([0, 1]));
    // every triangle's corners belong to one part
    const idx = result.mesh.indices;
    for (let t = 0; t < idx.length; t += 3) {
      expect(result.vertexPart[idx[t + 1]]).toBe(result.vertexPart[idx[t]]);
      expect(result.vertexPart[idx[t + 2]]).toBe(result.vertexPart[idx[t]]);
    }
  });

  it('gives the transform that places the model as converted', () => {
    const result = convert(twoBoxes, { parts: [1], rotate: [0, 0, 90], scale: 2 });
    const { matrix: m, offset: o } = result.transform;
    const place = (x: number, y: number, z: number) => [
      m[0] * x + m[1] * y + m[2] * z + o[0],
      m[3] * x + m[4] * y + m[5] * z + o[1],
      m[6] * x + m[7] * y + m[8] * z + o[2],
    ];
    const src = twoBoxes.parts[1].mesh.positions;
    const placed = place(src[0], src[1], src[2]);
    // nothing was reduced, so vertex 0 of the result is vertex 0 of the part
    placed.forEach((x, k) => expect(result.mesh.positions[k]).toBeCloseTo(x, 6));
  });
});

describe('clusterSimplify', () => {
  it('cuts a detailed mesh down to about the size asked for', () => {
    const ball = sphere(10, 200, 200);
    const rough = clusterSimplify(ball, 2000);
    expect(triangleCount(rough)).toBeLessThanOrEqual(2500);
    expect(triangleCount(rough)).toBeGreaterThan(300);
    expect(extent(rough)[2]).toBeGreaterThan(17);
  });
});
