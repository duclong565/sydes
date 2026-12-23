import * as T from 'three';
import type { Cable } from '../design.js';
import type { Flow } from '../live.js';
import { CABLE_COLOR, cubeFace, shaded } from './models.js';
import { CUBE_SPEED, MAX_CUBES, PILE, cubeRate, cubesPer, type Path } from './rules.js';

/** Where cubes come from and go to; the board fills these in every frame. */
export interface Road { cable: Cable; path: Path }
export interface Stop { x: number; y: number; z: number; h: number; lanes: number; stacked: boolean }
export interface Bump { arrived(partId: string, cable: Cable): void; left(partId: string, cable: Cable): void }

interface Cube { road: string; to: string; kind: Cable['kind']; s: number; at: T.Vector3; from: T.Vector3; turn: number; size: number; hop: number }
interface Piled { at: T.Vector3; size: number; kind: Cable['kind'] }
interface Bit { at: T.Vector3; v: T.Vector3; turn: number; spin: number; size: number; life: number; color: T.Color }

const HOP = 0.3; // seconds from the end of a cable into a part
const BITS = 300;

/** The small cubes: how many are inside a part and how fast they move both come from measured numbers. */
export class Traffic {
  readonly mesh: T.InstancedMesh;
  per = 1;
  private moving: Cube[] = [];
  private piles = new Map<string, Piled[]>();
  private due = new Map<string, number>();
  private bits: Bit[] = [];
  private readonly color = Object.fromEntries(Object.entries(CABLE_COLOR).map(([k, v]) => [k, new T.Color(v)])) as Record<Cable['kind'], T.Color>;
  private readonly pose = new T.Object3D();

  constructor(private readonly on: Bump) {
    this.mesh = new T.InstancedMesh(shaded(new T.BoxGeometry(0.34, 0.34, 0.34)), new T.MeshBasicMaterial({ map: cubeFace(), vertexColors: true }), MAX_CUBES + BITS);
    this.mesh.castShadow = true;
    this.mesh.frustumCulled = false;
  }
  get busy(): boolean { return this.moving.length > 0 || this.bits.length > 0 || [...this.piles.values()].some((p) => p.length > 0); }
  /** Cubes on screen, without confetti. */
  get count(): number { return this.moving.length + [...this.piles.values()].reduce((s, p) => s + p.length, 0); }
  /** How high the pile on a part is, so its label can stay above it. */
  height(id: string, stop: Stop): number { return stop.stacked ? 0 : Math.ceil((this.piles.get(id)?.length ?? 0) / 9) * 0.35; }

