import type { Graph } from '../compiler/types.js';
import { slugify } from '../compiler/util.js';

export interface LogEntry { nodeId: string; at: string; text: string; error: boolean }

// Our images write "error:"; Kafka and Postgres use capitals; nginx uses [error] and worse.
const ERROR = /(^|\s)error: |\b(ERROR|FATAL|PANIC)\b|\[(error|crit|alert|emerg)\]/;
const LINE = /^(\S+)-\d+\s+\| (\d{4}-\d\d-\d\dT\S+) ?(.*)$/;
const GO_DATE = /^\d{4}\/\d\d\/\d\d \d\d:\d\d:\d\d /;

/** Splits `docker compose logs --timestamps` into lines that know their part, oldest first. */
export function parseLogs(stdout: string, graph: Graph): LogEntry[] {
  const ids = new Map(graph.nodes.map((n) => [slugify(n.label), n.id]));
  return stdout
    .split('\n')
    .flatMap((line) => {
      const m = LINE.exec(line);
      const nodeId = m && ids.get(m[1]!);
      if (!m || !nodeId || !m[3]!.trim()) return [];
      const text = m[3]!.replace(GO_DATE, '');
      return [{ nodeId, at: m[2]!, text, error: ERROR.test(text) }];
    })
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

/** The same output as plain text for the old log view, without the timestamps. */
export const withoutTimestamps = (stdout: string): string => stdout.replace(/^(\S+\s+\| )\d{4}-\d\d-\d\dT\S+ ?/gm, '$1');
