import { build, kafka, service, worker } from './kit.js';
import type { Level } from './types.js';

export const EIGHT: Level = {
  id: 8, chapter: 'Later is fine', title: 'Both, not either', story: 'Every order goes through Checkout and Payment. Later, every order also needs a receipt and a packed box.',
  traffic: { rate: 60, durationSec: 12 }, goalMs: 200, budget: 10, keepUp: true, must: [['checkout'], ['payment']], every: ['receipt', 'packing'],
  bricks: [
    service('checkout', 'Checkout', 60, 12, 1, 2), service('payment', 'Payment', 60, 6, 1, 2),
    kafka('queue', 'Queue', 3, 2, 2), kafka('wide', 'Wide queue', 5, 1, 3), worker('receipt', 'Receipt', 8, 1, 1), worker('packing', 'Packing', 8, 1, 1),
  ],
  hints: ['Look at how many orders Receipt and Packing each handled.', 'A queue gives each event to one worker. It does not make copies.', 'Give Payment a queue of its own.'],
  solution: build('checkout-1>payment-1 checkout-1>queue-1 queue-1>receipt-1 payment-1>queue-2 queue-2>packing-1'),
  alsoRight: [{ name: 'receipt and packing swapped', build: build('checkout-1>payment-1 checkout-1>queue-1 queue-1>packing-1 payment-1>queue-2 queue-2>receipt-1') }],
  wrong: [
    { name: 'both workers on one queue', build: build('checkout-1>payment-1 checkout-1>queue-1 queue-1>receipt-1 queue-1>packing-1') },
    { name: 'both workers on the wide queue', build: build('checkout-1>payment-1 payment-1>wide-1 wide-1>receipt-1 wide-1>packing-1') },
    { name: 'both services into one queue', build: build('checkout-1>payment-1 checkout-1>queue-1 payment-1>queue-1 queue-1>receipt-1 queue-1>packing-1') },
    { name: 'payment first', build: build('payment-1>checkout-1 payment-1>queue-1 queue-1>receipt-1 checkout-1>queue-2 queue-2>packing-1') },
  ],
};
