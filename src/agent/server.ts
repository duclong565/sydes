import Fastify, { type FastifyInstance } from 'fastify';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import type { Graph, LoadConfig, LoadTarget, LoadTargetResolved } from '../compiler/types.js';
import { compile as compileFn } from '../compiler/index.js';
import type { Runner } from '../engine/runner.js';
import { checkBuild, runIdOf } from '../levels/check.js';
import { judge } from '../levels/judge.js';
import { LEVELS } from '../levels/levels.js';
import type { Level } from '../levels/types.js';
import { MetricsCollector, DockerodeStatsSource, type StatsSource } from '../engine/metrics.js';
import { RunStore } from './runs.js';
import { ExperimentController } from '../engine/controller.js';
import { K6Runner, type K6Result } from '../engine/k6-runner.js';
import { consumedBy, keptUp } from './backlog.js';
import { parseLogs } from './logs.js';
import { diffTimings, scrape, type Samples } from './node-timing.js';
import { runExperiment } from './run-experiment.js';
import { Sampler } from './sampler.js';
import type { LoadResult, RunRecord } from './types.js';

export interface AgentDeps {
  runner: Runner;
  compile?: typeof compileFn;
  runRoot?: string;
  examplesDir?: string;
  statsSource?: StatsSource;
  levelIdleMs?: number; // how long a level may run without anybody asking about it
}

export interface AgentServer {
  app: FastifyInstance;
  runs: RunStore;
}

