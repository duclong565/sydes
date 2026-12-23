import { build, kafka, service, worker } from './kit.js';
import type { Level } from './types.js';

export const SEVEN: Level = {
  id: 7, chapter: 'Later is fine', title: 'One lane too many', story: 'Every parcel needs a label. Workers read the lanes of a queue, and each lane has one reader.',
  traffic: { rate: 120, durationSec: 12 }, goalMs: 80, budget: 10, keepUp: true,
  bricks: [service('order', 'Order', 20, 8, 1, 2), kafka('k3', 'Queue 3', 3, 1, 2), kafka('k4', 'Queue 4', 4, 1, 2), worker('worker', 'Worker', 20, 3, 2), worker('slow', 'Slow worker', 40, 2, 1)],
  must: [['worker', 'slow']],
  hints: ['Look at how many events each worker gets.', 'Four lanes and three readers: someone gets two.', 'Give every worker exactly one lane.'],
  solution: build('order-1>k3-1 k3-1>worker-1 k3-1>worker-2 k3-1>worker-3'),
  wrong: [
    { name: 'four lanes, three workers', build: build('order-1>k4-1 k4-1>worker-1 k4-1>worker-2 k4-1>worker-3') },
    { name: 'three lanes, two workers', build: build('order-1>k3-1 k3-1>worker-1 k3-1>worker-2') },
  ],
};
