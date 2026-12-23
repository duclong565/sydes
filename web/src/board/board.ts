import * as T from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { BOARD, SIZE, type Cable, type PartKind } from '../design.js';
import type { Flow } from '../live.js';
import { BRICK, CABLE_COLOR, DEAD_CABLE, INK, Kit, PART_COLOR, cableMaterial, model, outline, type Model } from './models.js';
import { HOME, PLUG, PX, ZOOM, fitted, placeLabels, route, type Path, type View } from './rules.js';
import { Spring } from './spring.js';
import { Traffic, type Road, type Stop } from './traffic.js';

export type Lamp = 'off' | 'wait' | 'on' | 'bad' | 'unknown';
export interface ScenePart { id: string; kind: PartKind; label: string; note: string; x: number; z: number; lanes?: number; lamp?: Lamp; dial?: number }
export interface BoardScene {
  parts: ScenePart[];
  cables: Cable[];
  board: { w: number; h: number };
  selected: string | null;
  flow: Flow | null;
}
/** What the person did. The board draws; whoever listens decides what it means. */
export interface BoardEvents {
  select(id: string | null): void;
  move(id: string, x: number, z: number): void;
  add(kind: PartKind, x: number, z: number): void;
  connect(from: string, to: string): void;
  remove(id: string): void;
  resize(w: number, h: number): void;
  /** Whether a part may stand there. `id` is null for one that is not on the board yet. */
  free(id: string | null, kind: PartKind, x: number, z: number): boolean;
  may(from: string, to: string): true | string;
  smallest(): { w: number; h: number };
  /** A hint while something is held, or why something did not work. null = nothing to say. */
  say(text: string | null, problem?: boolean): void;
  zoom(percent: number): void;
  /** Requests per cube, whenever it changes. */
  scale(perCube: number): void;
}

const NEW = '@new'; // the part being dragged in from the shelf
const LANES = 12;   // more partitions than this are not told apart on the brick
const DRAG = 5;     // pixels before a press counts as a drag
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

interface PartView {
  part: ScenePart; kit: Kit; model: Model;
  w: number; d: number; h: number;
  root: T.Group; body: T.Group; hit: T.Mesh; knob?: T.Group; plug?: T.Mesh; label: HTMLButtonElement;
  x: Spring; z: Spring; squash: Spring; tiltX: Spring; tiltZ: Spring; dial: Spring; needle: Spring; pump: Spring; gear: Spring; fade: Spring; knobSize: Spring;
  y: number; fall: number; held: boolean; wait: number; shake: number; size: number; labelY: number; working: number;
}
interface CableView { cable: Cable; group: T.Group; fill: T.Mesh; back: T.Mesh; tip: T.Group; path?: Path; drawn: string; grow: number; wait: number; gone: boolean }
type Holding =
  | { what: 'part'; id: string; y: number; dx: number; dz: number; x: number; z: number; moved: boolean; fresh: boolean }
  | { what: 'cable'; from: string; tip: T.Vector3; speed: T.Vector3; to: T.Vector3; over: string | null }
  | { what: 'edge'; edge: Edge; dx: number; dz: number; stuck: boolean };
type Edge = 'x' | 'z' | 'xz';
interface Hit { part?: string; y?: number; plug?: string; edge?: Edge; cable?: string }

const cone = (r: number, l: number) => new T.ConeGeometry(r, l, 20).rotateZ(-Math.PI / 2);
const tipShape = cone(0.24, 0.42);
const tipBack = cone(0.3, 0.52);
const knobShape = new T.CylinderGeometry(0.16, 0.16, 0.16, 20).rotateZ(Math.PI / 2);
const knobBack = new T.CylinderGeometry(0.2, 0.2, 0.16, 20).rotateZ(Math.PI / 2);
const plugShape = new T.SphereGeometry(0.36);
const white = new T.MeshBasicMaterial({ color: '#fff' });
const LAMP: Record<Lamp, T.Color> = { off: new T.Color('#fff'), wait: new T.Color('#ffc93c'), on: new T.Color('#2fd37a'), bad: new T.Color('#e0362c'), unknown: new T.Color('#b9aeaa') };
const RED = new T.Color('#ff5a52');
const GREEN = new T.Color('#8fd6b4');

function tube(path: Path, radius: number): T.TubeGeometry {
  const g = new T.TubeGeometry(path, Math.max(8, Math.ceil(path.length * 7)), radius, 8);
  const uv = g.attributes.uv!;
  for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * path.length * 1.5); // stripes keep their size on long cables
  return g;
}

/** The 3D workbench: shows a scene and reports what the person does with it. Throws when WebGL is missing. */
export class Board {
  private readonly renderer: T.WebGLRenderer;
  private readonly scene = new T.Scene();
  private readonly camera = new T.OrthographicCamera(-1, 1, 1, -1, -80, 160);
  private readonly controls: OrbitControls;
  private readonly labels = document.createElement('div');
  private readonly off = new AbortController();
  private readonly traffic: Traffic;
  private readonly sun = new T.DirectionalLight('#fff', 1);

  private data: BoardScene = { parts: [], cables: [], board: { w: 16, h: 8 }, selected: null, flow: null };
  private readonly parts = new Map<string, PartView>();
  private readonly cables = new Map<string, CableView>();
  private leaving: PartView[] = [];
  private landed?: { x: number; z: number; y: number }; // where a dragged-in part was let go

