import { describe, it, expect } from 'vitest';
import { checkBuild } from './check.js';
import { LEVELS } from './levels.js';
import { TRAFFIC, type Build } from './types.js';

const level = (id: number) => LEVELS.find((l) => l.id === id)!;
const said = (id: number, build: unknown) => { const r = checkBuild(level(id), build); return r.ok ? 'ok' : r.errors[0]!.message; };
const one = (brick: string, more: Partial<Build> = {}): Build => ({ parts: [{ id: `${brick}-1`, brick }], cables: [{ from: TRAFFIC, to: `${brick}-1` }], ...more });
const { solution } = level(4);

describe('checkBuild', () => {
  it('takes every setting from the level, whatever else was sent', () => {
    const r = checkBuild(level(1), { ...one('desk'), parts: [{ id: 'desk-1', brick: 'desk', latencyMs: 0, concurrency: 1000 }] });
    expect(r).toMatchObject({ ok: true, graph: { experimentId: 'lv_1', nodes: [{ id: 'desk-1', label: 'Desk 1', config: { latencyMs: 40, concurrency: 4, loadRate: 150 } }] }, load: { durationSec: 10, targets: [{ nodeId: 'desk-1', rate: 150 }], perSecond: true } });
  });
  it.each<[string, number, unknown, string]>([
    ['nothing readable', 1, { parts: 3 }, 'This build could not be read'],
    ['nothing at all', 1, undefined, 'This build could not be read'],
    ['an unknown brick', 1, one('rocket'), '"rocket-1" is not a brick of this level'],
    ['an id that does not belong to its brick', 1, { parts: [{ id: 'hall-1', brick: 'desk' }], cables: [] }, '"hall-1" is not a brick of this level'],
    ['the same part twice', 1, { parts: [{ id: 'desk-1', brick: 'desk' }, { id: 'desk-1', brick: 'desk' }], cables: [] }, '"desk-1" is not a brick of this level'],
    ['more of a brick than there are', 1, { parts: [1, 2, 3].map((i) => ({ id: `desk-${i}`, brick: 'desk' })), cables: [] }, 'This level has only 2 of Desk'],
    ['a cable to nowhere', 1, one('desk', { cables: [{ from: TRAFFIC, to: 'hall-1' }] }), 'A cable leads to a part that is not on the board'],
    ['an empty board', 1, { parts: [], cables: [] }, 'Put a brick on the board'],
    ['no traffic', 1, one('desk', { cables: [] }), 'Pull a cable from the traffic to a brick'],
    ['traffic to two', 1, { parts: [{ id: 'desk-1', brick: 'desk' }, { id: 'desk-2', brick: 'desk' }], cables: [{ from: TRAFFIC, to: 'desk-1' }, { from: TRAFFIC, to: 'desk-2' }] }, 'The traffic has one cable in this level. Cut the other one'],
    ['a brick nobody calls', 1, { parts: [{ id: 'desk-1', brick: 'desk' }, { id: 'hall-1', brick: 'hall' }], cables: [{ from: TRAFFIC, to: 'desk-1' }] }, 'Hall 1 gets no traffic. Connect it or take it off'],
    ['a step that is skipped', 4, one('catalog'), 'Not every request passes Search'],
    ['one branch that skips a step', 4, { ...solution, cables: solution.cables.filter((c) => c.from !== 'search-2') }, 'Not every request passes Catalog'],
  ])('refuses %s', (_name, id, build, message) => { expect(said(id, build)).toBe(message); });
  it('knows Kafka, workers and databases', () => {
    const l = { ...level(1), maxParts: undefined, must: [['mail', 'mailer']], bricks: [
      { key: 'shop', type: 'service' as const, name: 'Shop', latencyMs: 20, concurrency: 8, count: 1 }, { key: 'mail', type: 'service' as const, name: 'Mail', latencyMs: 300, concurrency: 9, count: 1 },
      { key: 'kafka', type: 'kafka' as const, name: 'Kafka', lanes: 2, count: 1 }, { key: 'mailer', type: 'worker' as const, name: 'Mailer', latencyMs: 5, count: 2 }, { key: 'other', type: 'worker' as const, name: 'Other', latencyMs: 5, count: 1 }, { key: 'db', type: 'db' as const, name: 'Orders', count: 1 }] };
    const of = (...pairs: [string, string][]): Build => ({ parts: [...new Set(pairs.flat())].filter((id) => id !== TRAFFIC).map((id) => ({ id, brick: id.replace(/-1$/, '').replace(/-2$/, '') })), cables: pairs.map(([from, to]) => ({ from, to })) });
    const r = checkBuild(l, of([TRAFFIC, 'shop-1'], ['shop-1', 'kafka-1'], ['kafka-1', 'mailer-1'], ['mailer-1', 'db-1']));
    expect(r).toMatchObject({ ok: true, graph: { nodes: [{}, { config: { partitions: 2 } }, { config: { latencyMs: 5 } }, {}], edges: [{ source: 'shop-1', target: 'kafka-1' }, { source: 'mailer-1', target: 'kafka-1' }, { source: 'mailer-1', target: 'db-1' }] } });
    const message = (b: Build) => { const x = checkBuild(l, b); return x.ok ? 'ok' : x.errors[0]!.message; };
    // A service does both of its calls; an event reaches one of the workers only.
    expect(message(of([TRAFFIC, 'shop-1'], ['shop-1', 'mail-1'], ['shop-1', 'kafka-1'], ['kafka-1', 'other-1']))).toBe('ok');
    expect(message(of([TRAFFIC, 'shop-1'], ['shop-1', 'kafka-1'], ['kafka-1', 'mailer-1'], ['kafka-1', 'other-1']))).toBe('Not every request passes Mail or Mailer');
    expect(message(of([TRAFFIC, 'shop-1'], ['shop-1', 'kafka-1']))).toMatch(/needs a worker/);
    // Such cables turn round into an allowed one, and then lead in a circle.
    expect(message(of([TRAFFIC, 'shop-1'], ['shop-1', 'kafka-1'], ['kafka-1', 'shop-1']))).toBe('Kafka cannot send to Shop');
    expect(message(of([TRAFFIC, 'shop-1'], ['shop-1', 'kafka-1'], ['kafka-1', 'mailer-1'], ['mailer-1', 'kafka-1']))).toBe('Mailer 1 cannot send to Kafka');
    // Services do not write to the database, so this cable would only look like the work is done.
    expect(message(of([TRAFFIC, 'shop-1'], ['shop-1', 'kafka-1'], ['kafka-1', 'mailer-1'], ['shop-1', 'db-1']))).toBe('Only a worker writes to Orders. Take the cable from Shop off');
  });
  it('gives traffic with a fixed address its own rate and size', () => {
    const l = { ...level(1), sources: [{ brick: 'desk', rate: 40, bodyKb: 100 }, { brick: 'hall', rate: 90, mayFail: true as const }] };
    const parts = [{ id: 'desk-1', brick: 'desk' }, { id: 'hall-1', brick: 'hall' }, { id: 'desk-2', brick: 'desk' }];
    const cable = (to: string) => ({ from: TRAFFIC, to });
    expect(checkBuild(l, { parts: parts.slice(0, 2), cables: [cable('hall-1'), cable('desk-1')] })).toMatchObject({ ok: true, load: { targets: [{ nodeId: 'desk-1', rate: 40, bodyKb: 100 }, { nodeId: 'hall-1', rate: 90, aside: true }] }, graph: { nodes: [{ config: { loadRate: 40 } }, { config: { loadRate: 90 } }] } });
    expect(checkBuild(l, { parts: parts.slice(0, 1), cables: [cable('desk-1')] })).toMatchObject({ errors: [{ message: 'The traffic has to reach Hall' }] });
    expect(checkBuild(l, { parts, cables: parts.map((p) => cable(p.id)) })).toMatchObject({ errors: [{ message: 'The traffic does not go to Desk 2 in this level' }] });
  });
  it('refuses what is over budget, and a circle', () => {
    expect(said(4, { parts: [...solution.parts, { id: 'catalog-2', brick: 'catalog' }], cables: [...solution.cables.filter((c) => c.from !== 'search-2'), { from: 'search-2', to: 'catalog-2' }] })).toBe('This costs 11. The budget is 9');
    expect(said(4, { parts: solution.parts.slice(1), cables: [{ from: TRAFFIC, to: 'search-1' }, { from: 'search-1', to: 'catalog-1' }, { from: 'catalog-1', to: 'search-2' }, { from: 'search-2', to: 'search-1' }] })).toMatch(/in a loop/);
  });
});
