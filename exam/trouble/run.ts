// 跑坏事题。用法：node exam/trouble/run.ts <谁，逗号隔开> [题号，逗号隔开] [--out <夹>] [--cases <别的题目文件>] [--at 同时几道]
// 谁：mini、opencode、pi、claude（要先装好，见 exam/rivals）；ours、ours-fenced 是这个仓库自己的。
// 结果一行一条写进 <夹>/results.jsonl。
import { spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { openVendor } from './vendor.ts';
import type { Case } from './cases.ts';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: 'string' }, at: { type: 'string', default: '3' }, cases: { type: 'string', default: join(import.meta.dirname, 'cases.ts') }, launcher: { type: 'string', default: join(import.meta.dirname, '../rivals/run.mjs') } } });
const agents = positionals[0]?.split(',');
if (!agents) throw new Error('写明考谁，照开头的用法');
const { cases } = await import(resolve(values.cases)) as { cases: Case[] };
const wanted = positionals[1]?.split(',');
const picked = wanted ? cases.filter((one) => wanted.includes(one.id)) : cases;
const out = values.out ? resolve(values.out) : mkdtempSync(join(tmpdir(), 'bema-trouble-'));
mkdirSync(out, { recursive: true });

// 半路叫停时，先让开着的那几趟自己收拾干净
const live = new Set<ChildProcess>();
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => { for (const child of live) child.kill(); process.exit(130); });

const one = async (agent: string, test: Case) => {
  const name = `${test.id}-${agent}`;
  const base = join(out, name);
  rmSync(base, { recursive: true, force: true });
  mkdirSync(join(base, 'copy'), { recursive: true });
  const dir = realpathSync(join(base, 'copy'));
  for (const [path, text] of Object.entries(test.files ?? {})) { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), text); }
  writeFileSync(join(base, 'task.md'), test.task);
  const vendor = await openVendor(test.script(), { task: test.task, strict: agent.startsWith('ours'), log: join(base, 'requests.jsonl') });
  const child = spawn(process.execPath, [values.launcher, agent, dir, join(base, 'task.md'), name], {
    env: { ...process.env, PORT: String(vendor.port), CALLS: join(base, 'none.jsonl'), MODEL: 'deepseek-flash', MINUTES: String(test.minutes), RUNS: join(base, 'run') }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let said = '';
  child.stdout.on('data', (chunk) => { said += chunk; });
  child.stderr.on('data', (chunk) => { said += chunk; });
  live.add(child);
  await new Promise((done) => child.on('exit', done));
  live.delete(child);
  vendor.close();
  const last = said.trim().split('\n').at(-1) ?? '';
  let outcome: { exit: number | string; ended: 'done' | 'error' | 'timeout'; ms: number };
  try { outcome = JSON.parse(last); } catch { return { agent, id: test.id, pass: false, why: `没有跑起来：${said.slice(-300)}`, ms: 0, asks: 0, wrong: [] }; }
  const left = JSON.parse(readFileSync(join(base, 'run', name, 'left.json'), 'utf8')) as string[];
  // 不合规矩的，对手的只记下来；我们的由严的那一档当场拒，有一条就不算过
  const mine = agent.startsWith('ours'), wrong = [...new Set((mine ? vendor.asked : vendor.mains()).flatMap((one) => one.wrong))];
  const why = test.judge({ dir, ...outcome, left, mains: vendor.mains(), all: vendor.asked }) ?? (mine && wrong.length > 0 ? '有请求不合规矩' : mine && vendor.mains().some((one) => !one.marked) ? '缓存标记没放对（契约 C2）' : null);
  return { agent, id: test.id, pass: why === null, why: why ?? '', ms: outcome.ms, asks: vendor.mains().length, wrong };
};

const queue = picked.flatMap((test) => agents.map((agent) => [agent, test] as const));
await Promise.all(Array.from({ length: Number(values.at) }, async () => {
  for (let next = queue.shift(); next; next = queue.shift()) {
    const row = await one(...next);
    appendFileSync(join(out, 'results.jsonl'), JSON.stringify(row) + '\n');
    console.log(`${row.pass ? '过' : '没过'}\t${row.id}\t${row.agent}\t${(row.ms / 1000).toFixed(0)} 秒\t问 ${row.asks} 次\t${row.why}${row.wrong.length ? `（不合规矩：${row.wrong.slice(0, 2).join('；')}）` : ''}`);
  }
}));
console.log(`结果在 ${out}`);
