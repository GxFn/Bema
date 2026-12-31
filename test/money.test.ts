// 钱（契约 G）。
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { ServerResponse } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { openAgent, type Price, type Resume, type Run, type SessionSpec, type Tool } from '../src/index.ts';
import { Gate } from '../src/loop/gate.ts';
import { Live } from '../src/loop/live.ts';
import { hold } from '../src/loop/money.ts';
import { Store } from '../src/store/index.ts';
import { loadConfig } from '../src/vendor/index.ts';
import { call, childOf, folder, head, MODEL, only, rawVendor, say, SPARE, stage, tail, until, usd, use, vendorOf, words, type Seen, type Turn } from './help.ts';

const rowsOf = (home: string, sql: string) => { const db = new DatabaseSync(join(home, 'bema.sqlite')); try { return db.prepare(sql).all() as Record<string, number>[]; } finally { db.close(); } };
const calls = (home: string) => rowsOf(home, 'select * from calls order by id');
const dear: Price[] = [{ input: 1.32, cacheRead: 0.044, cacheWrite: 1.32, output: 3.96 }];
const peek: Tool = { name: 'peek', description: 'x', input: { type: 'object' }, run: () => 'ok' };

test('G2 上一次说的话还没有送过，照没进缓存的价占：缓存次次全中，花的就不超过占的，也不超过上限', async (t) => {
  // 一家读便宜、写不加价；一家写缓存还要加价
  const cases: [number, Price][] = [...[0.06, 0.1].map((limit): [number, Price] => [limit, { input: 0.3, cacheRead: 0.006, cacheWrite: 0.3, output: 1.2 }]), [1.2, { input: 5, cacheRead: 0.5, cacheWrite: 6.25, output: 25 }]];
  for (const [limit, tier] of cases) {
    let sent = 0, last = 0;
    // 照真的厂商那样报：上一次送过的全是缓存读，上一次说的和新的结果是新添的，三个字节算一个 token。头两次都说得很长
    const vendor = await rawVendor(t, (body, n) => {
      const fresh = n === 0 ? 1000 : last + Math.ceil(JSON.stringify(body.messages.at(-1)).length / 3), out = n === 0 ? 30_000 : body.max_tokens - 1, writes = tier.cacheWrite > tier.input;
      const usage = { input_tokens: writes ? 0 : fresh, cache_creation_input_tokens: writes ? fresh : 0, cache_read_input_tokens: sent, output_tokens: 1 };
      sent += fresh;
      last = out;
      return [head(usage), ...(n < 2 ? use(0, `c${n}`, 'peek', '{}') : words(0, 'Out of money.')), ...tail(n < 2 ? 'tool_use' : 'end_turn', { output_tokens: out })];
    });
    vendor.config.models[MODEL]!.usd = [tier];
    const { home, agent } = stage(t, vendor.config);
    const { usd } = await agent.run({ task: 'Do it.', tools: [{ name: 'peek', description: 'x', input: { type: 'object' }, run: () => 'ok' }], limits: { usd: limit } }).outcome;
    assert.ok(calls(home).length >= 2, '至少叫过两次：头一次还没有上一次说的话');
    for (const { id, likely, usd } of calls(home)) assert.ok(usd! <= likely!, `第 ${id} 次占了 ${likely}，花了 ${usd}`);
    // 占钱以后才有的那条结果，和“只剩这一次”那句话，占的时候算不到：一两百个 token
    assert.ok(usd <= limit + 200 * Math.max(tier.input, tier.cacheWrite) / 1e6, `上限 ${limit}，花了 ${usd}`);
  }
});

