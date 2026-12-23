import * as T from 'three';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import type { Cable, NodeType, PartKind } from '../design.js';

export const INK = '#15191c';
export const PART_COLOR: Record<PartKind, string> = { gen: '#ff5a52', lb: '#ffffff', service: '#bfe6dd', kafka: '#ffc93c', worker: '#7fb2ff', db: '#46a77e' };
export const CABLE_COLOR: Record<Cable['kind'], string> = { request: '#ff5a52', event: '#ffc93c', write: '#46a77e' };
export const DEAD_CABLE = '#b9aeaa';
/** Width, depth and height of the bricks themselves; the squares they take are in `SIZE`. */
export const BRICK: Record<PartKind, { w: number; d: number; h: number }> = {
  gen: { w: 1.6, d: 1.6, h: 1.1 }, lb: { w: 1.4, d: 2, h: 0.6 }, service: { w: 1.6, d: 1.6, h: 1.2 },
  kafka: { w: 2.4, d: 2, h: 0.7 }, worker: { w: 1.6, d: 1.6, h: 1 }, db: { w: 1.6, d: 1.6, h: 1.3 },
};

function texture(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void): T.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  draw(canvas.getContext('2d')!);
  const t = new T.CanvasTexture(canvas);
  t.colorSpace = T.SRGBColorSpace;
  t.wrapS = t.wrapT = T.RepeatWrapping;
  t.anisotropy = 8;
  return t;
}
const memory = new Map<string, unknown>();
/** Shapes and textures are shared by every part and live as long as the page. */
function once<V>(key: string, make: () => V): V {
  if (!memory.has(key)) memory.set(key, make());
  return memory.get(key) as V;
}

const speckles = () => once('speckles', () => texture(256, 256, (c) => {
  let seed = 7;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  c.fillStyle = '#fff';
  c.fillRect(0, 0, 256, 256);
  c.fillStyle = INK;
  for (let i = 0; i < 210; i++) {
    const y = 256 * Math.sqrt(random());
    c.globalAlpha = 0.35 + random() * 0.4;
    c.beginPath();
    c.arc(random() * 256, y, 0.8 + random() * 1.3, 0, 7);
    c.fill();
  }
}));
export const cubeFace = () => once('cube', () => texture(64, 64, (c) => {
  c.fillStyle = INK;
  c.fillRect(0, 0, 64, 64);
  c.fillStyle = '#fff';
  c.fillRect(5, 5, 54, 54);
}));
/** Colour plus pattern, so kinds of cables do not depend on colour alone. */
export const cableMaterial = (kind: Cable['kind'] | 'dead') => once(`cable ${kind}`, () => {
  if (kind === 'request') return new T.MeshBasicMaterial({ color: CABLE_COLOR.request });
  if (kind === 'dead') return new T.MeshBasicMaterial({ color: DEAD_CABLE });
  const [on, total] = kind === 'event' ? [44, 64] : [16, 32];
  return new T.MeshBasicMaterial({ map: texture(total, 4, (c) => {
    c.fillStyle = '#fff';
    c.fillRect(0, 0, total, 4);
    c.fillStyle = CABLE_COLOR[kind];
    c.fillRect(0, 0, on, 4);
  }) });
});
/** Drawn inside out behind a shape, which gives it an ink outline. */
export const outline = () => once('outline', () => new T.MeshBasicMaterial({ color: INK, side: T.BackSide }));

/** Darkens the sides a little; there are no lights, so the drawing looks the same from every angle. */
export function shaded<G extends T.BufferGeometry>(g: G): G {
  const n = g.attributes.normal!;
  const color = new Float32Array(n.count * 3);
  for (let i = 0; i < n.count; i++) color.fill(n.getY(i) > 0.5 ? 1 : Math.abs(n.getX(i)) > Math.abs(n.getZ(i)) ? 0.9 : 0.96, 3 * i, 3 * i + 3);
  g.setAttribute('color', new T.BufferAttribute(color, 3));
  return g;
}
const boxShape = (w: number, h: number, d: number) => once(`box ${w} ${h} ${d}`, () => shaded(new T.BoxGeometry(w, h, d).translate(0, h / 2, 0)));
const roundShape = (r: number, h: number) => once(`round ${r} ${h}`, () => shaded(new T.CylinderGeometry(r, r, h, 28).translate(0, h / 2, 0)));
const gearShape = () => once('gear', () => {
  const s = new T.Shape();
  for (let i = 0; i < 8; i++) {
    [[-0.3, 0.5], [-0.17, 0.7], [0.17, 0.7], [0.3, 0.5]].forEach(([turn, r], k) => {
      const a = ((i + turn!) / 8) * Math.PI * 2;
      s[i || k ? 'lineTo' : 'moveTo'](Math.cos(a) * r!, Math.sin(a) * r!);
    });
  }
  s.closePath();
  return shaded(new T.ExtrudeGeometry(s, { depth: 0.2, bevelEnabled: false }).rotateX(-Math.PI / 2));
});
const edges = (g: T.BufferGeometry) => once(`edges ${g.uuid}`, () => new LineSegmentsGeometry().fromEdgesGeometry(new T.EdgesGeometry(g, 30)));

/** The materials of one part, so a part can fade on its own. */
export class Kit {
  readonly mats = new Map<string, T.MeshBasicMaterial>();
  readonly line = new LineMaterial({ color: INK, linewidth: 2.1, transparent: true });
  readonly back = new T.MeshBasicMaterial({ color: INK, side: T.BackSide, transparent: true });
  private opacity = 1;

