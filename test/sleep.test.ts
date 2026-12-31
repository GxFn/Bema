// 睡着就不走的钟（契约 B2）：机器睡着的时间都不算，睡断的不算没成，醒稳了再发；一直只来保活的，到时候重来。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import type { ServerResponse } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import type { Event, Run, SessionSpec, Tool } from '../src/index.ts';
import { clock } from '../src/native.ts';
import { attempt, loadConfig } from '../src/vendor/index.ts';
import { call, head, MODEL, only, rawVendor, say, stage, tail, until, vendorOf, words, type Turn } from './help.ts';

const HOUR = 3_600_000;
/** 两只拨着走的钟：tick 是醒着过去的，nap 是睡过去的，毫秒 */
const dial = (t: TestContext) => {
  let awake = Math.round(clock.awake()), slept = clock.slept();
  t.mock.method(clock, 'awake', () => awake);
  t.mock.method(clock, 'slept', () => slept);
  return { tick: (ms: number) => { awake += ms; }, nap: (ms: number) => { slept += ms; } };
};
const tool = (name: string, run: Tool['run']): Tool => ({ name, description: 'x', input: { type: 'object' }, run });
/** 连上了，一直不答，等到 dead 才断 */
const dies = async (dead: Promise<unknown>): Promise<Turn> => { await dead; return { acts: [], trouble: { hangup: true } }; };
/** 等到它说这一次是睡断的 */
const broken = async (run: Run) => { const events: Event[] = []; void (async () => { for await (const event of run) events.push(event); })(); await until(() => events.some((event) => event.type === 'notice' && /机器睡着了/.test(event.text))); };

/** 开一个会话，头一次请求断在睡着的时候。等它发觉了才交回 */
const cutOff = async (t: TestContext, nap: (ms: number) => void, spec: Partial<SessionSpec> = {}) => {
  const dead = Promise.withResolvers(), vendor = await vendorOf(t, ({ n }) => n === 0 ? dies(dead.promise) : say('That is all.')), run = stage(t, vendor.config).agent.run({ task: 'Do it.', tools: [], ...spec }), noticed = broken(run);
  await until(() => vendor.requests.length === 1);
  nap(HOUR);
  dead.resolve(0);
  await noticed;
  await sleep(20);   // 它说完了才去看钟：钟拨在它看以前，它就永远等不到醒稳
  return { run, requests: vendor.requests };
};

test('B2 真的那只钟：醒着的时候和墙上的钟走得一样快，开机以来睡过的看得出来', async () => {
  const off: number[] = [], naps: number[] = [];
  for (let i = 0; i < 5; i++) {
    const awake = clock.awake(), slept = clock.slept(), wall = Date.now();
    await sleep(100);
    off.push(Math.abs(clock.awake() - awake - (Date.now() - wall)));
    naps.push(Math.abs(clock.slept() - slept));
  }
  assert.ok(Math.min(...off) < 5 && Math.min(...naps) < 5, `每一百毫秒，两只钟差了 ${off}；以为睡了 ${naps}`);   // 机器忙，看两只钟的中间会被打断，所以取最小的
  if (process.platform !== 'darwin') return;
  // 系统记着最近一觉从什么时候睡到什么时候，没睡过是零。睡下、醒来各要几秒，所以只要求一半
  const [from, to] = ['kern.sleeptime', 'kern.waketime'].map((name) => Number(/sec = (\d+)/.exec(execFileSync('/usr/sbin/sysctl', ['-n', name], { encoding: 'utf8' }))![1])) as [number, number];
  assert.ok(clock.slept() >= (to - from) * 500 - 5, `最近一觉睡了 ${to - from} 秒，这只钟说一共睡了 ${clock.slept() / 1000} 秒`);
});