test('G2 一批那一层照最坏的占：字节就是 token、一次缓存都没中、次次写满，花的也不超过占的，合起来一分不超', async (t) => {
  // 最狠的厂商：它读到的每个字节算一个 token，每块外面的框算八个；带着工具，自己再加一段看不见的说明（Claude 的文档写着 285 到 675 个）
  const read = ({ system, tools, messages }: any) => [...system, ...messages.flatMap(({ content }: any) => content)].reduce((sum, { type, text, name, input, content }) => sum + 8 + Buffer.byteLength(type === 'tool_use' ? name + JSON.stringify(input) : type === 'tool_result' ? content[0].text : text),
    675 + Buffer.byteLength(JSON.stringify(tools.map(({ name, description, input_schema }: any) => [name, description, input_schema]))));
  // 写满：断在半路的参数，送回去要包一层、引号和反斜杠再转义一遍
  const torn = (n: number, most: number) => `{"text":"${n}${'\\"\\\\'.repeat(most)}`.slice(0, most), numbers = (n: number, most: number) => `{"list":[${n},${Array(Math.floor((most - 20) / 2)).fill('1').join()}]}`;
  const low: Price = { input: 0.1, cacheRead: 0.01, cacheWrite: 0.125, output: 0.5 }, high: Price = { input: 0.5, cacheRead: 0.05, cacheWrite: 0.625, output: 2.5 };
  // 写缓存加价的；越长越贵的；越长越便宜的，字又没有那么密：照字节算是后一档，真的落在前一档
  const cases: [Price[], perToken?: number][] = [[usd], [[{ input: 5, cacheRead: 0.5, cacheWrite: 6.25, output: 25 }]], [[{ upTo: 3000, ...low }, high]], [[{ upTo: 45_000, ...high }, low], 3]];
  for (const [prices, perToken = 1] of cases) {
    const vendor = await rawVendor(t, (body, n) => {
      const cut = n % 2 === 0, raw = (cut ? torn : numbers)(n, body.max_tokens - 4), all = Math.ceil(read(body) / perToken), writes = prices[0]!.cacheWrite > prices[0]!.input;
      return [head({ input_tokens: writes ? 0 : all, cache_creation_input_tokens: writes ? all : 0, output_tokens: 1 }), ...use(0, `c${n}`, 'keep', raw), ...tail(cut ? 'max_tokens' : 'tool_use', { output_tokens: 4 + raw.length })];
    });
    vendor.config.models[MODEL] = { vendor: 'fake', window: 10_000_000, maxOutput: 32_000, compactAt: 5_000_000, usd: prices };
    const { home, agent } = stage(t, vendor.config), groupUsd = 8 * 32_000 * Math.max(...prices.map(({ output }) => output)) / 1e6;
    const outcome = await agent.run({ task: 'Do it.', system: 'x', tools: [{ name: 'keep', description: 'x', input: { type: 'object' }, run: () => 'ok' }], group: 'all', groupUsd }).outcome, rows = calls(home);
    assert.deepEqual([outcome.ended, outcome.cause], ['limit', 'group']);
    assert.ok(rows.length > 3, `只叫了 ${rows.length} 次`);
    for (const { id, worst, usd } of rows) assert.ok(usd! <= worst! + 1e-12, `第 ${id} 次占了 ${worst}，花了 ${usd}`);
    assert.ok(outcome.usd <= groupUsd, `上限 ${groupUsd}，花了 ${outcome.usd}`);
  }
});

test('G2 C8 厂商有时候不报读了多少，或者一次都不报：没报的那些照字节算，不拿估的数当真，一批的上限照样一分不超', async (t) => {
  for (const every of [Infinity, 3]) {
    // 一个字节一个 token；隔几次才报一次
    const read = ({ system, tools, messages }: any) => Buffer.byteLength(JSON.stringify([system, tools, messages])), real: number[] = [], [{ input, output }] = usd as [Price];
    const vendor = await rawVendor(t, (body, n) => { real.push((read(body) * input + body.max_tokens * output) / 1e6); return [head({ input_tokens: n % every === 1 ? read(body) : 0, output_tokens: 0 }), ...use(0, `c${n}`, 'echo', '{}'), ...tail('tool_use', { output_tokens: body.max_tokens })]; });
    vendor.config.models[MODEL]!.maxOutput = 2000;
    const { home, agent } = stage(t, vendor.config), { ended, cause } = await agent.run({ task: 'Do it.', tools: [{ name: 'echo', description: 'x', limit: 100_000, input: { type: 'object' }, run: () => '1 2 3 4 5 '.repeat(4000) }], group: 'all', groupUsd: 0.2 }).outcome;
    assert.deepEqual([ended, cause], ['limit', 'group']);
    assert.ok(real.length > 3 && real.reduce((sum, one) => sum + one, 0) <= 0.2, `${real.length} 次，$${real.reduce((sum, one) => sum + one, 0)}`);
    for (const [i, { worst }] of calls(home).entries()) assert.ok(real[i]! <= worst!, `第 ${i} 次占了 ${worst}，花了 ${real[i]}`);
  }
});

test('G2 B1 工具很多的，照送出去的样子数字节：一个字节一个 token，花的也不超过占的', async (t) => {
  const vendor = await rawVendor(t, ({ system, tools, messages, max_tokens }) => [head({ input_tokens: Buffer.byteLength(JSON.stringify([system, tools, messages])) }), ...words(0, 'ok'), ...tail('end_turn', { output_tokens: max_tokens })]);
  const { agent, home } = stage(t, vendor.config), { ended, usd } = await agent.run({ task: 'Do it.', tools: Array.from({ length: 100 }, (_, i) => ({ ...peek, name: `t${i}` })), group: 'all', groupUsd: 0.02 }).outcome, [row] = calls(home);
  assert.deepEqual([ended, vendor.bodies.length, vendor.bodies[0].tools.length], ['done', 1, 100]);
  assert.ok(usd <= 0.02 && row!.usd! <= row!.worst!, `占了 ${row!.worst}，花了 ${usd}`);
});

test('G2 看还剩多少和占住是一件事：看过了还没占下的那一刻，别的进程写不进来', async (t) => {
  const { config } = await vendorOf(t, []), home = folder(t), store = new Store(home, true), other = new DatabaseSync(join(home, 'bema.sqlite'), { timeout: 0 }), look = store.takenBy.bind(store);
  t.after(() => { other.close(); store.close(); });
  store.create({ id: 'one', parent: null, group: 'all', spec: { route: 'main', limits: {} } });
  store.setCap('all', 'one', 1);
  store.takenBy = (group) => { const seen = look(group); assert.throws(() => other.exec('begin immediate'), /locked/); return seen; };
  assert.equal(typeof await hold(new Live({ store, setup: loadConfig(config), unsure: new Map(), gate: new Gate(1) }, 'one'), { purpose: 'turn', size: { sent: 0, said: 0, fresh: 100 }, last: false }, new AbortController().signal), 'object');
  assert.deepEqual([look('all').flying, calls(home).length], [1, 1]);
});

