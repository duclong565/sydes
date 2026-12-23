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
  compile(node) {
    return {
      name: slugify(node.label),
      image: 'nginx:alpine',
      environment: {},
      ports: ['80:80'],
      volumes: ['./nginx.conf:/etc/nginx/conf.d/default.conf:ro'],
    };
  },
};
