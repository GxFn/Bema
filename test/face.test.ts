// 门面：用法写错的当场抛，一次模型也不叫；开了工的，怎么坏都是一种收场。
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chmodSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import { openAgent, UsageError, type Config, type Event, type Limits, type Tool } from '../src/index.ts';
import { call, childOf, folder, MODEL, only, play, say, stage, until, vendorOf, type Turn } from './help.ts';

const object = { type: 'object' };
const usage = (why: RegExp) => (error: unknown) => error instanceof UsageError && why.test(error.message);
const stalled: Turn = { acts: [{ say: 'Never heard.' }], trouble: { stallAfter: 0 } };

test('HOME 没有设、系统又查不到当前用户：没有写 home 的，配置里的路以 ~ 开头的，抛 UsageError，不抛系统的错；都写绝对的照开', async (t) => {
  const home = join(folder(t), 'home'), vendor = await vendorOf(t, []), { config } = vendor;
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  t.mock.method(os, 'homedir', () => { throw Object.assign(new Error('uv_os_homedir returned ENOENT'), { code: 'ERR_SYSTEM_ERROR' }); });   // 系统真的这么答，见 cli.test.ts
  syncBuiltinESMExports();
  const lost: [Parameters<typeof openAgent>[0], string][] = [[{ config }, '~/.bema'], [{ home, config: '~/config.json' }, '~/config.json'], [{ home, config: { ...config, keys: '~/keys.env' } }, '~/keys.env'], [{ home, config: { ...config, hide: ['~/diary'] } }, '~/diary']];
  for (const [options, path] of lost) assert.throws(() => openAgent(options), (error) => error instanceof UsageError && error.message.startsWith(`找不到家目录，不知道 ${path} 在哪`), path);
  await openAgent({ home, config }).close();
});

test('G5 接着跑也先查路由、钥匙和价：不对的当场抛，不叫模型，不占住会话', async (t) => {
  const vendor = await vendorOf(t, (seen) => seen.n === 0 ? stalled : say('Done.')), set = stage(t, { ...vendor.config, routes: { main: vendor.config.routes.main!, side: vendor.config.routes.main! } });
  const run = set.agent.run({ id: 'one', task: 'Do it.', tools: [], route: 'side' });
  await until(() => vendor.requests.length === 1);
  await run.stop();
  const cases: [(config: Config) => void, object, RegExp][] = [
    [(config) => { delete config.routes.side; }, {}, /没有路由 side/],
    [(config) => { config.vendors.fake!.key = 'BEMA_NOT_THERE'; }, {}, /没有找到钥匙 BEMA_NOT_THERE/],
    [(config) => { delete config.models[MODEL]!.usd; }, { limits: { usd: 1 } }, /没有写价/],
  ];
  for (const [change, more, why] of cases) {
    const config = structuredClone(set.config);
    change(config);
    const other = openAgent({ home: set.home, config });
    assert.throws(() => other.resume('one', more), usage(why));
    await other.close();
  }
  assert.equal(vendor.requests.length, 1);
  assert.equal((await set.agent.resume('one').outcome).ended, 'done');
});

