import { balancer, build, kafka, service, worker } from './kit.js';
import type { Level } from './types.js';

const READ = 'queue2-1>packer-1 queue2-1>packer-2 queue2-1>packer-3';
const TURNED = `cart-1>coupon-1 cart-1>queue2-1 ${READ}`;
const COPIED = `lb-1>cart-1 lb-1>cart-2 cart-2>coupon-1 cart-2>queue2-1 ${TURNED}`;

/**
 * Three jams in a row. Each one lets so little through that the next stays hidden: Coupon in front passes on
 * about 47 a second, one Cart 96, and only the full 165 is too much for two lanes. Turn round, copy, add a lane.
 */
export const TWELVE: Level = {
  id: 12, chapter: 'Everything at once', title: 'The jam moves',
  story: 'It is the last night of the big sale, and the shop is breaking. Every order needs one Cart, one Coupon and one Packer, and one repair may not be enough.',
  traffic: { rate: 165, durationSec: 12 }, goalMs: 120, budget: 14, keepUp: true,
  must: [['cart'], ['coupon'], ['packer']],
  bricks: [
    balancer(1), service('cart', 'Cart', 60, 8, 2, 3), service('coupon', 'Coupon', 10, 4, 2, 2),
    kafka('queue2', 'Queue 2', 2, 1, 1), kafka('queue3', 'Queue 3', 3, 1, 2), worker('packer', 'Packer', 15, 4, 1),
  ],
  start: build(`coupon-1>cart-1 cart-1>queue2-1 ${READ}`),
  hints: [
    'Run it first. Look only at the part the result names, and repair that one.',
    'A part can be full because it waits, because it has too much work, or because it has too few lanes. Each needs a different repair.',
    'Coupon is quick but has few places. Let Cart call Coupon, not the other way round. Then run it again.',
  ],
  solution: build(COPIED.replaceAll('queue2', 'queue3')),
  alsoRight: [{ name: 'Coupon fills the queue', build: build(`lb-1>cart-1 lb-1>cart-2 cart-1>coupon-1 cart-2>coupon-1 coupon-1>queue3-1 ${READ.replaceAll('queue2', 'queue3')}`) }],
  wrong: [
    { name: 'two coupons in front', build: build(`lb-1>coupon-1 lb-1>coupon-2 coupon-1>cart-1 coupon-2>cart-1 cart-1>queue2-1 ${READ}`) },
    { name: 'first repair only', build: build(TURNED) },
    { name: 'first two repairs', build: build(COPIED) },
    { name: 'a fourth packer, still two lanes', build: build(`${COPIED} queue2-1>packer-4`) },
  ],
};
