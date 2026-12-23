import { describe, it, expect } from 'vitest';
import { generateCompose } from './compose.js';
import type { ComposeService } from '../types.js';

describe('generateCompose', () => {
  it('renders services, env, ports, and network deterministically', () => {
    const services: ComposeService[] = [
      { name: 'order-service', image: 'sds/microservice', environment: { LATENCY_MS: '20' } },
      { name: 'orders-db', image: 'postgres:alpine', environment: { POSTGRES_PASSWORD: 'sds' }, ports: ['5432:5432'] },
    ];
    const yaml = generateCompose(services, 'sds-exp1-net');
    expect(yaml).toContain('services:');
    expect(yaml).toContain('  order-service:');
    expect(yaml).toContain('    image: sds/microservice');
    expect(yaml).toContain('      LATENCY_MS: "20"');
    expect(yaml).toContain('    ports:');
    expect(yaml).toContain('      - "5432:5432"');
    expect(yaml).toContain('networks:');
    expect(yaml).toContain('  sds-exp1-net:');
    expect(yaml).toContain('    driver: bridge');
    // determinism: same input → same output
    expect(generateCompose(services, 'sds-exp1-net')).toBe(yaml);
  });

  it('renders a healthcheck block when present', () => {
    const services: ComposeService[] = [
      {
        name: 'events',
        image: 'apache/kafka:latest',
        environment: {},
        healthcheck: { test: ['CMD-SHELL', 'check || exit 1'], interval: '5s', timeout: '5s', retries: 10 },
      },
    ];
    const yaml = generateCompose(services, 'net');
    expect(yaml).toContain('    healthcheck:');
    expect(yaml).toContain('      test: ["CMD-SHELL", "check || exit 1"]');
    expect(yaml).toContain('      retries: 10');
  });
});

describe('generateCompose depends_on', () => {
  it('emits depends_on with service_healthy when dependsOn is set', () => {
    const services: ComposeService[] = [
      {
        name: 'order-service',
        image: 'sds/microservice',
        environment: {},
        dependsOn: ['events'],
      },
      { name: 'events', image: 'kafka', environment: {}, healthcheck: { test: ['CMD', 'true'], interval: '5s', timeout: '5s', retries: 3 } },
    ];
    const yaml = generateCompose(services, 'net');
    expect(yaml).toContain('    depends_on:');
    expect(yaml).toContain('      events:');
    expect(yaml).toContain('        condition: service_healthy');
  });

  it('omits depends_on when not set', () => {
    const services: ComposeService[] = [
      { name: 'order-service', image: 'sds/microservice', environment: {} },
    ];
    expect(generateCompose(services, 'net')).not.toContain('depends_on:');
  });
});

describe('generateCompose volumes', () => {
  it('renders a volumes block when present', () => {
    const services: ComposeService[] = [
      {
        name: 'gateway',
        image: 'nginx:alpine',
        environment: {},
        ports: ['80:80'],
        volumes: ['./nginx.conf:/etc/nginx/conf.d/default.conf:ro'],
      },
    ];
    const yaml = generateCompose(services, 'net');
    expect(yaml).toContain('    volumes:');
    expect(yaml).toContain('      - "./nginx.conf:/etc/nginx/conf.d/default.conf:ro"');
  });

  it('omits the volumes block when absent', () => {
    const services: ComposeService[] = [
      { name: 'svc', image: 'sds/microservice', environment: { LATENCY_MS: '0' } },
    ];
    expect(generateCompose(services, 'net')).not.toContain('volumes:');
  });
});
