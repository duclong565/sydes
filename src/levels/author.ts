import { checkBuild } from './check.js';
import { CLEARLY_BEHIND } from './judge.js';
import { TRAFFIC, type Brick, type Build, type Level } from './types.js';

/* Arithmetic for people who write levels, and for levels.test.ts. Players never see it, the judge never uses it. */

const PUBLISH_MS = 10; // measured: 8 to 12 ms at low traffic, less when it is busy
const WRITE_MS = 3;   // and a row to the database

export const brickOf = (level: Level, id: string): Brick => level.bricks.find((b) => b.key === id.replace(/-\d+$/, ''))!;
const nextOf = (b: Build, id: string) => b.cables.filter((c) => c.from === id).map((c) => c.to);

export interface Estimate {
  /** How full the fullest part gets, 1 = exactly full. Two numbers: which worker gets an extra lane is up to Kafka. */
  use: [least: number, most: number];
  ms: number;     // answer time without any line
  parts: Record<string, number>; // use of each part, the worst case
  short: boolean; // a kind of worker in `every` does not see every request
}

export function estimate(level: Level, b: Build): Estimate {
  const type = (id: string) => brickOf(level, id).type;
  const entries = nextOf(b, TRAFFIC).map((id) => ({ id, ...(level.sources?.find((s) => id === `${s.brick}-1`) ?? { mayFail: undefined, ...level.traffic }) }));
  const hold = (id: string, kb = 0): number => {
    const { latencyMs = 0, msPerKb = 0 } = brickOf(level, id);
    if (type(id) === 'lb') return Math.max(...nextOf(b, id).map((n) => hold(n, kb)));
    // Only the first service gets the bytes; what it sends on is empty.
    return latencyMs + msPerKb * kb + nextOf(b, id).reduce((s, n) => s + (type(n) === 'kafka' ? PUBLISH_MS : hold(n)), 0);
  };
  const order: string[] = [];
  const visit = (id: string) => { if (!order.includes(id)) { nextOf(b, id).forEach(visit); order.unshift(id); } };
  entries.forEach((e) => visit(e.id));
  const counted = new Set<string>();
  const mark = (id: string) => { counted.add(id); nextOf(b, id).forEach(mark); };
  entries.filter((e) => !e.mayFail).forEach((e) => mark(e.id));

  const got: Record<string, number> = {};
  const parts: Record<string, number> = {};
  const seen: Record<string, number> = {}; // events per kind of worker
  let [least, most] = [0, 0];
  const give = (id: string, rate: number) => { got[id] = (got[id] ?? 0) + rate; };
  entries.forEach((e) => give(e.id, e.rate));
  // The bytes a service receives, seen through a balancer.
  const kbOf = (id: string): number => entries.find((e) => e.id === id || (type(e.id) === 'lb' && nextOf(b, e.id).includes(id)))?.bodyKb ?? 0;
  for (const id of order) {
    const rate = got[id] ?? 0;
    const to = nextOf(b, id);
    if (type(id) === 'lb') to.forEach((t) => give(t, rate / to.length));
    else if (type(id) === 'service') {
      const places = brickOf(level, id).concurrency ?? Infinity;
      const use = (rate * hold(id, kbOf(id))) / 1000 / places;
      parts[id] = use;
      if (counted.has(id)) { least = Math.max(least, use); most = Math.max(most, use); }
      // Overloaded traffic that may fail passes on no more than its service handles.
      to.forEach((t) => give(t, counted.has(id) ? rate : rate / Math.max(1, use)));
    } else if (type(id) === 'kafka') {
      const lanes = brickOf(level, id).lanes ?? 1;
      const ms = (w: string) => (brickOf(level, w).latencyMs ?? 0) + (nextOf(b, w).length ? WRITE_MS : 0);
      const [floor, extra] = [Math.floor(lanes / to.length), lanes % to.length];
      const shares = [...to].sort((x, y) => ms(x) - ms(y)).map((w, i, all) => ({ w, kind: ms(w), low: floor + (i < extra ? 1 : 0), high: floor + (i >= all.length - extra ? 1 : 0) }));
      const use = (w: string, n: number) => ((rate / lanes) * n * ms(w)) / 1000;
      for (const s of shares) {
        parts[s.w] = use(s.w, s.high);
        const key = s.w.replace(/-\d+$/, '');
        seen[key] = (seen[key] ?? 0) + (rate / lanes) * Math.min(s.low, s.high);
      }
      if (level.keepUp && counted.has(id)) {
        // Overloaded workers only count as a clear fail when the queue they leave is clearly too long.
        const waiting = shares.reduce((sum, s) => sum + (s.low / lanes) * Math.max(0, 1 - 1 / use(s.w, s.low)), 0);
        if (waiting >= CLEARLY_BEHIND * 1.25) least = Math.max(least, ...shares.map((s) => use(s.w, s.low)));
        most = Math.max(most, ...shares.map((s) => use(s.w, s.high)));
      }
    }
  }
  const all = entries.reduce((s, e) => s + e.rate, 0);
  return {
    use: [least, most], parts,
    ms: Math.max(...entries.filter((e) => !e.mayFail).map((e) => hold(e.id, e.bodyKb))),
    short: (level.every ?? []).some((k) => (seen[k] ?? 0) < all * 0.98),
  };
}

