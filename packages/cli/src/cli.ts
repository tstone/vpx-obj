#!/usr/bin/env node
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { convert, DEFAULT_MAX_TRIANGLES, readModel, type ConvertOptions, type Model, type Vec3 } from 'vpx-obj-core';
import { renderPreview } from './preview.js';

const HELP = `vpx-obj: convert STL and 3MF models to OBJ files for Visual Pinball X primitives

Usage: vpx-obj <file.stl|file.3mf>... [options]

The OBJ is written next to the model, in VPX units, upright, centered, with its base at Z = 0.
Import it in VPX with Size 1 and "Convert coordinate system" on.

Options:
  -l, --list             List the model's parts and their sizes, and convert nothing
  -p, --parts <list>     Parts to convert, by number from --list: 2 or 1,3 (default: all, merged)
      --split            Write each part to its own OBJ
  -t, --triangles <n>    Reduce to at most n triangles; 0 keeps them all (default ${DEFAULT_MAX_TRIANGLES})
  -s, --scale <n>        Scale on top of the printed size (default 1)
      --width <vpu>      Scale so the width (X) is this many VPX units
      --depth <vpu>      Scale so the depth (Y) is this many VPX units
      --height <vpu>     Scale so the height (Z) is this many VPX units
  -r, --rotate <deg>     Turn counter-clockwise seen from above, in degrees; or x,y,z to turn about each axis
  -o, --out <file>       Where to write the OBJ (one model, one OBJ only)
      --preview          Also write a PNG preview next to the OBJ
  -h, --help             Show this help
  -v, --version          Show the version

A pinball is 50 VPX units across; 1 VPX unit is 0.53975 mm.`;

function main(): number {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        list: { type: 'boolean', short: 'l' },
        parts: { type: 'string', short: 'p' },
        split: { type: 'boolean' },
        triangles: { type: 'string', short: 't' },
        scale: { type: 'string', short: 's' },
        width: { type: 'string' },
        depth: { type: 'string' },
        height: { type: 'string' },
        rotate: { type: 'string', short: 'r' },
        out: { type: 'string', short: 'o' },
        preview: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
      },
    });
  } catch (e) {
    return fail(`${(e as Error).message}\nRun vpx-obj --help for the options.`);
  }
  const { values: opts, positionals: files } = parsed;

  if (opts.help) {
    console.log(HELP);
    return 0;
  }
  if (opts.version) {
    console.log(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
    return 0;
  }
  if (files.length === 0) return fail('No model given.\n\n' + HELP);
  if (opts.out && (files.length > 1 || opts.split)) return fail('--out works with one model written to one OBJ.');
  if (opts.out && isFolder(opts.out)) return fail(`--out ${opts.out} is a folder; give a file name ending in .obj.`);

  let options: ConvertOptions;
  try {
    options = convertOptions(opts);
  } catch (e) {
    return fail((e as Error).message);
  }

  let failed = 0;
  for (const file of files) {
    try {
      run(file, opts, options);
    } catch (e) {
      console.error(`${path.basename(file)}: ${(e as Error).message}`);
      failed++;
    }
  }
  return failed ? 1 : 0;
}

interface Opts {
  list?: boolean;
  parts?: string;
  split?: boolean;
  triangles?: string;
  scale?: string;
  width?: string;
  depth?: string;
  height?: string;
  rotate?: string;
  out?: string;
  preview?: boolean;
}

function convertOptions(opts: Opts): ConvertOptions {
  const options: ConvertOptions = {};
  if (opts.triangles !== undefined) options.maxTriangles = count('--triangles', opts.triangles);
  if (opts.scale !== undefined) options.scale = positive('--scale', opts.scale);
  const fits = (['width', 'depth', 'height'] as const).filter((d) => opts[d] !== undefined);
  if (fits.length > 1) throw new Error('Give only one of --width, --depth and --height.');
  if (fits.length && opts.scale !== undefined) throw new Error(`Give --scale or --${fits[0]}, not both.`);
  if (fits.length) options.fit = { dimension: fits[0], size: positive(`--${fits[0]}`, opts[fits[0]]!) };
  if (opts.rotate !== undefined) {
    const angles = opts.rotate.split(',').map(Number);
    if (!angles.every(Number.isFinite) || (angles.length !== 1 && angles.length !== 3))
      throw new Error('--rotate takes one angle (about Z) or three (x,y,z), in degrees.');
    options.rotate = (angles.length === 1 ? [0, 0, angles[0]] : angles) as Vec3;
  }
  return options;
}