test('配置写错的，打开时或者开工时当场抛，说得出是哪一处', async (t) => {
  const vendor = await vendorOf(t, []), base = folder(t), at = (name: string) => join(base, name), fake = vendor.config.vendors.fake!, model = vendor.config.models[MODEL]!, price = model.usd![0]!;
  writeFileSync(at('keys'), 'CURLY=“abc”\nEMPTY=\n');
  writeFileSync(at('locked'), 'K=v\n');
  chmodSync(at('locked'), 0);
  const cases: [object, RegExp, string?][] = [
    [{ vendors: { fake: { ...fake, url: 'localhost:8080' } } }, /厂商 fake 的地址要是 http/], [{ vendors: { fake: { ...fake, url: 'http://me:hush@localhost:1' } } }, /^(?!.*hush).*厂商 fake 的地址里带着用户名和密码/], [{ vendors: { fake: { ...fake, key: 'sk-made-up-0123456789' } } }, /^(?!.*sk-made).*没有找到厂商 fake 的钥匙：.*不是钥匙本身/], [{ modles: {} }, /不认得 modles/], ...['notes', './notes', '~other/notes', ''].map((path): [object, RegExp] => [{ hide: ['/fine', path] }, path ? new RegExp(`hide .*绝对路径.*${path}$`) : /hide\.1 不能是空的/]), [{ patience: { busy: 'long' } }, /patience\.busy 要一个数/], [{ patience: { silence: 1e9 } }, /patience\.silence 要 <= /],
    [{ models: { ...vendor.config.models, [MODEL]: { ...model, usd: [price, { ...price, upTo: 1000 }] } } }, new RegExp(`${MODEL} 的价.*从小到大`)],
    [{ keys: at('keys'), vendors: { fake: { ...fake, key: 'CURLY' } } }, /钥匙 CURLY .*字/], [{ keys: at('keys'), vendors: { fake: { ...fake, key: 'EMPTY' } } }, /没有找到钥匙 EMPTY/], [{ keys: at('locked') }, /钥匙文件 .*locked 读不了/],
    [{}, /没有路由 constructor/, 'constructor'],
  ];
  for (const [more, why, route] of cases) assert.throws(() => {
    const agent = openAgent({ home: at('home'), config: { ...vendor.config, ...more } as Config });
    try { agent.run({ task: 'Do it.', tools: [], ...(route ? { route } : {}) }); } finally { void agent.close(); }
  }, usage(why), JSON.stringify(more));
  assert.equal(vendor.asked.length, 0);
  // 写了名字没给值的，照默认
  assert.equal((await play(t, [say('Done.')], { tools: [] }, { patience: { busy: undefined } } as Partial<Config>)).outcome.ended, 'done');
});

test('B8 钥匙叫什么名字都行：带横线的、带点的、数字开头的，钥匙文件里有就用', async (t) => {
  for (const key of ['deepseek-key', 'deepseek.key', '9router_key']) {
    const vendor = await vendorOf(t, [say('Done.')]), keys = join(folder(t), 'keys');
    writeFileSync(keys, `${key}=abcdefgh12345678\n`);
    const { agent } = stage(t, { ...vendor.config, keys, vendors: { fake: { ...vendor.config.vendors.fake!, key } } });
    assert.equal((await agent.run({ task: 'Do it.', tools: [] }).outcome).ended, 'done', key);
  }
});

test('G1 上限要是有限的、大于零的数；写了一批的上限，要写是哪一批', async (t) => {
  const vendor = await vendorOf(t, [say('Done.')]), { agent } = stage(t, vendor.config), spec = { task: 'Do it.', tools: [] };
  for (const bad of [{ turns: Infinity }, { turns: NaN }, { turns: -1 }, { minutes: Infinity }, { usd: 0 }] as Limits[]) assert.throws(() => agent.run({ ...spec, limits: bad }), usage(/大于零的数/), JSON.stringify(bad));
  for (const bad of [{ USD: 1 }, { maxTurns: 1 }] as object[]) assert.throws(() => agent.run({ ...spec, limits: bad }), usage(/没有 (USD|maxTurns)，只有 usd、turns、minutes/));
  for (const checkTimes of [Infinity, NaN, -1, 0]) assert.throws(() => agent.run({ ...spec, check: () => null, checkTimes }), usage(/checkTimes/));
  assert.throws(() => agent.run({ ...spec, groupUsd: 1 }), usage(/group/));
  assert.equal(vendor.requests.length, 0);
  // 比定时器数得到的还长的，照样是没到
  const long = await agent.run({ ...spec, limits: { minutes: 60 * 24 * 60 } }).outcome;
  assert.equal(long.ended, 'done');
  assert.throws(() => agent.resume(long.session, { say: 'More.', groupUsd: 1 }), usage(/group/));
  assert.throws(() => agent.resume(long.session, { say: 'More.', limits: { USD: 1 } as Limits }), usage(/没有 USD/));
});