/** Clearly passes, clearly fails, or lies in between, where the same build would pass one run and fail the next. */
export function verdict(level: Level, b: Build): 'pass' | 'fail' | 'close' {
  const { use: [least, most], ms, short } = estimate(level, b);
  if (short || least >= 1.2 || ms >= level.goalMs * 1.25) return 'fail';
  return most <= 0.85 && ms * 1.25 <= level.goalMs ? 'pass' : 'close';
}

/** Tells builds apart by how they work, not by which of two equal copies stands where. */
export function shape(b: Build): string {
  const kind = (id: string) => id.replace(/-\d+$/, '');
  const plain = (id: string): string => `${kind(id)}(${nextOf(b, id).map(plain).sort().join()})`;
  const seen = new Map<string, number>();
  const walk = (id: string): string => {
    const again = seen.get(id);
    if (again !== undefined) return `#${again}`;
    seen.set(id, seen.size);
    return `${kind(id)}(${nextOf(b, id).sort((x, y) => plain(x).localeCompare(plain(y))).map(walk).join()})`;
  };
  return nextOf(b, TRAFFIC).sort().map(walk).join('+');
}

/** Every build the agent would accept. */
export function allBuilds(level: Level): Map<string, Build> {
  const found = new Map<string, Build>();
  const typeOf = (p: Build['parts'][0]) => level.bricks.find((b) => b.key === p.brick)!.type;
  const wire = (parts: Build['parts']): void => {
    const ids = (type: Brick['type']) => parts.filter((p) => typeOf(p) === type).map((p) => p.id);
    const [services, kafkas, dbs] = [ids('service'), ids('kafka'), ids('db')];
    const one = (list: string[]) => [[], ...list.map((id) => [id])];
    const both = (x: string[][], y: string[][]) => x.flatMap((a) => y.map((c) => [...a, ...c]));
    const entries = level.sources ? [level.sources.map((s) => `${s.brick}-1`)] : parts.filter((p) => ['service', 'lb'].includes(typeOf(p))).map((p) => [p.id]);
    const options = parts.map((p): Build['cables'][] => {
      const out = (sets: string[][]) => sets.map((to) => to.map((t) => ({ from: p.id, to: t })));
      switch (typeOf(p)) {
        case 'lb': return out(Array.from({ length: 2 ** services.length }, (_, m) => services.filter((_s, k) => m & (1 << k))).filter((s) => s.length > 1));
        case 'service': return out(both(one(services.filter((s) => s !== p.id)), one(kafkas)));
        case 'worker': return kafkas.flatMap((k) => out(one(dbs)).map((c) => [{ from: k, to: p.id }, ...c]));
        default: return [[]];
      }
    });
    const cabled = (i: number, cables: Build['cables'], last: number): void => {
      if (i === parts.length) {
        for (const e of entries) {
          const b = { parts, cables: [...e.map((to) => ({ from: TRAFFIC, to })), ...cables] };
          if (parts.every((o) => b.cables.some((c) => c.to === o.id)) && checkBuild(level, b).ok) found.set(shape(b), b);
        }
        return;
      }
      // Equal workers are interchangeable, so only one order of their choices is tried.
      const twin = i > 0 && parts[i - 1]!.brick === parts[i]!.brick && typeOf(parts[i]!) === 'worker';
      for (let o = twin ? last : 0; o < options[i]!.length; o++) cabled(i + 1, [...cables, ...options[i]![o]!], o);
    };
    cabled(0, [], 0);
  };
  const needed = [...(level.must ?? []), ...(level.every ?? []).map((k) => [k]), ...(level.sources ?? []).map((s) => [s.brick])];
  const pick = (i: number, parts: Build['parts'], cost: number): void => {
    if (parts.length > (level.maxParts ?? 99) || cost > (level.budget ?? 99)) return;
    const brick = level.bricks[i];
    if (!brick) { if (parts.length && needed.every((g) => parts.some((p) => g.includes(p.brick)))) wire(parts); return; }
    for (let n = 0; n <= brick.count; n++) pick(i + 1, [...parts, ...Array.from({ length: n }, (_, k) => ({ id: `${brick.key}-${k + 1}`, brick: brick.key }))], cost + n * (brick.cost ?? 0));
  };
  pick(0, [], 0);
  return found;
}
