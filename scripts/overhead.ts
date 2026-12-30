// 自己花的时间（过关线第四关）。假厂商前面接一根管子，看得见字节什么时候来去：从它答完的最后一个字节，到我们下一次请求的头一个字节，
// 中间全是我们自己的：记进库、跑工具（这里的什么都不做）、翻成消息、算钱、发出去。启动从开进程算到头一次请求的头一个字节。
// 编译过的（npm run build），源码和编译好的各量一遍。机器忙的时候什么都慢，所以连负载和开一个空的 node 要多久一起报。
// 用法：node scripts/overhead.ts [步数，默认 200]
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer, type AddressInfo } from 'node:net';
import { availableParallelism, loadavg, tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { openVendor } from '../exam/trouble/vendor.ts';
import { openAgent, type Config } from '../src/index.ts';

const steps = Number(process.argv[2] ?? 200), base = realpathSync(mkdtempSync(join(tmpdir(), 'bema-overhead-'))), MODEL = 'deepseek-flash', KEY = 'BEMA_OVERHEAD_KEY';
process.env[KEY] = 'none';
const vendor = await openVendor((seen) => seen.turn < steps ? { acts: [{ call: 'look', input: { n: seen.turn } }] } : { acts: [{ finish: 'Done.' }] }, { strict: true });
let answered: number | undefined;                        // 上一次答完，最后一个字节是什么时候
const asked: number[] = [], ours: number[] = [];         // 每次请求的头一个字节；离上一次答完多久
const pipe = createServer((client) => {
  const behind = connect(vendor.port, '127.0.0.1');
  let fresh = true;
  client.on('data', () => { if (fresh) { fresh = false; asked.push(performance.now()); if (answered !== undefined) ours.push(asked.at(-1)! - answered); } }).pipe(behind).on('error', () => client.destroy());
  behind.on('data', () => { fresh = true; answered = performance.now(); }).pipe(client).on('error', () => behind.destroy());
}).listen(0, '127.0.0.1');
await once(pipe, 'listening');
const config: Config = {
  vendors: { fake: { url: `http://127.0.0.1:${(pipe.address() as AddressInfo).port}`, key: KEY } },
  models: { [MODEL]: { vendor: 'fake', window: 1_000_000, maxOutput: 32_000, compactAt: 200_000, usd: [{ input: 0.3, cacheRead: 0.006, cacheWrite: 0.3, output: 1.2 }] } },
  routes: { main: [{ model: MODEL, effort: 'high' }] },
};
const show = (what: string, times: number[]) => { const sorted = times.toSorted((a, b) => a - b), pick = (part: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))]!.toFixed(1); console.log(`${what}：中位数 ${pick(0.5)} 毫秒，九成以内 ${pick(0.9)}，最慢 ${pick(1)}（${times.length} 次）`); };
try {
  // 每次的结果 2,000 个字，到最后对话有四十万字上下，和真活差不多长
  const agent = openAgent({ home: join(base, 'lib'), config }), text = 'lorem ipsum '.repeat(170).slice(0, 2000);
  const outcome = await agent.run({ task: 'Look around.', limits: { turns: steps + 10 }, tools: [{ name: 'look', description: 'Look.', input: { type: 'object', properties: { n: { type: 'number' } } }, run: ({ n }) => `${n} ${text}` }] }).outcome;
  await agent.close();
  if (outcome.ended !== 'done' || ours.length !== steps) throw new Error(`${outcome.why}，量到 ${ours.length} 步`);
  show('每一步', ours);
  show('　头二十步', ours.slice(0, 20));
  show('　末二十步', ours.slice(-20));

  const work = join(base, 'work'), file = join(base, 'config.json');
  mkdirSync(work);
  writeFileSync(file, JSON.stringify(config));
  for (const cli of ['src/cli.ts', 'dist/cli.js'].map((path) => resolve(import.meta.dirname, '..', path)).filter((path) => existsSync(path))) {
    const empty: number[] = [], starts: number[] = [];
    for (let i = 0; i < 10; i++) {
      const at = performance.now();
      await once(spawn(process.execPath, ['-e', '0'], { stdio: 'ignore' }), 'exit');
      empty.push(performance.now() - at);
      const before = asked.length, from = performance.now(), child = spawn(process.execPath, [cli, 'run', 'Say hi.', '--cwd', work, '--home', join(base, basename(cli), `${i}`), '--config', file, '--max-turns', '1'], { stdio: 'ignore' });
      await once(child, 'exit');
      starts.push(asked[before]! - from);
    }
    show(`从开进程到第一次请求，${basename(cli)}`, starts);
    show('　对照：开一个空的 node 再退', empty);
  }
  console.log(`机器有 ${availableParallelism()} 个核，这会儿的负载 ${loadavg()[0]!.toFixed(0)}`);
} finally { pipe.close(); await vendor.close(); rmSync(base, { recursive: true, force: true }); }