test('B2 等别人结清的那一段，不算在等厂商的耐心里', async (t) => {
  let refused = false;
  const vendor = await vendorOf(t, (seen) => /slow/.test(seen.first) ? { ...say('word '.repeat(80)), trouble: { drip: 3 } } : refused ? say('Done.') : (refused = true, { acts: [], trouble: { status: 529, headers: { 'retry-after': '0.2' } } }));
  // 一批只够一个人叫：第二个要等头一个说完，等的比耐心还久
  const { agent } = stage(t, { ...vendor.config, patience: { busy: 1 } }), group = { group: 'all', groupUsd: 0.045, tools: [] };
  const slow = agent.run({ ...group, task: 'slow' });
  while (vendor.requests.length === 0) await new Promise((done) => setTimeout(done, 10));
  const at = Date.now(), next = await agent.run({ ...group, task: 'next' }).outcome;
  assert.ok(Date.now() - at > 1000, `只等了 ${Date.now() - at} 毫秒，没有试到`);
  assert.deepEqual([(await slow.outcome).ended, next.ended, next.why], ['done', 'done', '做完了']);
});

test('G1 一批合着算：昨天花的、别的进程花的，都占着同一个上限；别的批、没写批的，两不相干', async (t) => {
  // 答一次一千进八千出，0.0099 美元。上限够三次多一点
  const vendor = await vendorOf(t, () => ({ ...say('Done.'), tokens: { input: 1000, output: 8000 } })), set = stage(t, vendor.config), groupUsd = 0.032, one = { task: 'Do it.', tools: [] };
  const most = async (more: object) => { const { ended } = await set.agent.run({ ...one, ...more }).outcome; assert.equal(ended, 'done'); return vendor.requests.at(-1)!.body.max_tokens as number; };
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() - 26 * 3_600_000 });
  assert.ok(await most({ group: 'all', groupUsd }) > 24_000);
  t.mock.timers.reset();
  const child = childOf(t, set, { ...one, group: 'all', groupUsd });
  await once(child, 'exit');
  assert.equal(vendor.requests.length, 2);
  const third = await most({ group: 'all', groupUsd });
  assert.ok(third >= 8000 && third < 11_000, `前两次花掉 0.0198，第三次最多许它输出 ${third}`);
  for (const other of [{}, { group: 'other', groupUsd }]) assert.ok(await most(other) > 24_000);
  const { ended, cause } = await set.agent.run({ ...one, group: 'all', groupUsd }).outcome;
  assert.deepEqual([ended, cause, vendor.requests.length], ['limit', 'group', 5]);
  assert.ok(Math.abs(set.agent.cost({ group: 'all' }).reduce((sum, { usd }) => sum + usd, 0) - 0.0297) < 1e-9);
});

test('G1 一批的上限存在库里：没写的照库里的，派出去的也是；写了的就改成它，记下从几改到几；到了顶的，有人放宽过就接得上', async (t) => {
  // 答一次 0.0099 美元；还剩一次的零头都不到，就叫不成
  const vendor = await vendorOf(t, (seen) => ({ ...(/Split/.test(seen.first) && seen.turn === 0 ? call('delegate', { tasks: ['Piece.'] }) : say('Done.')), tokens: { input: 1000, output: 8000 } })), { agent, home } = stage(t, vendor.config), one = { task: 'Do it.', tools: [], group: 'all' };
  const run = async (more = {}) => { const { session, ended, cause } = await agent.run({ ...one, ...more }).outcome; return { session, how: [ended, cause, vendor.requests.length] }; };
  assert.deepEqual((await run()).how, ['done', undefined, 1]);
  assert.equal(vendor.requests[0]!.body.max_tokens, 32_000, '没有人写过，不设上限');
  const first = await run({ groupUsd: 0.025 }), short = await run();
  assert.deepEqual([first.how, short.how], [['done', undefined, 2], ['limit', 'group', 2]]);
  assert.throws(() => agent.resume(short.session), /group 的上限到了顶（0.025）/);
  assert.throws(() => agent.resume(short.session, { groupUsd: 0.02 }), /要给一个更高的/);
  const wider = await run({ groupUsd: 0.065 });
  assert.deepEqual([wider.how, (await agent.resume(short.session).outcome).ended, vendor.requests.length], [['done', undefined, 3], 'done', 4]);
  // 派出去的没有自己的上限，也受它管：还剩 0.0254，上级、下级各一次就不够了
  const { ended, cause } = await agent.run({ ...one, task: 'Split it.', delegate: {}, groupUsd: 0.065 }).outcome;
  assert.deepEqual([ended, cause, vendor.requests.length], ['limit', 'group', 6]);
  assert.deepEqual(rowsOf(home, 'select grp, session, was, usd from groups').map((row) => ({ ...row })), [{ grp: 'all', session: first.session, was: null, usd: 0.025 }, { grp: 'all', session: wider.session, was: 0.025, usd: 0.065 }], '一样的不多记');
  assert.deepEqual([first, short, wider].map(({ session }) => agent.session(session)!.groupUsd), [0.025, undefined, 0.065], '开会话时写了多少，记在它那一行');
});