function run(file: string, opts: Opts, base: ConvertOptions): void {
  const name = path.basename(file);
  const model = readModel(new Uint8Array(readFileSync(file)), name);

  if (opts.list) {
    listParts(name, model);
    return;
  }

  const chosen = opts.parts === undefined ? model.parts.map((_, i) => i) : partNumbers(opts.parts, model);
  const stem = path.join(path.dirname(file), path.parse(file).name);
  const jobs = opts.split
    ? chosen.map((i) => ({ parts: [i], out: `${stem}-${i + 1}.obj` }))
    : [{ parts: chosen, out: opts.out ?? (opts.parts === undefined ? `${stem}.obj` : `${stem}-${chosen.map((i) => i + 1).join('-')}.obj`) }];

  const partsNote = chosen.length === model.parts.length ? '' : `, part ${chosen.map((i) => i + 1).join(', ')}`;
  console.log(`${name}: ${plural(model.parts.length, 'part')}${opts.split ? '' : partsNote}`);
  for (const job of jobs) {
    const which = job.parts.map((i) => model.parts[i].name).join(', ');
    const result = convert(model, {
      ...base,
      parts: job.parts,
      comment: `${which} from ${name}, converted by vpx-obj. VPX units; import at Size 1.`,
      onProgress: progress,
    });
    clearProgress();
    writeFileSync(job.out, result.obj);

    const [w, d, h] = result.size.map((s) => s.toFixed(1));
    const reduced =
      result.triangles < result.sourceTriangles ? ` (from ${result.sourceTriangles.toLocaleString('en-US')})` : '';
    console.log(`  wrote ${path.basename(job.out)}${opts.split ? ` (${which})` : ''}`);
    console.log(`    ${result.triangles.toLocaleString('en-US')} triangles${reduced}`);
    console.log(`    ${w} wide x ${d} deep x ${h} tall, in VPX units (scale ${+result.scale.toFixed(4)})`);
    const { check } = result;
    if (check.closed) console.log(`    closed mesh${result.flipped ? '; its faces pointed inward and were turned outward' : ''}`);
    else
      console.log(
        `    not a closed mesh: ${plural(check.openEdges, 'open edge')}, ${plural(check.badEdges, 'inconsistent edge')}. It will import, but may show holes.`,
      );
    if (opts.preview) {
      const png = job.out.replace(/\.obj$/i, '') + '.png';
      writeFileSync(png, renderPreview(result.mesh));
      console.log(`    preview ${path.basename(png)}`);
    }
  }
}

function listParts(name: string, model: Model): void {
  console.log(`${name}: ${plural(model.parts.length, 'part')}`);
  const shown = model.parts.slice(0, 50);
  const width = String(shown.length).length;
  shown.forEach((p, i) => {
    const vpu = p.sizeMm.map((s) => (s / 0.53975).toFixed(0)).join(' x ');
    console.log(
      `  ${String(i + 1).padStart(width)}. ${p.name}: ${p.triangles.toLocaleString('en-US')} triangles, ${vpu} VPU as printed`,
    );
  });
  if (model.parts.length > shown.length) console.log(`  ... and ${model.parts.length - shown.length} smaller ones`);
}

function partNumbers(list: string, model: Model): number[] {
  const numbers = list.split(',').map((s) => Number(s.trim()));
  for (const n of numbers)
    if (!Number.isInteger(n) || n < 1 || n > model.parts.length)
      throw new Error(`There is no part ${n}: the model has ${plural(model.parts.length, 'part')}. See --list.`);
  return numbers.map((n) => n - 1);
}

function count(flag: string, s: string): number {
  const n = Number(s);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${flag} takes a whole number of 0 or more.`);
  return n;
}

function positive(flag: string, s: string): number {
  const n = Number(s);
  if (!(n > 0)) throw new Error(`${flag} takes a number more than 0.`);
  return n;
}

function plural(n: number, word: string): string {
  return `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;
}

let progressShown = false;

function progress(stage: string, fraction: number): void {
  if (!process.stderr.isTTY) return;
  process.stderr.write(`\r  ${stage}... ${Math.round(fraction * 100)}%   `);
  progressShown = true;
}

function clearProgress(): void {
  if (progressShown) process.stderr.write('\r\x1b[K');
  progressShown = false;
}

function isFolder(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function fail(message: string): number {
  console.error(message);
  return 2;
}

process.exitCode = main();
