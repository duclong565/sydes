
/** Where the traffic comes from. The browser draws it as a part; in the graph it is a load rate. */
export const TRAFFIC = '@generator';

/** A kind of part a level hands out. Its settings are fixed. */
export interface Brick { key: string; type: 'service' | 'lb'; name: string; latencyMs?: number; concurrency?: number; cost?: number; count: number }
/** What the player put together: only which bricks and which cables, never any setting. */
export interface Build { parts: { id: string; brick: string }[]; cables: { from: string; to: string }[] }

export interface Level {
  id: number;
  chapter: string;
  title: string;
  story: string;
  traffic: { rate: number; durationSec: number };
  goalMs: number;       // average of the requests that were answered
  maxParts?: number;
  budget?: number;
  must?: string[][];    // every request passes one brick of each group
  start?: Build;        // already on the board
  bricks: Brick[];
  hints: [string, string, string];
  solution: Build;
  wrong: { name: string; build: Build }[];
}
export type PublicLevel = Omit<Level, 'solution' | 'wrong'>;

export interface Jam { nodeId: string; perSec: number; refusedPerSec: number; ownMs: number }
export interface Outcome {
  result: 'passed' | 'failed' | 'unclear'; // unclear = could not be measured fairly; it does not count
  avgMs: number | null;
  refused: number | null; // share of all requests, 0-1
  jam?: Jam;
  problem?: string;       // why there is no measurement at all
}
