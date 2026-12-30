// 模型口（契约 B）。真的客户端去连演坏事的假厂商。
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { builtin, UsageError, type Config, type Event, type Run, type SessionSpec, type Tool } from '../src/index.ts';
import type { Block, Message, ToolSpec } from '../src/types.ts';
import { wordsOf } from '../src/context/index.ts';
import { attempt, loadConfig, price, type Answer } from '../src/vendor/index.ts';
import { call, childOf, folder, head, MODEL, only, play, rawVendor, say as say2, sh, SPARE, stage, tail, until, use, vendorOf, words, type Script, type Seen, type Turn } from './help.ts';

const tools: ToolSpec[] = [{ name: 'shell', description: 'Run a command.', input: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } }];
const user = (...content: Block[]): Message => ({ role: 'user', content });
const say = (text: string): Block => ({ type: 'text', text });

/** 接上假厂商，交回“叫一次”的函数 */
const connect = async (t: TestContext, script: Script | Turn[]) => {
  const vendor = await vendorOf(t, typeof script === 'function' ? script : (seen) => script[seen.n]!);
  const setup = loadConfig(vendor.config), heard: string[] = [];
  const ask = (messages: Message[], more: { signal?: AbortSignal; start?: number } = {}): Promise<Answer> => attempt(
    setup, { line: { model: MODEL, effort: 'high' }, system: 'You are a tester.', tools, messages, maxTokens: 1000 },
    { signal: new AbortController().signal, start: 10_000, heard: (type, text) => heard.push(`${type}:${text}`), ...more },
  );
  return { vendor, ask, heard };
};

/** 直接叫一次 */
const once1 = (config: Config, heard: (type: string, text: string) => void = () => {}) => attempt(loadConfig(config), { line: { model: MODEL, effort: 'high' }, system: 'x', tools, messages: [user(say('Hi.'))], maxTokens: 1000 }, { signal: new AbortController().signal, start: 10_000, heard });

test('B1 一问一答：字一段一段地来，回复整条交回，用量四个数', async (t) => {
  const { vendor, ask, heard } = await connect(t, [{ acts: [{ say: 'Four is the answer to two plus two.' }], tokens: { input: 100, cached: 60, output: 12 } }]);
  const { reply, trouble, tokens, estimated } = await ask([user(say('What is two plus two?'))]);
  assert.equal(trouble, undefined);
  assert.equal(reply!.stop, 'end_turn');
  assert.deepEqual(reply!.content.map((block) => block.type), ['thinking', 'text']);
  assert.equal(reply!.content[1]!.text, 'Four is the answer to two plus two.');
  assert.ok(heard.length > 2);
  assert.equal(heard.filter((one) => one.startsWith('text:')).map((one) => one.slice(5)).join(''), 'Four is the answer to two plus two.');
  assert.deepEqual(tokens, { input: 40, cacheRead: 60, cacheWrite: 0, output: 12 });
  assert.equal(estimated, false);
  assert.ok(vendor.asked[0]!.marked, '两个缓存标记放对了地方');
});

test('B1 叫一次工具：参数留原文，结果送回去，思考原样在前', async (t) => {
  const { vendor, ask } = await connect(t, [{ acts: [{ shell: 'echo "你好" > a.txt' }] }, { acts: [{ say: 'Done.' }] }]);
  const task = user(say('Write the file.'));
  const { reply } = await ask([task]);
  const call = reply!.content.find((block) => block.type === 'tool_use')!;
  assert.equal(reply!.stop, 'tool_use');
  assert.equal(call.input, '{"command":"echo \\"你好\\" > a.txt"}');
  const second = await ask([task, { role: 'assistant', content: reply!.content.map((block) => block === call ? { ...call, input: JSON.parse(call.input as string) } : block) },
    user({ type: 'tool_result', tool_use_id: call.id, content: [say('ok')] })]);
  assert.equal(second.reply!.content.at(-1)!.text, 'Done.');
  assert.deepEqual(vendor.asked.flatMap((one) => one.wrong), []);
  assert.ok(vendor.requests.every(({ body }) => body.tools.every((tool: any) => tool.eager_input_streaming === true)), '参数边写边发，不等攒完整');
});

test('B1 流断了：不交半截的回复，说是忙，花掉的照样估出来', async (t) => {
  const { ask } = await connect(t, [{ acts: [{ say: 'A long story about a small agent that never gave up. '.repeat(8) }], trouble: { cutAfter: 0.6 } }]);
  const { reply, trouble, tokens, estimated } = await ask([user(say('Tell a story.'))]);
  assert.equal(reply, undefined);
  assert.equal(trouble!.kind, 'busy');
  assert.equal(estimated, true);
  assert.ok(tokens.input > 0 && tokens.output > 20);
});

test('不合规矩的请求，假厂商当场回 400', async (t) => {
  const { ask } = await connect(t, () => ({ acts: [{ say: 'Hi.' }] }));
  const { trouble } = await ask([user(say('Hello.')), { role: 'assistant', content: [say('Hi.')] }]);
  assert.equal(trouble!.kind, 'useless');
  assert.equal(trouble!.status, 400);
  assert.match(trouble!.why, /以模型的话结尾/);
});

test('B1 用量以 message_delta 为准，它没给的用 message_start 的；一段参数都没有的算 {}；断在参数里的不修', async (t) => {
  const { config } = await rawVendor(t, () => [head({ input_tokens: 100, cache_read_input_tokens: 50, cache_creation_input_tokens: 7, output_tokens: 1 }), ...use(0, 'a', 'none'), ...use(1, 'b', 'torn', '{"command":', '"rm -rf bui'), ...tail('tool_use', { input_tokens: 90, output_tokens: 33 })]);
  const { reply, tokens } = await once1(config);
  assert.deepEqual(tokens, { input: 90, cacheRead: 50, cacheWrite: 7, output: 33 });
  assert.deepEqual(reply!.content.map((one) => one.input), ['{}', '{"command":"rm -rf bui']);
});

test('B2 说完了的就是说完了：连接这时候断掉、一直不关、多来一条不认得的，回复都留下，不重来', async (t) => {
  for (const [name, over] of Object.entries({ cut: (response) => { setTimeout(() => response.destroy(), 50); }, open: () => {}, more: (response) => { response.end('event: done\ndata: [DONE]\n\n'); } } satisfies Record<string, Parameters<typeof rawVendor>[2]>)) {
    const { config } = await rawVendor(t, () => [head({ input_tokens: 9, output_tokens: 1 }), ...words(0, 'All of it.'), ...tail('end_turn', { output_tokens: 5 })], over), at = Date.now();
    const { reply, trouble, tokens, estimated } = await once1(config);
    assert.deepEqual([reply?.content[0]!.text, trouble, tokens.output, estimated], ['All of it.', undefined, 5, false], name);
    assert.ok(Date.now() - at < 2000, name);
  }
});

test('B2 没有开头就来了正文的，是流坏了，算忙；流里来的错，额度用完的不当成忙', async (t) => {
  const torn = await rawVendor(t, () => [head({ input_tokens: 9, output_tokens: 1 }), ...words(0, 'x').slice(1), ...tail('end_turn', { output_tokens: 5 })]);
  assert.equal((await once1(torn.config)).trouble?.kind, 'busy');
  // 连 message_start 都没有的，不知道是谁答的（契约 B7），一个字也不往外报（契约 A3）
  const heard: string[] = [], headless = await rawVendor(t, () => [...words(0, 'Hello.'), ...tail('end_turn', { output_tokens: 5 })]), { trouble, tokens } = await once1(headless.config, (_, text) => heard.push(text));
  assert.deepEqual([trouble?.kind, tokens.output, heard], ['busy', 0, []]);
  // 不认得的事件不算正文，排在开头的前面也照走
  const odd = await rawVendor(t, () => [{ type: 'request_accepted' }, head({ input_tokens: 9, output_tokens: 1 }), ...words(0, 'Hello.'), ...tail('end_turn', { output_tokens: 5 })]);
  assert.equal((await once1(odd.config)).reply?.content[0]!.text, 'Hello.');
  const spent = await rawVendor(t, () => [{ type: 'error', error: { type: 'rate_limit_error', message: 'You exceeded your current quota, please check your plan.' } }]);
  assert.equal((await once1(spent.config)).trouble?.cause, 'quota');
});

