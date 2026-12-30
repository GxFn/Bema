// 给程序用的门面（契约“库”一节）。
import { openBook } from './book.ts';
import { clearLeft, Gate, onlyKnown, resume, start, type World } from './loop/index.ts';
import { UsageError, type Agent, type Config, type Run } from './types.ts';
import { loadConfig } from './vendor/index.ts';

export { builtin } from './tools/index.ts';
export { UsageError } from './types.ts';
export type {
  Agent, Block, Blocked, Cause, Check, Config, Ended, Entry, Event, Fence, JsonSchema, Limits, Memory, Network, Note, Outcome, Price, Resume, Run, SessionInfo, SessionSpec, Tokens, Tool, ToolContext, ToolResult,
} from './types.ts';

export function openAgent(options: { home?: string; config: Config | string; parallel?: number }): Agent {
  onlyKnown('openAgent', options, { home: true, config: true, parallel: true });
  const { home, config, parallel = 8 } = options;
  if (config === undefined) throw new UsageError('openAgent 少了 config：配置文件的路径，或者写好的那个对象');
  if (!(Number.isInteger(parallel) && parallel > 0)) throw new UsageError(`parallel 要一个大于零的整数，给的是 ${parallel}`);
  const setup = loadConfig(config), { store, post: _, ...book } = openBook(home, true), world: World = { store, setup, gate: new Gate(parallel), unsure: new Map() }, runs = new Set<Run>();
  const cleared = clearLeft(store).catch(() => {});   // 这里坏了不出声：开会话时还要再清一遍，那时照实说
  let closed = false;
  const keep = (open: () => Run) => {
    if (closed) throw new UsageError('这个 Agent 已经关了');
    const run = open();
    runs.add(run);
    void run.outcome.then(() => runs.delete(run));
    return run;
  };
  return {
    ...book,
    run: (spec) => keep(() => start(world, spec)),
    resume: (id, more) => keep(() => resume(world, id, more)),
    memory: { add: (note) => store.note(note).id, find: (query, scope, limit) => store.find(query, scope, limit), outcome: (id, what) => store.judge(id, what) },
    async close() { closed = true; await Promise.all([cleared, ...[...runs].map((run) => run.stop())]); store.close(); },
  };
}
