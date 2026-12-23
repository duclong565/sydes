import { balancer, build, database, kafka, service, worker } from './kit.js';
import type { Level } from './types.js';

export const NINE: Level = {
  id: 9, chapter: 'Everything at once', title: 'Flash sale', story: 'One pair of shoes, half price, for a few minutes. Customers get a quick answer, and workers write every order to a database.',
  traffic: { rate: 180, durationSec: 12 }, goalMs: 80, budget: 10, keepUp: true, must: [['thin', 'wide'], ['worker'], ['db']],
  bricks: [
    balancer(1), service('shop', 'Shop', 45, 7, 3, 1), kafka('thin', 'Thin queue', 1, 1, 2), kafka('wide', 'Wide queue', 3, 1, 3),
    worker('worker', 'Worker', 10, 4, 1), database('db', 'Database', 2, 1),
  ],
  hints: ['Look at which part falls behind and which has room left.', 'Pay for copies only where the work piles up. Everything else can be shared.', 'Give every lane of the wide queue its own worker.'],
  solution: build('lb-1>shop-1 lb-1>shop-2 shop-1>wide-1 shop-2>wide-1 wide-1>worker-1 wide-1>worker-2 wide-1>worker-3 worker-1>db-1 worker-2>db-1 worker-3>db-1'),
  wrong: [
    { name: 'three shops, two workers', build: build('lb-1>shop-1 lb-1>shop-2 lb-1>shop-3 shop-1>wide-1 shop-2>wide-1 shop-3>wide-1 wide-1>worker-1 wide-1>worker-2 worker-1>db-1 worker-2>db-1') },
    { name: 'three shops, three workers, thin queue', build: build('lb-1>shop-1 lb-1>shop-2 lb-1>shop-3 shop-1>thin-1 shop-2>thin-1 shop-3>thin-1 thin-1>worker-1 thin-1>worker-2 thin-1>worker-3 worker-1>db-1 worker-2>db-1 worker-3>db-1') },
    { name: 'one shop, four workers', build: build('shop-1>wide-1 wide-1>worker-1 wide-1>worker-2 wide-1>worker-3 wide-1>worker-4 worker-1>db-1 worker-2>db-1 worker-3>db-1 worker-4>db-1') },
  ],
};
