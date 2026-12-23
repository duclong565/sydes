import type { NodeHandler } from '../types.js';
import { simErrors, slugify } from '../util.js';
import { dbUrl } from './db.js';

export const workerHandler: NodeHandler = {
  validate(node, index) {
    const errors = simErrors(node);
    const targets = (type: string) =>
      new Set(index.outEdges(node.id).map((e) => e.target).filter((t) => index.nodeMap.get(t)?.type === type)).size;
    // One broker address and one DB_URL: a second cable would silently replace the first.
    if (targets('kafka') === 0) errors.push({ nodeId: node.id, message: `${node.label} needs a cable from Kafka to subscribe to` });
    if (targets('kafka') > 1) errors.push({ nodeId: node.id, message: `${node.label} can read from one Kafka only. Remove a cable` });
    if (targets('db') > 1) errors.push({ nodeId: node.id, message: `${node.label} can write to at most one DB. Remove a cable` });
    return errors;
  },
  compile(node, index) {
    const env: Record<string, string> = {
      LATENCY_MS: String(node.config?.latencyMs ?? 0),
      ERROR_RATE: String(node.config?.errorRate ?? 0),
    };
    for (const edge of index.outEdges(node.id)) {
      const target = index.nodeMap.get(edge.target);
      if (!target) continue;
      if (target.type === 'kafka') {
        env.SUBSCRIBE_TOPIC = slugify(target.label);
        env.KAFKA_BROKER = `${slugify(target.label)}:9092`;
      }
      if (target.type === 'db') env.DB_URL = dbUrl(slugify(target.label));
    }
    // Bump when the image's behaviour changes, so preflight asks for a rebuild.
    return { name: slugify(node.label), image: 'sds/worker:2', environment: env };
  },
};