test('G1 H7 时钟往回拨过，一批到了顶的照样接得上：改上限和收场谁先谁后，不看时间；到顶的时候写明花了多少、怎么算的', async (t) => {
  const { config } = await vendorOf(t, () => ({ ...say('Done.'), tokens: { input: 1000, output: 8000 } })), { agent } = stage(t, config), one = { task: 'Do it.', tools: [], group: 'all' }, now = Date.now;
  assert.equal((await agent.run({ ...one, groupUsd: 0.015 }).outcome).ended, 'done');
  t.mock.method(Date, 'now', () => now() - 3_600_000);
  const { session, ended, cause, why } = await agent.run(one).outcome;
  assert.deepEqual([ended, cause], ['limit', 'group']);
  assert.match(why, /花了 \$0\.0099，.*合 \$0\.0099，.*上限 \$0\.015$/);
  assert.throws(() => agent.resume(session, { groupUsd: 0.015 }), /更高/);
  assert.equal((await agent.resume(session, { groupUsd: 0.5 }).outcome).ended, 'done');
});

test('G1 上限是算出来的，带着一长串尾巴：用到八成的提醒、新一章的开头、why、接着跑的报错里，都最多印四位小数', async (t) => {
  const [cap, higher] = [0.1 - 3.6e-16, 0.2 - 3.6e-16], tools = [peek], spent = (output: number) => ({ ...call('peek', {}), tokens: { input: 1000, output } });
  assert.deepEqual([`${cap}`, `${higher}`], ['0.09999999999999964', '0.19999999999999965']);
  const note = say(['Goal', 'Findings', 'Changes', 'Unfinished', 'Next'].map((head) => `## ${head}\nx`).join('\n')), vendor = await vendorOf(t, (seen) => /Write the handover/.test(seen.last) ? note : [spent(68_000), spent(14_000)][seen.n] ?? say('Done.'));   // 头一次花到八成二，第二次只剩一点零头
  Object.assign(vendor.config.models[MODEL]!, { maxOutput: 1000, usd: [{ input: 0.03, cacheRead: 0.0006, cacheWrite: 0.03, output: 1.2 }] });
  const { agent } = stage(t, vendor.config), { session, cause, why } = await agent.run({ task: 'Do it.', tools, limits: { usd: cap } }).outcome;
  assert.match(vendor.requests[1]!.last, /^80% of the money for this session \(\$0\.1\) is used\./m);
  assert.deepEqual([cause, /；现在的上限 \$0\.1$/.test(why)], ['usd', true], why);
  assert.throws(() => agent.resume(session, { tools }), /usd 的上限到了顶（0\.1）/);
  const later = await agent.resume(session, { tools, limits: { usd: higher }, network: 'off' }).outcome;   // 换了围栏，开新的一章
  assert.match(vendor.requests.at(-1)!.last, /Money left for this session: \$0\.10 of \$0\.2$/m);
  const group = await agent.run({ task: 'Do it.', tools: [], group: 'all', groupUsd: cap / 100 }).outcome;
  assert.deepEqual([later.ended, group.cause, /；现在的上限 \$0\.001$/.test(group.why)], ['done', 'group', true], group.why);
  assert.deepEqual(vendor.requests.filter(({ raw }) => /\d\.\d{5}/.test(raw)), []);
});

test('B6 G2 厂商答完了却没有报用量，或者报的是零：照送的和答的长度估，标成估的，一批的上限照样管得住', async (t) => {
  for (const [name, first, last] of [['两处都没有', undefined, undefined], ['都报零', { input_tokens: 0, output_tokens: 0 }, { output_tokens: 0 }], ['只报了输入', { input_tokens: 900, output_tokens: 1 }, undefined], ['只报了输出', undefined, { output_tokens: 10_000 }]] as const) {
    const { config } = await rawVendor(t, () => [head(first as object), ...words(0, 'word '.repeat(4000)), ...tail('end_turn', last as object)]), { agent, home } = stage(t, config), ends: string[] = [];
    for (let i = 0; i < 4; i++) ends.push((await agent.run({ task: 'x', tools: [], group: 'all', groupUsd: 0.05 }).outcome).ended);
    assert.deepEqual(ends, ['done', 'done', 'limit', 'limit'], name);
    for (const row of rowsOf(home, 'select estimated, input, output from calls')) assert.ok(row.estimated === 1 && row.output! >= 8000 && row.output! <= 10_000 && (name === '只报了输入' ? row.input === 900 : row.input! > 100 && row.input! < 2000), `${name}：${JSON.stringify(row)}`);
  }
});