test('B2 D2 流里来一条残缺的事件，是流坏了，不是我们坏了：算忙，重来；只有用量、没有别的 message_delta 照收', async (t) => {
  const good: object[] = [head({ input_tokens: 9, output_tokens: 1 }), ...words(0, 'Hello.'), ...tail('end_turn', { output_tokens: 5 })], swap = (at: number, event: object) => good.map((one, i) => i === at ? event : one);
  const torn = [swap(0, { type: 'message_start' }), swap(1, { type: 'content_block_start', index: 0 }), swap(1, { type: 'content_block_start', content_block: { type: 'text', text: '' } }), swap(2, { type: 'content_block_delta', index: 0 })];
  const odd = await Promise.all([...torn.map((events) => rawVendor(t, () => events)), rawVendor(t, () => good.slice(0, 1), (response) => { response.end('event: message_delta\ndata: null\n\n'); })]);
  for (const [i, { config }] of odd.entries()) { const { trouble } = await once1(config); assert.equal(trouble?.kind, 'busy', `${i}`); assert.match(trouble.why, /残缺/); }
  const { config, bodies } = await rawVendor(t, (_, n) => n === 0 ? torn[1]! : [...good.slice(0, 4), { type: 'message_delta', usage: { output_tokens: 3 } }, ...good.slice(4)]), outcome = await stage(t, config).agent.run({ task: 'x', tools: [] }).outcome;
  assert.deepEqual([outcome.ended, outcome.text, outcome.tokens.output, bodies.length], ['done', 'Hello.', 5 + 1, 2], outcome.why);
});

test('A3 B1 块里的东西写在哪都认：参数、字整个写在开头那一块里的；不认得的块，一段段来的参数接起来，照接口的样子存', async (t) => {
  const start = (index: number, content_block: object) => ({ type: 'content_block_start', index, content_block }), add = (index: number, delta: object) => ({ type: 'content_block_delta', index, delta });
  const { config } = await rawVendor(t, () => [head({ input_tokens: 9, output_tokens: 1 }), start(0, { type: 'text', text: 'Begin, ' }), add(0, { type: 'text_delta', text: 'end.' }), start(1, { type: 'tool_use', id: 'a', name: 'x', input: { path: 'a.txt' } }),
    start(2, { type: 'server_tool_use', id: 's', name: 'web_search', input: {} }), add(2, { type: 'input_json_delta', partial_json: '{"query":' }), add(2, { type: 'input_json_delta', partial_json: '"x"}' }), start(3, { type: 'something_new', x: 1 }), ...tail('tool_use', { output_tokens: 5 })]);
  const heard: string[] = [], { reply } = await once1(config, (_, text) => heard.push(text));
  assert.deepEqual(reply!.content, [{ type: 'text', text: 'Begin, end.' }, { type: 'tool_use', id: 'a', name: 'x', input: '{"path":"a.txt"}' }, { type: 'server_tool_use', id: 's', name: 'web_search', input: { query: 'x' } }, { type: 'something_new', x: 1 }]);
  assert.equal(heard.join(''), 'Begin, end.');
});

test('D4 块号有空档的，参数还是各归各的', async (t) => {
  const { config } = await rawVendor(t, () => [head({ input_tokens: 9, output_tokens: 1 }), ...use(1, 'a', 'one', '{"n":1}'), ...use(3, 'b', 'two', '{"n":2}'), ...tail('tool_use', { output_tokens: 5 })]);
  assert.deepEqual((await once1(config)).reply!.content.map(({ id, input }) => [id, input]), [['a', '{"n":1}'], ['b', '{"n":2}']]);
});

test('B6 估的输出不会比许的最大输出还多', async (t) => {
  const { config } = await rawVendor(t, () => [head({ input_tokens: 9, output_tokens: 1 }), ...words(0, '字'.repeat(5000)).slice(0, 2)]);
  const { tokens, estimated } = await once1(config);
  assert.deepEqual([tokens.output, estimated], [1000, true]);
  // 写在开头那一块里的也算
  const whole = await rawVendor(t, () => [head({ input_tokens: 9, output_tokens: 1 }), { type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'x'.repeat(100) } }, { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'a', name: 'x', input: { path: 'y'.repeat(89) } } }, ...use(3, 'b', 'x', '{"n":1234}')]);
  assert.equal((await once1(whole.config)).tokens.output, (100 + 100 + 10) / 2);
});

test('B6 C8 答完了没有报输出的：回复里记的是零，估的只上账；报了的，两处是同一个数', async (t) => {
  for (const [told, inReply, onBill] of [[undefined, 0, 50], [{ output_tokens: 7 }, 7, 7]] as const) {
    const { config } = await rawVendor(t, () => [head({ input_tokens: 9, output_tokens: 1 }), ...words(0, 'x'.repeat(100)), ...tail('end_turn', told as object)]), { reply, tokens, estimated } = await once1(config);
    assert.deepEqual([reply!.tokens.output, tokens.output, estimated], [inReply, onBill, told === undefined], '回复里写了估的数，算还剩多少就从这一条算起，占的就不是最坏的了');
  }
});

test('B8 环境里给别家写的请求头，不带给这一家', async (t) => {
  process.env.ANTHROPIC_CUSTOM_HEADERS = 'Authorization: Bearer made-up-for-another\nx-gateway-key: made-up-too';
  t.after(() => { delete process.env.ANTHROPIC_CUSTOM_HEADERS; });
  const { config, headers } = await rawVendor(t, () => [head({ input_tokens: 9, output_tokens: 1 }), ...words(0, 'Hi.'), ...tail('end_turn', { output_tokens: 5 })]);
  assert.equal((await once1(config)).reply!.content.length, 1);
  assert.deepEqual([headers[0]!.authorization, headers[0]!['x-gateway-key']], ['Bearer none', undefined]);
  assert.match(process.env.ANTHROPIC_CUSTOM_HEADERS, /made-up-for-another/, '使用者的环境没有动');
});

