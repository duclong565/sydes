import { Curve, Spherical, Vector3 } from 'three';
import type { Flow } from '../live.js';

export const PX = 44;            // screen pixels per square at 100%
export const SLOW = 10;          // cubes move at 1/10 of real time
export const MAX_CUBES = 600;
export const PILE = 90;          // the most cubes drawn on one part
export const CUBE_SPEED = 3.4;   // squares per second

/* ---------- cubes ---------- */

const STEPS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10_000, 20_000, 50_000, 100_000, 200_000, 500_000, 1_000_000];
/** Cubes per second that enter a cable. */
export const cubeRate = (perSecond: number, per: number): number => perSecond / SLOW / per;

/** How many requests one cube stands for, so the picture stays readable and under the limit. */
export function cubesPer(flow: Flow, current = 0): number {
  const inside = Object.values(flow.inside);
  const rate = Object.values(flow.rate);
  const readable = (per: number) => {
    const piles = inside.reduce((s, v) => s + Math.min(PILE, Math.ceil(v / per)), 0);
    const moving = rate.reduce((s, v) => s + cubeRate(v, per) * 3, 0); // about 3 s on a cable
    return piles + moving <= MAX_CUBES && rate.every((v) => cubeRate(v, per) <= 6);
  };
  const need = STEPS.find(readable) ?? STEPS.at(-1)!;
  // Regrouping makes every pile jump, so only do it when it clearly helps.
  return current >= need && current < need * 5 ? current : need;
}

/* ---------- cables ---------- */

/** A line through points, measured by distance so things move along it at an even speed. */
export class Path extends Curve<Vector3> {
  private readonly to: number[] = [0];
  readonly length: number;
  constructor(readonly points: Vector3[]) {
    super();
    for (let i = 1; i < points.length; i++) this.to.push(this.to[i - 1]! + points[i]!.distanceTo(points[i - 1]!));
    this.length = this.to.at(-1) || 0.001;
  }
  at(distance: number, out = new Vector3()): Vector3 {
    const s = Math.max(0, Math.min(this.length, distance));
    let i = 1;
    while (i < this.to.length - 1 && this.to[i]! < s) i += 1;
    const from = this.to[i - 1]!;
    return out.copy(this.points[i - 1]!).lerp(this.points[i]!, (s - from) / (this.to[i]! - from || 1));
  }
  override getPoint(t: number, out?: Vector3): Vector3 { return this.at(t * this.length, out); }
  override getPointAt(t: number, out?: Vector3): Vector3 { return this.getPoint(t, out); }
  override getTangent(t: number, out = new Vector3()): Vector3 {
    return out.copy(this.at(t * this.length + 0.02)).sub(this.at(t * this.length - 0.02)).normalize();
  }
  override getTangentAt(t: number, out?: Vector3): Vector3 { return this.getTangent(t, out); }
}

/** Rounds the corners of a line. */
function bend(p: Vector3[], radius = 0.45): Vector3[] {
  const out = [p[0]!];
  for (let i = 1; i < p.length - 1; i++) {
    const [a, b, c] = [p[i - 1]!, p[i]!, p[i + 1]!];
    const [before, after] = [b.distanceTo(a), b.distanceTo(c)];
    const r = Math.min(radius, before / 2, after / 2);
    if (r < 0.02) continue;
    const [start, end] = [b.clone().lerp(a, r / before), b.clone().lerp(c, r / after)];
    for (let k = 0; k <= 6; k++) {
      const t = k / 6;
      out.push(new Vector3().addScaledVector(start, (1 - t) ** 2).addScaledVector(b, 2 * t * (1 - t)).addScaledVector(end, t * t));
    }
  }
  return [...out, p.at(-1)!];
}