test('库 选项里不认得的名字当场抛，说出是哪几个、认得的有哪些，一次模型也不叫，收了场的也一样：收下了不作声，上限就等于没有写。写成 undefined 的当没写，自己的工具不查', async (t) => {
  const tools: Tool[] = [Object.assign({ name: 'look', description: 'Look.', input: object, run: () => 'ok' }, { mine: 1 })], quiet = { maxUsd: undefined, limits: { USD: undefined } } as object;
  const { agent, vendor, home, config, outcome } = await play(t, [say('Done.')], { tools, delegate: { most: undefined } as object, ...quiet }), { session } = outcome, spec = { task: 'Do the work.', tools };
  const shared: [object, RegExp][] = [
    [{ limits: { usd: 1, USD: 1 } }, /limits 里没有 USD，只有 usd、turns、minutes$/], [{ mcp: { one: { command: 'x', cwd: '/', type: 'stdio' } } }, /外接服务 one 里没有 cwd、type，只有 command、args、env$/],
    [{ mcp: { one: { comand: 'x', env: { TOKEN: 'hush' } } } }, /^外接服务 one 里没有 comand，只有 command、args、env$/],   // 名字写错的，不把整项连环境里的值一起印出来
  ];
  const run: [object, RegExp][] = [...shared, [{ maxUsd: 1, say: 'Hi.' }, /^run 里没有 maxUsd、say，只有 id、task、.*、limits、group、groupUsd、.*、remember$/], [{ delegate: { route: 'main', most: 2 } }, /delegate 里没有 most，只有 route、parallel$/]];
  for (const [more, why] of run) for (const id of ['new', session]) assert.throws(() => agent.run({ ...spec, ...more, id }), usage(why), JSON.stringify(more));
  const resume: [object, RegExp][] = [...shared, [{ maxUsd: 1, task: 'Hi.' }, /^resume 里没有 maxUsd、task，只有 say、cwd、fence、network、limits、groupUsd、tools、check、mcp$/]];
  for (const [more, why] of resume) assert.throws(() => agent.resume(session, more), usage(why), JSON.stringify(more));
  assert.throws(() => openAgent({ home, config, maxParallel: 2 } as Parameters<typeof openAgent>[0]), usage(/^openAgent 里没有 maxParallel，只有 home、config、parallel$/));
  assert.throws(() => openAgent({ home } as Parameters<typeof openAgent>[0]), usage(/^openAgent 少了 config：配置文件的路径，或者写好的那个对象$/));
  assert.deepEqual([vendor.requests.length, agent.session('new'), await agent.resume(session, { ...quiet, tools }).outcome], [1, null, outcome]);
});

test('L3 外接服务写得不对的，报错说是哪个服务、哪一样、要什么，写了什么一个字不印', async (t) => {
  const { agent, vendor } = stage(t, (await vendorOf(t, [say('Done.')])).config) as any, one = (more: object) => ({ demo: { command: 'x', ...more } }), COMMAND = '外接服务 demo 的 command 要一个字串，是起它的命令，里面没有空字符', ARGS = '外接服务 demo 的 args 要一列字串，里面没有空字符';
  for (const [mcp, why] of [
    [[{ command: 'x', env: { TOKEN: 'hush' } }], '外接服务 mcp 要一个对象：名字、怎么起'], ['hush', '外接服务 mcp 要一个对象：名字、怎么起'], [{ demo: 'hush' }, '外接服务 demo 要一个对象：{ command, args?, env? }'], [{ demo: ['hush'] }, '外接服务 demo 要一个对象：{ command, args?, env? }'],
    [{ demo: { env: { TOKEN: 'hush' } } }, COMMAND], [one({ command: 5, env: { TOKEN: 'hush' } }), COMMAND], [one({ command: '', env: { TOKEN: 'hush' } }), COMMAND], [one({ command: 'hush\0' }), COMMAND],
    [one({ args: 'hush' }), ARGS], [one({ args: ['hush', 5] }), ARGS], [one({ args: ['fine', 'hush\0'] }), ARGS],
    [one({ env: ['TOKEN=hush'] }), '外接服务 demo 的 env 要一个对象：名字、值'], ...[['PORT', 5], ['PORT', 'hush\0'], ['PORT\0', 'hush']].map(([name, value]) => [one({ env: { TOKEN: 'hush', [name!]: value } }), `外接服务 demo 的 env 里，${name} 的值要一个字串，名字和值里都没有空字符`]),
  ] as [object, string][]) assert.throws(() => agent.run({ task: 'Do it.', tools: [], mcp }), (error: Error) => error instanceof UsageError && error.message === why, why);
});