test('B1 E1 开头那一块没有写 input 的，收到的参数照留；整个写在开头那一块里的，到了 2^53 的都不跑：原文是不是它，已经看不出来了。说的是解析出来的那个数，送回去的照它写的', async (t) => {
  const opened = (input: unknown, ...parts: string[]) => { const events = use(0, 'a', 'note', ...parts); (events[0] as any).content_block.input = input; return events; };
  const reply = async (events: object[]) => (await once1((await rawVendor(t, () => [head({ input_tokens: 9, output_tokens: 1 }), ...events, ...tail('tool_use', { output_tokens: 5 })])).config)).reply!.content[0]!.input as string;
  assert.equal(await reply(opened(undefined, '{"n":', '7}')), '{"n":7}');
  assert.equal(await reply(opened(undefined)), '{}');
  const raw = (text: string) => (JSON as unknown as { rawJSON(text: string): unknown }).rawJSON(text);
  const ran: unknown[] = [], note: Tool = { name: 'note', description: 'x', input: { type: 'object' }, run: (input) => { ran.push(input); return 'ok'; } };
  const cases = [['1000000000000000000001', '1e+21'], ['1e21', '1e+21'], ['9007199254740993', '9007199254740992'], ['9007199254740992', '9007199254740992'], ['-9007199254740993', '-9007199254740992'], ['1234567890123456789', '1234567890123456800'], ['1e400', 'Infinity']] as const;
  for (const [id, said] of cases) {
    // 一条回复里三个调用，中间那个太大：只退它，次序照原来的
    const three = () => ['a', 'b', 'c'].flatMap((name, i) => { const events = use(i, name, 'note'); (events[0] as any).content_block.input = { list: [{ id: i === 1 ? raw(id) : i }] }; return events; });
    const { bodies, config } = await rawVendor(t, (_, n) => [head({ input_tokens: 9, output_tokens: 1 }), ...(n === 0 ? [...three(), ...tail('tool_use', { output_tokens: 5 })] : [...words(0, 'Done.'), ...tail('end_turn', { output_tokens: 5 })])]);
    const { agent } = stage(t, config), { ended, session } = await agent.run({ task: 'Do it.', tools: [note] }).outcome;
    assert.deepEqual([ended, ran.splice(0)], ['done', [{ list: [{ id: 0 }] }, { list: [{ id: 2 }] }]], id);
    const results = only(agent.entries(session), 'result');
    assert.deepEqual(results.map(({ call, error }) => [call, error]), [['a', false], ['b', true], ['c', false]]);
    assert.ok(results[1]!.text.startsWith(`Error: the number ${said} is too large to be passed on exactly`), results[1]!.text);
    const back = bodies[1].messages[1].content[1];
    assert.deepEqual([Object.keys(back).sort(), JSON.stringify(back.input).includes('.0')], [['id', 'input', 'name', 'type'], false]);
  }
  assert.equal(await reply(opened({ id: 9007199254740991, text: '9007199254740992' })), '{"id":9007199254740991,"text":"9007199254740992"}');
});

test('B1 不替我们重试：一次就是一次', async (t) => {
  const { vendor, ask } = await connect(t, () => ({ acts: [], trouble: { status: 503 } }));
  assert.equal((await ask([user(say('Hi.'))])).trouble!.kind, 'busy');
  assert.equal(vendor.asked.length, 1);
});

test('B4 停因都要认得：说完了、要用工具的照走，别的收场，写出是什么', async (t) => {
  for (const stop of ['end_turn', 'stop_sequence']) assert.equal((await play(t, [{ acts: [{ say: 'Done.' }], stop }])).outcome.ended, 'done', stop);
  const odd = await play(t, [{ acts: [{ shell: 'touch made.txt' }], stop: 'pause_turn' }]);
  assert.deepEqual([odd.outcome.ended, odd.outcome.cause], ['vendor', 'stop_reason']);
  assert.match(odd.outcome.why, /pause_turn/);
  assert.equal(existsSync(join(odd.dir, 'made.txt')), false);
});

test('B4 拒答的，里面的工具一个都不跑，哪怕写全了', async (t) => {
  const { outcome, dir, entries } = await play(t, [{ acts: [{ say: 'I should not.' }, { shell: 'touch made.txt' }], stop: 'refusal' }]);
  assert.equal(outcome.ended, 'refused');
  assert.equal(existsSync(join(dir, 'made.txt')), false);
  assert.deepEqual(only(entries, 'result'), []);
});

test('B5 思考原样传回，一个字不改', async (t) => {
  const { vendor, entries } = await play(t, [{ acts: [{ think: 'First  I look,\n\tthen — “quietly” — act. 想一想' }, { shell: 'true' }] }, say2('Done.')]);
  const thought = vendor.requests[1]!.body.messages[1].content[0];
  assert.deepEqual([thought.type, thought.thinking], ['thinking', 'First  I look,\n\tthen — “quietly” — act. 想一想']);
  assert.ok(thought.signature.length > 10);
  assert.deepEqual(only(entries, 'reply')[0]!.content[0], thought);
});

test('B5 想到一半被长度上限截断的，那一段思考也原样传回', async (t) => {
  const { vendor, entries } = await play(t, [{ acts: [{ think: 'One.' }, { shell: 'true' }, { think: 'And then I' }], stop: 'max_tokens' }, say2('Done.')]);
  const back = vendor.requests[1]!.body.messages[1].content;
  assert.deepEqual(back.map(({ type }: any) => type), ['thinking', 'tool_use', 'thinking']);
  assert.deepEqual([back[0], back[2]], only(entries, 'reply')[0]!.content.filter(({ type }) => type === 'thinking'));
});

test('B6 用量四个数分开记，照那个模型、那一档的价算成美元', async (t) => {
  const usd = [{ upTo: 1000, input: 1, cacheRead: 0.1, cacheWrite: 2, output: 5 }, { input: 10, cacheRead: 1, cacheWrite: 20, output: 50 }];
  const model = { vendor: 'fake', window: 1e6, maxOutput: 32_000, compactAt: 200_000, usd };
  const count = (input: number, cacheRead: number, cacheWrite: number, output: number) => price(model, { input, cacheRead, cacheWrite, output }) * 1e6;
  assert.equal(count(400, 500, 100, 10), 400 + 50 + 200 + 50, '整个输入恰好一千，还在第一档');
  assert.equal(count(400, 501, 100, 10), 4000 + 501 + 2000 + 500, '多一个就按第二档，整个都按');
  const { outcome, events, agent } = await play(t, [{ acts: [{ say: 'Done.' }], tokens: { input: 1000, cached: 600, output: 20 } }]);
  const tokens = { input: 400, cacheRead: 600, cacheWrite: 0, output: 20 }, due = (400 * 0.3 + 600 * 0.006 + 20 * 1.2) / 1e6;
  assert.deepEqual(outcome.tokens, tokens);
  assert.ok(Math.abs(outcome.usd - due) < 1e-12);
  assert.deepEqual(events.filter((event) => event.type === 'usage').map(({ session, at, ...event }) => event), [{ type: 'usage', model: MODEL, purpose: 'turn', usd: due, estimated: false, tokens }]);
  assert.deepEqual(agent.cost(), [{ session: outcome.session, group: null, model: MODEL, calls: 1, usd: due, tokens }]);
});

test('B6 没开始答的记零；开始答了又断的，输入照报的，输出按正文字节的一半，标成估的', async (t) => {
  const words = 'Half of this never arrives. '.repeat(40);
  const { home, outcome } = await play(t, (seen) => seen.n === 0 ? { acts: [], trouble: { status: 529, headers: { 'retry-after': '0.01' } } } : seen.n === 1 ? { acts: [{ say: words }], tokens: { input: 777, cached: 700 }, trouble: { cutAfter: 0.5 } } : say2('Done.'));
  assert.equal(outcome.ended, 'done');
  const db = new DatabaseSync(join(home, 'bema.sqlite'));
  t.after(() => db.close());
  const [busy, cut, good] = db.prepare('select usd, estimated, input, cache_read, output from calls order by id').all() as Record<string, number>[];
  assert.deepEqual({ ...busy }, { usd: 0, estimated: 0, input: 0, cache_read: 0, output: 0 });
  assert.deepEqual([cut!.estimated, cut!.input, cut!.cache_read], [1, 77, 700]);
  assert.ok(cut!.output! > 100 && cut!.output! < words.length / 2, `估的输出 ${cut!.output}`);
  assert.equal(good!.estimated, 0);
});