test('B2 睡断的那一次不算没成；醒几秒又睡的时候一次也没发，连着醒满半分钟才再发；工具跑着的时候睡过的也一样', async (t) => {
  const { tick, nap } = dial(t), dead = Promise.withResolvers(), asks: Record<string, number> = {};
  const vendor = await vendorOf(t, ({ first }) => [() => dies(dead.promise), () => call('doze', {}), () => call('look', {}), () => say('Done.')][asks[first] = (asks[first] ?? -1) + 1]!());
  const { agent } = stage(t, { ...vendor.config, patience: { busy: 90 } }), { requests } = vendor;
  let dozed = 0;
  nap(HOUR);          // 开会话以前睡的不算
  // 两个会话一起睡、一起醒：一个醒稳了，不能替另一个作数
  const runs = ['a', 'b'].map((task) => agent.run({ task, tools: [tool('doze', async () => { await until(() => requests.length === 4); nap(HOUR); dozed++; return 'x'; }), tool('look', () => 'y')] })), cut = Promise.all(runs.map(broken));
  await until(() => requests.length === 2);
  tick(100_000);      // 比忙的耐心长：算它没成的话，这里就等够了
  nap(HOUR);
  dead.resolve(0);
  await cut;
  for (let i = 0; i < 8; i++) { nap(HOUR); await sleep(250); tick(5000); }
  tick(20_000);
  await sleep(500);
  assert.equal(requests.length, 2, '醒了八次，每次几秒，加起来四十秒；最后这次醒了二十五秒');
  tick(60_000);
  await until(() => dozed === 2);
  await sleep(500);
  assert.equal(requests.length, 4, '工具跑着的时候又睡了一觉');
  tick(60_000);
  // 醒稳了，后面的不再等：钟从这里起一动不动
  for (const { ended, text, ms } of await Promise.all(runs.map(({ outcome }) => outcome))) assert.deepEqual([ended, text, ms], ['done', 'Done.', 280_000], '睡了十来个小时，只算醒着的四分四十秒');
  assert.equal(requests.length, 8);
});

