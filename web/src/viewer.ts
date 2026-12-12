import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { PartPreview } from './messages';

const BALL_RADIUS = 25; // a pinball is 50 VPX units across
const MM_PER_VPU = 0.53975;

/** Where millimetre space lands in table space: p' = matrix * p + offset, with `matrix` 3x3 by rows. */
export interface Transform {
  matrix: number[];
  offset: [number, number, number];
}

/**
 * A 3D view of a model's parts, in table space: VPX units, Z up, the player toward -Y. The camera starts where the
 * player stands, and a pinball sits beside the model for scale on a grid of ball-sized squares.
 *
 * Each part is drawn from its converted mesh when the last conversion included it, and from its rough preview
 * otherwise. Chosen parts are solid, the others faint; one part at a time can be highlighted. Pointing at a part
 * calls `onHover`, and clicking one calls `onClick`.
 */
export class Viewer {
  onHover?: (part: number | null) => void;
  onClick?: (part: number) => void;

  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(35, 1, 1, 100000);
  private controls: OrbitControls;
  private ball: THREE.Mesh;
  private grid?: THREE.GridHelper;

  /** Rough copies of every part, in millimetres; the group places them in table space. */
  private previewGroup = new THREE.Group();
  private previews: THREE.Mesh[] = [];
  /** The converted parts, by part number, already in table space. */
  private resultGroup = new THREE.Group();
  private results = new Map<number, THREE.Mesh>();
  private resultPositions?: THREE.BufferAttribute;

  private chosen: boolean[] = [];
  private highlighted: number | null = null;
  /** A box around the highlighted part, so even a small one far off stands out. */
  private highlightBox = new THREE.Box3Helper(new THREE.Box3(), 0xf0a63a);
  private hovered: number | null = null;

  private materials = {
    solid: new THREE.MeshStandardMaterial({ color: 0xc9a77c, roughness: 0.8, flatShading: true }),
    ghost: new THREE.MeshStandardMaterial({
      color: 0x8a94a3,
      roughness: 1,
      transparent: true,
      opacity: 0.14,
      depthWrite: false,
      flatShading: true,
    }),
    highlight: new THREE.MeshStandardMaterial({
      color: 0xf0a63a,
      emissive: 0x5a3000,
      roughness: 0.6,
      flatShading: true,
    }),
    ghostHighlight: new THREE.MeshStandardMaterial({
      color: 0xf0a63a,
      emissive: 0x5a3000,
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
      flatShading: true,
    }),
  };

  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();
  private pointerMoved = false;
  private pointerInside = false;
  private pressedAt?: { x: number; y: number; time: number };

  constructor(private container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    container.appendChild(this.renderer.domElement);

    this.scene.background = new THREE.Color(0x15181d);
    this.camera.up.set(0, 0, 1);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;

    this.scene.add(new THREE.HemisphereLight(0xdde4ff, 0x3a3228, 0.6));
    const key = new THREE.DirectionalLight(0xffffff, 2.8);
    key.position.set(-1, 1.4, 0.5); // in camera space: to the left of, above and behind the camera
    this.camera.add(key); // the light follows the camera, so every side of the model gets lit
    this.scene.add(this.camera);

    // the ball alone reflects a soft studio room, so it reads as a pinball; the model keeps plain lighting
    const room = new THREE.PMREMGenerator(this.renderer).fromScene(new RoomEnvironment(), 0.04).texture;
    this.ball = new THREE.Mesh(
      new THREE.SphereGeometry(BALL_RADIUS, 48, 24),
      new THREE.MeshStandardMaterial({ color: 0xd0d4dc, metalness: 1, roughness: 0.15, envMap: room }),
    );
    this.ball.visible = false;
    this.scene.add(this.ball);

    this.previewGroup.matrixAutoUpdate = false;
    this.highlightBox.visible = false;
    this.scene.add(this.previewGroup, this.resultGroup, this.highlightBox);
    this.listenToPointer();

    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    this.renderer.setAnimationLoop(() => {
      this.controls.update();
      if (this.pointerMoved) {
        this.pointerMoved = false;
        this.setHovered(this.pointerInside ? this.partAt(this.pointer) : null);
      }
      this.renderer.render(this.scene, this.camera);
    });
  }

