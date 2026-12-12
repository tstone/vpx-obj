import { extent, splitConnected, triangleCount, type Mesh, type Vec3 } from './mesh.js';
import { readStl } from './stl.js';
import { read3mf } from './threemf.js';

/** A 3D-print model, split into the parts that can be converted on their own. */
export interface Model {
  format: 'stl' | '3mf';
  parts: ModelPart[];
}

export interface ModelPart {
  name: string;
  /** In millimetres, as printed: Z up. */
  mesh: Mesh;
  triangles: number;
  /** Width, depth and height in millimetres. */
  sizeMm: Vec3;
}

/**
 * Reads an STL (binary or text) or a 3MF. A 3MF's parts are its build items; an STL's are its connected pieces,
 * largest first, since an STL holding several models keeps them as separate pieces.
 */
export function readModel(bytes: Uint8Array, fileName = ''): Model {
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
  if (isZip || /\.3mf$/i.test(fileName)) {
    if (!isZip) throw new Error('This .3mf file is not a zip archive, so it is not a valid 3MF');
    const items = read3mf(bytes);
    if (items.length === 0) throw new Error('This 3MF has no printable objects');
    return { format: '3mf', parts: items.map((item) => part(item.name, item.mesh)) };
  }
  const mesh = readStl(bytes);
  if (triangleCount(mesh) === 0) throw new Error('No triangles found: not an STL or 3MF file, or an empty one');
  const pieces = splitConnected(mesh);
  return { format: 'stl', parts: pieces.map((m, i) => part(`piece ${i + 1}`, m)) };
}

function part(name: string, mesh: Mesh): ModelPart {
  return { name, mesh, triangles: triangleCount(mesh), sizeMm: extent(mesh) };
}
