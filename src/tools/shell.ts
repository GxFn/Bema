// 跑命令，和接着等它（契约 E2 到 E4）。
import type { Tool, ToolResult } from '../types.ts';
import type { Job, Woke } from '../place/index.ts';
import { benchOf, type Bench } from './bench.ts';
import { cut } from './cut.ts';

/** 现在怎样，写在最后那一行方括号里。前面的是命令自己印的，什么字都可能有 */
const stateOf = (text: string) => text.split('\n').findLast((line) => /^\[.*\]$/.test(line)) ?? '';
/** 这条结果说的是：命令还在跑，或者它起的还在跑 */
export const stillRunning = (text: string) => / as job \d+\. /.test(stateOf(text));
/** 这条结果说的是：命令退了，没有成 */
export const wentWrong = (text: string) => /^\[(a command in this call failed: )?(exit code [1-9]|killed by )/.test(stateOf(text));
/** 命令没有成，包它的工具又添了字、又跑了别的，或者截得放不下了，最后那一行看不出来的，补一行：结果里总写着退出码（契约 E2），finish 也照它（契约 D10） */
export const withFailure = (text: string, [failed]: string[]) => failed === undefined || wentWrong(text) ? text : `${text}${text && !text.endsWith('\n') ? '\n' : ''}[a command in this call failed: ${failed}]`;
const seconds = (value: number | undefined) => value ?? 120;
const wait = { type: 'number', minimum: 0, maximum: 1800 };

/** 新的输出，加一行现在怎样 */
const report = (bench: Bench, job: Job, woke: Woke, waited: number, signal: AbortSignal): ToolResult => {
  bench.outputs.push(job.file);
  if (woke === 'stopped') void job.stop();
  const { follow } = bench, how = woke === 'found' ? 'the text appeared, still running' : waited === 0 ? 'running in the background' : `still running after ${waited} s`;
  const state = woke === 'stopped' ? (signal.reason as Error).message
    : job.exit === null ? `${how} as job ${job.id}. ${follow ? `Use the ${follow} tool to wait for it or stop it` : `What it prints goes on in ${job.file}`}. Do not start it again`
      : woke === 'time' || job.left ? `${job.exit}; ${woke === 'found' ? 'the text appeared, and ' : ''}processes it started are still running, as job ${job.id}. ${follow ? `Only the ${follow} tool can stop them` : 'They will be stopped when the session ends'}` : job.exit;
  if (job.exit !== null) { job.told = true; if (woke !== 'stopped' && wentWrong(`[${job.exit}]`)) bench.failed.push(job.exit); }
  const { head, tail, total } = job.fresh(bench.limit);
  const text = cut(bench.limit - state.length - 10, `The whole output is in ${job.file}`, head, tail, total);
  return { text: `${text}${text && !text.endsWith('\n') ? '\n' : ''}[${state}]`, error: woke === 'stopped' };
};

export const shell: Tool = {
  name: 'shell',
  description: 'Run a command with /bin/bash, from the working directory. Each command gets a fresh shell: cd and variables do not carry over. Standard input is empty. Returns the output (stdout and stderr together) and the exit code. A command still running after `wait` seconds is not killed: you get its output so far and a job number.',
  input: {
    type: 'object', required: ['command'], additionalProperties: false,
    properties: { command: { type: 'string', minLength: 1 }, wait: { ...wait, description: 'Seconds to wait for it, 120 if not given. 0 starts it in the background.' } },
  },
  async run(input: { command: string; wait?: number }, context) {
    const bench = benchOf(context), waited = seconds(input.wait);
    const job = await bench.place.start(input.command, context), woke = await job.wait({ ms: waited * 1000, signal: context.signal });
    const result = report(bench, job, woke, waited, context.signal);
    if (woke === 'stopped') job.cut();
    return result;
  },
};

export const job: Tool = {
  name: 'job',
  description: 'Follow a command that is still running: wait for it to finish, or stop it. Returns what it printed since you last looked.',
  input: {
    type: 'object', required: ['job'], additionalProperties: false,
    properties: {
      job: { type: 'integer' }, wait: { ...wait, description: 'Seconds to wait, 120 if not given. 0 only looks.' },
      until: { type: 'string', minLength: 1, description: 'Stop waiting as soon as this text shows up in its output.' }, stop: { type: 'boolean' },
    },
  },
  async run(input: { job: number; wait?: number; until?: string; stop?: boolean }, context) {
    const bench = benchOf(context), found = bench.place.jobs.find((one) => one.id === input.job), waited = seconds(input.wait);
    if (!found) throw new Error(`there is no job ${input.job}. ${bench.place.jobs.length ? `Jobs: ${bench.place.jobs.map((one) => one.id).join(', ')}` : 'No command has been started'}`);
    if (input.stop) await found.clear();
    return report(bench, found, await found.wait({ ms: input.stop ? 1000 : waited * 1000, until: input.until, signal: context.signal }), waited, context.signal);
  },
};
