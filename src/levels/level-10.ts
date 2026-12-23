import { build, service } from './kit.js';
import type { Level } from './types.js';

export const TEN: Level = {
  id: 10, chapter: 'Everything at once', title: 'Loud neighbour', story: 'Shop and Reports ask the same Big stock. Reports got very busy, and now shoppers lose their orders. Reports may fail, Shop may not.',
  traffic: { rate: 220, durationSec: 10 }, sources: [{ brick: 'shop', rate: 40 }, { brick: 'reports', rate: 180, mayFail: true }], goalMs: 150, budget: 5,
  bricks: [
    service('shop', 'Shop', 10, 30, 1), service('reports', 'Reports', 10, 40, 1),
    service('big', 'Big stock', 100, 17, 1, 5), service('small', 'Small stock', 100, 5, 1, 3), service('slow', 'Slow stock', 250, 8, 1, 2),
  ],
  must: [['big', 'small', 'slow']],
  start: build('shop-1>big-1 reports-1>big-1', ['shop-1', 'reports-1']),
  hints: ['Look at who fills the places in Big stock.', 'Two parts that share nothing cannot take places from each other. Not everybody has to be served.', 'Take Big stock off the board. Then ask which stock is enough for Shop alone.'],
  solution: build('shop-1>small-1 reports-1>slow-1', ['shop-1', 'reports-1']),
  wrong: [
    { name: 'both on big', build: build('shop-1>big-1 reports-1>big-1', ['shop-1', 'reports-1']) },
    { name: 'better stock for reports', build: build('shop-1>slow-1 reports-1>small-1', ['shop-1', 'reports-1']) },
    { name: 'reports through slow to small', build: build('shop-1>small-1 reports-1>slow-1 slow-1>small-1', ['shop-1', 'reports-1']) },
  ],
};