test('F1 F2 L3 围栏、网络只认那几档，外接服务要一个对象：写错的当场报，不照着错的跑', async (t) => {
  const { agent, vendor, outcome: { session } } = await play(t, [say('Done.')], { tools: [], fence: 'workspace' }), odd: [object, RegExp][] = [[{ fence: 'readonly' }, /fence 只能是 workspace、read-only、open，给的是 readonly/], [{ network: 'none' }, /network 只能是 off、local、on，给的是 none/], [{ mcp: null }, /mcp.*要一个对象/], [{ mcp: 'x' }, /mcp.*要一个对象/], [{ mcp: [] }, /mcp.*要一个对象/]];
  for (const [more, why] of odd) for (const open of [() => agent.run({ task: 'Do it.', tools: [], ...more }), () => agent.resume(session, { say: 'More.', ...more })]) assert.throws(open, usage(why), JSON.stringify(more));
  assert.equal(vendor.requests.length, 1);
});

test('D4 E1 自己的工具，名字、参数表写得不对的，开工时当场报，一次模型也不叫', async (t) => {
  const { config, requests } = await vendorOf(t, [say('Done.')]), { agent } = stage(t, config), tool = (more: Partial<Tool>): Tool => ({ name: 'look', description: 'Look.', input: { type: 'object' }, run: () => '', ...more });
  for (const [tools, why] of [
    [[tool({ name: 'look at' })], /工具名 look at 不合规矩/], [[tool({}), tool({})], /有两样工具都叫 look/], [[tool({ input: { type: 'string' } })], /look 的参数表不对：顶层/],
    [[tool({ name: undefined as any })], /工具名 undefined 不合规矩/], [[tool({ run: undefined as any })], /工具 look 没有写 run/], [[tool({ input: undefined as any })], /look 的参数表不对：顶层/], [[tool({ input: { type: 'object', properties: { 'a b': {} } } })], /look 的参数表不对：.*属性名 a b/],
    [[tool({ input: { type: 'object', properties: { a: { type: 'array', items: [{ type: 'string' }] } } } })], /look 的参数表不对：.*properties\/a\/items/], [[tool({ input: { type: 'object', properties: { a: { type: 'string', required: true } } } })], /look 的参数表不对：.*properties\/a\/required/],
    [[tool({ input: { type: 'object', properties: { a: { type: 'strange' } } } })], /look 的参数表不对/], [[tool({ input: { type: 'object', properties: { a: { $ref: '#/$defs/none' } } } })], /look 的参数表不对/],
  ] as [Tool[], RegExp][]) assert.throws(() => agent.run({ task: 'x', tools }), usage(why));
  assert.equal(requests.length, 0);
});

test('用法写错的，parallel、remember、delegate 也当场报；收了场才来读事件的，一读就到头，不干等', async (t) => {
  const { config, requests } = await vendorOf(t, [say('Done.')]), { agent, home } = stage(t, config), spec = { task: 'Do it.', tools: [] };
  for (const parallel of [0, 1.5]) {
    assert.throws(() => openAgent({ home, config, parallel }), usage(/^parallel 要一个大于零的整数/));
    assert.throws(() => agent.run({ ...spec, delegate: { parallel } }), usage(/^delegate\.parallel 要一个大于零的整数/));
  }
  assert.throws(() => agent.run({ ...spec, remember: ' ' }), usage(/remember 是空的/));
  assert.equal(requests.length, 0);
  const run = agent.run(spec);
  await run.outcome;
  for await (const event of run) assert.fail(event.type);
});

test('A7 别的版本写的数据夹，打开时就说，不动它', async (t) => {
  const { agent, home, config } = await play(t, [say('Done.')], { tools: [] }), file = join(home, 'bema.sqlite');
  await agent.close();
  const db = new DatabaseSync(file);
  db.exec('pragma user_version = 999');
  db.close();
  const before = readFileSync(file);
  assert.throws(() => openAgent({ home, config }), usage(/打不开：它是别的版本写的（999/));
  assert.ok(readFileSync(file).equals(before));
});

