import { strFromU8, unzipSync } from 'fflate';
import type { Mesh } from './mesh.js';

/** One build item of a 3MF: an object as it sits on the build plate, in millimetres. */
export interface ThreeMfItem {
  name: string;
  mesh: Mesh;
}

/**
 * Reads the build items of a 3MF, with components resolved and placed by their transforms. Follows components into
 * other model files (the production extension's `p:path`, used by Bambu Studio and Orca Slicer), and leaves out the
 * parts a slicer marks as not printed (negative parts, modifiers, support blockers and enforcers).
 */
export function read3mf(bytes: Uint8Array): ThreeMfItem[] {
  const zip = unzipSync(bytes, {
    filter: (f) => f.name.endsWith('.model') || f.name.endsWith('.rels') || f.name.endsWith('model_settings.config'),
  });
  const text = (name: string): string | undefined => {
    const data = zip[name.replace(/^\//, '')];
    return data && strFromU8(data);
  };

  const rels = text('_rels/.rels') ?? '';
  const rootPath = /Target="([^"]+)"[^>]*Type="[^"]*\/3dmodel"/.exec(rels)?.[1] ??
    /Type="[^"]*\/3dmodel"[^>]*Target="([^"]+)"/.exec(rels)?.[1] ??
    '/3D/3dmodel.model';
  const rootXml = text(rootPath);
  if (rootXml === undefined) throw new Error(`3MF has no model file at ${rootPath}`);
  const unitScale = UNIT_MM[/<model\b[^>]*\bunit="([^"]+)"/.exec(rootXml)?.[1] ?? 'millimeter'] ?? 1;
  const settings = readSettings(text('Metadata/model_settings.config'));

  const files = new Map<string, Map<string, string>>();
  const objectsIn = (path: string): Map<string, string> => {
    let objects = files.get(path);
    if (!objects) {
      const xml = path === rootPath ? rootXml : text(path);
      if (xml === undefined) throw new Error(`3MF has no model file at ${path}`);
      objects = new Map();
      for (const m of xml.matchAll(/<object\s([^>]*)>([\s\S]*?)<\/object>/g)) objects.set(attr(m[1], 'id')!, m[0]);
      files.set(path, objects);
    }
    return objects;
  };
  const meshCache = new Map<string, { positions: number[]; indices: number[] }>();
  const meshOf = (path: string, id: string, body: string) => {
    const key = `${path}#${id}`;
    let mesh = meshCache.get(key);
    if (!mesh) meshCache.set(key, (mesh = parseMesh(body)));
    return mesh;
  };

  const items: ThreeMfItem[] = [];
  const build = /<build\b[^>]*>([\s\S]*?)<\/build>/.exec(rootXml)?.[1] ?? '';
  for (const item of build.matchAll(/<item\s([^>]*?)\/?>/g)) {
    const rootId = attr(item[1], 'objectid')!;
    const itemPath = attr(item[1], 'p:path') ?? rootPath;
    const positions: number[] = [];
    const indices: number[] = [];

    const emit = (id: string, path: string, matrix: Matrix, depth: number): void => {
      const body = objectsIn(path).get(id);
      if (body === undefined) throw new Error(`3MF object ${id} is missing from ${path}`);
      if (depth === 0 && /\btype="(support|solidsupport)"/.test(body.slice(0, body.indexOf('>')))) return;
      if (body.includes('<mesh')) {
        const mesh = meshOf(path, id, body);
        const base = positions.length / 3;
        for (let i = 0; i < mesh.positions.length; i += 3) {
          const [x, y, z] = apply(matrix, mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]);
          positions.push(x * unitScale, y * unitScale, z * unitScale);
        }
        // a transform that mirrors turns the faces inside out; reverse the winding back
        if (determinant(matrix) < 0)
          for (let t = 0; t < mesh.indices.length; t += 3)
            indices.push(mesh.indices[t] + base, mesh.indices[t + 2] + base, mesh.indices[t + 1] + base);
        else for (const v of mesh.indices) indices.push(v + base);
      }
      for (const c of body.matchAll(/<component\s([^>]*?)\/?>/g)) {
        const childId = attr(c[1], 'objectid')!;
        if (depth === 0 && !settings.isPrinted(rootId, childId)) continue;
        const childMatrix = multiply(parseMatrix(attr(c[1], 'transform')), matrix);
        emit(childId, attr(c[1], 'p:path') ?? path, childMatrix, depth + 1);
      }
    };
    emit(rootId, itemPath, parseMatrix(attr(item[1], 'transform')), 0);
    if (indices.length === 0) continue;

    const rootTag = objectsIn(itemPath).get(rootId)!;
    const name = settings.names.get(rootId) ?? attr(rootTag.slice(0, rootTag.indexOf('>')), 'name') ?? `object ${rootId}`;
    items.push({ name, mesh: { positions: Float64Array.from(positions), indices: Uint32Array.from(indices) } });
  }
  return items;
}