test('G2 开始答了又断的，一批那一层照占住的算：断在不交出来的思考里，收到的几乎是零，花掉的可能是写满', async (t) => {
  const vendor = await rawVendor(t, () => [head({ input_tokens: 1000, output_tokens: 1 })], (response) => { setTimeout(() => response.destroy(), 20); });
  const { agent, home } = stage(t, { ...vendor.config, patience: { busy: 30 } }), one = { task: 'Do it.', tools: [], group: 'all', groupUsd: 0.1 }, { ended, cause, usd } = await agent.run(one).outcome;
  const rows = calls(home), most = vendor.bodies.map((body) => body.max_tokens as number);
  assert.deepEqual([ended, cause, rows.length === most.length, rows.every(({ estimated }) => estimated === 1)], ['limit', 'group', true, true]);
  assert.ok(most.length >= 2 && most.reduce((sum, n) => sum + n * 1.2 / 1e6, 0) <= 0.1, `每次都写满的话，花掉 ${most.reduce((sum, n) => sum + n * 1.2 / 1e6, 0)}`);
  assert.ok(usd < 0.002, `会话自己的账照估的记：${usd}`);
});

test('B6 G2 报了输出、没有说完就断了的，报的不作数：照收到的正文估，标成估的，一批那一层照占住的算', async (t) => {
  const vendor = await rawVendor(t, () => [head({ input_tokens: 9 }), ...words(0, 'x'.repeat(100)), tail('end_turn', { output_tokens: 2 })[0]!]), { agent, home } = stage(t, { ...vendor.config, patience: { busy: 0 } });
  assert.equal((await agent.run({ task: 'Do it.', tools: [], group: 'all', groupUsd: 0.1 }).outcome).ended, 'vendor');
  const [row] = calls(home), store = new Store(home, true);
  t.after(() => store.close());
  assert.deepEqual([calls(home).length, row!.estimated, row!.input, row!.output, store.takenBy('all').usd], [1, 1, 9, 50, row!.worst]);
});

test('G3 一批的钱不够写满的，先把最大输出收小；八千都占不下，也没有别人在路上，当场收场，不给最后一次', async (t) => {
  const vendor = await vendorOf(t, (seen) => ({ ...call('peek', { n: seen.n }), tokens: { input: 1000, output: 5000 } })), { agent } = stage(t, vendor.config);
  const outcome = await agent.run({ task: 'Do it.', tools: [peek], group: 'all', groupUsd: 0.05 }).outcome, asked = vendor.requests.map(({ body }) => body.max_tokens as number);
  assert.deepEqual([outcome.ended, outcome.cause], ['limit', 'group']);
  assert.equal(asked[0], 32_000);
  assert.ok(asked.length > 3 && asked.every((most, i) => most >= 8000 && (i === 0 || most <= asked[i - 1]!)) && asked.at(-1)! < 20_000, asked.join());
  assert.deepEqual(only(agent.entries(outcome.session), 'input').map(({ from }) => from), ['user'], '没有“只剩这一次”');
  assert.equal(only(agent.entries(outcome.session), 'result').length, asked.length, '最后一次叫的工具也跑了：它不知道自己是最后一次');
  assert.ok(0.05 - outcome.usd < 8000 * 1.2 / 1e6 + 0.0025, `还剩 ${0.05 - outcome.usd}，够的时候不许收`);
});

/** why 里写的：用这个模型走一步，哪一层的上限至少要多少，现在是多少。一层只许说一个数 */
const least = (why: string, model: string, cap: number, whose = '会话') => {
  const said = [...why.matchAll(new RegExp(`${whose}的上限至少要 \\$(\\d+\\.\\d{4})；现在的上限 \\$(\\d+(?:\\.\\d+)?)`, 'g'))];
  assert.deepEqual(said.map(([, , now]) => Number(now)), [cap], why);
  assert.ok(why.includes(`用 ${model} 走一步，${whose}的上限`), why);
  return Number(said[0]![1]);
};
/** 开一家，一趟趟跑：每趟怎么收的场，头一次来问的是走一步，还是“只剩这一次”。还有钱就叫 peek，答 step；只剩这一次了答 final */
const steps = async (t: TestContext, model: string, price: Price[], tool: Tool, step: Turn, final: Turn) => {
  const last = ({ last }: Seen) => /This is your last reply/.test(last), vendor = await vendorOf(t, (seen) => last(seen) ? final : step), { agent } = stage(t, { ...vendor.config, models: { [model]: { ...vendor.config.models[model]!, usd: price } }, routes: { main: [{ model, effort: 'high' }] } });
  const go = async (run: Run) => { const asked = vendor.requests.length, outcome = await run.outcome, first = vendor.requests[asked]; return { ...outcome, first: !first ? '没有叫' : last(first) ? '最后一次' : '走了一步' }; };
  return { run: (spec: Partial<SessionSpec>) => go(agent.run({ task: `Do it. ${'Take your time. '.repeat(1000)}`, tools: [tool], ...spec })), resume: (id: string, more: Resume) => go(agent.resume(id, { tools: [tool], ...more })) };
};
test('G3 钱的上限小得一步也做不了，不是用法错，收 limit：why 写明用这个模型走一步，上限至少要多少，现在是多少。照它说的给，从头开、接着跑都真走得动；少一点就不行', async (t) => {
  for (const [model, price] of [[MODEL, usd], [SPARE, dear]] as const) {
    const { run, resume } = await steps(t, model, price, peek, call('peek', {}), say('Out of money.'));
    const poor = await run({ limits: { usd: 0.01 } }), cap = least(poor.why, model, 0.01);
    assert.deepEqual([poor.ended, poor.cause, poor.first, poor.turns], ['limit', 'usd', '最后一次', 1]);
    assert.deepEqual([(await run({ limits: { usd: cap } })).first, (await run({ limits: { usd: cap * 0.98 } })).first], ['走了一步', '最后一次']);
    assert.equal((await resume(poor.session, { limits: { usd: cap }, say: 'Go on, and look at every one of them before you answer.' })).first, '走了一步');
    // 一批的：一次也没有叫
    const group = await run({ group: 'few', groupUsd: 0.005 }), whole = least(group.why, model, 0.005, '这一批');
    assert.deepEqual([group.ended, group.cause, group.first], ['limit', 'group', '没有叫']);
    // 数里留着接着跑时要添的：照着给，添一千个字节的话也走得动，全是引号、送出去翻一倍的也一样；那一点不给，就不行
    const [few, enough] = [await resume(group.session, { groupUsd: whole - 3000 * price[0]!.input / 1e6 }), await resume(group.session, { groupUsd: whole, say: '"'.repeat(1000) })];
    assert.deepEqual([few.first, enough.first], ['没有叫', '走了一步']);
    assert.equal((await run({ group: 'more', groupUsd: whole })).first, '走了一步');
  }
});

