import { build, kafka, service, worker } from './kit.js';
import type { Level } from './types.js';

export const SIX: Level = {
  id: 6, chapter: 'Later is fine', title: 'One reader per lane', story: 'Pizza night. Every order needs a kitchen ticket, and workers print the tickets from the lanes of a queue.',
  traffic: { rate: 80, durationSec: 12 }, goalMs: 80, budget: 9, keepUp: true,
  bricks: [service('order', 'Order', 20, 8, 1, 2), kafka('k1', 'Queue 1', 1, 1, 1), kafka('k2', 'Queue 2', 2, 1, 3), worker('worker', 'Worker', 20, 3, 2), worker('quick', 'Quick worker', 16, 2, 3)],
  must: [['worker', 'quick']],
  hints: ['Look at how many events each worker gets.', 'A lane has one reader. A worker without a lane has nothing to do.', 'Start with Queue 2.'],
  solution: build('order-1>k2-1 k2-1>worker-1 k2-1>worker-2'),
  wrong: [
    { name: 'one lane, three workers', build: build('order-1>k1-1 k1-1>worker-1 k1-1>worker-2 k1-1>worker-3') },
    { name: 'one lane, two quick workers', build: build('order-1>k1-1 k1-1>quick-1 k1-1>quick-2') },
    { name: 'two lanes, one quick worker', build: build('order-1>k2-1 k2-1>quick-1') },
  ],
};