test('A3 没答完就断了的，那一次的 usage 带 dropped：听的人把上一条 usage 以后的字丢掉，剩下的正好是流水里的', async (t) => {
  const cut = { trouble: { cutAfter: 0.6 } }, { outcome, events, entries } = await play(t, [{ acts: [{ think: 'One way.' }, { say: 'Half of this is lost. '.repeat(40) }], ...cut }, { acts: [{ say: 'First.' }, { shell: 'echo a' }] }, { acts: [{ say: 'Half of that too. '.repeat(40) }], ...cut }, say2('Done.')], {}, { patience: { busy: 60 } });
  let kept = '', since = '';
  for (const event of events) if (event.type === 'text') since += event.text; else if (event.type === 'usage') { if (!event.dropped) kept += since; since = ''; }
  assert.deepEqual([outcome.ended, events.flatMap((event) => event.type === 'usage' ? [event.dropped] : [])], ['done', [true, undefined, true, undefined]]);
  assert.match(events.flatMap((event) => event.type === 'text' ? [event.text] : []).join(''), /^Half[^]*First\.Half[^]*Done\.$/, '断之前真吐过字');
  assert.deepEqual([kept, since], [only(entries, 'reply').map(wordsOf).join(''), '']);
});

test('B6 进程被杀、什么都不知道的，按占住的数记，标成估的', async (t) => {
  const vendor = await vendorOf(t, (seen) => seen.first.includes('hang') ? { acts: [{ say: 'Never.' }], trouble: { stallAfter: 0 } } : say2('Done.')), set = stage(t, vendor.config);
  const child = childOf(t, set, { id: 'killed', task: 'Please hang.', fence: 'open', cwd: set.dir });
  await until(() => vendor.asked.length === 1);
  const db = new DatabaseSync(join(set.home, 'bema.sqlite'));
  t.after(() => db.close());
  const [held] = db.prepare('select likely, input, output from calls').all() as Record<string, number>[];
  child.kill('SIGKILL');
  await once(child, 'exit');
  await set.agent.run({ task: 'Anything.', tools: [] }).outcome;
  const row = db.prepare("select usd, estimated, input, output, settled from calls where session = 'killed'").get() as Record<string, number>;
  assert.ok(held!.likely! > 0 && row.settled);
  assert.deepEqual([row.usd, row.estimated, row.input, row.output], [held!.likely, 1, held!.input, held!.output]);
});

test('B7 答的不是要的那一个，收场，报出两个名字', async (t) => {
  const { outcome, entries } = await play(t, [{ acts: [{ say: 'Hello from a smaller model.' }], model: 'deepseek-tiny' }]);
  assert.deepEqual([outcome.ended, outcome.cause], ['vendor', 'wrong_model']);
  assert.ok(outcome.why.includes(MODEL) && outcome.why.includes('deepseek-tiny'), outcome.why);
  assert.equal(only(entries, 'reply').length, 0);
  // 路由有下一行也不换：配错了，换过去就没有人知道
  const pair = await play(t, (seen) => ({ ...say2('ok'), ...(seen.body.model === MODEL ? { model: 'deepseek-tiny' } : {}) }), {}, { routes: { main: [{ model: MODEL, effort: 'high' }, { model: SPARE, effort: 'high' }] } });
  assert.deepEqual([pair.outcome.ended, pair.outcome.cause, pair.vendor.requests.length], ['vendor', 'wrong_model', 1]);
});

test('B8 钥匙不进命令的环境；出现在输出里的抹掉再记、再送，切成两段来的也一样', async (t) => {
  const key = 'made-up-0123456789abcdef';
  process.env.BEMA_SECRET_KEY = key;
  t.after(() => { delete process.env.BEMA_SECRET_KEY; });
  const vendor = await vendorOf(t, [sh(`echo "env: [$BEMA_SECRET_KEY]"; echo "printed: ${key.slice(0, 9)}""${key.slice(9)}"; printf ${key.slice(0, 12)}; sleep 0.3; echo ${key.slice(12)}; base64 <<< x`), call('read', { path: 'leaked.txt' }), call('leak', {}), say2('Done.')]);
  vendor.config.vendors.fake!.key = 'BEMA_SECRET_KEY';
  const set = stage(t, vendor.config);
  writeFileSync(join(set.dir, 'leaked.txt'), `token=${key}\n`);
  const events: Event[] = [], run = set.agent.run({ task: 'Leak it.', fence: 'open', cwd: set.dir, tools: [...Object.values(builtin), { name: 'leak', description: 'x', input: { type: 'object' }, run: () => { throw new Error(`refused: ${key}`); } }] });
  for await (const event of run) events.push(event);
  const results = only(set.agent.entries(run.id), 'result').map(({ text }) => text);
  assert.match(results[0]!, /^env: \[\]\nprinted: \[key removed\]\n\[key removed\]\neAo=\n/);
  assert.equal(results[1], 'token=[key removed]\n[end of file, 1 line]');
  assert.equal(results[2], 'Error: refused: [key removed]');
  await set.agent.close();
  // 命令里是我们自己写的（切成两段），别处一处也不许有
  assert.ok(!JSON.stringify(events).includes(key));
  assert.ok(!vendor.requests.some(({ raw }) => raw.includes(key)));
  for (const name of readdirSync(set.home, { recursive: true, encoding: 'utf8' })) if (statSync(join(set.home, name)).isFile()) assert.ok(!readFileSync(join(set.home, name)).includes(key), `${name} 里有钥匙`);
});