test('B2 睡着的时间不算进 minutes，也不算进 ms；醒着的到点就停', async (t) => {
  const { tick } = dial(t), vendor = await vendorOf(t, [call('doze', {}), call('work', {}), say('Out of time.')]), { agent } = stage(t, vendor.config);
  const doze = tool('doze', async () => { tick(200); await sleep(1500); return 'x'; }), work = tool('work', (_, { signal }) => new Promise((done) => { tick(500); signal.addEventListener('abort', () => done('cut'), { once: true }); }));
  // 上限六百毫秒。头一样工具跑了一秒半，醒着的只有两百毫秒
  const outcome = await agent.run({ task: 'Do it.', tools: [doze, work], limits: { minutes: 0.01 } }).outcome;
  assert.deepEqual([outcome.ended, outcome.cause, outcome.text, outcome.ms], ['limit', 'minutes', 'Out of time.', 700]);
  const [first, second] = only(agent.entries(outcome.session), 'result').map(({ text }) => text);
  assert.equal(first, 'x');
  assert.match(second!, /^Error: cut\n\[interrupted: the time /);
});

test('D8 最后一次睡断的，醒稳了再发；五分钟也只数醒着的', async (t) => {
  const { tick, nap } = dial(t), limits = { turns: 1 }, cut = await cutOff(t, nap, { limits });
  cut.run.steer('In blue.');   // 最后一次不收信箱：来了话也照发，话留着，接着跑时再送
  tick(60_000);
  const { ended, text } = await cut.run.outcome;
  assert.deepEqual([ended, text, cut.requests.length], ['limit', 'That is all.', 2]);
  const vendor = await vendorOf(t, () => new Promise(() => {})), { outcome } = stage(t, vendor.config).agent.run({ task: 'Do it.', tools: [], limits });
  let over = false;
  void outcome.then(() => { over = true; });
  await until(() => vendor.requests.length === 1);
  nap(HOUR);
  tick(299_000);
  await sleep(500);
  assert.equal(over, false);
  tick(1000);
  assert.deepEqual([(await outcome).ended, vendor.requests.length], ['limit', 1]);
  // 最后一次叫的工具也归这五分钟管，因为什么停的写进结果里
  let begun = false;
  const slow = stage(t, (await vendorOf(t, [call('hold', {})])).config).agent, held = slow.run({ task: 'Do it.', limits, tools: [{ ...tool('hold', () => { begun = true; return new Promise(() => {}); }), last: true }] });
  await until(() => begun);
  tick(300_000);
  assert.equal((await held.outcome).ended, 'limit');
  assert.match(only(slow.entries(held.id), 'result')[0]!.text, /^Error: interrupted: the time for this session is used up/);
});

test('H1 H2 等机器醒稳的时候，插的话重来那一次就带上，叫停的当场就停', async (t) => {
  const { tick, nap } = dial(t), stopped = await cutOff(t, nap), { ended } = await stopped.run.stop();
  assert.deepEqual([ended, stopped.requests.length], ['stopped', 1]);
  const said = await cutOff(t, nap);
  assert.equal(said.run.steer('In blue.'), true);
  tick(60_000);
  assert.equal((await said.run.outcome).ended, 'done');
  assert.deepEqual(said.requests.map(({ last }) => last), ['Do it.', 'Do it.\nIn blue.']);
});

test('I2 G1 分给子会话的时间，也只数醒着的；那是算出来的，说给它听时最多四位小数', async (t) => {
  const { tick } = dial(t), vendor = await vendorOf(t, ({ first, turn }) => /^Child/.test(first) ? turn === 0 ? call('doze', {}) : say('ok') : turn === 0 ? call('delegate', { tasks: ['Child a.', 'Child b.'] }) : say('Both are back.')), { agent } = stage(t, vendor.config);
  // 上限一秒二，八成给它们。两个都跑了一秒半：头一个醒着的只有两百毫秒，后一个分到七百六，醒着六百二，过了八成
  const awake = [200, 620], outcome = await agent.run({ task: 'Give two away.', delegate: { parallel: 1 }, limits: { minutes: 0.02 }, tools: [tool('doze', async () => { tick(awake.shift()!); await sleep(1500); return 'x'; })] }).outcome;
  assert.deepEqual([outcome.ended, outcome.text, outcome.ms], ['done', 'Both are back.', 820]);
  assert.equal(only(agent.entries(outcome.session), 'result')[0]!.text, '## Task 1: done\nok\n\n## Task 2: done\nok');
  assert.match(vendor.requests.at(-2)!.last, /^80% of the 0\.0127 minutes you have is used\./m);
});

test('B2 连着九百秒只来保活的注释和 ping，算忙，到时候重来；还有新东西来的不掐', async (t) => {
  const { tick } = dial(t), whole = [head({ input_tokens: 9, output_tokens: 1 }), ...words(0, 'All of it.'), ...tail('end_turn', { output_tokens: 5 })], write = (response: ServerResponse, event: object) => response.write(`event: x\ndata: ${JSON.stringify(event)}\n\n`);
  const pings = async (response: ServerResponse) => { while (!response.destroyed) { response.write(': keep-alive\n\nevent: ping\ndata: {"type":"ping"}\n\n'); await sleep(50); } };
  const once = async (events: object[], over: (response: ServerResponse) => void, heard = () => {}) => {
    const { bodies, config } = await rawVendor(t, () => events, over), got = attempt(loadConfig(config), { line: { model: MODEL, effort: 'high' }, system: 'x', tools: [], messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi.' }] }], maxTokens: 1000 }, { signal: new AbortController().signal, start: HOUR, heard });
    await until(() => bodies.length === 1);
    return { got };
  };
  let spoke = 0, settled = 0;
  const quiet = [await once([], pings), await once(whole.slice(0, 3), pings, () => { spoke++; })].map(async ({ got }) => { const answer = await got; settled++; return answer; });
  const again = await vendorOf(t, [{ ...say('Never.'), trouble: { quiet: 60 } }, say('Done.')]), { outcome } = stage(t, again.config).agent.run({ task: 'Do it.', tools: [] });
  await until(() => spoke === 1 && again.requests.length === 1);
  tick(899_000);
  await sleep(500);
  assert.equal(settled, 0);
  tick(1000);
  const [none, half] = await Promise.all(quiet);
  assert.deepEqual([none!.trouble?.kind, none!.estimated, half!.trouble?.kind, half!.estimated], ['busy', false, 'busy', true]);
  assert.match(half!.trouble!.why, /只来保活/);
  const { ended, text } = await outcome;
  assert.deepEqual([ended, text, again.requests.length], ['done', 'Done.', 2]);

  // 每来一段，醒着的钟走八百秒：一共四千秒，没有哪一段满九百秒
  const slow = await once(whole.slice(0, 2), async (response) => {
    for (let i = 0; i < 5; i++) { write(response, whole[2]!); await sleep(300); }
    for (const event of whole.slice(3)) write(response, event);
    response.end();
  }, () => tick(800_000));
  assert.equal((await slow.got).reply?.content[0]!.text, 'All of it.'.repeat(5));
});