test('A8 D2 数据夹里的库被写坏了，读也读不了：照样交回 broken，不抛', async (t) => {
  const vendor = await vendorOf(t, [call('spoil', {}), say('Never.')]), { agent, home } = stage(t, vendor.config), file = join(home, 'bema.sqlite');
  const spoil: Tool = { name: 'spoil', description: 'x', input: object, run: () => { writeFileSync(file, Buffer.alloc(100_000, 1)); return 'ok'; } };
  const outcome = await agent.run({ task: 'Do it.', tools: [spoil] }).outcome;
  assert.deepEqual([outcome.ended, outcome.turns, vendor.requests.length], ['broken', 1, 1]);
  assert.match(outcome.why, /数据夹 .* 写不进去/);
  await agent.close();
  rmSync(file);   // 收拾的时候要读它
});

test('C3 空白的话送不进去：题面、插话、接着跑，都当场报', async (t) => {
  const vendor = await vendorOf(t, (seen) => seen.n === 0 ? stalled : say('Done.')), { agent } = stage(t, vendor.config);
  assert.throws(() => agent.run({ task: ' \n', tools: [] }), usage(/空的/));
  const run = agent.run({ task: 'Do it.', tools: [] });
  await until(() => vendor.requests.length === 1);
  assert.throws(() => run.steer(' '), usage(/空的/));
  await run.stop();
  assert.throws(() => agent.resume(run.id, { say: '' }), usage(/空的/));
  assert.equal((await agent.resume(run.id).outcome).ended, 'done');
});

test('H8 会话号只差大小写的，不许开：全文文件会混在一起', async (t) => {
  const { agent } = await play(t, [say('Done.')], { id: 'Job-1', tools: [] });
  assert.throws(() => agent.run({ id: 'job-1', task: 'Do the work.', tools: [] }), usage(/Job-1.*大小写/));
  assert.equal((await agent.run({ id: '_draft', task: 'Do the work.', tools: [] }).outcome).ended, 'done');
});

test('关了以后：run、resume 报用法错，steer 交回 false，再关一次没事', async (t) => {
  const vendor = await vendorOf(t, [stalled]), { agent } = stage(t, vendor.config), run = agent.run({ task: 'Do it.', tools: [] });
  await until(() => vendor.requests.length === 1);
  const closing = agent.close();
  assert.throws(() => agent.run({ task: 'Another.', tools: [] }), usage(/关了/));
  await closing;
  assert.equal((await run.outcome).ended, 'stopped');
  assert.throws(() => agent.resume(run.id), usage(/关了/));
  assert.equal(run.steer('Hello?'), false);
  await agent.close();
});

test('没人读的事件不攒着：读了一个就不再读的，最多留一千件，最后一件总是 end', async (t) => {
  const chatty: Tool = { name: 'chatty', description: 'x', input: object, run: (_, { progress }) => { for (let i = 0; i < 5000; i++) progress(`line ${i}`); return 'ok'; } };
  const vendor = await vendorOf(t, [call('chatty', {}), say('Done.')]), { agent } = stage(t, vendor.config), run = agent.run({ task: 'Do it.', tools: [chatty] });
  const reader = run[Symbol.asyncIterator]();
  assert.equal((await reader.next()).value.type, 'start');
  await run.outcome;
  const rest: Event[] = [];
  for (let got = await reader.next(); !got.done; got = await reader.next()) rest.push(got.value);
  assert.ok(rest.length <= 1000, `攒了 ${rest.length} 件`);
  assert.equal(rest.at(-1)!.type, 'end');
});