test('G2 不要钱的模型，一批的、会话的钱正好用完了，也照样叫得成', async (t) => {
  const vendor = await vendorOf(t, (seen) => say(/Write the handover/.test(seen.last) ? '## Goal\nx\n## Findings\nx\n## Changes\nx\n## Unfinished\nx\n## Next\nx' : 'Done.')), { config } = vendor, base = folder(t), free = { ...config, models: { ...config.models, [SPARE]: { ...config.models[MODEL]!, usd: [{ input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }] } }, routes: { ...config.routes, free: [{ model: SPARE, effort: 'high' as const }] } }, { agent, home } = stage(t, free, base);
  const first = await agent.run({ task: 'Do it.', tools: [], group: 'all' }).outcome, one = { task: 'Do it.', tools: [], route: 'free' };
  assert.ok(first.usd > 0);
  assert.deepEqual([(await agent.run({ ...one, group: 'all', groupUsd: first.usd }).outcome).ended, calls(home).at(-1)!.output! > 0], ['done', true]);
  // 会话那一层：花掉的正好是上限，配置里这条路由改成了不要钱的
  const { agent: later } = stage(t, { ...free, routes: { main: free.routes.free } }, base), asked = vendor.requests.length;
  const { ended, usd, why } = await later.resume(first.session, { say: 'More.', limits: { usd: first.usd } }).outcome, most = vendor.requests.slice(asked).map(({ body }) => body.max_tokens);
  assert.deepEqual([ended, usd, most.length > 0 && most.every((n) => n! >= 8000)], ['done', first.usd, true], `${why} ${most}`);
});

test('G3 最后一次正赶上一批的钱也不够：why 里两样都说。只给那一样更高的，一接上又停；两样都照着给，就走得动', async (t) => {
  for (const [what, limits] of [['usd', { usd: 0.025 }], ['turns', { turns: 2 }]] as const) {
    // 头一次花掉 0.0099：一批的剩不到一次，会话的只够最后一次
    const vendor = await vendorOf(t, (seen) => seen.n === 0 ? { ...call('peek', {}), tokens: { input: 1000, output: 8000 } } : say('Done.')), { agent } = stage(t, vendor.config);
    const { ended, cause, why, session } = await agent.run({ task: 'Do it.', tools: [peek], group: 'all', groupUsd: 0.0195, limits }).outcome;
    assert.deepEqual([ended, cause, vendor.requests.length], ['limit', what, 1], why);
    const groupUsd = least(why, MODEL, 0.0195, '这一批'), higher = what === 'usd' ? { usd: least(why, MODEL, 0.025) } : { turns: 9 };
    const again = await agent.resume(session, { tools: [peek], limits: higher, groupUsd }).outcome;
    assert.deepEqual([again.ended, vendor.requests.length], ['done', 2], again.why);
  }
});

test('G3 H7 钱中途到了顶，why 里说的数也接得下去：花了不少的，一接上又要提醒它用到八成；估的比真的多的，说的也比现在的上限高', async (t) => {
  const cases: [number, Price[], string, Turn, Turn][] = [[0.5, dear, 'ok', { ...call('peek', {}), tokens: { output: 20_000 } }, say('Out of money.')], [0.025, usd, 'x'.repeat(30_000), call('peek', {}), { ...say('Out of money.'), tokens: { input: 1000, output: 10 } }]];
  for (const [cap, price, shown, step, final] of cases) {
    const { run, resume } = await steps(t, MODEL, price, { ...peek, run: () => shown }, step, final), spent = await run({ limits: { usd: cap } }), more = least(spent.why, MODEL, cap);
    assert.deepEqual([spent.first, spent.cause, more > cap], ['走了一步', 'usd', true]);
    assert.equal((await resume(spent.session, { limits: { usd: more } })).first, '走了一步', `${cap} ${more}`);
  }
});