  private readonly kit = new Kit();
  private readonly base: T.Mesh;
  private readonly shadow = new T.Mesh(new T.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new T.ShadowMaterial({ color: INK, opacity: 0.86 }));
  private readonly grid = new T.LineSegments(new T.BufferGeometry(), new T.LineBasicMaterial({ color: '#dcc7be' }));
  private readonly grips: { edge: Edge; group: T.Group; hit: T.Mesh; size: Spring }[];
  private readonly width = new Spring(16, 240, 22);
  private readonly depth = new Spring(8, 240, 22);
  private dims = { w: 0, h: 0 }; // while an edge is dragged this runs ahead of `data.board`
  private readonly pad = new T.Mesh(new T.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new T.MeshBasicMaterial({ transparent: true, opacity: 0.6 }));
  private readonly ring = new T.Mesh(new T.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new T.MeshBasicMaterial({ color: INK }));
  private readonly loose = { group: new T.Group(), fill: new T.Mesh(new T.BufferGeometry(), new T.MeshBasicMaterial({ color: '#fff' })), back: new T.Mesh(new T.BufferGeometry(), outline()), tip: new T.Group() };

  private readonly ray = new T.Raycaster();
  private holding: Holding | null = null;
  private press: { x: number; y: number; hit: Hit } | null = null;
  private hover: Hit = {};
  private flight: { from: View; to: View; t: number; seconds: number } | null = null;
  private followsBoard = true; // until the person turns, moves or zooms
  private screen = { w: 0, h: 0 };
  private percent = 0;
  private perCube = 0;
  private clock = 0;
  private last = performance.now();
  private awakeUntil = 0;
  private frameId = 0;

