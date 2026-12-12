/// <reference lib="webworker" />
import { clusterSimplify, convert, readModel, type Model } from 'vpx-obj-core';
import type { FromWorker, PartPreview, ToWorker } from './messages';

// Reading and reducing a large model takes seconds, so it runs here, off the page's thread.

declare const self: DedicatedWorkerGlobalScope;

/** Triangles in the rough copies of all parts together: enough to tell them apart, quick to draw. */
const PREVIEW_TRIANGLES = 250_000;

let model: Model | undefined;
let fileName = '';

const send = (message: FromWorker, transfer: Transferable[] = []) => self.postMessage(message, transfer);

self.onmessage = (event: MessageEvent<ToWorker>) => {
  const message = event.data;
  try {
    if (message.type === 'load') {
      model = undefined;
      fileName = message.name;
      send({ type: 'progress', stage: 'Reading model', fraction: 0 });
      model = readModel(new Uint8Array(message.bytes), message.name);
      const total = model.parts.reduce((n, p) => n + p.triangles, 0);
      const previews: PartPreview[] = model.parts.map((p) => {
        const rough = clusterSimplify(p.mesh, Math.max(1500, Math.round((PREVIEW_TRIANGLES * p.triangles) / total)));
        // a copy of the indices: unreduced, they are still the model's own, and sending them would empty it
        return { positions: Float32Array.from(rough.positions), indices: rough.indices.slice() };
      });
      send(
        {
          type: 'loaded',
          format: model.format,
          parts: model.parts.map((p) => ({ name: p.name, triangles: p.triangles, sizeMm: p.sizeMm })),
          previews,
        },
        previews.flatMap((p) => [p.positions.buffer, p.indices.buffer]),
      );
    } else {
      if (!model) throw new Error('No model loaded');
      const parts = message.options.parts ?? model.parts.map((_, i) => i);
      const which = parts.map((i) => model!.parts[i]?.name).join(', ');
      const result = convert(model, {
        ...message.options,
        comment: `${which} from ${fileName}, converted by vpx-obj. VPX units; import at Size 1.`,
        onProgress: (stage, fraction) => send({ type: 'progress', stage, fraction }),
      });
      const positions = Float32Array.from(result.mesh.positions);
      // a copy: without reducing, the indices are still the loaded model's, and sending them would empty it
      const indices = result.mesh.indices.slice();
      send(
        {
          type: 'converted',
          obj: result.obj,
          positions,
          indices,
          vertexPart: result.vertexPart,
          transform: result.transform,
          summary: {
            size: result.size,
            triangles: result.triangles,
            sourceTriangles: result.sourceTriangles,
            scale: result.scale,
            check: result.check,
            flipped: result.flipped,
          },
        },
        [positions.buffer, indices.buffer, result.vertexPart.buffer],
      );
    }
  } catch (e) {
    send({ type: 'error', message: e instanceof Error ? e.message : String(e) });
  }
};
