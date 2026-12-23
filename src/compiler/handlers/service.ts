import type { NodeHandler } from '../types.js';
import { simErrors, slugify } from '../util.js';
import { dbUrl } from './db.js';

export const serviceHandler: NodeHandler = {
  validate(node, index) {
    const errors = simErrors(node);
    const hasEdge = index.inEdges(node.id).length > 0 || index.outEdges(node.id).length > 0;
    if (!hasEdge && !node.config?.loadRate) errors.push({ nodeId: node.id, message: `${node.label} is not connected to anything` });
    // The image has one slot for each; a second cable would silently replace the first.
    for (const [type, name] of [['service', 'service'], ['kafka', 'Kafka']] as const) {
      const targets = new Set(index.outEdges(node.id).map((e) => e.target).filter((t) => index.nodeMap.get(t)?.type === type));
      if (targets.size > 1) errors.push({ nodeId: node.id, message: `${node.label} can send to one ${name} only. Remove a cable` });
    }
    const ms = node.config?.msPerKb;
    if (ms !== undefined && (typeof ms !== 'number' || ms < 0)) {
      errors.push({ nodeId: node.id, message: `${node.label}: time per KB must be 0 or more` });
    }
    const places = node.config?.concurrency;
    if (places !== undefined && !(Number.isInteger(places) && places >= 1 && places <= 1000)) {
      errors.push({ nodeId: node.id, message: `${node.label}: requests at once must be a whole number from 1 to 1,000` });
    }
    return errors;
  },
  compile(node, index) {
    const env: Record<string, string> = {
      LATENCY_MS: String(node.config?.latencyMs ?? 0),
      ERROR_RATE: String(node.config?.errorRate ?? 0),
      MS_PER_KB: String(node.config?.msPerKb ?? 0),
      ...(node.config?.concurrency ? { CONCURRENCY: String(node.config.concurrency) } : {}),
    };
    const kafkaDeps: string[] = [];
    for (const edge of index.outEdges(node.id)) {
      const target = index.nodeMap.get(edge.target);
      if (!target) continue;
      if (target.type === 'db') env.DB_URL = dbUrl(slugify(target.label));
      if (target.type === 'kafka') {
        env.PUBLISH_TOPIC = slugify(target.label);
        env.KAFKA_BROKER = `${slugify(target.label)}:9092`;
        kafkaDeps.push(slugify(target.label));
      }
      if (target.type === 'service') env.UPSTREAM_HTTP = `http://${slugify(target.label)}:8080`;
    }
    return {
      name: slugify(node.label),
      // Bump when the image's behaviour changes, so preflight asks for a rebuild instead of running a stale one.
      image: 'sds/microservice:4',
      environment: env,
      ...(kafkaDeps.length > 0 ? { dependsOn: kafkaDeps } : {}),
    };
  },
};