test('一口气报了几千件，一直在读的也不会少一头：叫了哪样工具、结果是什么都在；读到一半停下的，加起来也只留一千件', async (t) => {
  const chatty: Tool = { name: 'chatty', description: 'x', input: object, run: (_, { progress }) => { for (let i = 0; i < 900; i++) progress(`line ${i}`); return 'ok'; } };
  const vendor = await vendorOf(t, [{ acts: Array.from({ length: 3 }, () => ({ call: 'chatty', input: {} })) }, { acts: Array.from({ length: 600 }, () => ({ call: 'chatty', input: {} })), stop: 'max_tokens' }, say('Done.')]), { agent } = stage(t, vendor.config);
  const whole = agent.run({ task: 'Do it.', tools: [{ ...chatty, readOnly: true }] }), told: string[] = [];
  for await (const event of whole) if (event.type === 'tool' || event.type === 'result') told.push(`${event.type} ${event.call}`);
  const calls = only(agent.entries(whole.id), 'result').map(({ call }) => call);
  assert.equal(calls.length, 603);
  assert.deepEqual(told.toSorted(), calls.flatMap((call) => [`tool ${call}`, `result ${call}`]).toSorted());
  // 头一批读了一件就停下，等第二批报完了再读
  const slow = await vendorOf(t, [call('chatty', {}), call('chatty', {}), say('Done.')]), run = stage(t, slow.config).agent.run({ task: 'Do it.', tools: [chatty] }), reader = run[Symbol.asyncIterator](), rest: Event[] = [];
  while ((await reader.next()).value.type !== 'output');
  await run.outcome;
  for (let got = await reader.next(); !got.done; got = await reader.next()) rest.push(got.value);
  assert.ok(rest.length <= 1000, `攒了 ${rest.length} 件`);
});

test('Outcome.text 是最后一次回答：截断又接着写的连在一起，中间空了一次、收过场的也算；隔着工具的、人又说了新话的，不连', async (t) => {
  const cut = (text: string): Turn => ({ ...say(text), stop: 'max_tokens' }), peek: Tool = { name: 'peek', description: 'x', input: object, run: () => 'ok' };
  const apart = await play(t, [cut('Here is my plan, step one is to look at the'), call('peek', {}), cut('The answer '), say('is 42.')], { tools: [peek] });
  assert.equal(apart.outcome.text, 'The answer is 42.');
  const torn = await play(t, [{ acts: [{ say: 'Let me look.' }, { call: 'peek', input: {} }], stop: 'max_tokens' }, say('It is 42.')], { tools: [peek] });
  assert.equal(torn.outcome.text, 'It is 42.', '截断的那条里叫了工具的，后面说的是另一段话');
  const over = await play(t, (seen) => /And now/.test(seen.last) ? say('42.') : cut('Once upon a time '), { tools: [] });
  assert.deepEqual([over.outcome.cause, over.outcome.text], ['truncated', 'Once upon a time Once upon a time Once upon a time ']);
  assert.equal((await over.agent.resume(over.outcome.session, { say: 'And now the answer.' }).outcome).text, '42.');
  const blank = await play(t, [cut('Half of '), { acts: [{ think: 'Hm.' }] }, say('the answer.')], { tools: [], check: ({ text }) => text === 'Half of the answer.' ? null : `cut off: ${text}` });
  assert.deepEqual([blank.outcome.ended, blank.outcome.text], ['done', 'Half of the answer.']);
  assert.equal((await play(t, [cut('Here is my '), say('I got half way.')], { tools: [], limits: { turns: 2 } })).outcome.text, 'I got half way.', '说了只剩这一次，它说的是另一段话');
  const parts = await play(t, (seen) => seen.n < 3 ? cut(`Part ${seen.n + 1}. `) : say('The end.'), { tools: [] });
  assert.equal(parts.outcome.cause, 'truncated');
  assert.equal((await parts.agent.resume(parts.outcome.session).outcome).text, 'Part 1. Part 2. Part 3. The end.');
  const hush = (text: string): Turn => ({ acts: [{ say: text }, { call: 'peek', input: {} }] });
  assert.equal((await play(t, [hush('The port is 8080.'), hush('\n\n')], { tools: [peek], limits: { turns: 2 } })).outcome.text, 'The port is 8080.', '只有空白的，等于没有说');
  assert.equal((await play(t, [hush('Half done.'), call('peek', {})], { tools: [peek], limits: { turns: 2 } })).outcome.text, 'Half done.', '最后一次没有说话的，退回前面说过的');
});