export function buildServer(deps: AgentDeps): AgentServer {
  const compile = deps.compile ?? compileFn;
  const examplesDir = deps.examplesDir ?? 'examples';
  const levelIdleMs = deps.levelIdleMs ?? 90_000; // hidden browser tabs may ask only once a minute
  const runs = new RunStore();
  const controller = new ExperimentController(deps.runner, { runRoot: deps.runRoot });
  const k6 = new K6Runner(deps.runner);
  const collector = new MetricsCollector(deps.statsSource ?? new DockerodeStatsSource());
  const app = Fastify({ logger: false });
  app.register(fastifyWebsocket);

  app.get('/api/examples', async () => {
    return readdirSync(examplesDir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => {
        const graph = JSON.parse(readFileSync(join(examplesDir, f), 'utf8')) as Graph;
        return { id: graph.experimentId, label: f.replace(/\.json$/, ''), graph };
      });
  });

  app.post('/api/compile', async (req, reply) => {
    const { graph, load } = req.body as { graph: Graph; load?: LoadConfig };
    const result = compile(graph, load);
    if (!result.ok) return reply.code(400).send(result);
    return result;
  });

  /** Ends the load in progress, if any, and waits until its handler is done with the network. */
  async function stopLoad(rec: RunRecord): Promise<void> {
    if (!rec.loadTask) return;
    rec.stopLoad = true;
    let over = false;
    const task = rec.loadTask.catch(() => undefined).finally(() => { over = true; });
    // Repeat: the container may not exist yet at the first try.
    while (!over) {
      await k6.kill(rec.id);
      await Promise.race([task, new Promise((r) => setTimeout(r, 300))]);
    }
  }

  /** Removes a run's containers. Returns the error text if Docker could not; the run then stays usable. */
  function teardown(rec: RunRecord): Promise<string | undefined> {
    rec.ending ??= (async () => {
      const wasStarting = rec.state === 'starting';
      await stopLoad(rec);
      await rec.sampler.stop(); // containers still attached would block removing the network
      const error = await controller.down(rec.id);
      if (error) {
        if (wasStarting) Object.assign(rec, { state: 'error', error });
        rec.sampler.resume();
        return error;
      }
      rec.state = 'stopped';
      rec.sampler.end();
      // `compose up` may still be creating containers behind our back; remove those too.
      if (wasStarting) rec.cleanup = rec.task?.then(() => controller.down(rec.id));
      return undefined;
    })().finally(() => { rec.ending = undefined; });
    return rec.ending;
  }

  /** Replaces the run of the same name and starts the containers in the background. */
  async function launch(graph: Graph): Promise<RunRecord | { code: number; body: object }> {
    const result = compile(graph);
    if (!result.ok) return { code: 400, body: result };
    const id = graph.experimentId;
    const prev = runs.get(id);
    if (prev && prev.state !== 'stopped') {
      const downError = await teardown(prev);
      if (downError) return { code: 500, body: { ok: false, errors: [{ message: downError }] } };
    }
    await prev?.cleanup;
    if (runs.get(id) !== prev) return { code: 409, body: { ok: false, errors: [{ message: 'This design is already being started' }] } };
    const runDir = controller.writeArtifacts(id, result.output);
    const rec: RunRecord = { id, graph, runDir, state: 'starting', services: [], sampler: new Sampler(deps.runner, collector, { id, graph }) };
    runs.set(rec);
    rec.task = runExperiment(controller, rec, result.output);
    return rec;
  }

  app.post('/api/run', async (req, reply) => {
    const rec = await launch((req.body as { graph: Graph }).graph);
    if ('code' in rec) return reply.code(rec.code).send(rec.body);
    return reply.code(202).send({ runId: rec.id, state: rec.state });
  });

  const loadState = (rec: RunRecord) => ({
    lastLoad: rec.lastLoad, load: rec.load, loadInFlight: rec.load !== undefined, loadStopped: rec.loadStopped ?? false,
  });

  app.get('/api/runs', async () =>
    runs.active().map((r) => ({
      runId: r.id, state: r.state, error: r.error, graph: r.graph, ...loadState(r),
    })));

  app.get('/api/status/:runId', async (req, reply) => {
    const { runId } = req.params as { runId: string };
    const rec = runs.get(runId);
    if (!rec) return reply.code(404).send({ error: 'unknown runId' });
    rec.askedAt = Date.now();
    if (rec.state === 'running') rec.services = await controller.status(runId);
    else if (rec.state === 'starting') rec.services = await controller.status(runId).catch(() => []); // half-written while compose works
    return { runId, state: rec.state, services: rec.services, error: rec.error, outcome: rec.outcome, ...loadState(rec) };
  });

  app.post('/api/stop', async (req, reply) => {
    const { runId } = req.body as { runId: string };
    const rec = runs.get(runId);
    if (!rec) return reply.code(404).send({ error: 'unknown runId' });
    const downError = await teardown(rec);
    if (downError) return reply.code(500).send({ error: downError });
    return { runId, state: rec.state };
  });

  app.get('/api/logs/:runId', async (req, reply) => {
    const { runId } = req.params as { runId: string };
    const rec = runs.get(runId);
    if (!rec) return reply.code(404).send({ error: 'unknown runId' });
    const raw = await controller.logs(runId);
    return { runId, entries: parseLogs(raw, rec.graph) };
  });

  /** Runs one load and works out what each part did. undefined = stopped early, so there is no result. */
  async function runLoad(rec: RunRecord, script: string, slugs: LoadTargetResolved[], load: LoadConfig): Promise<LoadResult | undefined> {
    writeFileSync(join(rec.runDir, 'load.js'), script);
    const before = await scrape(deps.runner, rec.id, rec.graph);
    if (rec.stopLoad) return undefined;
    const startedAt = Date.now();
    rec.load = { startedAt, ...load };
    const during: Samples[] = [];
    const unsubscribe = rec.sampler.subscribe({ tick: ({ samples }) => { if (samples.at > startedAt) during.push(samples); } });
    let result: K6Result;
    try {
      result = await k6.run(rec.id, rec.runDir, slugs, load.durationSec);
    } catch (err) {
      if (rec.stopLoad) return undefined;
      throw err;
    } finally {
      unsubscribe();
    }
    if (rec.stopLoad) return undefined;
    // A fresh reading: one that is already running may have started before the last requests ended.
    const after = await scrape(deps.runner, rec.id, rec.graph);
    const { perNode, complete } = diffTimings(before, after, rec.graph.nodes);
    return { ...result, startedAt, perNode, perNodeComplete: complete, queues: keptUp(rec.graph, before, during, after), consumed: consumedBy(rec.graph, before, after) };
  }

  /** Starts one load. `done` is its result, or undefined when it was stopped early. */
  function startLoad(rec: RunRecord, load: LoadConfig): { done: Promise<LoadResult | undefined> } | { code: number; body: object } {
    const result = compile(rec.graph, load);
    if (!result.ok) return { code: 400, body: result };
    // k6 + loadTargets are emitted together by the compiler; guard on the script and
    // pass loadTargets (defaulting to []) so neither needs a non-null assertion.
    const { k6: loadScript, loadTargets } = result.output;
    if (!loadScript) return { code: 400, body: { error: 'no load entry (needs a service or lb target)' } };
    rec.stopLoad = false;
    rec.loadStopped = false;
    rec.load = { startedAt: Date.now(), durationSec: load.durationSec, targets: load.targets };
    rec.loadTask = runLoad(rec, loadScript, loadTargets ?? [], load);
    const done = rec.loadTask.then((r) => {
      rec.loadStopped = r === undefined;
      if (r) rec.lastLoad = r;
      return r;
    }).finally(() => {
      rec.load = undefined;
      rec.loadTask = undefined;
    });
    return { done };
  }

  app.post('/api/load/:runId/stop', async (req, reply) => {
    const { runId } = req.params as { runId: string };
    const rec = runs.get(runId);
    if (!rec) return reply.code(404).send({ error: 'unknown runId' });
    if (!rec.loadTask) return reply.code(409).send({ error: 'no load is running' });
    await stopLoad(rec);
    return { stopped: true };
  });

  app.post('/api/load/:runId', async (req, reply) => {
    const { runId } = req.params as { runId: string };
    const { durationSec, targets } = req.body as { durationSec: number; targets: LoadTarget[] };
    const rec = runs.get(runId);
    if (!rec) return reply.code(404).send({ error: 'unknown runId' });
    if (rec.state !== 'running' || rec.ending) return reply.code(409).send({ error: 'run is not running' });
    if (rec.loadTask) return reply.code(409).send({ error: 'a load is already running' });
    // Shape-guard the body so a malformed payload fails loud as 400, not a generic 500
    // from a throw deep in compile. (The compiler still validates target contents.)
    if (typeof durationSec !== 'number' || !Number.isFinite(durationSec) || durationSec <= 0) {
      return reply.code(400).send({ error: 'durationSec must be a positive number' });
    }
    if (!Array.isArray(targets)) {
      return reply.code(400).send({ error: 'targets must be an array' });
    }
    const started = startLoad(rec, { durationSec, targets });
    if ('code' in started) return reply.code(started.code).send(started.body);
    try {
      return (await started.done) ?? { stopped: true };
    } catch (err) {
      return reply.code(500).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  const levelOf = (req: { params: unknown }): Level | undefined => LEVELS.find((l) => String(l.id) === (req.params as { id: string }).id);
  const buildOf = (req: { body: unknown }): unknown => (req.body as { build?: unknown } | null)?.build;

  app.get('/api/levels', async () => LEVELS.map(({ solution: _solution, alsoRight: _alsoRight, wrong: _wrong, ...level }) => level));

  app.post('/api/levels/:id/check', async (req, reply) => {
    const level = levelOf(req);
    if (!level) return reply.code(404).send({ error: 'unknown level' });
    const checked = checkBuild(level, buildOf(req));
    return checked.ok ? { ok: true } : checked;
  });

  let levelTurn: Promise<unknown> = Promise.resolve();
  /** Starts a build, sends the level's traffic once it is up, and judges. `outcome` in the status says how it went. */
  app.post('/api/levels/:id/run', async (req, reply) => {
    const level = levelOf(req);
    if (!level) return reply.code(404).send({ error: 'unknown level' });
    const checked = checkBuild(level, buildOf(req));
    if (!checked.ok) return reply.code(400).send(checked);
    // One level at a time: another one's containers would take part of the computer. Requests wait for each other here.
    const turn = levelTurn.then(async () => {
      const others = runs.active().filter((r) => LEVELS.some((l) => runIdOf(l) === r.id) && r.id !== runIdOf(level));
      const failed = (await Promise.all(others.map(teardown))).find((e) => e);
      return failed ? { code: 500, body: { ok: false, errors: [{ message: failed }] } } : launch(checked.graph);
    });
    levelTurn = turn.catch(() => {});
    const rec = await turn;
    if ('code' in rec) return reply.code(rec.code).send(rec.body);
    rec.levelTask = playLevel(rec, level, checked.load);
    // A closed tab cannot say goodbye, so a level nobody has asked about for a while is removed.
    rec.askedAt = Date.now();
    const watch = setInterval(() => {
      if (rec.state === 'stopped') clearInterval(watch);
      else if (Date.now() - rec.askedAt! > levelIdleMs) void teardown(rec);
    }, levelIdleMs / 4);
    watch.unref();
    return reply.code(202).send({ runId: rec.id, state: rec.state });
  });

  async function playLevel(rec: RunRecord, level: Level, load: LoadConfig): Promise<void> {
    await rec.task;
    if (rec.state !== 'running' || rec.ending) return; // did not start, or stopped meanwhile
    const unclear = (problem: string) => { rec.outcome = { result: 'unclear', avgMs: null, refused: null, problem }; };
    const started = startLoad(rec, load);
    if ('code' in started) return unclear(JSON.stringify(started.body));
    try {
      const result = await started.done;
      if (result) rec.outcome = judge(level, rec.graph, result);
    } catch (err) { unclear(err instanceof Error ? err.message : String(err)); }
  }

  app.register(async (fastify) => {
    fastify.get('/api/metrics/:runId', { websocket: true }, (socket, req) => {
      const { runId } = (req.params as { runId: string });
      const rec = runs.get(runId);
      if (!rec || rec.state !== 'running') {
        socket.close();
        return;
      }
      const unsubscribe = rec.sampler.subscribe({
        tick: ({ frame }) => { if (frame.length > 0) socket.send(JSON.stringify(frame)); },
        end: () => socket.close(),
      });
      socket.on('close', unsubscribe);
    });
  });

  const distDir = resolve('web', 'dist');
  if (existsSync(distDir)) {
    app.register(fastifyStatic, { root: distDir });
  }

  return { app, runs };
}