  mat(color: string, speckled = false): T.MeshBasicMaterial {
    const key = color + speckled;
    let m = this.mats.get(key);
    if (!m) {
      m = new T.MeshBasicMaterial({ color, vertexColors: true, map: speckled ? speckles() : null, transparent: true, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
      this.mats.set(key, m);
    }
    return m;
  }
  fade(opacity: number): void {
    if (Math.abs(opacity - this.opacity) < 0.004) return;
    this.opacity = opacity;
    for (const m of [...this.mats.values(), this.line, this.back]) m.opacity = opacity;
  }
  mesh(g: T.BufferGeometry, m: T.Material | T.Material[]): T.Mesh {
    const mesh = new T.Mesh(g, m);
    mesh.castShadow = true;
    mesh.add(new LineSegments2(edges(g), this.line));
    return mesh;
  }
  box(w: number, h: number, d: number, color: string, x = 0, y = 0, z = 0): T.Mesh {
    const [plain, front] = [this.mat(color), this.mat(color, true)];
    const m = this.mesh(boxShape(w, h, d), [plain, plain, plain, plain, front, front]);
    m.position.set(x, y, z);
    return m;
  }
  round(r: number, h: number, color: string, x = 0, y = 0, z = 0): T.Mesh {
    const m = this.mesh(roundShape(r, h), this.mat(color));
    m.add(new T.Mesh(roundShape(r + 0.028, h), this.back));
    m.position.set(x, y, z);
    return m;
  }
  studs(y: number, color: string): T.Group {
    const g = new T.Group();
    for (const x of [-0.4, 0.4]) for (const z of [-0.4, 0.4]) g.add(this.round(0.21, 0.14, color, x, y, z));
    return g;
  }
  free(): void { for (const m of [...this.mats.values(), this.line, this.back]) m.dispose(); }
}

export interface Model {
  root: T.Group;
  needle?: T.Group;    // generator: points at the rate
  dial?: T.Group;      // load balancer: turns to the service it picked
  gear?: T.Group;      // worker: turns while it works
  plates?: T.Group[];  // database: opens for a write
  lamp?: { mesh: T.Mesh; mat: T.MeshBasicMaterial };
}

export function model(kit: Kit, kind: PartKind, lanes = 1): Model {
  const root = new T.Group();
  const m: Model = { root };
  const c = PART_COLOR[kind];
  const at = (y: number) => { const g = new T.Group(); g.position.y = y; root.add(g); return g; };
  if (kind === 'gen') {
    root.add(kit.box(1.6, 1.1, 1.6, c), kit.round(0.6, 0.1, '#ffffff', 0, 1.1), kit.round(0.1, 0.14, INK, 0, 1.2));
    m.needle = at(1.2).add(kit.box(0.44, 0.07, 0.1, INK, 0.2));
  }
  if (kind === 'lb') {
    root.add(kit.box(1.4, 0.45, 2, c));
    m.dial = at(0.45).add(kit.round(0.56, 0.14, CABLE_COLOR.request), kit.box(0.62, 0.08, 0.16, INK, 0.06, 0.14), kit.round(0.2, 0.08, INK, 0.36, 0.14));
  }
  if (kind === 'service') {
    root.add(kit.box(1.6, 1.2, 1.6, c), kit.studs(1.2, c));
    for (let i = 0; i < 3; i++) root.add(kit.box(0.7, 0.07, 0.03, INK, -0.25, 0.35 + i * 0.2, 0.81));
  }
  if (kind === 'kafka') {
    const lane = 2 / lanes;
    root.add(kit.box(2.4, 0.3, 2, '#ffffff'));
    for (let i = 0; i < lanes; i++) root.add(kit.box(2.4, 0.34, lane * 0.94, c, 0, 0.3, -1 + lane * (i + 0.5)));
  }
  if (kind === 'worker') {
    root.add(kit.box(1.6, 0.8, 1.6, c));
    m.gear = at(0.8).add(kit.mesh(gearShape(), kit.mat('#ffffff')), kit.round(0.21, 0.14, c, 0, 0.2));
  }
  if (kind === 'db') {
    m.plates = [0, 1, 2].map((i) => {
      const plate = at(i * 0.43).add(kit.box(1.6, 0.34, 1.6, i === 1 ? '#ffffff' : c));
      if (i === 2) plate.add(kit.studs(0.34, c));
      return plate;
    });
  }
  if (kind !== 'gen') {
    const mat = new T.MeshBasicMaterial({ color: '#ffffff' });
    kit.mats.set('lamp', mat); // its own, since it changes colour; freed with the rest
    const mesh = new T.Mesh(once('lamp', () => new T.SphereGeometry(0.1, 16, 12)), mat);
    mesh.add(new T.Mesh(once('lamp ring', () => new T.SphereGeometry(0.135, 16, 12)), kit.back));
    mesh.position.set(BRICK[kind].w / 2 - 0.22, 0.22, BRICK[kind].d / 2 + 0.02);
    root.add(mesh);
    m.lamp = { mesh, mat };
  }
  return m;
}

/** Pictures for the parts shelf, drawn from the same models as the board. */
export function pictures(kinds: NodeType[]): Partial<Record<NodeType, string>> {
  let renderer: T.WebGLRenderer;
  try { renderer = new T.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true }); } catch { return {}; }
  renderer.setSize(312, 234);
  const camera = new T.OrthographicCamera(-1.72, 1.72, 1.29, -1.29, -20, 40);
  const out: Partial<Record<NodeType, string>> = {};
  for (const kind of kinds) {
    const kit = new Kit();
    kit.line.linewidth = 4.4;
    const scene = new T.Scene().add(model(kit, kind, 2).root);
    const middle = BRICK[kind].h / 2;
    camera.position.set(10, 8.16 + middle, 10);
    camera.lookAt(0, middle, 0);
    renderer.render(scene, camera);
    out[kind] = renderer.domElement.toDataURL();
    kit.free();
  }
  renderer.dispose();
  renderer.forceContextLoss();
  return out;
}