  puff(at: T.Vector3, w: number, d: number): void {
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2;
      this.bits.push({ at: new T.Vector3(at.x + (Math.cos(a) * w) / 1.8, 0.06, at.z + (Math.sin(a) * d) / 1.8), v: new T.Vector3(Math.cos(a) * 2.4, 1.6 + Math.random(), Math.sin(a) * 2.4), turn: 0, spin: 5, size: 0.22 + Math.random() * 0.16, life: 0.45, color: new T.Color('#fff') });
    }
  }
  confetti(at: T.Vector3, colors: T.Color[]): void {
    const spread = () => (Math.random() - 0.5) * 7;
    for (let i = 0; i < 14; i++) this.bits.push({ at: at.clone(), v: new T.Vector3(spread(), 7 + Math.random() * 6, spread()), turn: Math.random() * 6, spin: 4 + Math.random() * 8, size: 0.5 + Math.random() * 0.4, life: 2 + Math.random(), color: colors[i % colors.length]! });
  }

  step(dt: number, flow: Flow | null, roads: Map<string, Road>, stops: Map<string, Stop>, calm: boolean): void {
    if (flow) this.per = cubesPer(flow, this.per);
    this.enter(dt, calm ? null : flow, roads); // reduced motion: the piles tell the story
    this.move(dt, roads, stops);
    this.pile(dt, flow, roads, stops, calm);
    this.scatter(dt);
    this.draw();
  }

  private enter(dt: number, flow: Flow | null, roads: Map<string, Road>): void {
    for (const id of this.due.keys()) if (!flow || flow.rate[id] === undefined) this.due.delete(id);
    if (!flow) return;
    for (const [id, road] of roads) {
      const rate = flow.rate[id] ?? 0;
      let due = (this.due.get(id) ?? Math.random()) + cubeRate(rate, this.per) * dt;
      while (due >= 1) {
        due -= 1;
        if (this.count >= MAX_CUBES) continue;
        const at = road.path.at(0);
        this.moving.push({ road: id, to: road.cable.to, kind: road.cable.kind, s: 0, at, from: at.clone(), turn: 0, size: 0.2, hop: 0 });
        this.on.left(road.cable.from, road.cable);
      }
      this.due.set(id, due);
    }
  }

  private move(dt: number, roads: Map<string, Road>, stops: Map<string, Stop>): void {
    this.moving = this.moving.filter((c) => {
      const road = roads.get(c.road);
      const stop = stops.get(c.to);
      if (!road || !stop) return (c.size -= dt * 5) > 0;
      if (c.hop > 0) {
        c.hop += dt;
        const q = Math.min(1, c.hop / HOP);
        c.at.lerpVectors(c.from, new T.Vector3(stop.x, stop.y + stop.h, stop.z), q);
        c.at.y += Math.sin(q * Math.PI) * 0.6;
        c.size = 1 - q * 0.6;
        if (q < 1) return true;
        this.on.arrived(c.to, road.cable);
        return false;
      }
      c.size = Math.min(1, c.size + dt * 7);
      c.s += dt * CUBE_SPEED;
      road.path.at(c.s, c.at);
      c.at.y += 0.2;
      const t = road.path.getTangent(Math.min(1, c.s / road.path.length));
      c.turn = Math.atan2(-t.z, t.x);
      if (c.s >= road.path.length) { c.hop = 0.001; c.from.copy(c.at); }
      return true;
    });
  }

  /** Grows or shrinks each pile to the measured number. */
  private pile(dt: number, flow: Flow | null, roads: Map<string, Road>, stops: Map<string, Stop>, calm: boolean): void {
    for (const id of this.piles.keys()) if (!stops.has(id)) this.piles.delete(id);
    for (const [id, stop] of stops) {
      const inside = flow?.inside[id] ?? 0;
      const want = Math.min(PILE, Math.ceil(inside / this.per));
      const pile = this.piles.get(id) ?? [];
      const into = [...roads.values()].find((r) => r.cable.to === id)?.cable.kind ?? 'request';
      // A few per frame, so a pile visibly fills up instead of popping in.
      for (let k = calm ? PILE : 2; k > 0 && pile.length < want && this.count < MAX_CUBES; k--) {
        pile.push({ at: new T.Vector3(stop.x, stop.y + stop.h, stop.z), size: 0.1, kind: into });
        this.piles.set(id, pile);
      }
      const lane = 2 / stop.lanes;
      pile.forEach((c, i) => {
        const [x, y, z] = stop.stacked
          ? [0.98 - (Math.floor(i / stop.lanes) % 6) * 0.39, 0.12 + Math.floor(i / stop.lanes / 6) * 0.35, -1 + lane * ((i % stop.lanes) + 0.5)]
          : [-0.44 + (i % 3) * 0.44, 0.31 + Math.floor(i / 9) * 0.35, -0.44 + (Math.floor(i / 3) % 3) * 0.44];
        c.at.lerp(new T.Vector3(stop.x + x, stop.y + stop.h + y, stop.z + z), 1 - Math.exp(-dt * 13));
        c.size = i < want ? Math.min(1, c.size + dt * 5) : c.size - dt * 5;
      });
      while (pile.length > want && pile.at(-1)!.size <= 0) pile.pop();
    }
  }

  private scatter(dt: number): void {
    if (this.bits.length > BITS) this.bits = this.bits.slice(-BITS);
    this.bits = this.bits.filter((b) => {
      b.v.y -= 16 * dt;
      b.at.addScaledVector(b.v, dt);
      const floor = b.size * 0.17;
      if (b.at.y < floor && b.v.y < 0) { b.at.y = floor; b.v.set(b.v.x * 0.6, b.v.y * -0.35, b.v.z * 0.6); }
      b.turn += b.spin * dt;
      return (b.life -= dt) > 0;
    });
  }

  private draw(): void {
    let i = 0;
    const put = (at: T.Vector3, size: number, color: T.Color, x = 0, y = 0, z = 0) => {
      this.pose.position.copy(at);
      this.pose.rotation.set(x, y, z);
      this.pose.scale.setScalar(Math.max(0.001, size));
      this.pose.updateMatrix();
      this.mesh.setMatrixAt(i, this.pose.matrix);
      this.mesh.setColorAt(i, color);
      i += 1;
    };
    for (const c of this.moving) put(c.at, c.size, this.color[c.kind], 0, c.turn);
    for (const pile of this.piles.values()) for (const c of pile) put(c.at, c.size, this.color[c.kind]);
    for (const b of this.bits) put(b.at, b.size * Math.min(1, b.life * 3), b.color, b.turn, b.turn * 0.7, b.turn * 0.4);
    this.mesh.count = i;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  dispose(): void { this.mesh.geometry.dispose(); (this.mesh.material as T.Material).dispose(); this.mesh.dispose(); }
}
