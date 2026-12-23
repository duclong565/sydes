import { TRAFFIC, type Brick, type Build, type Level } from './types.js';

const service = (key: string, name: string, latencyMs: number, concurrency: number, count: number, cost?: number): Brick =>
  ({ key, type: 'service', name, latencyMs, concurrency, count, ...(cost ? { cost } : {}) });
const balancer = (cost?: number): Brick => ({ key: 'lb', type: 'lb', name: 'Balancer', count: 1, ...(cost ? { cost } : {}) });

/** 'lb-1>desk-1 lb-1>desk-2'; the first part named receives the traffic. */
function build(cables: string): Build {
  const pairs = cables.split(' ').map((c) => c.split('>'));
  const ids = [...new Set(pairs.flat())];
  return {
    parts: ids.map((id) => ({ id, brick: id.replace(/-\d+$/, '') })),
    cables: [{ from: TRAFFIC, to: ids[0]! }, ...pairs.filter((p) => p.length === 2).map(([from, to]) => ({ from: from!, to: to! }))],
  };
}
const row = (...keys: string[]) => ({ name: keys.join(', then '), build: build(keys.slice(1).map((k, i) => `${keys[i]}-1>${k}-1`).join(' ')) });
const CHAPTER = 'Hold the rush';

/**
 * Rule for authors: the solution uses at most 85% of any part; a wrong build needs at least 120% of one or
 * misses the time by a quarter. What lies between passes on one run and fails on the next. levels.test.ts tries every build.
 */
export const LEVELS: Level[] = [
  {
    id: 0, chapter: CHAPTER, title: 'First order', story: 'A lunch place. 50 people a second open the menu.',
    traffic: { rate: 50, durationSec: 10 }, goalMs: 100, start: build('slow-1'), maxParts: 1,
    bricks: [service('slow', 'Slow menu', 300, 30, 1), service('quick', 'Quick menu', 40, 8, 1)],
    hints: ['Look at how long Slow menu keeps each request.', 'A shorter time means an earlier answer.', 'Take Slow menu off the board first.'],
    solution: build('quick-1'), wrong: [{ name: 'slow menu', build: build('slow-1') }],
  },
  {
    id: 1, chapter: CHAPTER, title: 'Doors open', story: 'Concert tickets go on sale and everybody comes at once.',
    traffic: { rate: 150, durationSec: 10 }, goalMs: 80, maxParts: 3,
    bricks: [balancer(), service('desk', 'Desk', 40, 4, 2), service('express', 'Express', 20, 1, 2), service('hall', 'Hall', 150, 18, 2)],
    hints: ['Look at the time and at how many fit inside. Both count.', 'Quick does not help when only one fits. Roomy does not help when each takes too long.', 'Put a balancer after the traffic, so two parts can share.'],
    solution: build('lb-1>desk-1 lb-1>desk-2'),
    wrong: [{ name: 'one desk', build: build('desk-1') }, { name: 'two express', build: build('lb-1>express-1 lb-1>express-2') }, { name: 'two halls', build: build('lb-1>hall-1 lb-1>hall-2') }],
  },
  {
    id: 2, chapter: CHAPTER, title: 'Equal shares', story: 'Ticket resale. Desks come in three sizes, and the budget is tight.',
    traffic: { rate: 240, durationSec: 10 }, goalMs: 80, budget: 7,
    bricks: [balancer(1), service('big', 'Big', 40, 8, 2, 4), service('medium', 'Medium', 40, 4, 3, 2), service('small', 'Small', 40, 2, 2, 1)],
    hints: ['Look at how many requests each desk gets.', 'The balancer gives every desk the same share, big or small.', 'Start with one Medium. Then ask what should stand next to it.'],
    solution: build('lb-1>medium-1 lb-1>medium-2 lb-1>medium-3'),
    wrong: [{ name: 'big and medium', build: build('lb-1>big-1 lb-1>medium-1') }, { name: 'big and two small', build: build('lb-1>big-1 lb-1>small-1 lb-1>small-2') }],
  },
  {
    id: 3, chapter: CHAPTER, title: 'Who waits for whom', story: 'A checkout needs one stock check, one price and one tax. They call each other in a row.',
    traffic: { rate: 100, durationSec: 10 }, goalMs: 180, maxParts: 3, must: [['stock', 'stockxl'], ['price', 'pricexl'], ['tax']],
    bricks: [service('stock', 'Stock', 80, 16, 1), service('price', 'Price', 40, 7, 1), service('tax', 'Tax', 10, 4, 1), service('stockxl', 'Stock XL', 200, 20, 1), service('pricexl', 'Price XL', 90, 8, 1)],
    hints: ['Look at which part fills up first.', 'A part keeps its place while it waits for the next one.', 'Tax goes last. It has the fewest places and nobody to wait for.'],
    solution: row('stock', 'price', 'tax').build,
    wrong: [row('stock', 'tax', 'price'), row('price', 'stock', 'tax'), row('price', 'tax', 'stock'), row('tax', 'stock', 'price'), row('tax', 'price', 'stock'), row('stockxl', 'price', 'tax'), row('stock', 'pricexl', 'tax')],
  },
  {
    id: 4, chapter: CHAPTER, title: 'Copy the right part', story: 'Shop search. Every request needs one Search and one Catalog.',
    traffic: { rate: 200, durationSec: 10 }, goalMs: 150, budget: 9, must: [['search'], ['catalog']],
    bricks: [balancer(1), service('search', 'Search', 80, 13, 2, 3), service('catalog', 'Catalog', 20, 14, 3, 2)],
    hints: ['Look at which part is full and which is half empty.', 'Copy only the part that is full. The other one can be shared.', 'Let the balancer send to Search first.'],
    solution: build('lb-1>search-1 lb-1>search-2 search-1>catalog-1 search-2>catalog-1'),
    wrong: [{ name: 'two catalogs, one search', build: build('lb-1>catalog-1 lb-1>catalog-2 catalog-1>search-1 catalog-2>search-1') }, { name: 'one of each', build: build('search-1>catalog-1') }],
  },
];