const UNIT_MM: Record<string, number> = {
  micron: 0.001,
  millimeter: 1,
  centimeter: 10,
  inch: 25.4,
  foot: 304.8,
  meter: 1000,
};

/** A 3MF transform: 3x3 rotation and scale by rows, then the translation. Points are row vectors: p' = p * M. */
type Matrix = number[];

const IDENTITY: Matrix = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];

function parseMatrix(s: string | undefined): Matrix {
  if (!s) return IDENTITY;
  const m = s.trim().split(/\s+/).map(Number);
  return m.length === 12 && m.every(Number.isFinite) ? m : IDENTITY;
}

/** a, then b. */
function multiply(a: Matrix, b: Matrix): Matrix {
  const r: number[] = [];
  for (let i = 0; i < 4; i++)
    for (let j = 0; j < 3; j++) {
      const row = i < 3 ? i * 3 : 9;
      let v = a[row] * b[j] + a[row + 1] * b[3 + j] + a[row + 2] * b[6 + j];
      if (i === 3) v += b[9 + j];
      r.push(v);
    }
  return r;
}

function apply(m: Matrix, x: number, y: number, z: number): [number, number, number] {
  return [
    x * m[0] + y * m[3] + z * m[6] + m[9],
    x * m[1] + y * m[4] + z * m[7] + m[10],
    x * m[2] + y * m[5] + z * m[8] + m[11],
  ];
}

function determinant(m: Matrix): number {
  return m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);
}

function attr(tag: string, name: string): string | undefined {
  const at = tag.search(new RegExp(`(^|\\s)${name.replace(':', '\\:')}="`));
  if (at < 0) return undefined;
  const start = tag.indexOf('"', at) + 1;
  return decodeEntities(tag.slice(start, tag.indexOf('"', start)));
}

function decodeEntities(s: string): string {
  return s.includes('&')
    ? s
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
        .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
        .replace(/&amp;/g, '&')
    : s;
}

function parseMesh(body: string): { positions: number[]; indices: number[] } {
  const positions: number[] = [];
  const indices: number[] = [];
  const vertices = body.slice(body.indexOf('<vertices'), body.indexOf('</vertices>'));
  for (const v of vertices.matchAll(/<vertex\s([^>]*?)\/?>/g)) {
    const a = v[1];
    positions.push(num(a, 'x'), num(a, 'y'), num(a, 'z'));
  }
  const triangles = body.slice(body.indexOf('<triangles'), body.indexOf('</triangles>'));
  for (const t of triangles.matchAll(/<triangle\s([^>]*?)\/?>/g)) {
    const a = num(t[1], 'v1');
    const b = num(t[1], 'v2');
    const c = num(t[1], 'v3');
    if (a !== b && b !== c && a !== c) indices.push(a, b, c);
  }
  return { positions, indices };
}

/** A number attribute, read without a regular expression: meshes have millions of them. */
function num(tag: string, name: string): number {
  let at = -1;
  for (;;) {
    at = tag.indexOf(`${name}="`, at + 1);
    if (at < 0) return NaN;
    if (at === 0 || tag.charCodeAt(at - 1) <= 32) break;
  }
  const start = at + name.length + 2;
  return +tag.slice(start, tag.indexOf('"', start));
}

/** Object names and part types from Bambu Studio's and Orca Slicer's Metadata/model_settings.config. */
function readSettings(xml: string | undefined) {
  const names = new Map<string, string>();
  const skipped = new Set<string>();
  for (const o of (xml ?? '').matchAll(/<object id="([^"]+)">([\s\S]*?)<\/object>/g)) {
    const [, objectId, body] = o;
    const head = body.split('<part')[0];
    const name = /<metadata key="name" value="([^"]*)"/.exec(head)?.[1];
    if (name) names.set(objectId, decodeEntities(name));
    for (const p of body.matchAll(/<part id="([^"]+)" subtype="([^"]+)"/g))
      if (p[2] !== 'normal_part') skipped.add(`${objectId}/${p[1]}`);
  }
  return {
    names,
    isPrinted: (objectId: string, partId: string) => !skipped.has(`${objectId}/${partId}`),
  };
}