test('G3 别的调用在路上的，等它结清再看，不收场；等的时候听得见叫停，看得见时间到了', async (t) => {
  let open = () => {};
  const gate = new Promise<void>((done) => { open = done; }), vendor = await vendorOf(t, async (seen) => { if (/slow/.test(seen.first)) await gate; return { ...say(`Answer to ${/slow|plain|late/.exec(seen.first)}.`), tokens: { input: 1000, output: 1000 } }; });
  // 头一个占去一多半，剩下的不够第二个
  const { agent } = stage(t, vendor.config), run = (task: string, limits = {}) => agent.run({ task, tools: [], group: 'all', groupUsd: 0.045, limits });
  const slow = run('slow');
  await until(() => vendor.requests.length === 1);
  const plain = run('plain'), late = run('late', { minutes: 0.5 / 60 }), stopped = run('stopped'), told = () => only(agent.entries(late.id), 'input').some(({ last }) => last);
  await until(told);
  const at = Date.now();
  assert.equal((await stopped.stop()).ended, 'stopped');
  assert.ok(Date.now() - at < 1000);
  assert.equal(vendor.requests.length, 1, '一个都没有叫');
  open();
  const ends = await Promise.all([slow, plain, late].map(({ outcome }) => outcome));
  assert.deepEqual(ends.map(({ ended, cause, text }) => [ended, cause, text]), [['done', undefined, 'Answer to slow.'], ['done', undefined, 'Answer to plain.'], ['limit', 'minutes', 'Answer to late.']]);
});

test('G4 占着钱的进程被强杀，在等的人替它结清，照占住的数，不会一直等', { timeout: 20_000 }, async (t) => {
  const vendor = await vendorOf(t, [{ ...say('Never.'), trouble: { stallAfter: 0 } }, say('Done.')]), set = stage(t, vendor.config), one = { tools: [], group: 'all', groupUsd: 0.045 };
  const child = childOf(t, set, { ...one, id: 'cut', task: 'Do it.' });
  await until(() => vendor.requests.length === 1);
  const waiting = set.agent.run({ ...one, id: 'waiting', task: 'Next.', limits: { minutes: 1 } });
  await until(() => rowsOf(set.home, "select 1 from sessions where id = 'waiting' and opening is not null").length);
  const [held] = calls(set.home);
  child.kill('SIGKILL');
  await once(child, 'exit');
  const at = Date.now(), { ended, cause } = await waiting.outcome, rows = calls(set.home);
  assert.ok(Date.now() - at < 3000);
  // 它花了多少没有人知道，一批那一层按最坏的算：剩下的不够再叫一次。记在账上的是多半要花的那个数
  assert.deepEqual([ended, cause, rows.length], ['limit', 'group', 1]);
  assert.deepEqual([held!.settled, held!.usd, rows[0]!.usd, rows[0]!.estimated, rows[0]!.error], [null, null, held!.likely, 1, '叫它的进程没了']);
});

test('G5 设了钱的上限，会话的、一批的都算，路由里有一行没有价就不许开工；都没设的许用，花的记零', async (t) => {
  const vendor = await vendorOf(t, [say('Done.')]), { config } = vendor, { usd: _, ...free } = config.models[MODEL]!, spare = { model: 'free', effort: 'high' } as const;
  const { agent } = stage(t, { ...config, models: { ...config.models, free }, routes: { main: [...config.routes.main!, spare], free: [spare] } }), one = { task: 'Do it.', tools: [] };
  for (const capped of [{ limits: { usd: 1 } }, { group: 'all', groupUsd: 1 }]) assert.throws(() => agent.run({ ...one, ...capped }), /模型 free 没有写价/);
  assert.deepEqual([agent.sessions().length, vendor.requests.length], [0, 0]);
  const { ended, usd } = await agent.run({ ...one, route: 'free' }).outcome;
  assert.deepEqual([ended, usd, vendor.requests.length], ['done', 0, 1]);
});

test('G2 价写成零的模型，带着上限照样跑，最大输出不收小', async (t) => {
  const vendor = await vendorOf(t, [say('Done.')]);
  vendor.config.models[MODEL]!.usd = [{ input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }];
  const { ended, usd } = await stage(t, vendor.config).agent.run({ task: 'Do it.', tools: [], limits: { usd: 0.01 }, group: 'all', groupUsd: 0.01 }).outcome;
  assert.deepEqual([ended, usd, vendor.requests[0]!.body.max_tokens], ['done', 0, 32_000]);
});

test('G5 没有写价的先开了工，一批后来才有的上限：不再叫了，写明是因为没有写价', async (t) => {
  let open = () => {};
  const opened = new Promise<void>((done) => { open = done; }), vendor = await vendorOf(t, (seen) => seen.first.includes('Free') && seen.turn === 0 ? call('gate', {}) : say('Done.')), { usd: _, ...free } = vendor.config.models[MODEL]!;
  const config = { ...vendor.config, models: { ...vendor.config.models, free: { ...free, as: MODEL } }, routes: { ...vendor.config.routes, free: [{ model: 'free', effort: 'high' as const }] } }, { agent, home } = stage(t, config);
  const tools = [{ ...peek, name: 'gate', run: async () => { await opened; return 'ok'; } }], early = agent.run({ task: 'Free.', route: 'free', group: 'all', tools });
  await until(() => vendor.requests.length === 1);
  await agent.run({ task: 'Priced.', group: 'all', groupUsd: 0.1 + 0.2, tools: [] }).outcome;
  open();
  const { session, ended, cause, why, usd } = await early.outcome;
  assert.deepEqual([ended, cause, usd, vendor.requests.length], ['limit', 'group', 0, 2]);
  assert.match(why, /这一批后来有了上限 \$0\.3，可是模型 free 没有写价/);
  // 要接着跑，先写上价，再给这一批更高的上限：少一样都不许
  assert.throws(() => agent.resume(session, { tools, groupUsd: 2 }), /模型 free 没有写价/);
  await agent.close();
  const priced = openAgent({ home, config: { ...config, models: { ...config.models, free: { ...config.models.free, usd: _ } } } });
  t.after(() => priced.close());
  assert.throws(() => priced.resume(session, { tools }), /更高/);
  assert.equal((await priced.resume(session, { tools, groupUsd: 2 }).outcome).ended, 'done');
});

