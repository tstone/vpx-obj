# vpx-obj

Converts 3D-print models (STL and 3MF) into OBJ files ready to import as [Visual Pinball X](https://github.com/vpinball/vpinball)
primitives:

- **Sized in VPX units.** A pinball is 50 VPU across, and 1 VPU is 0.53975 mm. At scale 1 the model comes out at its
  printed size. You can also scale it, or fit one dimension to a size you give in VPU.
- **Upright and in place.** It's centered on X and Y with its base at Z = 0, and turned so that VPX's import (which
  negates Z) leaves it standing the right way up, not mirrored.
- **Light enough for VPX.** Detailed print models run to millions of triangles, more than VPX can handle. They're
  reduced (to 30,000 triangles by default) by quadric edge collapse, which keeps a closed mesh closed and keeps its
  shape.
- **Importable.** VPX refuses an OBJ without texture coordinates, so every face gets box-projected UVs. Normals are
  smoothed across shallow angles and kept sharp across edges of more than 40°.

Import the OBJ in VPX with **Import Mesh** and **Convert coordinate system** on, and set the primitive's Size to 1 on
all three axes.

## Packages

| Folder | Package | What it is |
| --- | --- | --- |
| [packages/core](packages/core) | `vpx-obj-core` | The library: reading STL and 3MF, reducing, writing the OBJ. No Node or browser APIs. |
| [packages/cli](packages/cli) | `vpx-obj` | The `vpx-obj` command. |
| [web](web) | (not published) | A page you drop models on, built for GitHub Pages. Everything runs in the browser. |

## Setup

Needs Node.js 20 or newer.

```sh
npm install
npm run build   # the library, then the CLI, then the page
npm test
```

## Command line

```sh
node packages/cli/dist/cli.js horse.3mf                  # writes horse.obj next to it
node packages/cli/dist/cli.js castle.stl --list          # the model's parts and their sizes
node packages/cli/dist/cli.js castle.stl -p 3 -s 4.5     # part 3 only, 4.5 times the printed size
node packages/cli/dist/cli.js horse.3mf --height 200 -r 90 --preview
```

| Option | |
| --- | --- |
| `-l, --list` | List the parts and their sizes, and convert nothing |
| `-p, --parts 1,3` | Parts to convert, numbered as `--list` shows them (default: all, merged into one OBJ) |
| `--split` | Write each part to its own OBJ |
| `-t, --triangles <n>` | Reduce to at most n triangles; 0 keeps them all (default 30000) |
| `-s, --scale <n>` | Scale on top of the printed size |
| `--width`, `--depth`, `--height <vpu>` | Scale so that dimension is this many VPX units |
| `-r, --rotate <deg>` | Turn counter-clockwise seen from above; or `x,y,z` to turn about each axis |
| `-o, --out <file>` | Where to write the OBJ |
| `--preview` | Also write a PNG preview, with a pinball beside the model for scale |

After `npm link -w packages/cli` the command runs as plain `vpx-obj`.

On Windows, dropping STL or 3MF files onto [drop-models-here.cmd](drop-models-here.cmd) converts each of them with
the defaults and writes a preview image beside each OBJ.

### What counts as a part

- **3MF:** each object on the build plate. Parts a slicer doesn't print (negative parts, modifiers, support blockers
  and enforcers) are left out, and so are support objects.
- **STL:** each separate piece of the mesh, largest first, since an STL with several models in it keeps them as
  separate pieces.

## Library

```ts
import { readModel, convert } from 'vpx-obj-core';

const model = readModel(bytes, 'horse.3mf'); // Uint8Array of an STL or 3MF
console.log(model.parts.map((p) => p.name));

const result = convert(model, {
  parts: [0],
  maxTriangles: 30000,
  fit: { dimension: 'height', size: 200 },
  rotate: [0, 0, 90],
  onProgress: (stage, fraction) => console.log(stage, fraction),
});
result.obj;   // the OBJ file's text
result.size;  // [width, depth, height] in VPX units
result.check; // { closed, openEdges, badEdges, volume }
result.mesh;  // the mesh itself, for a preview
```

The library also exports the pieces separately: `readStl`, `read3mf`, `decimate`, `writeObj`, `checkMesh` and
`splitConnected`.

## Web page

```sh
npm run dev     # http://localhost:5173
```

The page reads and converts models in a web worker, so the page stays responsive while a large model is reduced, and
shows the result in a three.js view from where the player stands. Pushing to `main` runs
[.github/workflows/pages.yml](.github/workflows/pages.yml), which tests, builds and publishes the page. In the
repository's **Settings > Pages**, set **Source** to **GitHub Actions** first.

## Publishing to npm

The core and CLI packages are set up to publish, but haven't been. Before the first release:

1. Add a `license` (and a LICENSE file), plus `repository`, `homepage` and `author` fields to both packages.
2. Check that the names `vpx-obj-core` and `vpx-obj` are still free on npm, or rename them (the CLI depends on the
   core by name, and the page imports it).
3. Publish the core first, then the CLI:

```sh
npm run build
npm publish -w packages/core
npm publish -w packages/cli
```

A release that changes the core needs the CLI's dependency on `vpx-obj-core` bumped to match.
