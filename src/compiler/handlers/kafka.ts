import type { NodeHandler, CompilerError } from '../types.js';
import { slugify } from '../util.js';

export const kafkaHandler: NodeHandler = {
  validate(node, index) {
    const errors: CompilerError[] = [];
    const inEdges = index.inEdges(node.id);
    const hasPublisher = inEdges.some((e) => index.nodeMap.get(e.source)?.type === 'service');
    const hasSubscriber = inEdges.some((e) => index.nodeMap.get(e.source)?.type === 'worker');
    if (!hasPublisher)
      errors.push({ nodeId: node.id, message: `${node.label} needs a service that sends to it (a publisher)` });
    if (!hasSubscriber)
      errors.push({ nodeId: node.id, message: `${node.label} needs a worker that reads from it (a subscriber)` });
    const p = node.config?.partitions;
    if (p !== undefined && (!Number.isInteger(p) || p < 1))
      errors.push({ nodeId: node.id, message: `${node.label}: partitions must be a whole number, 1 or more` });
    return errors;
  },
  compile(node, index) {
    const name = slugify(node.label);
    const workers = new Set(index.inEdges(node.id).map((e) => e.source).filter((id) => index.nodeMap.get(id)?.type === 'worker')).size;
    const partitions = node.config?.partitions ?? 1;
    // Build a healthcheck that:
    //   1. verifies kafka is up (--list)
    //   2. creates the topic (--create --if-not-exists)
    //   3. waits until every worker joined and every partition has a reader (so up --wait blocks until
    //      all of them consume; a group that merely exists may still leave partitions without one)
    // Every worker on this topic shares the group the image names after it. Columns: group, member, host, client, #partitions.
    const groupCheck = `/opt/kafka/bin/kafka-consumer-groups.sh --bootstrap-server localhost:9092 --describe --members --group sds-${name} 2>/dev/null | awk '$$1 == g { m++; p += $$5 } END { exit !(m == ${workers} && p == ${partitions}) }' g=sds-${name}`;
    const healthCmd = [
      `/opt/kafka/bin/kafka-topics.sh --bootstrap-server localhost:9092 --list`,
      `/opt/kafka/bin/kafka-topics.sh --bootstrap-server localhost:9092 --create --if-not-exists --topic ${name} --partitions ${partitions} --replication-factor 1`,
      ...(workers > 0 ? [groupCheck] : []),
    ].join(' && ') + ' || exit 1';
    return {
      name,
      image: 'apache/kafka:3.7.2',
      environment: {
        KAFKA_NODE_ID: '0',
        KAFKA_PROCESS_ROLES: 'broker,controller',
        KAFKA_LISTENERS: 'PLAINTEXT://:9092,CONTROLLER://:9093',
        KAFKA_ADVERTISED_LISTENERS: `PLAINTEXT://${name}:9092`,
        KAFKA_CONTROLLER_LISTENER_NAMES: 'CONTROLLER',
        KAFKA_LISTENER_SECURITY_PROTOCOL_MAP: 'CONTROLLER:PLAINTEXT,PLAINTEXT:PLAINTEXT',
        KAFKA_CONTROLLER_QUORUM_VOTERS: `0@${name}:9093`,
        KAFKA_INTER_BROKER_LISTENER_NAME: 'PLAINTEXT',
        // Required for kafka-go consumer groups to work:
        KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR: '1',
        KAFKA_TRANSACTION_STATE_LOG_REPLICATION_FACTOR: '1',
        KAFKA_TRANSACTION_STATE_LOG_MIN_ISR: '1',
      },
      healthcheck: {
        test: ['CMD-SHELL', healthCmd],
        interval: '5s',
        timeout: '10s',
        retries: 15,
      },
    };
  },
};
