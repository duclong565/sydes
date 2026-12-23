import type { NodeHandler } from '../types.js';
import { slugify } from '../util.js';

export const lbHandler: NodeHandler = {
  validate(node, index) {
    const serviceUpstreams = index
      .outEdges(node.id)
      .filter((e) => index.nodeMap.get(e.target)?.type === 'service');
    return serviceUpstreams.length >= 2
      ? []
      : [{ nodeId: node.id, message: `${node.label} needs at least two services to share between` }];
  },
  compile(node, index) {
    const services = index.outEdges(node.id).flatMap((e) => index.nodeMap.get(e.target) ?? []).map((n) => slugify(n.label));
    return {
      name: slugify(node.label),
      image: 'nginx:alpine',
      environment: {},
      ports: ['80:80'],
      volumes: ['./nginx.conf:/etc/nginx/conf.d/default.conf:ro'],
      // nginx exits when a service in its upstream has no address yet, and one that waits for Kafka starts late.
      ...(services.length > 0 ? { dependsOn: services } : {}),
    };
  },
};
