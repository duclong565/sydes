
import type { NodeType } from '../compiler/types.js';

/** Where the traffic comes from. The browser draws it as a part; in the graph it is a load rate. */
export const TRAFFIC = '@generator';

/** A kind of part a level hands out. Its settings are fixed. */
export interface Brick {
  key: string; type: NodeType; name: string; cost?: number; count: number;
  latencyMs?: number;   // service: per request; worker: per event, one at a time
  concurrency?: number; // service
  msPerKb?: number;     // service: extra time per KB; only the first service a request meets receives its bytes
  lanes?: number;       // kafka: partitions; each has one reader
}
/** Traffic with a fixed address: one cable from the traffic to `brick`, of which the level has exactly one. */
export interface Source { brick: string; rate: number; bodyKb?: number; mayFail?: true }
/** What the player put together: only which bricks and which cables, never any setting. */
export interface Build { parts: { id: string; brick: string }[]; cables: { from: string; to: string }[] }

export interface Level {
  id: number;
  chapter: string;
  title: string;
  story: string;
  traffic: { rate: number; durationSec: number; bodyKb?: number };
  sources?: Source[];   // instead of one cable to any brick; `traffic.rate` is then their sum
  goalMs: number;       // average of the requests that were answered
  maxParts?: number;
  budget?: number;
  must?: string[][];    // every request passes one brick of each group, checked before the run
  keepUp?: true;        // the workers may not fall behind
  every?: string[];     // each of these kinds of worker handles every request, measured in the run
  start?: Build;        // already on the board
  bricks: Brick[];
  hints: [string, string, string];
  solution: Build;
  alsoRight?: { name: string; build: Build }[]; // other builds that teach the same
  wrong: { name: string; build: Build }[];
}

export interface Jam { nodeId: string; perSec: number; refusedPerSec: number; ownMs: number; waitMs: number }
export interface Outcome {
  result: 'passed' | 'failed' | 'unclear'; // unclear = could not be measured fairly; it does not count
  avgMs: number | null;
  refused: number | null; // share of all requests, 0-1
  jam?: Jam;
  behind?: { nodeId: string; perSec: number; waiting: number; idle: number }; // the worker that could not keep up; idle: how many beside it got nothing
  work?: { brick: string; done: number; of: number }[];          // for `every`
  problem?: string;       // why there is no measurement at all
}