test('Outcome.text 人说了新话还没有答的，是空的：不拿上一次的当这一次的', async (t) => {
  const vendor = await vendorOf(t, (seen) => seen.n === 0 ? say('42.') : stalled), { agent } = stage(t, vendor.config), first = await agent.run({ task: 'x', tools: [] }).outcome;
  const again = agent.resume(first.session, { say: 'And now?' });
  await until(() => vendor.requests.length === 2);
  const { ended, text } = await again.stop();
  assert.deepEqual([first.text, ended, text], ['42.', 'stopped', '']);
  const next = await play(t, [say('42.')], { tools: [] }), at = await next.agent.resume(next.outcome.session, { say: 'And now?' }).stop();
  assert.deepEqual([at.ended, at.text], ['stopped', ''], '话还没收进流水就叫停的，也是没有答');
  const late = await vendorOf(t, () => { run.steer('Also y.'); return say('x is done.'); }), over = stage(t, late.config).agent, run = over.run({ task: 'x', tools: [], limits: { turns: 1 } }), half = await run.outcome;
  assert.deepEqual([half.text, /还有 1 句话没有收/.test(half.why)], ['x is done.', true], '最后一次说的照样交：话是说着的时候才来的');
  const mute = await play(t, [say('Half done.')], { tools: [], limits: { turns: 1 } });
  assert.equal((await mute.agent.resume(mute.outcome.session, { limits: { turns: 9 } }).stop()).text, 'Half done.', '没说新话的，还是上一次那段');
});

test('D4 工具交回的不是字，写成标着出错的结果，会话不死', async (t) => {
  const odd = [undefined, null, 42, { stdout: 'x' }, ['x']], tools = odd.map((value, i): Tool => ({ name: `odd${i}`, description: 'x', input: object, run: () => value as any }));
  const { outcome, entries } = await play(t, [{ acts: tools.map(({ name }) => ({ call: name, input: {} })) }, say('Done.')], { tools });
  assert.equal(outcome.ended, 'done');
  for (const { text, error } of only(entries, 'result')) assert.ok(error && /^Error: the tool gave back/.test(text), text);
});

test('D4 工具多交回的字段不进流水：里面是什么、有没有钥匙，都没人看过', async (t) => {
  const { entries } = await play(t, [call('mine', {}), say('Done.')], { tools: [{ name: 'mine', description: 'x', input: object, run: () => ({ text: 'ok', notes: ['hush'], files: 'hush', full: 'hush' }) as any }] });
  assert.doesNotMatch(JSON.stringify(entries), /hush/);
});

test('D9 上次没收的话先收，新的话在后', async (t) => {
  const vendor = await vendorOf(t, (seen) => seen.n === 0 ? stalled : say('Done.')), { agent } = stage(t, vendor.config), run = agent.run({ task: 'Paint the door.', tools: [] });
  await until(() => vendor.requests.length === 1);
  run.steer('Paint it red.');
  assert.match((await run.stop()).why, /还有 1 句话没有收/);
  await agent.resume(run.id, { say: 'No, blue.' }).outcome;
  assert.deepEqual(only(agent.entries(run.id), 'input').map(({ text }) => text), ['Paint the door.', 'Paint it red.', 'No, blue.']);
});

test('G4 叫到一半被杀的，查账时就结清，不用等下一次叫模型', async (t) => {
  const vendor = await vendorOf(t, [stalled]), set = stage(t, vendor.config), child = childOf(t, set, { id: 'cut', task: 'Do it.', tools: [] });
  await until(() => vendor.requests.length === 1);
  child.kill('SIGKILL');
  await once(child, 'exit');
  const [row] = set.agent.cost();
  assert.deepEqual([row?.session, row?.calls], ['cut', 1]);
  assert.ok(row!.usd > 0.03, '照占住的数');
});

test('查会话：按什么时候开的、哪一批挑，照开的先后排', async (t) => {
  const { agent } = stage(t, (await vendorOf(t, [say('Done.')])).config), before = Date.now(), open = (id: string, group: string) => agent.run({ id, task: 'Do it.', tools: [], group }).outcome;
  await open('old', 'a');
  const { startedAt } = agent.session('old')!;
  assert.ok(startedAt >= before && startedAt <= Date.now());
  await sleep(5);
  const since = new Date();
  await open('new', 'a');
  await open('other', 'b');
  const ids = (filter: Parameters<typeof agent.sessions>[0]) => agent.sessions(filter).map(({ id }) => id);
  assert.deepEqual([ids({}), ids({ since }), ids({ group: 'a' }), ids({ since, group: 'a' })], [['old', 'new', 'other'], ['new', 'other'], ['old', 'new'], ['new']]);
  assert.deepEqual(agent.cost({ since }).map(({ session }) => session).toSorted(), ['new', 'other']);
});