export const PLUG = 0.1; // how far a plug sticks out
export interface Box { x: number; z: number; w: number; d: number } // centre and size
/** Along the board from the right side of one part to the left side of the next, never diagonal. */
export function route(a: Box, b: Box): Path {
  const v = (x: number, z: number) => new Vector3(x, 0.16, z);
  const [ax, bx] = [a.x + a.w / 2 + PLUG, b.x - b.w / 2 - PLUG - 0.06];
  if (bx > ax + 0.5) {
    const middle = (ax + bx) / 2;
    return new Path(Math.abs(a.z - b.z) < 0.03 ? [v(ax, a.z), v(bx, b.z)] : bend([v(ax, a.z), v(middle, a.z), v(middle, b.z), v(bx, b.z)]));
  }
  const around = Math.max(a.z + a.d / 2, b.z + b.d / 2) + 0.6;
  return new Path(bend([v(ax, a.z), v(ax + 0.5, a.z), v(ax + 0.5, around), v(bx - 0.5, around), v(bx - 0.5, b.z), v(bx, b.z)]));
}

/* ---------- labels ---------- */

/** x: centre, y: lowest point, name/note: widths, keep: never drop the note. All in pixels. */
export interface LabelBox { x: number; y: number; name: number; note: number; keep: boolean }
const FULL = 40;
const SMALL = 20;

/** Finds a free place for every label. Drops the second line of crowded ones first, then moves labels up. */
export function placeLabels(labels: LabelBox[], far: boolean): { y: number; small: boolean }[] {
  const full = (l: LabelBox) => Math.max(l.name, l.note);
  const near = (a: LabelBox, b: LabelBox) => Math.abs(a.x - b.x) < (full(a) + full(b)) / 2 && Math.abs(a.y - b.y) < FULL;
  const small = labels.map((l) => !l.keep && (far || labels.some((o) => o !== l && near(l, o))));
  const taken: { x: number; w: number; top: number; bottom: number }[] = [];
  const out = labels.map((_, i) => ({ y: 0, small: small[i]! }));
  const lowestFirst = labels.map((_, i) => i).sort((a, b) => labels[b]!.y - labels[a]!.y);
  for (const i of lowestFirst) {
    const l = labels[i]!;
    const [w, h] = small[i] ? [l.name, SMALL] : [full(l), FULL];
    let y = l.y - h;
    for (;;) {
      const hit = taken.find((t) => Math.abs(t.x - l.x) < (t.w + w) / 2 && y < t.bottom && y + h > t.top);
      if (!hit) break;
      y = hit.top - h;
    }
    taken.push({ x: l.x, w, top: y, bottom: y + h });
    out[i]!.y = y;
  }
  return out;
}

/* ---------- camera ---------- */

export interface View { theta: number; phi: number; zoom: number; centre: Vector3 }
export const HOME = { theta: Math.PI / 4, phi: Math.acos(1 / Math.sqrt(3)) };
export const ZOOM = { min: 0.3, max: 4 };

/** The view that shows the whole board, with room for the message above and the tools below. */
export function fitted(board: { w: number; h: number }, screen: { w: number; h: number }): View {
  const { theta, phi } = HOME;
  const toCamera = new Vector3().setFromSpherical(new Spherical(1, phi, theta));
  const right = new Vector3(Math.cos(theta), 0, -Math.sin(theta));
  const up = toCamera.clone().cross(right);
  const corners = [-0.8, board.w + 1.1].flatMap((x) => [-0.8, board.h + 1.1].flatMap((z) => [-0.42, 1.6].map((y) => new Vector3(x, y, z))));
  const [xs, ys] = [corners.map((c) => c.dot(right)), corners.map((c) => c.dot(up))];
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const zoom = Math.max(ZOOM.min, Math.min(2, (screen.w - 40) / PX / (x1 - x0), (screen.h - 116) / PX / (y1 - y0)));
  const centre = new Vector3(board.w / 2, 0, board.h / 2);
  const lift = ((y0 + y1) / 2 - centre.dot(up)) / Math.cos(phi);
  centre.addScaledVector(right, (x0 + x1) / 2 - centre.dot(right)).add(new Vector3(-Math.sin(theta) * lift, 0, -Math.cos(theta) * lift));
  return { theta, phi, zoom, centre };
}