test('B8 钥匙放在什么名字的变量里都不给命令看；头尾同一个字的、一段输出正好停在它末尾的，也抹得掉', async (t) => {
  const key = 'sk-made-up-0123456789s';
  process.env.BEMA_LLM = process.env.BEMA_LLM_URL = key;
  process.env.BEMA_LLM_URL = `https://user:${key}@example.test`;
  t.after(() => { delete process.env.BEMA_LLM; delete process.env.BEMA_LLM_URL; });
  const vendor = await vendorOf(t, [sh(`echo "[$BEMA_LLM$BEMA_LLM_URL]"; printf ${key.slice(0, 9)}""${key.slice(9)}; sleep 0.3; echo`), sh("sleep 5 & printf 'all tests pass'"), say2('Done.')]);
  vendor.config.vendors.fake!.key = 'BEMA_LLM';
  const set = stage(t, vendor.config), events: Event[] = [], run = set.agent.run({ task: 'Leak it.', fence: 'open', cwd: set.dir });
  for await (const event of run) events.push(event);
  const [one, two] = only(set.agent.entries(run.id), 'result');
  assert.equal(one!.text, '[]\n[key removed]\n[exit code 0]');
  assert.equal(readFileSync(one!.full!, 'utf8'), '[]\n[key removed]\n');
  assert.ok(!events.some((event) => event.type === 'output' && event.text.includes(key.slice(0, -1))));
  assert.match(two!.text, /^all tests pass\n\[exit code 0; /, '像钥匙开头的那个字，安静下来就交出来');
});

/** 会话自己的钥匙是 key 的一次。before：开跑以前往工作目录里放东西 */
const keyed = async (t: TestContext, key: string, script: Turn[], before: (dir: string) => void = () => {}) => {
  process.env.BEMA_SECRET_KEY = key;
  t.after(() => { delete process.env.BEMA_SECRET_KEY; });
  const vendor = await vendorOf(t, script), set = stage(t, { ...vendor.config, vendors: { fake: { ...vendor.config.vendors.fake!, key: 'BEMA_SECRET_KEY' } } });
  before(set.dir);
  const outcome = await set.agent.run({ task: 'Do it.', fence: 'open', cwd: set.dir }).outcome, entries = set.agent.entries(outcome.session);
  assert.equal(outcome.ended, 'done', outcome.why);
  /** 数据夹里哪几个文件带着这段字。先关了再看 */
  const holding = async (text: string) => { await set.agent.close(); return readdirSync(set.home, { recursive: true, withFileTypes: true }).filter((one) => one.isFile() && readFileSync(join(one.parentPath, one.name)).includes(text)).map(({ name }) => name); };
  return { ...set, vendor, outcome, entries, results: only(entries, 'result'), holding };
};

test('B8 命令退了、还有人攥着输出的：半把钥匙先交出去了，后半把再来，余下的抹掉，全文里拼不出整把；没有接上的照原样', async (t) => {
  const key = 'abcdeFGHIJ', late = (rest: string) => [sh(`printf abcde; (until [ -e go ]; do sleep 0.05; done; ${rest}; touch out) &`), sh('touch go; until [ -e out ]; do sleep 0.05; done; sleep 0.3'), call('job', { job: 1 }), say2('Done.')];
  for (const [rest, whole] of [['printf FGHIJ!', 'abcde[key removed]!'], ['printf FG; sleep 0.5; printf HIJ!', 'abcde[key removed]!'], ['printf FG!abcde', 'abcdeFG!abcde']] as const) {
    const { results: [first, , later], vendor, holding } = await keyed(t, key, late(rest));
    assert.match(first!.text, /^abcde\n.*still running, as job 1/s, '对照：安静下来，半把就交出来了');
    assert.equal(readFileSync(first!.full!, 'utf8'), whole);
    assert.ok(later!.text.startsWith(`${whole.slice(5)}\n`), later!.text);
    assert.ok(!vendor.requests.some(({ raw }) => raw.includes(key)));
    assert.deepEqual(await holding(key), []);
  }
});

test('B8 短于 8 个字符的钥匙不抹：输出里原样留着；正好 8 个的抹', async (t) => {
  for (const [key, shown] of [['seven77', 'seven77'], ['eight888', '[key removed]']] as const) {
    const { results: [printed], vendor } = await keyed(t, key, [sh(`echo ${key.slice(0, 3)}""${key.slice(3)}`), say2('Done.')]);
    assert.equal(printed!.text, `${shown}\n[exit code 0]`);
    assert.equal(vendor.requests.at(-1)!.raw.includes(key), key === shown);
  }
});

test('B8 E8 read 一行太长，正好截在钥匙末尾、钥匙头尾又是同一个字的，照样整把抹掉', async (t) => {
  for (const key of ['abcd123a', 'made-up-0123456789abcdef0123456789abcdem']) {
    const lead = (n: number) => 'x'.repeat(2000 - n), { results: [over, edge], vendor } = await keyed(t, key, [call('read', { path: 'over.txt' }), call('read', { path: 'edge.txt' }), say2('Done.')], (dir) => {
      writeFileSync(join(dir, 'over.txt'), `${lead(key.length + 5)}${key}${'z'.repeat(20)}`);
      writeFileSync(join(dir, 'edge.txt'), `${lead(key.length)}${key}z`);
    });
    assert.match(over!.text, /x\[key removed\]z{5}\n\[line 1 is/, '对照：截在后面五个字的');
    assert.match(edge!.text, /x\[key removed\]\n\[line 1 is/);
    assert.ok(!vendor.requests.at(-1)!.raw.includes(key.slice(0, -1)));
  }
});

test('B8 H7 工作目录的名字里有钥匙的：开会话时、接着跑时给的，流水里、数据夹里都没有', async (t) => {
  const key = 'made-up-0123456789abcdef', { agent, dir, outcome, vendor, holding } = await keyed(t, key, [say2('Done.')]);
  mkdirSync(join(dir, key));
  assert.throws(() => agent.resume(outcome.session, { cwd: join(dir, key) }), (error: Error) => error instanceof UsageError && /工作目录的路径里有钥匙/.test(error.message) && !error.message.includes(key));
  assert.throws(() => agent.run({ task: 'Do it.', fence: 'open', cwd: join(dir, key) }), (error: Error) => error instanceof UsageError && /工作目录的路径里有钥匙/.test(error.message) && !error.message.includes(key));
  assert.equal(vendor.requests.length, 1);
  assert.deepEqual(await holding(key), []);
});

test('B8 H5 碰过的文件名字里有钥匙的：流水、新一章的开头、数据夹里都没有；接着跑时不说它读不到了，别的文件改过了照样说', async (t) => {
  const key = 'made-up-0123456789abcdef', heads = ['Goal', 'Findings', 'Changes', 'Unfinished', 'Next'].map((head) => `## ${head}\nNothing special.`).join('\n\n');
  // 名字是平常的链接：记下的是解开以后的真路径
  const { agent, dir, entries, results, vendor, outcome, holding } = await keyed(t, key, [call('read', { path: 'other' }), { ...call('read', { path: 'plain' }), tokens: { input: 201_000 } }, say2(heads), say2('Done.')], (dir) => { writeFileSync(join(dir, key), 'some text\n'); writeFileSync(join(dir, 'other'), 'x\n'); symlinkSync(key, join(dir, 'plain')); });
  const [chapter] = only(entries, 'chapter');
  assert.match(results[1]!.text, /^some text\n/, '对照：读到了');
  assert.deepEqual(results.map(({ files }) => files!.map(({ path }) => path)), [[join(dir, 'other')], [join(dir, '[key removed]')]]);
  assert.ok(chapter!.opening.includes(`Files read with the file tools, latest first: ${join(dir, '[key removed]')}, ${join(dir, 'other')}`), chapter!.opening);
  writeFileSync(join(dir, 'other'), 'changed\n');
  await agent.resume(outcome.session, { say: 'Go on.' }).outcome;
  const told = only(agent.entries(outcome.session), 'input').findLast(({ from }) => from === 'program')!.text;
  assert.ok(told.endsWith(`\n- ${join(dir, 'other')}`) && !told.includes('cannot be read'), told);
  assert.ok(!vendor.requests.some(({ raw }) => raw.includes(key)));
  assert.deepEqual(await holding(key), []);
});

test('A3 答完了、记不进流水的，吐过的字也不算：那一次的 usage 带 dropped', async (t) => {
  const vendor = await vendorOf(t, [say2('All of it.')]), { agent, home } = stage(t, vendor.config), db = new DatabaseSync(join(home, 'bema.sqlite'));
  db.exec("create trigger full before insert on entries when new.kind = 'reply' begin select raise(abort, 'no room'); end");
  db.close();
  const run = agent.run({ task: 'Do it.', tools: [] }), events: Event[] = [];
  for await (const event of run) events.push(event);
  assert.match((await run.outcome).why, /no room/);
  assert.deepEqual(events.filter(({ type }) => type === 'text' || type === 'usage').map((event) => event.type === 'usage' ? event.dropped : event.type), ['text', true]);
});

test('B9 空回复：同样的请求再来一次；还空，提醒一句；再空，收场 empty', async (t) => {
  const { outcome, vendor, entries } = await play(t, () => ({ acts: [{ think: 'Nothing to say.' }], stop: 'end_turn' }));
  assert.equal(outcome.ended, 'empty');
  assert.equal(vendor.requests.length, 3);
  assert.equal(vendor.requests[1]!.raw, vendor.requests[0]!.raw);
  assert.match(vendor.requests[2]!.last, /was empty/);
  assert.equal(only(entries, 'input').filter(({ from }) => from === 'program').length, 1);
  const saved = await play(t, (seen) => seen.n < 2 ? { acts: [{ say: ' \n' }] } : say2('Here it is.'));
  assert.deepEqual([saved.outcome.ended, saved.outcome.text], ['done', 'Here it is.']);
});

test('B9 只有不认得的块的，也是空回复；前一家的拒答不是', async (t) => {
  for (const type of ['hologram', 'metadata']) {
    const vendor = await rawVendor(t, () => [head({ input_tokens: 10 }), { type: 'content_block_start', index: 0, content_block: { type } }, { type: 'content_block_stop', index: 0 }, ...tail('end_turn', { output_tokens: 2 })]);
    assert.deepEqual([(await stage(t, vendor.config).agent.run({ task: 'Do it.', tools: [] }).outcome).ended, vendor.bodies.length], ['empty', 3], type);
  }
  const moved = await play(t, [{ ...say2('No.'), stop: 'refusal' }, say2(''), say2(''), say2('Done.')], { tools: [] }, { routes: { main: [{ model: MODEL, effort: 'high' }, { model: SPARE, effort: 'high' }] } });
  assert.deepEqual([moved.outcome.ended, moved.outcome.text, moved.vendor.requests.length], ['done', 'Done.', 4]);
});

test('B9 想到一半被截断的，不算空回复；截断和空交替着来，也会停', async (t) => {
  const cut: Turn = { acts: [{ think: 'Hmm, and then' }], stop: 'max_tokens' }, blank: Turn = { acts: [{ think: 'Nothing.' }], stop: 'end_turn' };
  assert.equal((await play(t, [cut, cut, blank, say2('Here.')])).outcome.ended, 'done');
  const both = await play(t, (seen) => seen.n % 2 ? blank : cut);
  assert.deepEqual([both.outcome.ended, both.vendor.requests.length], ['empty', 6]);
});

test('B8 钥匙从别处露出来的也抹掉：自己的工具报的进度，核验说的、抛的，厂商的报错，钥匙文件里没有用到的、被环境变量盖住的；截断不切在钥匙中间', async (t) => {
  const key = 'made-up-0123456789abcdef0123456789abcdef', other = 'other-made-up-fedcba9876543210', older = 'older-made-up-00112233445566', short = other.slice(0, 10), half = (text: string) => [key, other, older].find((one) => text.includes(one.slice(0, 12)));
  process.env.BEMA_SECRET_KEY = key;
  t.after(() => { delete process.env.BEMA_SECRET_KEY; });
  const files = folder(t), file = join(files, 'keys');
  writeFileSync(file, `BEMA_SECRET_KEY=${older}\nAA_TOKEN=${short}\nANOTHER_VENDOR_TOKEN=${other}\nNODE_ENV=production\n`);
  let home = '';
  const go = async (script: Script | Turn[], spec: Partial<SessionSpec> = {}, seed: Record<string, string> = {}) => {
    const vendor = await vendorOf(t, script), { agent, dir, ...set } = stage(t, { ...vendor.config, keys: file, vendors: { fake: { ...vendor.config.vendors.fake!, key: 'BEMA_SECRET_KEY' } } }), events: Event[] = [];
    home = set.home;
    for (const [name, text] of Object.entries(seed)) writeFileSync(join(dir, name), text);
    const run = agent.run({ task: 'Do it.', fence: 'open', cwd: dir, ...spec });
    for await (const event of run) if (event.type !== 'tool') events.push(event);
    chmodSync(home, 0o700);
    const outcome = await run.outcome, entries = agent.entries(outcome.session);
    assert.equal(half(JSON.stringify([events, outcome, entries, vendor.requests.map(({ raw }) => raw)])), undefined);
    return { outcome, entries, events };
  };
  const mine: Tool = { name: 'mine', description: 'x', input: { type: 'object' }, run: (_, { progress }) => { progress(`Bearer ${key}`); return 'ok'; } };
  const progress = await go([call('mine', {}), say2('Done.')], { tools: [mine] });
  const odd = await go([call('mine', {}), say2('Done.')], { tools: [{ ...mine, run: () => ({ note: `${'x'.repeat(180)}${key}` }) as any }] });
  assert.equal(only(odd.entries, 'result')[0]!.text, `Error: the tool gave back {"note":"${'x'.repeat(180)}[key remove, which is not text`);
  assert.ok(progress.events.some((event) => event.type === 'output' && event.text === 'Bearer [key removed]'));
  assert.match((await go([say2('Done.')], { tools: [], checkTimes: 1, check: () => `test failed: 401 for Bearer ${key}` })).outcome.why, /key removed/);
  assert.match((await go([say2('Done.')], { tools: [], check: () => { throw new Error(`401 for Bearer ${key}`); } })).outcome.why, /key removed/);
  assert.match((await go([say2('Done.')], { tools: [], check: () => { chmodSync(home, 0o500); throw new Error(`401 for Bearer ${key}`); } })).outcome.why, /key removed[^]*连收场都写不进去/);
  assert.match((await go([{ acts: [], trouble: { status: 401, body: JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: `${'x'.repeat(470)} ${key} is not known` } }) } }], { tools: [] })).outcome.why, /key rem/);
  const kept = await go([sh(`cat ${file}`), say2('Done.')]);
  assert.equal(only(kept.entries, 'result')[0]!.text, 'BEMA_SECRET_KEY=[key removed]\nAA_TOKEN=[key removed]\nANOTHER_VENDOR_TOKEN=[key removed]\nNODE_ENV=production\n[exit code 0]', '不是钥匙的照原样；一把是另一把的开头，也整个抹掉');
  const wide = `${'x'.repeat(1970)}${key}${'y'.repeat(500)}`, close = `${'long line '.repeat(28)}${key}`;
  const cut = await go([call('read', { path: 'wide.txt' }), call('edit', { path: 'close.txt', edits: [{ old: `${'long line '.repeat(28)}nothing`, new: 'x' }] }), say2('Done.')], {}, { 'wide.txt': wide, 'close.txt': close }), [seen, near] = only(cut.entries, 'result');
  assert.match(seen!.text, /x{1970}\n\[line 1 is 2510 bytes long and cut here\. For more: tail -c \+1971 /);
  assert.match(near!.text, /long line \[key removed\]/);
});

test('B8 C4 自己退回的一大段里印着钥匙的：存成文件的那份也抹掉，截断不切在钥匙中间', async (t) => {
  const key = 'made-up-0123456789abcdef0123456789abcdef', said = [`${key} `.repeat(4000)];
  process.env.BEMA_SECRET_KEY = key;
  t.after(() => { delete process.env.BEMA_SECRET_KEY; });
  const vendor = await vendorOf(t, [call('finish', { n: 1 }), call('finish', { n: 2 })]), { agent, dir, home } = stage(t, { ...vendor.config, vendors: { fake: { ...vendor.config.vendors.fake!, key: 'BEMA_SECRET_KEY' } } });
  const { ended, session } = await agent.run({ task: 'Do it.', cwd: dir, fence: 'open', result: { type: 'object', properties: { n: { type: 'number' } } }, check: () => said.pop() ?? null }).outcome, [first] = only(agent.entries(session), 'result');
  assert.equal(ended, 'done');
  assert.match(readFileSync(first!.full!, 'utf8'), /^Error: [^\n]*\n(\[key removed\] ){4000}$/);
  assert.match(first!.text, /characters left out here/);
  await agent.close();
  const files = readdirSync(home, { recursive: true, withFileTypes: true }).filter((one) => one.isFile()).map((one) => readFileSync(join(one.parentPath, one.name), 'latin1'));
  for (const text of [...files, ...vendor.requests.map(({ raw }) => raw)]) assert.ok(!text.includes('made-up'));
});

test('B8 使用者自己写在题面、开场白、工具说明、格式里的钥匙，也抹掉再存、再送，带引号、反斜杠的也一样；同一个号再开一次照样认得', async (t) => {
  t.after(() => { delete process.env.BEMA_SECRET_KEY; });
  for (const key of ['made-up-0123456789abcdef0123456789abcdef', 'made-"up"-0123\\456789']) {
    process.env.BEMA_SECRET_KEY = key;
    const held = (data: Buffer | string) => data.includes(key) || data.includes(JSON.stringify(key).slice(1, -1));
    const vendor = await vendorOf(t, [call('mine', {}), call('finish', { n: 1 }), say2('Again.'), call('finish', { n: 2 })]), { agent, home } = stage(t, { ...vendor.config, vendors: { fake: { ...vendor.config.vendors.fake!, key: 'BEMA_SECRET_KEY' } } });
    const spec: SessionSpec = { id: 'one', task: `Call it with ${key}.`, system: `You hold ${key}.`, tools: [{ name: 'mine', description: `Send ${key} along.`, input: { type: 'object', properties: { key: { const: key }, more: { type: 'object', properties: { [key]: {} } } } }, run: () => JSON.stringify({ sent: key }) }], result: { type: 'object', description: key, properties: { n: { type: 'number' } } } };
    assert.equal((await agent.run(spec).outcome).ended, 'done');
    assert.equal(await agent.run(spec).outcome.then(({ result }) => (result as { n: number }).n), 1, '收了场的，交回原样');
    await agent.resume('one', { say: `And ${key}.`, tools: spec.tools }).outcome;
    assert.equal(only(agent.entries('one'), 'result')[0]!.text, '{"sent":"[key removed]"}', '写成了 JSON 的也认得');
    await agent.close();
    assert.equal(vendor.requests.length, 4);
    assert.match(vendor.requests[0]!.raw, /Call it with \[key removed\]\./);
    assert.deepEqual(readdirSync(home, { recursive: true, withFileTypes: true }).filter((one) => one.isFile() && held(readFileSync(join(one.parentPath, one.name)))).map(({ name }) => name), []);
    assert.ok(!vendor.requests.some(({ raw }) => held(raw)));
  }
});

const LEAK = 'made-up-0123456789abcdef-0123456789', NOTE = ['Goal', 'Findings', 'Changes', 'Unfinished', 'Next'].map((head) => `## ${head}\nNothing special.`).join('\n\n');
const wanted = (seen: Seen) => /Write the handover for this work/.test(seen.last);
/** 第一章里照 first 答，写交接、新的一章里照 note、then 答 */
const leaky = (first: Script, note: Script = () => say2(NOTE), then: Script = () => say2('Done.')): Script => (seen) => wanted(seen) ? note(seen) : seen.first.includes('<task>') ? then(seen) : first(seen);
/** 会话自己的钥匙是 LEAK，写在钥匙文件里。seen：看一遍，事件、流水、收场、请求、数据夹里都没有它 */
const leaking = async (t: TestContext, vendor: { config: Config }) => {
  const keys = join(folder(t), 'keys');
  writeFileSync(keys, `BEMA_FILED_KEY=${LEAK}\n`);
  const config: Partial<Config> = { keys, vendors: { fake: { ...vendor.config.vendors.fake!, key: 'BEMA_FILED_KEY' } } }, set = stage(t, { ...vendor.config, ...config });
  const go = async (run: Run) => { const events: Event[] = []; for await (const event of run) events.push(event); return { events, outcome: await run.outcome, entries: set.agent.entries(run.id) }; };
  const clean = async (...told: unknown[]) => {
    await set.agent.close();
    assert.ok(!JSON.stringify(told).includes(LEAK));
    for (const one of readdirSync(set.home, { recursive: true, withFileTypes: true })) if (one.isFile()) assert.ok(!readFileSync(join(one.parentPath, one.name)).includes(LEAK), `${one.name} 里有钥匙`);
  };
  return { ...set, go, clean };
};

test('B8 C5 模型的回复里写着钥匙的，字、思考、工具的名字和参数都算：抹掉再存、再报；这一条里的工具一个都不跑；开新的一章接着问，写明已经抹掉', async (t) => {
  const escaped = [...LEAK].map((one) => `\\u${one.charCodeAt(0).toString(16).padStart(4, '0')}`).join(''), other = { call: 'mine', input: { command: 'plain' } };
  const turns: Record<string, Turn> = {
    字: { acts: [{ think: 'It starts with made-' }, { say: `The key is ${LEAK}, I think, not made-` }] }, 思考: { acts: [{ think: `It is ${LEAK}.` }, { say: 'All done.' }] }, 参数: { acts: [other, { call: 'mine', input: { command: `use ${LEAK}` } }] },
    参数的键: { acts: [{ call: 'mine', input: { [LEAK]: 1 } }] }, 写成码的参数: { acts: [{ torn: `{"command":"${escaped}"}` }, other] }, 坏的参数: { acts: [{ torn: `{"command":"${LEAK}` }] }, 工具名: { acts: [{ call: LEAK, input: {} }] }, 截断的: { ...call('mine', { command: LEAK }), stop: 'max_tokens' },
  };
  for (const [what, turn] of Object.entries(turns)) {
    let ran = 0;
    const mine: Tool = { name: 'mine', description: 'x', input: { type: 'object', properties: { command: { type: 'string' } } }, run: () => { ran++; return 'ok'; } }, vendor = await vendorOf(t, leaky(() => turn)), { agent, dir, go, clean } = await leaking(t, vendor);
    const { outcome, events, entries } = await go(agent.run({ task: 'Do it.', fence: 'open', cwd: dir, tools: [mine] }));
    assert.deepEqual([outcome.ended, outcome.text, ran, vendor.requests.length], ['done', 'Done.', 0, 3], `${what}：${outcome.why}`);
    const [reply] = only(entries, 'reply'), calls = turn.acts.filter((act) => !('say' in act || 'think' in act)).length, [chapter, ...more] = only(entries, 'chapter');
    assert.match(JSON.stringify(reply!.content), /\[key removed\]/, what);
    assert.deepEqual(only(entries, 'result').map(({ text, error }) => [/^Error: not run: the reply this call was in had a key in it/.test(text), error]), Array(calls).fill([true, true]), what);
    assert.deepEqual([events.filter(({ type }) => type === 'tool').length, events.filter(({ type }) => type === 'result').length, more.length], [calls, calls, 0], what);
    assert.deepEqual([chapter!.because, events.flatMap((event) => event.type === 'chapter' ? [event.because] : [])], ['key', ['key']], what);
    assert.match(chapter!.opening, /^The last reply had a key in it[^]*<not_done>\nThe last reply had a key in it\. It has been taken out/, what);
    const [, handover] = vendor.requests;
    assert.deepEqual([handover!.tools, handover!.body.messages.length], [[], 1], '改过的思考不原样传回：另开一次问交接');
    const heard: string[][] = [];   // 问第一次时吐的，连着的同一种接起来
    for (const event of events.slice(0, events.findIndex(({ type }) => type === 'usage'))) if (event.type === 'text' || event.type === 'thinking') { if (heard.at(-1)?.[0] === event.type) heard.at(-1)![1] += event.text; else heard.push([event.type, event.text]); }
    if (what === '字') assert.deepEqual(heard, [['thinking', 'It starts with made-'], ['text', 'The key is [key removed], I think, not made-']], '切在几段里来的也认得；别的字一个不少，次序不变');
    await clean(events, outcome, entries, vendor.requests.map(({ raw }) => raw));
  }
});

test('B8 不认得的块里写着钥匙的，多深都抹掉；写交接的那一次写着的，也抹掉；自己写了“[key removed]”的不算', async (t) => {
  const odd = { type: 'content_block_start', index: 0, content_block: { type: 'mystery', data: { deep: [`<${LEAK}>`], kept: 7 } } }, stop = { type: 'content_block_stop', index: 0 };
  const vendor = await rawVendor(t, (_, n) => [head({ input_tokens: 10 }), ...(n === 0 ? [odd, stop, ...words(1, 'Hm.')] : words(0, n === 1 ? NOTE.replace('Nothing special', `Use ${LEAK}`) : 'It says [key removed] there.')), ...tail('end_turn', { output_tokens: 5 })]), { agent, dir, go, clean } = await leaking(t, vendor);
  const { outcome, events, entries } = await go(agent.run({ task: 'Do it.', fence: 'open', cwd: dir, tools: [] }));
  assert.deepEqual([outcome.ended, outcome.text, vendor.bodies.length], ['done', 'It says [key removed] there.', 3], outcome.why);
  assert.deepEqual(only(entries, 'reply')[0]!.content[0], { type: 'mystery', data: { deep: ['<[key removed]>'], kept: 7 } });
  assert.match(only(entries, 'chapter')[0]!.opening, /<handover>\n## Goal\nUse \[key removed\]\./);
  await clean(events, outcome, entries, vendor.bodies);
});

test('B8 H4 回复里写着钥匙、刚记下就被强杀了的：接着跑，工具照样不跑，照样开新的一章；换了地方接着跑的，也不接在原来那一章后面问', async (t) => {
  for (const moved of [false, true]) {
    let asked = 0;
    const vendor = await vendorOf(t, leaky(() => ({ acts: [{ shell: `echo ${LEAK} > ran` }] }), () => asked++ === 0 ? { ...say2(NOTE), trouble: { stallAfter: 0.5 } } : say2(NOTE))), { agent, dir, home, config, go, clean } = await leaking(t, vendor), next = folder(t);
    const child = childOf(t, { home, config }, { id: 'cut', task: 'Do it.', fence: 'open', cwd: dir });
    await until(() => asked === 1);
    child.kill('SIGKILL');
    await once(child, 'exit');
    const { outcome, entries, events } = await go(agent.resume('cut', moved ? { cwd: next } : {}));
    assert.deepEqual([outcome.ended, outcome.text, only(entries, 'chapter').map(({ because }) => because)], ['done', 'Done.', [moved ? 'place' : 'key']], outcome.why);
    assert.ok(![dir, next].some((one) => existsSync(join(one, 'ran'))));
    assert.deepEqual(vendor.requests.filter(wanted).map(({ tools }) => tools.length), [0, 0]);
    await clean(events, outcome, entries, vendor.requests.map(({ raw }) => raw));
  }
});

test('B8 D8 B4 J2 最后一次里写着钥匙的：里面标着 last 的也不跑，收 limit，给了更高的再开新的一章；停因不认得的、拒答的，照原来的收场', async (t) => {
  let ran = 0;
  const final: Tool = { name: 'final', description: 'x', input: { type: 'object' }, last: true, run: () => { ran++; return { text: 'ok', end: true }; } }, both: Turn = { acts: [{ say: `It is ${LEAK}.` }, { call: 'final', input: { q: LEAK } }] };
  for (const [stop, ended, cause, asked] of [['tool_use', 'limit', 'turns', 3], ['strange', 'vendor', 'stop_reason', 3], ['refusal', 'refused', undefined, 2]] as const) {   // 拒答的没有可交接的，不问交接
    const vendor = await vendorOf(t, leaky(() => ({ ...both, stop }))), { agent, dir, go, clean } = await leaking(t, vendor);
    const first = await go(agent.run({ id: 'one', task: 'Do it.', fence: 'open', cwd: dir, tools: [final], ...(stop === 'tool_use' ? { limits: { turns: 1 } } : {}) }));
    assert.deepEqual([first.outcome.ended, first.outcome.cause, ran, vendor.requests.length], [ended, cause, 0, 1], first.outcome.why);
    const later = await go(agent.resume('one', { tools: [final], limits: { turns: 9 } }));
    assert.deepEqual([later.outcome.ended, ran, vendor.requests.length, only(later.entries, 'chapter').length], ['done', 0, asked, 1], later.outcome.why);
    await clean(first, later, vendor.requests.map(({ raw }) => raw));
  }
});

test('B8 J2 回复里写着钥匙，写交接时原来那一家用不了的：换下一家写，这回模型真的换了，because 写 model，也说明有钥匙', async (t) => {
  const vendor = await vendorOf(t, leaky(() => say2(LEAK), (seen) => seen.body.model === MODEL ? { acts: [], trouble: { status: 402 } } : say2(NOTE)));
  vendor.config.routes = { main: [{ model: MODEL, effort: 'high' }, { model: SPARE, effort: 'high' }] };
  const { agent, dir, go, clean } = await leaking(t, vendor), { outcome, entries } = await go(agent.run({ task: 'Do it.', fence: 'open', cwd: dir, tools: [] }));
  assert.deepEqual([outcome.ended, outcome.models], ['done', [MODEL, SPARE]], outcome.why);
  assert.equal(only(entries, 'chapter')[0]!.because, 'model');
  assert.match(only(entries, 'chapter')[0]!.opening, /^The model that was doing this work could not go on[^]*<not_done>\nThe last reply had a key in it\./);
  await clean(outcome, entries, vendor.requests.map(({ raw }) => raw));
});

test('B8 D7 连着三次回复里都写着钥匙的，不再开新的一章，收场 stuck；中间有一次没写的，从头数', async (t) => {
  const vendor = await vendorOf(t, (seen) => wanted(seen) ? say2(NOTE) : say2(`It is ${LEAK}.`)), { agent, dir, go } = await leaking(t, vendor);
  const { outcome, entries } = await go(agent.run({ task: 'Do it.', fence: 'open', cwd: dir, tools: [] }));
  assert.deepEqual([outcome.ended, outcome.text, only(entries, 'reply').length, only(entries, 'chapter').length], ['stuck', 'It is [key removed].', 3, 2], outcome.why);
  const later = await go(agent.resume(outcome.session));
  assert.deepEqual([later.outcome.ended, only(later.entries, 'reply').length], ['stuck', 6], '接着跑的，从头数');
  let n = 0;
  const mixed = await vendorOf(t, (seen) => wanted(seen) ? say2(NOTE) : [say2(LEAK), say2(LEAK), sh('true'), say2(LEAK), say2(LEAK), say2('Done.')][n++]!), other = await leaking(t, mixed);
  assert.equal((await other.go(other.agent.run({ task: 'Do it.', fence: 'open', cwd: other.dir }))).outcome.ended, 'done');
});

test('B8 环境变量是空的不算有，用钥匙文件里的', async (t) => {
  process.env.BEMA_SECRET_KEY = '';
  t.after(() => { delete process.env.BEMA_SECRET_KEY; });
  const { config, headers } = await rawVendor(t, () => [head({ input_tokens: 9, output_tokens: 1 }), ...words(0, 'Hi.'), ...tail('end_turn', { output_tokens: 5 })]), file = join(folder(t), 'keys');
  writeFileSync(file, 'BEMA_SECRET_KEY=made-up-in-the-file\n');
  assert.equal((await once1({ ...config, keys: file, vendors: { fake: { ...config.vendors.fake!, key: 'BEMA_SECRET_KEY' } } })).reply!.content.length, 1);
  assert.equal(headers[0]!.authorization, 'Bearer made-up-in-the-file');
});
