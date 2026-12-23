import { balancer, build, kafka, service, worker } from './kit.js';
import type { Level } from './types.js';

export const FIVE: Level = {
  id: 5, chapter: 'Later is fine', title: 'Thank-you note', story: 'Every order in this shop gets a thank-you mail. The mail may arrive a little later, but the customer wants to finish now.',
  traffic: { rate: 8, durationSec: 12 }, goalMs: 100, maxParts: 4, keepUp: true, must: [['checkout'], ['mail', 'express', 'worker']],
  bricks: [service('checkout', 'Checkout', 60, 6, 2), balancer(), service('mail', 'Mail service', 100, 10, 1), service('express', 'Express mail', 70, 5, 1), kafka('queue', 'Queue', 1, 1), worker('worker', 'Mail worker', 100, 1)],
  hints: ['Look at what Checkout waits for before it answers.', 'The customer needs the order now. The mail can wait in a line.', 'Pull a cable from Checkout to Queue.'],
  solution: build('checkout-1>queue-1 queue-1>worker-1'),
  wrong: [
    { name: 'mail service called directly', build: build('checkout-1>mail-1') },
    { name: 'express mail called directly', build: build('checkout-1>express-1') },
    { name: 'two checkouts, one mail service', build: build('lb-1>checkout-1 lb-1>checkout-2 checkout-1>mail-1 checkout-2>mail-1') },
  ],
};
