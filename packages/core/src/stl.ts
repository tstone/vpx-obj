import { strFromU8 } from 'fflate';
import { MeshBuilder, type Mesh } from './mesh.js';

/** Reads a binary or text STL into one welded mesh, in the file's units (millimetres by convention). */
export function readStl(bytes: Uint8Array): Mesh {
  return isBinaryStl(bytes) ? readBinary(bytes) : readText(strFromU8(bytes, true));
}

function isBinaryStl(bytes: Uint8Array): boolean {
  if (bytes.length < 84) return false;
  const count = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(80, true);
  // a binary STL's size follows from its triangle count; some binary files also start with "solid"
  if (bytes.length === 84 + count * 50) return true;
  const head = strFromU8(bytes.subarray(0, Math.min(bytes.length, 512)), true);
  return !/^\s*solid\b[\s\S]*facet/.test(head);
}

function readBinary(bytes: Uint8Array): Mesh {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = Math.min(view.getUint32(80, true), Math.floor((bytes.length - 84) / 50));
  const builder = new MeshBuilder();
  const ids = [0, 0, 0];
  for (let i = 0; i < count; i++) {
    const o = 84 + i * 50 + 12; // skip the stored normal: the winding decides which way a face points
    for (let k = 0; k < 3; k++) {
      const p = o + k * 12;
      ids[k] = builder.vertex(view.getFloat32(p, true), view.getFloat32(p + 4, true), view.getFloat32(p + 8, true));
    }
    builder.triangle(ids[0], ids[1], ids[2]);
  }
  return builder.build();
}

function readText(text: string): Mesh {
  const builder = new MeshBuilder();
  const corner = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/g;
  const ids: number[] = [];
  for (const m of text.matchAll(corner)) {
    // round through float32 so a text STL welds like the same model saved as binary
    ids.push(builder.vertex(Math.fround(+m[1]), Math.fround(+m[2]), Math.fround(+m[3])));
    if (ids.length === 3) {
      builder.triangle(ids[0], ids[1], ids[2]);
      ids.length = 0;
    }
  }
  return builder.build();
}