  /** Shows a newly loaded model's parts, all chosen, and frames them. */
  setParts(previews: PartPreview[]): void {
    this.clear();
    this.previews = previews.map((p, i) => {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(p.positions, 3));
      geometry.setIndex(new THREE.BufferAttribute(p.indices, 1));
      geometry.computeBoundingBox();
      geometry.computeBoundingSphere();
      const mesh = new THREE.Mesh(geometry, this.materials.solid);
      mesh.userData.part = i;
      return mesh;
    });
    if (this.previews.length) this.previewGroup.add(...this.previews);
    this.chosen = previews.map(() => true);

    // until a conversion says otherwise: printed size, centered, standing on the floor
    const box = new THREE.Box3();
    for (const m of this.previews) box.union(m.geometry.boundingBox!);
    const k = 1 / MM_PER_VPU;
    const center = box.getCenter(new THREE.Vector3());
    this.placePreviews({ matrix: [k, 0, 0, 0, k, 0, 0, 0, k], offset: [-center.x * k, -center.y * k, -box.min.z * k] });
    this.refresh();
    this.frame();
  }

  /** Shows a conversion's result, split into its parts, and frames it. */
  setResult(positions: Float32Array, indices: Uint32Array, vertexPart: Uint32Array, transform: Transform): void {
    this.clearResult();
    this.resultPositions = new THREE.BufferAttribute(positions, 3);
    const byPart = new Map<number, number[]>();
    for (let t = 0; t < indices.length; t += 3) {
      const part = vertexPart[indices[t]];
      let list = byPart.get(part);
      if (!list) byPart.set(part, (list = []));
      list.push(indices[t], indices[t + 1], indices[t + 2]);
    }
    for (const [part, list] of byPart) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', this.resultPositions); // shared by all the parts' geometries
      geometry.setIndex(list);
      geometry.computeBoundingBox();
      geometry.computeBoundingSphere();
      const mesh = new THREE.Mesh(geometry, this.materials.solid);
      mesh.userData.part = part;
      this.results.set(part, mesh);
      this.resultGroup.add(mesh);
    }
    this.placePreviews(transform);
    this.refresh();
    this.frame();
  }

  /** Which parts are chosen: those are drawn solid, the rest faint. */
  setChosen(chosen: boolean[]): void {
    this.chosen = chosen;
    this.refresh();
  }

  highlight(part: number | null): void {
    if (part === this.highlighted) return;
    this.highlighted = part;
    this.refresh();
  }

  clear(): void {
    this.clearResult();
    for (const m of this.previews) m.geometry.dispose();
    this.previewGroup.clear();
    this.previews = [];
    this.highlighted = null;
    this.hovered = null;
    this.ball.visible = false;
  }

  private clearResult(): void {
    for (const m of this.results.values()) m.geometry.dispose();
    this.resultGroup.clear();
    this.results.clear();
    this.resultPositions = undefined;
  }

  private placePreviews({ matrix: m, offset: o }: Transform): void {
    this.previewGroup.matrix.set(m[0], m[1], m[2], o[0], m[3], m[4], m[5], o[1], m[6], m[7], m[8], o[2], 0, 0, 0, 1);
    this.previewGroup.matrixWorldNeedsUpdate = true;
  }

  /** Draws each part from its converted mesh when there is one, in the look its state calls for. */
  private refresh(): void {
    this.previews.forEach((preview, part) => {
      const converted = this.results.get(part);
      const shown = converted ?? preview;
      preview.visible = !converted;
      const chosen = this.chosen[part] ?? true;
      const lit = part === this.highlighted;
      shown.material = chosen
        ? lit ? this.materials.highlight : this.materials.solid
        : lit ? this.materials.ghostHighlight : this.materials.ghost;
    });

    const lit = this.highlighted === null ? undefined : (this.results.get(this.highlighted) ?? this.previews[this.highlighted]);
    this.highlightBox.visible = !!lit;
    if (lit) {
      this.scene.updateMatrixWorld(true);
      this.highlightBox.box.copy(lit.geometry.boundingBox!).applyMatrix4(lit.matrixWorld);
      // a little room around it, so the box doesn't hide the part's edges
      this.highlightBox.box.expandByScalar(2);
    }
  }

  /** Points the camera at everything solid, from the player's side, a little to the right and above. */
  private frame(): void {
    this.scene.updateMatrixWorld(true);
    const box = new THREE.Box3();
    const solid = [
      ...this.results.values(),
      ...this.previews.filter((m, part) => m.visible && (this.chosen[part] ?? true)),
    ];
    for (const mesh of solid.length ? solid : this.previews)
      box.union(mesh.geometry.boundingBox!.clone().applyMatrix4(mesh.matrixWorld));
    if (box.isEmpty()) return;

    this.ball.position.set(box.max.x + BALL_RADIUS + 15, (box.min.y + box.max.y) / 2, BALL_RADIUS);
    this.ball.visible = true;
    box.expandByObject(this.ball);

    // floor grid in ball-sized squares, covering the model and the ball
    if (this.grid) {
      this.scene.remove(this.grid);
      this.grid.dispose();
    }
    const reach = Math.max(-box.min.x, box.max.x, -box.min.y, box.max.y) + 100;
    const cells = Math.ceil(reach / 50) * 2;
    this.grid = new THREE.GridHelper(cells * 50, cells, 0x3d4450, 0x2a2f37);
    this.grid.rotation.x = Math.PI / 2; // GridHelper lies in XZ; the floor here is XY
    this.scene.add(this.grid);

    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const halfFov = (Math.min(this.camera.fov, this.camera.fov * this.camera.aspect) * Math.PI) / 360;
    const distance = (sphere.radius / Math.sin(halfFov)) * 1.05;
    this.camera.position
      .copy(sphere.center)
      .add(new THREE.Vector3(0.25, -1, 0.3).normalize().multiplyScalar(distance));
    this.camera.near = distance / 100;
    this.camera.far = distance * 100;
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(sphere.center);
    this.controls.update();
  }

  private listenToPointer(): void {
    const canvas = this.renderer.domElement;
    const track = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      this.pointer.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    };
    canvas.addEventListener('pointermove', (e) => {
      track(e);
      this.pointerInside = true;
      // while orbiting, the part under the pointer keeps changing: leave the highlight alone
      if (e.buttons === 0) this.pointerMoved = true;
    });
    canvas.addEventListener('pointerleave', () => {
      this.pointerInside = false;
      this.pointerMoved = true;
    });
    canvas.addEventListener('pointerdown', (e) => {
      this.pressedAt = { x: e.clientX, y: e.clientY, time: performance.now() };
    });
    canvas.addEventListener('pointerup', (e) => {
      const p = this.pressedAt;
      this.pressedAt = undefined;
      // a click, not the end of a drag
      if (!p || Math.hypot(e.clientX - p.x, e.clientY - p.y) > 4 || performance.now() - p.time > 500) return;
      track(e);
      const part = this.partAt(this.pointer);
      if (part !== null) this.onClick?.(part);
    });
  }

  private partAt(pointer: THREE.Vector2): number | null {
    this.raycaster.setFromCamera(pointer, this.camera);
    const targets = [...this.results.values(), ...this.previews.filter((m) => m.visible)];
    const hit = this.raycaster.intersectObjects(targets, false)[0];
    return hit ? (hit.object.userData.part as number) : null;
  }

  private setHovered(part: number | null): void {
    if (part === this.hovered) return;
    this.hovered = part;
    this.renderer.domElement.style.cursor = part === null ? '' : 'pointer';
    this.onHover?.(part);
  }

  private resize(): void {
    const { clientWidth: w, clientHeight: h } = this.container;
    if (w === 0 || h === 0) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }
}
