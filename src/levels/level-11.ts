import { balancer, build, service } from './kit.js';
import type { Level } from './types.js';

export const ELEVEN: Level = {
  id: 11, chapter: 'Everything at once', title: 'Heavy photos', story: 'Every photo needs an upload, a scan and a save. Only the first of them receives the whole photo. It sends the next one a short note.',
  traffic: { rate: 120, durationSec: 10, bodyKb: 100 }, goalMs: 200, budget: 8, must: [['upload', 'quick'], ['scan'], ['save']],
  bricks: [
    balancer(1), service('upload', 'Upload', 40, 12, 2, 2, { msPerKb: 0.2 }), service('quick', 'Quick upload', 10, 30, 2, 2, { msPerKb: 3 }),
    service('scan', 'Scan', 80, 40, 2, 2, { msPerKb: 3 }), service('save', 'Save', 10, 3, 1, 1),
  ],
  hints: ['Look at the time per KB. A photo has 100 KB.', 'The time per KB counts only for the part that receives the photo. After that, only the plain time counts.', 'Put Save last. It has few places and should not wait for anybody.'],
  solution: build('lb-1>upload-1 lb-1>upload-2 upload-1>scan-1 upload-2>scan-1 scan-1>save-1'),
  wrong: [
    { name: 'two quick uploads', build: build('lb-1>quick-1 lb-1>quick-2 quick-1>scan-1 quick-2>scan-1 scan-1>save-1') },
    { name: 'two scans first', build: build('lb-1>scan-1 lb-1>scan-2 scan-1>upload-1 scan-2>upload-1 upload-1>save-1') },
    { name: 'one upload', build: build('upload-1>scan-1 scan-1>save-1') },
    { name: 'one upload of each', build: build('lb-1>upload-1 lb-1>quick-1 upload-1>scan-1 quick-1>scan-1 scan-1>save-1') },
  ],
};
