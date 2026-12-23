import type { GraphIndex, GraphNode, NodeHandler } from '../types.js';
import { slugify } from '../util.js';

/** The services behind a load balancer, each once even when its cable was drawn twice. */
const servicesOf = (node: GraphNode, index: GraphIndex): GraphNode[] =>
  [...new Set(index.outEdges(node.id).map((e) => e.target))]
    .flatMap((id) => index.nodeMap.get(id) ?? [])
    .filter((n) => n.type === 'service');

export const lbHandler: NodeHandler = {
  validate(node, index) {
    return servicesOf(node, index).length >= 2
      ? []
      : [{ nodeId: node.id, message: `${node.label} needs at least two services to share between` }];
  },
  compile(node, index) {
    const services = servicesOf(node, index).map((n) => slugify(n.label));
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