test('门面上几处容易漏看的值：工具和核验收到的会话号，每种事件带着的，账上的批和用量，查会话看到的，记忆的来处', async (t) => {
  const ids: string[] = [], tokens = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  const peek: Tool = { name: 'peek', description: 'Look.', input: object, run: (_, { session, progress }) => { ids.push(session); progress('half'); return { text: 'bad', error: true }; } };
  const { agent, outcome, events, entries } = await play(t, [call('peek', { deep: 1 }, 'c1'), say('Done.')], { id: 'one', task: 'Look at it.', tools: [peek], group: 'g', check: ({ session }) => { ids.push(session); return null; } });
  assert.deepEqual([outcome.ended, ids], ['done', ['one', 'one']]);
  const told = events.flatMap((event) => {
    if (event.type === 'start') return [['start', event.resumed]];
    if (event.type === 'tool') return [['tool', event.call, event.input]];
    if (event.type === 'output') return [['output', event.call, event.text]];
    if (event.type === 'result') return [['result', event.call, event.text, event.error]];
    if (event.type === 'end') return [['end', event.outcome.ended]];
    if (event.type === 'usage') { for (const key of ['input', 'cacheRead', 'cacheWrite', 'output'] as const) tokens[key] += event.tokens[key]; return [['usage', event.estimated, event.usd > 0]]; }
    return [];
  });
  assert.deepEqual(told, [['start', false], ['usage', false, true], ['tool', 'c1', { deep: 1 }], ['output', 'c1', 'half'], ['result', 'c1', 'Error: bad', true], ['usage', false, true], ['end', 'done']]);
  const [row] = agent.cost(), { task, route } = agent.session('one')!;
  assert.deepEqual([row!.group, row!.tokens, outcome.tokens], ['g', tokens, tokens]);
  assert.deepEqual([task, route, only(entries, 'end')[0]!.why], ['Look at it.', 'main', outcome.why]);
  agent.memory.add({ text: 'Doors are red.', when: 'painting', scope: 'general', session: 'one' });
  assert.deepEqual(agent.memory.find('doors', 'general').map(({ text, when, scope, session }) => [text, when, scope, session]), [['Doors are red.', 'painting', 'general', 'one']]);
});

test('H6 当前目录没了、读不到的，工作目录写全了的照样开工、照样接着跑', async (t) => {
  const { agent, dir } = stage(t, (await vendorOf(t, [say('Done.')])).config);
  const { mock } = t.mock.method(process, 'cwd', () => { throw new Error('EPERM: process.cwd failed'); });
  const first = await agent.run({ id: 'one', task: 'x', cwd: dir, fence: 'open' }).outcome;
  assert.equal(first.ended, 'done', first.why);
  assert.equal((await agent.resume('one', { say: 'Go on.' }).outcome).ended, 'done');
  assert.throws(() => agent.run({ task: 'x', cwd: 'work' }), /process\.cwd failed/, '对照：相对的，还得问');
  mock.restore();
});

test('A7 几个进程同一刻头一次打开同一个数据夹，都打得开', async (t) => {
  const base = folder(t), code = `import { openBook } from ${JSON.stringify(new URL('../src/book.ts', import.meta.url))};
import { workerData, parentPort } from 'node:worker_threads';
parentPort.postMessage('ready');
await new Promise((done) => parentPort.once('message', done));
for (let i = 0; i < 25; i++) openBook(workerData + '/' + i, true).store.close();
process.exit(0);`;
  const workers = Array.from({ length: 8 }, () => new Worker(new URL(`data:text/javascript,${encodeURIComponent(code)}`), { workerData: base }));
  const over = Promise.all(workers.map(async (worker) => { const [code] = await once(worker, 'exit'); assert.equal(code, 0); }));
  await Promise.all(workers.map((worker) => once(worker, 'message')));
  for (const worker of workers) worker.postMessage('go');
  await over;
});
