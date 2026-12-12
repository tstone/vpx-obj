import { deflateSync } from 'node:zlib';
import { bounds, type Mesh } from 'vpx-obj-core';

const PANEL_W = 500;
const PANEL_H = 600;
const BALL_RADIUS = 25; // a pinball is 50 VPX units across
/** Toward the light, in view space: above, to the left of and in front of the camera. */
const LIGHT = normalize([-0.4, -0.6, 0.7]);

/**
 * Renders a converted mesh (table space: Z up, the player toward -Y) to a PNG with two views: from the player's side
 * and a little to the right, and from the right. A pinball stands next to it for scale.
 */
export function renderPreview(mesh: Mesh): Uint8Array {
  const { max } = bounds(mesh);
  // the ball stands to the model's side as each view sees it
  const views = [
    { yaw: -25, pitch: 15, ball: sphere([max[0] + BALL_RADIUS + 10, 0, BALL_RADIUS], BALL_RADIUS) },
    { yaw: -90, pitch: 10, ball: sphere([0, max[1] + BALL_RADIUS + 10, BALL_RADIUS], BALL_RADIUS) },
  ];
  const width = PANEL_W * views.length;
  const img = new Uint8Array(width * PANEL_H * 3).fill(40);
  views.forEach((view, i) => drawPanel(img, width, i * PANEL_W, [mesh, view.ball], view.yaw, view.pitch));
  return encodePng(img, width, PANEL_H);
}

type Vec = [number, number, number];

const COLORS: Vec[] = [
  [230, 200, 160],
  [190, 195, 205],
];

function drawPanel(img: Uint8Array, width: number, left: number, meshes: Mesh[], yawDeg: number, pitchDeg: number) {
  const yaw = (yawDeg * Math.PI) / 180;
  const pitch = (pitchDeg * Math.PI) / 180;
  // turn about Z, then tilt toward the camera, which looks along +Y from the player's side
  const toView = (x: number, y: number, z: number): Vec => {
    const x1 = x * Math.cos(yaw) - y * Math.sin(yaw);
    const y1 = x * Math.sin(yaw) + y * Math.cos(yaw);
    return [x1, y1 * Math.cos(pitch) - z * Math.sin(pitch), y1 * Math.sin(pitch) + z * Math.cos(pitch)];
  };
  const projected = meshes.map((m) => {
    const out = new Float64Array(m.positions.length);
    for (let i = 0; i < m.positions.length; i += 3)
      out.set(toView(m.positions[i], m.positions[i + 1], m.positions[i + 2]), i);
    return out;
  });
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const p of projected)
    for (let i = 0; i < p.length; i += 3) {
      minX = Math.min(minX, p[i]); maxX = Math.max(maxX, p[i]);
      minZ = Math.min(minZ, p[i + 2]); maxZ = Math.max(maxZ, p[i + 2]);
    }
  const s = Math.min((PANEL_W - 40) / (maxX - minX || 1), (PANEL_H - 40) / (maxZ - minZ || 1));
  const depth = new Float32Array(PANEL_W * PANEL_H).fill(Infinity);

  meshes.forEach((mesh, mi) => {
    const p = projected[mi];
    const idx = mesh.indices;
    for (let t = 0; t < idx.length; t += 3) {
      const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
      // the view only turns the mesh, so the winding still gives the outward normal
      const n = normalize(cross(
        [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]],
        [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]],
      ));
      const shade = 0.25 + 0.75 * Math.max(0, n[0] * LIGHT[0] + n[1] * LIGHT[1] + n[2] * LIGHT[2]);
      const X = [a, b, c].map((v) => PANEL_W / 2 + (p[v] - (minX + maxX) / 2) * s);
      const Y = [a, b, c].map((v) => PANEL_H / 2 - (p[v + 2] - (minZ + maxZ) / 2) * s);
      const D = [a, b, c].map((v) => p[v + 1]);
      const area = (X[1] - X[0]) * (Y[2] - Y[0]) - (X[2] - X[0]) * (Y[1] - Y[0]);
      if (area === 0) continue;
      const x0 = Math.max(Math.floor(Math.min(...X)), 0), x1 = Math.min(Math.ceil(Math.max(...X)), PANEL_W - 1);
      const y0 = Math.max(Math.floor(Math.min(...Y)), 0), y1 = Math.min(Math.ceil(Math.max(...Y)), PANEL_H - 1);
      for (let y = y0; y <= y1; y++)
        for (let x = x0; x <= x1; x++) {
          const px = x + 0.5, py = y + 0.5;
          const w0 = ((X[1] - px) * (Y[2] - py) - (X[2] - px) * (Y[1] - py)) / area;
          const w1 = ((X[2] - px) * (Y[0] - py) - (X[0] - px) * (Y[2] - py)) / area;
          const w2 = 1 - w0 - w1;
          if (w0 < 0 || w1 < 0 || w2 < 0) continue;
          const d = w0 * D[0] + w1 * D[1] + w2 * D[2];
          if (d >= depth[y * PANEL_W + x]) continue;
          depth[y * PANEL_W + x] = d;
          const o = (y * width + left + x) * 3;
          img[o] = COLORS[mi][0] * shade;
          img[o + 1] = COLORS[mi][1] * shade;
          img[o + 2] = COLORS[mi][2] * shade;
        }
    }
  });
}

function sphere(center: Vec, r: number): Mesh {
  const rings = 16, segments = 24;
  const positions: number[] = [center[0], center[1], center[2] + r];
  for (let i = 1; i < rings; i++) {
    const phi = (Math.PI * i) / rings;
    for (let j = 0; j < segments; j++) {
      const th = (2 * Math.PI * j) / segments;
      positions.push(
        center[0] + r * Math.sin(phi) * Math.cos(th),
        center[1] + r * Math.sin(phi) * Math.sin(th),
        center[2] + r * Math.cos(phi),
      );
    }
  }
  positions.push(center[0], center[1], center[2] - r);
  const ring = (i: number, j: number) => 1 + (i - 1) * segments + (j % segments);
  const last = positions.length / 3 - 1;
  const indices: number[] = [];
  for (let j = 0; j < segments; j++) {
    indices.push(0, ring(1, j), ring(1, j + 1));
    for (let i = 1; i < rings - 1; i++)
      indices.push(ring(i, j), ring(i + 1, j), ring(i + 1, j + 1), ring(i, j), ring(i + 1, j + 1), ring(i, j + 1));
    indices.push(last, ring(rings - 1, j + 1), ring(rings - 1, j));
  }
  return { positions: Float64Array.from(positions), indices: Uint32Array.from(indices) };
}

function cross(u: Vec, w: Vec): Vec {
  return [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
}

function normalize(v: number[]): Vec {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

function encodePng(rgb: Uint8Array, width: number, height: number): Uint8Array {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) Buffer.from(rgb.buffer, rgb.byteOffset + y * width * 3, width * 3).copy(raw, y * (width * 3 + 1) + 1);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  let c = 0xffffffff;
  for (const x of body) c = CRC_TABLE[(c ^ x) & 0xff] ^ (c >>> 8);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE((c ^ 0xffffffff) >>> 0, body.length + 4);
  return out;
}