  constructor(private readonly host: HTMLElement, private readonly on: BoardEvents, private readonly calm: boolean) {
    this.renderer = new T.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = T.PCFShadowMap;
    const canvas = this.renderer.domElement;
    this.labels.className = 'labels';
    host.prepend(canvas, this.labels);

    this.traffic = new Traffic({
      arrived: (id, c) => { const v = this.parts.get(id); if (v) { v.squash.velocity -= 0.45; if (c.kind === 'write') v.pump.velocity += 1.7; } },
      left: (id, c) => {
        const v = this.parts.get(id);
        if (!v) return;
        v.squash.velocity += v.part.kind === 'gen' ? -0.9 : 0.35;
        const to = this.parts.get(c.to);
        if (v.part.kind === 'lb' && to) v.dial.target = Math.atan2(v.z.value - to.z.value, to.x.value - v.x.value);
        v.working = this.clock + 0.6;
      },
    });
    this.base = this.kit.box(1, 0.4, 1, '#f7ede8');
    this.base.material = this.kit.mat('#f7ede8');
    this.base.castShadow = false;
    this.shadow.receiveShadow = true;
    this.pad.position.y = 0.004;
    this.ring.position.y = 0.002;
    this.loose.tip.add(new T.Mesh(tipShape, this.loose.fill.material), new T.Mesh(tipBack, outline()));
    this.loose.group.add(this.loose.fill, this.loose.back, this.loose.tip);
    this.grips = (['x', 'z', 'xz'] as const).map((edge) => {
      const [w, d] = edge === 'x' ? [0.36, 1.5] : edge === 'z' ? [1.5, 0.36] : [0.62, 0.62];
      const hit = new T.Mesh(new T.BoxGeometry(w + 0.5, 0.7, d + 0.5));
      hit.visible = false;
      hit.userData.edge = edge;
      return { edge, group: new T.Group().add(this.kit.box(w, 0.3, d, '#ffffff'), hit), hit, size: new Spring(1, 380, 14) };
    });
    this.sun.castShadow = true;
    this.sun.shadow.bias = -0.0008;
    this.sun.shadow.mapSize.set(4096, 4096);
    this.scene.add(this.sun, this.sun.target, this.base, this.shadow, this.grid, this.pad, this.ring, this.loose.group, this.traffic.mesh, ...this.grips.map((g) => g.group));

    this.controls = new OrbitControls(this.camera, canvas);
    Object.assign(this.controls, { enableDamping: !calm, dampingFactor: 0.09, minZoom: ZOOM.min, maxZoom: ZOOM.max, minPolarAngle: 0.15, maxPolarAngle: 1.38, zoomToCursor: true });
    let before = '';
    const pose = () => [this.camera.zoom, ...this.camera.position.toArray()].map((n) => n.toFixed(2)).join();
    this.controls.addEventListener('start', () => { before = pose(); });
    this.controls.addEventListener('end', () => { if (pose() !== before) this.followsBoard = false; });
    this.controls.addEventListener('change', () => this.wake());

    const { signal } = this.off;
    canvas.addEventListener('pointerdown', (e) => this.pointerDown(e), { signal });
    window.addEventListener('pointermove', (e) => this.pointerMove(e), { signal });
    window.addEventListener('pointerup', (e) => this.release(e, false), { signal });
    window.addEventListener('pointercancel', (e) => this.release(e, true), { signal });
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && this.holding) this.release(null, true); }, { signal });
    this.frameId = requestAnimationFrame(this.frame);
  }

  /* ---------- in ---------- */

  show(next: BoardScene): void {
    const first = this.data.parts.length === 0;
    const resized = next.board.w !== this.data.board.w || next.board.h !== this.data.board.h;
    this.data = next;
    if (this.holding?.what !== 'edge') this.dims = { ...next.board };
    this.wake();

    const alive = new Set(next.parts.map((p) => p.id));
    for (const [id, v] of this.parts) {
      const same = next.parts.find((p) => p.id === id);
      if ((alive.has(id) && same?.kind === v.part.kind) || id === NEW) continue;
      this.parts.delete(id);
      v.label.remove();
      v.fall = 7;
      this.leaving.push(v);
      if (this.holding?.what === 'part' && this.holding.id === id) this.letGo();
      if (this.holding?.what === 'cable' && this.holding.from === id) this.letGo();
    }
    next.parts.forEach((p, i) => {
      const v = this.parts.get(p.id) ?? this.addPart(p, first && !this.calm ? 0.1 + Math.min(i, 12) * 0.08 : 0);
      const was = v.part;
      v.part = p;
      if ((was.lanes ?? 1) !== (p.lanes ?? 1)) { this.build(v); v.squash.velocity = -5; }
      if (was.lamp === 'wait' && p.lamp === 'on' && !this.calm && !v.held) { v.y = 0.001; v.fall = 5.2; }
      if (this.holding?.what !== 'part' || this.holding.id !== p.id) this.settle(v);
      const [name, note] = [v.label.children[0]!, v.label.children[1]!];
      if (name.textContent !== p.label) name.textContent = p.label;
      if (note.textContent !== p.note) note.textContent = p.note;
      v.label.setAttribute('aria-pressed', String(next.selected === p.id));
    });
    this.landed = undefined;

    const wanted = new Map(next.cables.map((c) => [c.id, c]));
    for (const [id, c] of this.cables) c.gone = !wanted.has(id);
    for (const c of next.cables) {
      const v = this.cables.get(c.id);
      if (v && v.cable.kind === c.kind && v.cable.dead === c.dead) v.cable = c;
      else { if (v) this.dropCable(v); this.addCable(c, first && !this.calm ? 0.9 : 0); }
    }
    if ((resized || first) && this.followsBoard && this.screen.w) this.fly(fitted(next.board, this.screen), first ? 0.01 : 0.5);
  }

  view(what: 'fit' | 'in' | 'out' | 'full'): void {
    this.wake();
    this.followsBoard = what === 'fit';
    if (what === 'fit') { this.fly(fitted(this.data.board, this.screen), 0.7); return; }
    const at = this.flight?.to ?? this.current();
    this.fly({ ...at, zoom: what === 'full' ? 1 : clamp(at.zoom * (what === 'in' ? 1.25 : 0.8), ZOOM.min, ZOOM.max) }, 0.3);
  }

  /** What dragging the empty board does. */
  tool(what: 'turn' | 'move'): void {
    this.controls.mouseButtons.LEFT = what === 'move' ? T.MOUSE.PAN : T.MOUSE.ROTATE;
    this.controls.touches.ONE = what === 'move' ? T.TOUCH.PAN : T.TOUCH.ROTATE;
  }

  /** Picks a new part up from the shelf. */
  take(kind: PartKind, e: { clientX: number; clientY: number }): void {
    if (this.holding) return;
    const g = this.ground(e, 0.6);
    const { w, d } = SIZE[kind];
    const v = this.addPart({ id: NEW, kind, label: '', note: '', x: 0, z: 0 }, 0);
    v.x = new Spring(g.x, 260, 26);
    v.z = new Spring(g.z, 260, 26);
    v.y = 0.9;
    v.held = true;
    this.holding = { what: 'part', id: NEW, y: 0.6, dx: w / 2, dz: d / 2, ...this.cell(kind, g.x - w / 2, g.z - d / 2), moved: true, fresh: true };
    this.press = { x: e.clientX, y: e.clientY, hit: {} };
    this.wake();
  }

  /** The goal was reached. */
  celebrate(): void {
    if (this.calm) return;
    const colors = Object.values(PART_COLOR).map((c) => new T.Color(c));
    for (const v of this.parts.values()) {
      v.y = 0.01;
      v.fall = 4.5 + Math.random() * 2;
      this.traffic.confetti(new T.Vector3(v.x.value, v.h + 0.3, v.z.value), colors);
    }
    this.wake();
  }

  dispose(): void {
    cancelAnimationFrame(this.frameId);
    this.off.abort();
    this.controls.dispose();
    for (const v of [...this.parts.values(), ...this.leaving]) v.kit.free();
    for (const c of this.cables.values()) { c.fill.geometry.dispose(); c.back.geometry.dispose(); }
    this.kit.free();
    this.traffic.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.labels.remove();
  }

  /* ---------- parts and cables ---------- */

  private wake(seconds = 2.5): void { this.awakeUntil = Math.max(this.awakeUntil, this.clock + seconds); }

  private build(v: PartView): void {
    if (v.model) v.body.remove(v.model.root);
    v.kit?.free();
    v.kit = new Kit();
    v.model = model(v.kit, v.part.kind, clamp(v.part.lanes ?? 1, 1, LANES));
    v.body.add(v.model.root);
  }

  private settle(v: PartView): void {
    v.x.target = v.part.x + SIZE[v.part.kind].w / 2;
    v.z.target = v.part.z + SIZE[v.part.kind].d / 2;
  }

  private addPart(part: ScenePart, wait: number): PartView {
    const { w, d, h } = BRICK[part.kind];
    const label = document.createElement('button');
    label.type = 'button';
    label.append(document.createElement('b'), document.createElement('span'));
    label.addEventListener('click', () => this.on.select(part.id));
    label.addEventListener('focus', () => { this.hover = { part: part.id }; this.wake(); });
    label.addEventListener('blur', () => { this.hover = {}; this.wake(); });
    label.addEventListener('keydown', (e) => this.labelKey(part.id, e));
    const root = new T.Group();
    const body = new T.Group();
    const hit = new T.Mesh(new T.BoxGeometry(w, h + 0.15, d));
    hit.position.y = h / 2;
    hit.visible = false;
    hit.userData.part = part.id;
    root.add(body, hit);
    const v = {
      part, w, d, h, root, body, hit, label,
      x: new Spring(0, 260, 26), z: new Spring(0, 260, 26), squash: new Spring(1, 420, 15), tiltX: new Spring(0, 150, 13), tiltZ: new Spring(0, 150, 13),
      dial: new Spring(0, 220, 15), needle: new Spring(0, 90, 11), pump: new Spring(0, 260, 12), gear: new Spring(0, 40, 12), fade: new Spring(1, 200, 28), knobSize: new Spring(1, 380, 14),
      y: 9, fall: 0, held: false, wait, shake: 0, size: 1, labelY: 0, working: 0,
    } as unknown as PartView;
    this.build(v);
    this.settle(v);
    v.x.value = v.x.target;
    v.z.value = v.z.target;
    if (this.landed) { v.x.value = this.landed.x; v.z.value = this.landed.z; v.y = this.landed.y; this.landed = undefined; }
    if (part.kind !== 'db') {
      v.knob = new T.Group().add(new T.Mesh(knobShape, white), new T.Mesh(knobBack, outline()));
      v.plug = new T.Mesh(plugShape);
      v.plug.visible = false;
      v.plug.userData.plug = part.id;
      for (const o of [v.knob, v.plug]) { o.position.set(w / 2 + PLUG, 0.24, 0); root.add(o); }
    }
    if (part.id !== NEW) this.labels.append(label);
    this.scene.add(root);
    this.parts.set(part.id, v);
    return v;
  }

  private labelKey(id: string, e: KeyboardEvent): void {
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    const v = this.parts.get(id);
    if (!v) return;
    if (step) {
      e.preventDefault();
      const [x, z] = [v.part.x + step[0]!, v.part.z + step[1]!];
      if (this.on.free(id, v.part.kind, x, z)) this.on.move(id, x, z); else { v.shake = 0.3; this.wake(); }
    }
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); e.stopPropagation(); this.on.remove(id); }
  }

  private addCable(cable: Cable, wait: number): void {
    const kind = cable.dead ? 'dead' : cable.kind;
    const fill = new T.Mesh(new T.BufferGeometry(), cableMaterial(kind));
    fill.castShadow = true;
    fill.userData.cable = cable.id;
    const back = new T.Mesh(new T.BufferGeometry(), outline());
    const tip = new T.Group().add(new T.Mesh(tipShape, new T.MeshBasicMaterial({ color: cable.dead ? DEAD_CABLE : CABLE_COLOR[cable.kind] })), new T.Mesh(tipBack, outline()));
    const group = new T.Group().add(fill, back, tip);
    this.scene.add(group);
    this.cables.set(cable.id, { cable, group, fill, back, tip, drawn: '', grow: 0, wait, gone: false });
  }
  private dropCable(c: CableView): void {
    this.scene.remove(c.group);
    c.fill.geometry.dispose();
    c.back.geometry.dispose();
    ((c.tip.children[0] as T.Mesh).material as T.Material).dispose(); // the outline is shared
    if (this.cables.get(c.cable.id) === c) this.cables.delete(c.cable.id);
  }

  /* ---------- pointer ---------- */

  private aim(e: { clientX: number; clientY: number }): void {
    const r = this.renderer.domElement.getBoundingClientRect();
    this.ray.setFromCamera(new T.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2), this.camera);
  }
  private ground(e: { clientX: number; clientY: number }, y = 0): T.Vector3 {
    this.aim(e);
    return this.ray.ray.intersectPlane(new T.Plane(new T.Vector3(0, 1, 0), -y), new T.Vector3()) ?? new T.Vector3();
  }
  private pick(e: { clientX: number; clientY: number }): Hit {
    this.aim(e);
    const first = (objects: (T.Object3D | undefined)[]) => this.ray.intersectObjects(objects.filter((o) => o !== undefined), false)[0];
    const views = [...this.parts.values()];
    const plug = first(views.map((v) => v.plug));
    if (plug) return { plug: plug.object.userData.plug };
    const part = first(views.map((v) => v.hit));
    if (part) return { part: part.object.userData.part, y: part.point.y };
    const edge = first(this.grips.map((g) => g.hit));
    if (edge) return { edge: edge.object.userData.edge };
    const cable = first([...this.cables.values()].filter((c) => !c.gone).map((c) => c.fill));
    return cable ? { cable: cable.object.userData.cable } : {};
  }
  /** The square nearest to a point, inside the board. */
  private cell(kind: PartKind, x: number, z: number): { x: number; z: number } {
    return { x: clamp(Math.round(x), 0, this.dims.w - SIZE[kind].w), z: clamp(Math.round(z), 0, this.dims.h - SIZE[kind].d) };
  }

  private pointerDown(e: PointerEvent): void {
    if (e.button !== 0 || this.holding) return;
    const hit = this.pick(e);
    this.press = { x: e.clientX, y: e.clientY, hit };
    this.flight = null;
    this.on.say(null);
    if (hit.plug) {
      const tip = this.ground(e, 0.5);
      this.holding = { what: 'cable', from: hit.plug, tip, speed: new T.Vector3(), to: tip.clone(), over: null };
      this.on.say('Drop the cable on a part that lights up');
    } else if (hit.edge) {
      const g = this.ground(e);
      this.holding = { what: 'edge', edge: hit.edge, dx: g.x - this.dims.w, dz: g.z - this.dims.h, stuck: false };
    } else if (hit.part) {
      const { part } = this.parts.get(hit.part)!;
      const g = this.ground(e, hit.y);
      this.holding = { what: 'part', id: hit.part, y: hit.y ?? 0, dx: g.x - part.x, dz: g.z - part.z, x: part.x, z: part.z, moved: false, fresh: false };
    } else return;
    this.controls.enabled = false;
    this.renderer.domElement.setPointerCapture(e.pointerId);
    this.wake();
  }

  private pointerMove(e: PointerEvent): void {
    const canvas = this.renderer.domElement;
    const h = this.holding;
    if (!h) {
      if (e.target !== canvas || e.buttons) return;
      const was = JSON.stringify([this.hover.part, this.hover.plug, this.hover.edge]);
      this.hover = this.pick(e);
      if (JSON.stringify([this.hover.part, this.hover.plug, this.hover.edge]) !== was) this.wake();
      canvas.style.cursor = this.hover.plug ? 'crosshair' : this.hover.edge ? 'all-scroll' : this.hover.part ? 'grab' : this.hover.cable ? 'pointer' : 'default';
      return;
    }
    this.wake();
    if (h.what === 'cable') {
      this.aim(e);
      const part = this.ray.intersectObjects([...this.parts.values()].map((v) => v.hit), false)[0]?.object.userData.part as string | undefined;
      h.over = part && part !== h.from ? part : null;
      const v = h.over && this.on.may(h.from, h.over) === true ? this.parts.get(h.over) : undefined;
      h.to = v ? new T.Vector3(v.x.value - v.w / 2 - PLUG - 0.06, 0.3, v.z.value) : this.ground(e, 0.5);
    } else if (h.what === 'edge') {
      const g = this.ground(e);
      const least = this.on.smallest();
      const w = h.edge === 'z' ? this.dims.w : Math.round(g.x - h.dx);
      const d = h.edge === 'x' ? this.dims.h : Math.round(g.z - h.dz);
      h.stuck = w < least.w || d < least.h;
      this.dims = { w: clamp(w, least.w, BOARD.maxW), h: clamp(d, least.h, BOARD.maxH) };
      this.on.say(h.stuck ? 'Parts are in the way. Move them first.' : `Board ${this.dims.w} × ${this.dims.h}`);
    } else {
      const v = this.parts.get(h.id);
      if (!v) return;
      if (!h.moved) {
        if (this.press && Math.hypot(e.clientX - this.press.x, e.clientY - this.press.y) < DRAG) return;
        h.moved = true;
        v.held = true;
        v.fall = 0;
      }
      const g = this.ground(e, h.y);
      const { w, d } = SIZE[v.part.kind];
      const [x, z] = [g.x - h.dx, g.z - h.dz];
      Object.assign(h, this.cell(v.part.kind, x, z));
      // Off the board only while it comes from the shelf.
      v.x.target = h.fresh ? x + w / 2 : clamp(x + w / 2, 0, this.dims.w);
      v.z.target = h.fresh ? z + d / 2 : clamp(z + d / 2, 0, this.dims.h);
    }
  }

  private letGo(): void {
    this.holding = null;
    this.press = null;
    this.controls.enabled = true;
  }

  private release(e: PointerEvent | null, cancelled: boolean): void {
    const [h, press] = [this.holding, this.press];
    this.letGo();
    this.wake();
    if (!h) {
      const click = press && e && !cancelled && e.target === this.renderer.domElement && Math.hypot(e.clientX - press.x, e.clientY - press.y) < DRAG;
      if (click) this.on.select(press.hit.cable ?? null);
      return;
    }
    if (h.what === 'cable') {
      this.on.say(null);
      if (cancelled || !h.over) return;
      const answer = this.on.may(h.from, h.over);
      if (answer === true) {
        const to = this.parts.get(h.over);
        this.on.connect(h.from, h.over);
        if (to) setTimeout(() => { to.squash.velocity -= 3; this.wake(); }, 380);
      } else {
        this.on.say(answer, true);
        const over = this.parts.get(h.over);
        if (over) over.shake = 0.45;
      }
      return;
    }
    if (h.what === 'edge') {
      this.on.say(null);
      const { w, h: d } = this.dims;
      this.dims = { ...this.data.board };
      if (!cancelled && (w !== this.dims.w || d !== this.dims.h)) this.on.resize(w, d);
      return;
    }
    const v = this.parts.get(h.id);
    if (!v) return;
    if (!h.moved) { this.on.select(h.id); return; }
    v.held = false;
    v.fall = -2;
    const { kind } = v.part;
    if (h.fresh) {
      this.parts.delete(NEW);
      const over = e && document.elementFromPoint(e.clientX, e.clientY);
      const dropped = !cancelled && over && this.host.contains(over);
      const free = this.on.free(null, kind, h.x, h.z);
      if (dropped && free) {
        this.landed = { x: v.x.value, z: v.z.value, y: v.y };
        this.scene.remove(v.root);
        v.kit.free();
        this.on.add(kind, h.x, h.z);
      } else {
        v.fall = 4;
        this.leaving.push(v);
        if (dropped) this.on.say('That spot is taken. Drop the part on an empty square.', true);
      }
      return;
    }
    if (!cancelled && this.on.free(h.id, kind, h.x, h.z)) {
      if (h.x !== v.part.x || h.z !== v.part.z) this.on.move(h.id, h.x, h.z);
    } else if (!cancelled) this.on.say('That spot is taken. Drop the part on an empty square.', true);
    this.settle(v);
  }

  /* ---------- camera ---------- */

  private current(): View {
    const s = new T.Spherical().setFromVector3(this.camera.position.clone().sub(this.controls.target));
    return { theta: s.theta, phi: s.phi, zoom: this.camera.zoom, centre: this.controls.target.clone() };
  }
  private look({ theta, phi, zoom, centre }: View): void {
    this.controls.target.copy(centre);
    this.camera.position.setFromSpherical(new T.Spherical(40, phi, theta)).add(centre);
    this.camera.zoom = zoom;
    this.camera.updateProjectionMatrix();
    this.camera.lookAt(centre);
  }
  private fly(to: View, seconds: number): void {
    const from = this.current();
    const theta = from.theta + Math.atan2(Math.sin(to.theta - from.theta), Math.cos(to.theta - from.theta)); // the short way round
    this.flight = { from, to: { ...to, theta }, t: this.calm ? 1 : 0, seconds };
    this.wake(seconds + 1);
  }
  private measure(): void {
    const { clientWidth: w, clientHeight: h } = this.host;
    if (!w || !h || (w === this.screen.w && h === this.screen.h)) return;
    const first = this.screen.w === 0;
    this.screen = { w, h };
    this.renderer.setSize(w, h);
    Object.assign(this.camera, { left: -w / 2 / PX, right: w / 2 / PX, top: h / 2 / PX, bottom: -h / 2 / PX });
    this.camera.updateProjectionMatrix();
    this.wake();
    if (!this.followsBoard) return;
    const all = fitted(this.data.board, this.screen);
    if (!first || this.calm) { this.flight = null; this.look(all); return; }
    this.look({ ...all, theta: HOME.theta - 0.7, phi: HOME.phi - 0.18, zoom: all.zoom * 0.8 });
    this.fly(all, 1.6);
  }

  /* ---------- frame ---------- */

  private readonly frame = (now: number): void => {
    this.frameId = requestAnimationFrame(this.frame);
    const dt = Math.min(0.05, Math.max(0, now - this.last) / 1000); // a hidden tab or a slow frame must not make parts jump
    this.last = now;
    this.clock += dt;
    this.measure();
    const blinking = this.data.parts.some((p) => p.lamp === 'wait');
    if (!this.screen.w || (this.clock > this.awakeUntil && !this.holding && !this.data.flow && !blinking && !this.traffic.busy && this.leaving.length === 0)) return;

    if (this.flight) {
      const f = this.flight;
      f.t = Math.min(1, f.t + dt / f.seconds);
      const q = f.t < 0.5 ? 4 * f.t ** 3 : 1 - (2 - 2 * f.t) ** 3 / 2;
      const mix = (k: 'theta' | 'phi' | 'zoom') => f.from[k] + (f.to[k] - f.from[k]) * q;
      this.look({ theta: mix('theta'), phi: mix('phi'), zoom: mix('zoom'), centre: f.from.centre.clone().lerp(f.to.centre, q) });
      if (f.t >= 1) this.flight = null;
    } else this.controls.update();
    const percent = Math.round(this.camera.zoom * 100);
    if (percent !== this.percent) { this.percent = percent; this.on.zoom(percent); }

    this.stepBoard(dt);
    for (const v of this.parts.values()) this.stepPart(v, dt);
    this.leaving = this.leaving.filter((v) => this.stepLeaving(v, dt));
    for (const c of [...this.cables.values()]) this.stepCable(c, dt);
    this.stepLoose(dt);
    this.stepTraffic(dt);
    this.stepLabels(dt);
    this.renderer.render(this.scene, this.camera);
  };

  private gridFor = '';
  private stepBoard(dt: number): void {
    const { w, h } = this.dims;
    this.width.target = w;
    this.depth.target = h;
    for (let i = 0; i < 4; i++) { this.width.step(dt / 4, this.calm); this.depth.step(dt / 4, this.calm); }
    const [x, z] = [this.width.value, this.depth.value];
    if (this.gridFor !== `${w} ${h}`) {
      this.gridFor = `${w} ${h}`;
      const lines: number[] = [];
      for (let i = 0; i <= w; i++) lines.push(i, 0, 0, i, 0, h);
      for (let i = 0; i <= h; i++) lines.push(0, 0, i, w, 0, i);
      this.grid.geometry.dispose();
      this.grid.geometry = new T.BufferGeometry().setAttribute('position', new T.Float32BufferAttribute(lines, 3));
      const reach = Math.hypot(w, h) / 2 + 3;
      this.sun.position.set(w / 2 - 5, 18, h / 2 - 3.5);
      this.sun.target.position.set(w / 2, 0, h / 2);
      Object.assign(this.sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: 60 });
      this.sun.shadow.camera.updateProjectionMatrix();
    }
    this.grid.scale.set(x / w, 1, z / h);
    this.grid.position.y = -0.012;
    this.base.scale.set(x + 1.6, 1, z + 1.6);
    this.base.position.set(x / 2, -0.42, z / 2);
    this.shadow.scale.set(x + 1.6, 1, z + 1.6);
    this.shadow.position.set(x / 2, -0.008, z / 2);
    for (const g of this.grips) {
      const held = this.holding?.what === 'edge' && this.holding.edge === g.edge;
      g.size.target = held || this.hover.edge === g.edge ? 1.3 : 1;
      g.size.step(Math.min(dt, 0.016), this.calm);
      g.group.scale.setScalar(g.size.value);
      g.group.position.set(g.edge === 'z' ? x / 2 : x + 0.8, -0.3, g.edge === 'x' ? z / 2 : z + 0.8);
    }
    const chosen = this.data.selected ? this.parts.get(this.data.selected) : undefined;
    this.ring.visible = chosen !== undefined && !chosen.held;
    if (chosen) { this.ring.scale.set(chosen.w + 0.5, 1, chosen.d + 0.5); this.ring.position.set(chosen.x.value, 0.002, chosen.z.value); }
    const h2 = this.holding;
    const dragged = h2?.what === 'part' && h2.moved ? this.parts.get(h2.id) : undefined;
    this.pad.visible = dragged !== undefined;
    if (dragged && h2?.what === 'part') {
      const { kind } = dragged.part;
      const size = SIZE[kind];
      const to = new T.Vector3(h2.x + size.w / 2, 0.004, h2.z + size.d / 2);
      this.pad.scale.set(size.w, 1, size.d);
      this.pad.position.lerp(to, 1 - Math.exp(-dt * 24));
      this.pad.material.color.copy(this.on.free(h2.fresh ? null : h2.id, kind, h2.x, h2.z) ? GREEN : RED);
    }
  }

  private stepPart(v: PartView, dt: number): void {
    if (v.wait > 0) { v.wait -= dt; v.root.visible = false; this.wake(); return; }
    v.root.visible = true;
    if (v.held) v.y += (0.95 + Math.sin(this.clock * 5) * 0.03 - v.y) * (1 - Math.exp(-dt * 16));
    else if (v.y > 0 || v.fall > 0) this.land(v, dt);
    const lean = (speed: number) => (v.held ? clamp(speed * 0.03, -0.28, 0.28) : 0);
    v.tiltX.target = lean(v.z.velocity);
    v.tiltZ.target = lean(-v.x.velocity);
    if (v.part.dial !== undefined) v.needle.target = Math.PI * (1.25 - 1.5 * clamp(v.part.dial, 0, 1));
    v.gear.target = this.clock < v.working ? 1 : 0;
    const wire = this.holding?.what === 'cable' ? this.holding : null;
    const other = wire !== null && wire.from !== v.part.id;
    const refused = other && this.on.may(wire.from, v.part.id) !== true;
    v.fade.target = refused ? 0.22 : 1;
    v.knobSize.target = this.hover.plug === v.part.id || wire?.from === v.part.id ? 1.45 : 1;
    const steps = Math.max(1, Math.ceil(dt / 0.008));
    for (let i = 0; i < steps; i++) for (const s of [v.x, v.z, v.squash, v.tiltX, v.tiltZ, v.dial, v.needle, v.pump, v.gear, v.fade, v.knobSize]) s.step(dt / steps, this.calm);

    v.shake = Math.max(0, v.shake - dt);
    const { lamp } = v.part;
    const jitter = this.calm ? 0 : v.shake > 0 ? Math.sin(this.clock * 60) * 0.18 * v.shake : lamp === 'wait' ? Math.sin(this.clock * 48 + v.x.target) * 0.012 : 0;
    v.root.position.set(v.x.value + jitter, v.y, v.z.value);
    v.root.rotation.set(v.tiltX.value, 0, v.tiltZ.value);
    const tall = clamp(v.squash.value, 0.55, 1.4);
    v.body.scale.set(1 / Math.sqrt(tall), tall, 1 / Math.sqrt(tall));
    v.body.position.y = other && !refused && !this.calm ? Math.abs(Math.sin(this.clock * 5)) * 0.1 : v.body.position.y * 0.8;
    v.kit.fade(clamp(v.fade.value, 0, 1));
    v.knob?.scale.setScalar(Math.max(0.001, v.knobSize.value));

    const m = v.model;
    if (m.needle) m.needle.rotation.y = v.needle.value + (this.clock < v.working && !this.calm ? Math.sin(this.clock * 31) * 0.05 : 0);
    if (m.dial) m.dial.rotation.y = v.dial.value;
    if (m.gear && !this.calm) m.gear.rotation.y += v.gear.value * dt * 5;
    m.plates?.forEach((p, i) => { p.position.y = i * (0.43 + Math.max(-0.08, v.pump.value)); });
    if (m.lamp) {
      const blink = lamp === 'wait' && !this.calm && Math.sin(this.clock * 9) < 0;
      m.lamp.mat.color.copy(blink ? LAMP.off : LAMP[lamp ?? 'off']);
      m.lamp.mesh.scale.setScalar(lamp === 'bad' ? 1.4 : 1);
    }
  }

  private land(v: PartView, dt: number): void {
    if (this.calm) { v.y = 0; v.fall = 0; return; }
    v.fall -= 46 * dt;
    v.y += v.fall * dt;
    this.wake();
    if (v.y > 0) return;
    const speed = -v.fall;
    v.y = speed > 5 ? 0.001 : 0;
    v.fall = speed > 5 ? speed * 0.2 : 0;
    if (speed > 2) v.squash.velocity -= Math.min(7, speed * 0.42);
    if (speed <= 5.5) return;
    this.traffic.puff(new T.Vector3(v.x.value, 0, v.z.value), v.w, v.d);
    for (const o of this.parts.values()) {
      const far = Math.hypot(o.x.value - v.x.value, o.z.value - v.z.value);
      if (o !== v && !o.held && far < 5) o.squash.velocity -= 1.3 / far;
    }
  }

  private stepLeaving(v: PartView, dt: number): boolean {
    v.fall -= 20 * dt;
    v.y += v.fall * dt;
    v.size -= dt * (this.calm ? 99 : 2.6);
    v.root.position.y = v.y;
    v.root.rotation.z += dt * 5;
    v.body.scale.setScalar(Math.max(0.001, v.size));
    if (v.knob) v.knob.visible = false;
    if (v.size > 0) return true;
    this.scene.remove(v.root);
    v.kit.free();
    return false;
  }

  private stepCable(c: CableView, dt: number): void {
    if (c.wait > 0) { c.wait -= dt; c.group.visible = false; this.wake(); return; }
    c.group.visible = true;
    c.grow = this.calm ? (c.gone ? 0 : 1) : clamp(c.grow + (c.gone ? -4.5 : 2.4) * dt, 0, 1);
    if (c.gone && c.grow <= 0) { this.dropCable(c); return; }
    const [a, b] = [this.parts.get(c.cable.from), this.parts.get(c.cable.to)];
    if (a && b) {
      const chosen = this.data.selected === c.cable.id;
      const drawn = [a.x.value, a.z.value, a.y, b.x.value, b.z.value, b.y, chosen ? 1 : 0].map((n) => n.toFixed(2)).join();
      if (drawn !== c.drawn) {
        c.drawn = drawn;
        c.path = route({ x: a.x.value, z: a.z.value, w: a.w, d: a.d }, { x: b.x.value, z: b.z.value, w: b.w, d: b.d });
        // Both ends follow a part that is in the air.
        if (a.y > 0.01 || b.y > 0.01) for (const [i, p] of c.path.points.entries()) {
          const q = c.path.points.length > 1 ? i / (c.path.points.length - 1) : 0;
          p.y += Math.min(a.y, 1.4) * (1 - q) ** 3 + Math.min(b.y, 1.4) * q ** 3;
        }
        c.fill.geometry.dispose();
        c.back.geometry.dispose();
        c.fill.geometry = tube(c.path, 0.1);
        c.back.geometry = tube(c.path, chosen ? 0.2 : 0.142);
      }
    }
    if (!c.path) return;
    const q = 1 - (1 - c.grow) ** 3;
    for (const m of [c.fill, c.back]) m.geometry.setDrawRange(0, Math.floor((m.geometry.index!.count * q) / 48) * 48);
    c.path.at(c.path.length * q, c.tip.position);
    const t = c.path.getTangent(clamp(q, 0.02, 0.98));
    c.tip.rotation.y = Math.atan2(-t.z, t.x);
  }

  /** The cable in the person's hand. */
  private stepLoose(dt: number): void {
    const h = this.holding?.what === 'cable' ? this.holding : null;
    const a = h && this.parts.get(h.from);
    this.loose.group.visible = Boolean(a);
    if (!h || !a) return;
    h.speed.addScaledVector(h.to.clone().sub(h.tip), 300 * dt).multiplyScalar(Math.exp(-dt * 24));
    if (this.calm) h.tip.copy(h.to); else h.tip.addScaledVector(h.speed, dt);
    const start = new T.Vector3(a.x.value + a.w / 2 + PLUG, 0.24, a.z.value);
    const top = start.clone().lerp(h.tip, 0.5);
    top.y += 0.5 + start.distanceTo(h.tip) * 0.16;
    const arc = new T.QuadraticBezierCurve3(start, top, h.tip);
    const { fill, back, tip } = this.loose;
    fill.geometry.dispose();
    back.geometry.dispose();
    fill.geometry = new T.TubeGeometry(arc, 24, 0.1, 8);
    back.geometry = new T.TubeGeometry(arc, 24, 0.142, 8);
    const over = h.over ? this.parts.get(h.over) : undefined;
    const good = over && this.on.may(h.from, h.over!) === true;
    const kind = over?.part.kind === 'db' ? 'write' : over?.part.kind === 'kafka' || a.part.kind === 'kafka' ? 'event' : 'request';
    fill.material.color.set(!over ? '#fff' : good ? CABLE_COLOR[kind] : INK);
    tip.position.copy(h.tip);
    tip.quaternion.setFromUnitVectors(new T.Vector3(1, 0, 0), arc.getTangent(0.98));
  }

  private stops = new Map<string, Stop>();
  private stepTraffic(dt: number): void {
    const roads = new Map<string, Road>();
    for (const [id, c] of this.cables) if (c.path && !c.gone && c.grow === 1) roads.set(id, { cable: c.cable, path: c.path });
    this.stops = new Map([...this.parts].filter(([id]) => id !== NEW).map(([id, v]) =>
      [id, { x: v.x.value, y: v.y, z: v.z.value, h: v.h, lanes: clamp(v.part.lanes ?? 1, 1, LANES), stacked: v.part.kind === 'kafka' }]));
    this.traffic.step(dt, this.data.flow, roads, this.stops, this.calm);
    if (this.traffic.per !== this.perCube) { this.perCube = this.traffic.per; this.on.scale(this.perCube); }
  }

  private stepLabels(dt: number): void {
    const views = [...this.parts.values()].filter((v) => v.part.id !== NEW);
    const at = new T.Vector3();
    const boxes = views.map((v) => {
      const pile = this.traffic.height(v.part.id, this.stops.get(v.part.id)!);
      at.set(v.x.value, v.y + v.h + 0.62 + pile + (v.part.kind === 'worker' ? 0.1 : 0), v.z.value).project(this.camera);
      const [name, note] = [v.label.children[0] as HTMLElement, v.label.children[1] as HTMLElement];
      return {
        x: ((at.x + 1) / 2) * this.screen.w, y: ((1 - at.y) / 2) * this.screen.h,
        // While requests flow the number matters most, so a crowded label keeps that one.
        name: (this.data.flow ? note : name).offsetWidth + 8, note: note.offsetWidth + 8, keep: v.part.id === this.data.selected || v.part.id === this.hover.part,
      };
    });
    placeLabels(boxes, this.camera.zoom < 0.55).forEach((l, i) => {
      const [v, b] = [views[i]!, boxes[i]!];
      const lift = l.y - b.y; // smoothed apart from the camera, so labels do not trail behind while the board turns
      v.labelY = v.labelY === 0 || this.calm ? lift : v.labelY + (lift - v.labelY) * (1 - Math.exp(-dt * 12));
      v.label.classList.toggle('small', l.small);
      v.label.classList.toggle('live', this.data.flow !== null);
      v.label.style.transform = `translate(${b.x.toFixed(1)}px, ${(b.y + v.labelY).toFixed(1)}px) translateX(-50%)`;
      v.label.style.visibility = v.root.visible ? 'visible' : 'hidden';
    });
  }
}