test('G6 听到什么就当场叫停的，账上不多出一次没有发出去的', async (t) => {
  const vendor = await vendorOf(t, () => call('peek', {})), { agent } = stage(t, vendor.config);
  for (const ticks of [0, 5, 10, 15, 20]) {   // 听到了，过几拍才叫停
    const run = agent.run({ task: 'Do it.', tools: [peek] });
    for await (const event of run) if (event.type === 'result') { for (let i = 0; i < ticks; i++) await null; void run.stop(); }
    assert.equal((await run.outcome).ended, 'stopped');
  }
  assert.deepEqual([vendor.requests.length, agent.cost().reduce((sum, { calls }) => sum + calls, 0)], [5, 5]);
});

test('G6 对得上账：报全了用量的逐条一样；厂商那头断的，次数一样，记的不少过它发出来的；我们自己掐断的只对次数', async (t) => {
  // sent：断的时候厂商已经发出多少个字节的正文。记账口照它的一半估
  type Said = { input: number; cached: number; events: object[]; output?: number; sent?: number };
  const text = 'Half of 这一段 never arrives. '.repeat(30), bytes = Buffer.byteLength(text), thought = [{ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } }, { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: text } }];
  const whole = (n: number): Said => ({ input: 4000 + n, cached: 3000 + 7 * n, events: use(0, `c${n}`, 'peek', `{"n":${n}}`), output: 500 + n }), done: Said = { input: 5000, cached: 4900, events: words(0, 'Done.'), output: 77 };
  const cut = (response: ServerResponse) => { setTimeout(() => response.destroy(), 50); };
  const cases: Record<string, { said: Said[]; over?: (response: ServerResponse) => void; stop?: boolean }> = {
    '一路顺利': { said: [whole(1), whole(2), whole(3), done] },
    '断在话里': { said: [whole(1), { input: 900, cached: 500, events: words(0, text).slice(0, 2), sent: bytes }, done], over: cut },
    '断在思考里': { said: [{ input: 900, cached: 0, events: thought, sent: bytes }, done], over: cut },
    '断在参数里': { said: [whole(1), { input: 900, cached: 500, events: use(0, 'c9', 'peek', '{"n":"', text).slice(0, 3), sent: bytes + 6 }, done], over: cut },
    '流里来了一个错': { said: [{ input: 900, cached: 500, events: [...words(0, text), { type: 'error', error: { type: 'overloaded_error', message: 'x' } }], sent: bytes }, done] },
    '自己掐断的': { said: [whole(1), { input: 900, cached: 500, events: words(0, text).slice(0, 2), sent: bytes }], over: () => {}, stop: true },
  };
  await Promise.all(Object.entries(cases).map(async ([name, { said, over = cut, stop }]) => {
    const vendor = await rawVendor(t, (_, n) => { const { input, cached, events, output } = said[n]!; return [head({ input_tokens: input - cached, cache_read_input_tokens: cached, output_tokens: 1 }), ...events, ...(output === undefined ? [] : tail(events.length > 3 || (events[0] as any).content_block.type === 'text' ? 'end_turn' : 'tool_use', { output_tokens: output }))]; }, (response) => { over(response); });
    const { home, agent } = stage(t, { ...vendor.config, patience: { busy: 1 } }), run = agent.run({ task: 'Do it.', tools: [peek] });
    if (stop) { await until(() => vendor.bodies.length === said.length); await run.stop(); }
    assert.equal((await run.outcome).ended, stop ? 'stopped' : 'done', name);
    const rows = calls(home);
    assert.deepEqual([rows.length, vendor.bodies.length], [said.length, said.length], name);
    if (stop) return;
    for (const [i, { input, cached, output, sent }] of said.entries()) {
      const { input: miss, cache_read, cache_write, output: out, estimated, usd } = rows[i]!, where = `${name}，第 ${i} 次`;
      assert.deepEqual([miss, cache_read, cache_write, estimated], [input - cached, cached, 0, output === undefined ? 1 : 0], where);
      if (output !== undefined) assert.equal(out, output, where); else assert.ok(out! >= 0.95 * sent! / 2 && out! <= sent! / 2 + 1, `${where}：发了 ${sent} 个字节，记了 ${out}`);
      assert.ok(Math.abs(usd! - (miss! * 0.3 + cache_read! * 0.006 + out! * 1.2) / 1e6) < 1e-12, where);
    }
  }));
});
