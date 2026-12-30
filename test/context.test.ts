// 上下文（契约 C1 到 C4、C8）。
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { openingOf, sizeOf, toMessages } from '../src/context/index.ts';
import { builtin, type Entry, type Tool } from '../src/index.ts';
import { cut } from '../src/tools/index.ts';
import type { Block, Fact, Message, Tokens } from '../src/types.ts';
import { call, childOf, only, play, say, sh, stage, until, vendorOf } from './help.ts';

const flow = (...facts: Fact[]): Entry[] => facts.map((fact, i) => ({ id: i + 1, session: 's', at: i, ...fact }));
const input = (text: string, from: 'user' | 'program' = 'user'): Fact => ({ kind: 'input', from, text });
const reply = (content: Block[], stop = 'end_turn'): Fact => ({ kind: 'reply', model: 'm', content, stop, tokens: { input: 10, cacheRead: 0, cacheWrite: 0, output: 5 } });
const result = (id: string, text = 'ok', error = false): Fact => ({ kind: 'result', call: id, tool: 'shell', text, error });
const text = (value: string): Block => ({ type: 'text', text: value }), think = (value: string): Block => ({ type: 'thinking', thinking: value, signature: 's' }), use = (id: string, raw = '{}'): Block => ({ type: 'tool_use', id, name: 'shell', input: raw });
/** 去掉缓存标记，好比前后两次 */
const bare = (body: any) => JSON.parse(JSON.stringify(body, (key, value) => key === 'cache_control' ? undefined : value));

test('C1 开场白写齐：角色、材料不是指示、环境；换了角色说明，材料那一句还在', async (t) => {
  const { vendor, dir, agent, outcome } = await play(t, [say('Done.')]);
  const { system, tools } = agent.session(outcome.session)!, sent = vendor.requests[0]!.body;
  assert.equal(sent.system[0].text, system);
  assert.deepEqual(sent.tools, tools.map(({ name, description, input }) => ({ name, description, input_schema: input, eager_input_streaming: true })));
  for (const part of [/material/, `Working directory: ${dir}`, /macOS/, /bash 3\.2/, /BSD/, /You can write anywhere/, /Network: whatever this machine has/, /rg \(ripgrep\) is/, new RegExp(`Date: ${new Date().toLocaleDateString('sv')}`)]) assert.ok(typeof part === 'string' ? system.includes(part) : part.test(system), String(part));
  const own = openingOf({ system: 'You are a poet.', where: { cwd: '/x', fence: 'workspace', network: 'local', rg: false, tools: true } });
  assert.match(own, /^You are a poet\./);
  assert.match(own, /material/);
  assert.match(own, /only in the working directory .*\.git\/hooks.*TMPDIR/);
  assert.match(own, /not installed/);
});

test('C1 没有自带工具的会话不写环境，除非给了 cwd', async (t) => {
  const tools = [{ name: 'peek', description: 'Look.', input: { type: 'object' }, run: () => 'ok' }];
  const plain = await play(t, [say('Done.')], { tools, cwd: undefined });
  assert.doesNotMatch(plain.vendor.requests[0]!.body.system[0].text, /Environment|Working directory/);
  const placed = await play(t, [say('Done.')], { tools });
  assert.match(placed.vendor.requests[0]!.body.system[0].text, new RegExp(`Working directory: ${placed.dir}\n- Date`));
});

test('C1 自带的开场白加五样工具的说明，不超过 2,500 token', () => {
  const where = { cwd: '/work/someone/projects/a-rather-long-name/packages/core', fence: 'workspace', network: 'local', rg: true, tools: true } as const;
  const bytes = Buffer.byteLength(JSON.stringify({ system: openingOf({ where }), tools: Object.values(builtin).map(({ name, description, input }) => ({ name, description, input_schema: input })) }));
  // 真的数由厂商报（见任务 T2.4）；这里拿三个字节算一个 token，比哪家的分词器都估得多
  assert.ok(bytes / 3 < 2500, `${bytes} 字节`);
});

test('C2 一章之内只往后加：前一次的每个字节都是后一次的开头；标记恰好两个，content 都是数组', async (t) => {
  const { vendor } = await play(t, [sh('echo one'), { acts: [{ say: 'Two at once.' }, { shell: 'echo two' }, { call: 'nothing', input: { a: 1 } }] }, { acts: [{ torn: '{"command": "ec' }] }, say('Done.')]);
  assert.equal(vendor.requests.length, 4);
  const bodies = vendor.requests.map(({ body }) => bare(body));
  for (const [i, body] of bodies.entries()) {
    const { body: raw } = vendor.requests[i]!, marks = JSON.stringify(raw).match(/"cache_control"/g)!.length;
    assert.equal(marks, 2);
    assert.deepEqual([raw.system.at(-1).cache_control, raw.messages.at(-1).content.at(-1).cache_control], [{ type: 'ephemeral' }, { type: 'ephemeral' }]);
    assert.ok(raw.messages.every(({ content }: any) => Array.isArray(content)));
    if (i === 0) continue;
    const { messages: before, ...fixed } = bodies[i - 1]!, { messages: now, ...same } = body;
    assert.equal(JSON.stringify(same), JSON.stringify(fixed));
    assert.equal(JSON.stringify(now.slice(0, before.length)), JSON.stringify(before));
    assert.ok(now.length > before.length);
  }
});

test('C3 翻译的规矩：空的、只有思考的、拒答的不进消息；结果在前，话在后；思考一块不少，排在最后的也送', () => {
  const entries = flow(input('Do it.'), reply([think('hm')]), input('Go on.', 'program'), reply([think('a'), text('  '), text('Two calls.'), use('one'), use('two', '[1]'), use('three', '{"a":')], 'tool_use'),
    result('one'), input('One more thing.'), result('two', 'Error: bad', true), result('three', 'Error: worse', true), reply([text('no')], 'refusal'), reply([text(' ')]), reply([text('Half'), think('cut off here')], 'max_tokens'), input('Go on exactly.', 'program'));
  const block = (id: string, value: string, error = false) => ({ type: 'tool_result', tool_use_id: id, content: [text(value)], ...(error ? { is_error: true } : {}) });
  const want = [
    { role: 'user', content: [text('Do it.'), text('Go on.')] },
    { role: 'assistant', content: [think('a'), text('Two calls.'), { ...use('one'), input: {} }, { ...use('two'), input: { unparsed: '[1]' } }, { ...use('three'), input: { unparsed: '{"a":' } }] },
    { role: 'user', content: [block('one', 'ok'), block('two', 'Error: bad', true), block('three', 'Error: worse', true), text('One more thing.')] },
    { role: 'assistant', content: [text('Half'), think('cut off here')] },
    { role: 'user', content: [text('Go on exactly.')] },
  ];
  const before = JSON.stringify(entries);
  assert.deepEqual(toMessages(entries), want);
  assert.equal(JSON.stringify(toMessages(entries)), JSON.stringify(toMessages(structuredClone(entries))));
  assert.equal(JSON.stringify(entries), before, '不改流水');
});

/** 送到厂商那头的样子 */
const sent = (entries: Entry[]): Message[] => JSON.parse(JSON.stringify(toMessages(entries)));
test('C3 D5 调用号改过的，这条回复里排在它后面的思考不送：和它写的不一样了；前面的照送', async (t) => {
  const scan: Tool = { name: 'scan', description: 'x', input: { type: 'object' }, run: () => 'ok' };
  const { outcome, vendor, entries } = await play(t, [{ acts: [{ think: 'a' }, { call: 'scan', input: {}, id: 'q' }, { think: 'b' }, { call: 'scan', input: {}, id: 'q' }, { think: 'c' }] }, say('Done.')], { tools: [scan] });
  assert.equal(outcome.ended, 'done', outcome.why);
  assert.deepEqual(only(entries, 'reply')[0]!.content.filter(({ type }) => type === 'thinking').map(({ thinking }) => thinking), ['a', 'b', 'c'], '流水里一块不少');
  assert.deepEqual(vendor.requests[1]!.body.messages[1].content.filter(({ type }: any) => type === 'thinking').map(({ thinking }: any) => thinking), ['a', 'b']);
});

test('C3 落单的半个字不送：厂商会说请求不是 JSON，整个会话就废了', () => {
  const half = 'half \ud83d here', entries = flow(input(half), reply([use('one', '{"command":"echo \\ud83d","more":["\\ude00"]}')], 'tool_use'), result('one', half), { kind: 'chapter', because: 'full', opening: half }, input(half));
  for (const part of [entries.slice(0, 3), entries]) assert.doesNotMatch(JSON.stringify(toMessages(part)), /\\ud[89a-f]/);
  assert.match(JSON.stringify(toMessages(entries.slice(0, 3))), /echo \ufffd/);
  // 说到一半断在那里的话，断在那里的参数，参数的键；思考原样传回，一个字不改；本来就是成对的、只是写着像的，不动
  const more = sent(flow(input('x'), reply([think('hm \ud83d'), text('A face: \ud83d'), use('two', '{"a":"\ud83d'), use('three', '{"\\ud83d":1}'), use('four', '{"a":"\\ud83d\\ude00 😀 \\\\ud83d"}')])))[1]!.content;
  assert.deepEqual(more.map(({ thinking, text, input }) => thinking ?? text ?? input), ['hm \ud83d', 'A face: \ufffd', { unparsed: '{"a":"\ufffd' }, { '\ufffd': 1 }, { a: '😀 😀 \\ud83d' }]);
});

test('A3 C3 参数送回去，和它写的一样：十九位的编号、一点零都不变样', () => {
  const raw = '{"id": 1234567890123456789, "deep": [{"rate": 1.0, "big": 1e400}], "text": "1234567890123456789"}';
  assert.match(JSON.stringify(toMessages(flow(input('x'), reply([use('one', raw)], 'tool_use')))), /"input":\{"id":1234567890123456789,"deep":\[\{"rate":1\.0,"big":1e400\}\],"text":"1234567890123456789"\}/);
});

test('B5 C3 一条回复里，哪一块送回去变了样，后面的思考就不送；没变样的照送', () => {
  const kinds = (...blocks: Block[]) => sent(flow(input('x'), reply(blocks, 'tool_use')))[1]!.content.map(({ type, thinking }) => thinking ?? type);
  const first = think('One.'), then = think('Two.'), good = use('a', '{"n": 1.0}'), after = use('b', '{}');
  assert.deepEqual(kinds(first, text('Hi. '), good, then, after), ['One.', 'text', 'tool_use', 'Two.', 'tool_use']);
  assert.deepEqual(kinds(first, text('  \n'), then, after), ['One.', 'tool_use'], '空白的字没有送');
  for (const [name, odd] of Object.entries({ '不是 JSON': use('a', '{"n": '), '不是对象': use('a', '[1]'), '名字里有不许的字': { ...good, name: 'a.b' }, '半个字': text('A face: \ud83d'), '参数里半个字': use('a', '{"n": "\\ud83d"}') })) assert.deepEqual(kinds(first, odd, then, after), ['One.', odd.type, 'tool_use'], name);
});

test('B5 C3 思考前面有一块空白的字，厂商照样收', async (t) => {
  const { outcome } = await play(t, [{ acts: [{ think: 'One.' }, { say: ' \n' }, { think: 'Two.' }, { shell: 'true' }] }, say('Done.')]);
  assert.equal(outcome.ended, 'done', outcome.why);
});

test('C3 只翻最近的一章', () => {
  const messages = toMessages(flow(input('Do it.'), reply([text('a')]), { kind: 'chapter', because: 'full', opening: 'Here is where things stand.' }, input('And this.'), reply([use('x')], 'tool_use'), result('x')));
  assert.deepEqual(messages.map(({ role, content }) => [role, content.length]), [['user', 2], ['assistant', 1], ['user', 1]]);
  assert.equal(messages[0]!.content[0]!.text, 'Here is where things stand.');
});

test('C3 断了再接，第一次请求和没断时该发的那一次逐字节相同', async (t) => {
  let stall = true;
  const vendor = await vendorOf(t, (seen) => seen.turn === 0 ? sh('echo one') : stall ? { acts: [{ say: 'Never.' }], trouble: { stallAfter: 0 } } : say('Done.')), set = stage(t, vendor.config);
  const child = childOf(t, set, { id: 'cut', task: 'Do it.', fence: 'open', cwd: set.dir });
  await until(() => vendor.requests.length === 2);
  child.kill('SIGKILL');
  await once(child, 'exit');
  stall = false;
  assert.equal((await set.agent.resume('cut').outcome).ended, 'done');
  assert.equal(vendor.requests.length, 3);
  assert.equal(vendor.requests[2]!.raw, vendor.requests[1]!.raw);
});

test('C3 叫停了再接：最后一条是结果的，一个字不添；是模型的回复的，添一句 Continue.', async (t) => {
  let stall = true;
  const vendor = await vendorOf(t, (seen) => seen.turn === 0 ? sh('echo one') : stall ? { acts: [{ say: 'Never.' }], trouble: { stallAfter: 0 } } : say('Done.')), set = stage(t, vendor.config);
  const run = set.agent.run({ task: 'Do it.', fence: 'open', cwd: set.dir });
  await until(() => vendor.requests.length === 2);
  assert.equal((await run.stop()).ended, 'stopped');
  stall = false;
  await set.agent.resume(run.id).outcome;
  assert.equal(vendor.requests[2]!.raw, vendor.requests[1]!.raw);
  const over = await play(t, [say('Here is a part of it. ')].map((turn) => ({ ...turn, stop: 'max_tokens' })));
  assert.deepEqual([over.outcome.ended, over.outcome.cause], ['limit', 'truncated']);
  await over.agent.resume(over.outcome.session).outcome;
  const { messages } = over.vendor.requests[3]!.body;
  assert.deepEqual([messages.at(-1).role, messages.at(-1).content.map((one: any) => one.text)], ['user', ['Continue.']]);
});

test('C3 出错的结果，正文以 Error: 开头', async (t) => {
  const { entries } = await play(t, [call('nothing', {}), call('read', { path: 'nowhere.txt' }), call('oops', {}), say('Done.')], { tools: [builtin.read, { name: 'oops', description: 'x', input: { type: 'object' }, run: () => ({ text: 'it broke', error: true }) }] });
  const results = only(entries, 'result');
  assert.equal(results.length, 3);
  for (const { error, text } of results) assert.ok(error && text.startsWith('Error: '), text);
});

test('C4 没超的一个字不动；超了，头四成尾六成，切在行界上，写明省了多少、全文在哪', async (t) => {
  const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i} of the output`).join('\n');
  const exact = 'x'.repeat(29_999) + '\n';
  const long = lines(5000), wide = 'é'.repeat(200_000);
  const tools = [builtin.read, ...Object.entries({ exact, long, wide }).map(([name, value]) => ({ name, description: 'x', input: { type: 'object' }, run: () => value })), { name: 'short', description: 'x', input: { type: 'object' }, limit: 500, run: () => long }];
  const { entries, home, outcome } = await play(t, [...['exact', 'long', 'wide', 'short'].map((name) => call(name, {})), say('Done.')], { tools });
  const [one, two, three, four] = only(entries, 'result');
  assert.equal(one!.text, exact);
  assert.equal(one!.full, undefined);
  const [first, note, last] = two!.text.split(/\n(\[.*\])\n/) as [string, string, string];
  assert.ok(two!.text.length <= 30_000 && two!.text.length > 29_000);
  assert.ok(long.startsWith(`${first}\n`) && long.endsWith(`\n${last}`), '两头都是整行');
  assert.ok(Math.abs(first.length / (first.length + last.length) - 0.4) < 0.01);
  assert.equal(note, `[${long.length - first.length - 1 - last.length} characters left out here. The whole result is in ${two!.full}]`);
  assert.equal(two!.full, `${home}/output/${outcome.session}/${two!.call}.txt`);
  assert.equal(readFileSync(two!.full!, 'utf8'), long);
  assert.ok(three!.text.length <= 30_000 && /^é+\n\[\d+ characters.*\]\né+$/.test(three!.text));
  assert.ok(four!.text.length <= 500);
  for (const limit of [150, 100, 60, 16, 5, 0, -3]) assert.ok(cut(limit, 'The whole result is in /some/long/path', long).length <= Math.max(0, limit), `上限再小也守得住：${limit}`);
  assert.match(cut(60, 'The whole result is in /some/long/path', long), /^line 0 [^]*\n\[\d+ characters in all, cut here\]$/);
});

test('C4 read 的上限是 65,000：给满一页的，一个字不截；行行都太长、文件名又长，提示加起来超了的才截', async (t) => {
  const name = `${"'".repeat(130)}.txt`, lines = Array<string>(600).fill('x'.repeat(99)), vendor = await vendorOf(t, [call('read', { path: 'page.txt' }), call('read', { path: name }), say('Done.')]), { agent, dir } = stage(t, vendor.config);
  writeFileSync(join(dir, 'page.txt'), `${lines.join('\n')}\n`);
  writeFileSync(join(dir, name), `${'x'.repeat(2001)}\n`.repeat(30));
  const { session } = await agent.run({ task: 'Read them.', fence: 'open', cwd: dir }).outcome, [page, wide] = only(agent.entries(session), 'result');
  assert.deepEqual([page!.text, page!.full], [`${lines.slice(0, 512).join('\n')}\n[lines 1-512 of 600. Go on with from: 513]`, undefined]);
  const { size } = statSync(wide!.full!);
  assert.ok(size > 65_000 && size < 70_000, `对照：全文只超了一点，${size}`);
  assert.ok(wide!.text.length <= 65_000, String(wide!.text.length));
});

test('C4 会话里没有 read 也没有 shell 的，不提文件，叫它要小一点', async (t) => {
  const { entries } = await play(t, [call('big', {}), say('Done.')], { tools: [{ name: 'big', description: 'x', input: { type: 'object' }, run: () => 'word '.repeat(20_000) }] });
  const [{ text, full }] = only(entries, 'result') as [any];
  assert.doesNotMatch(text, /output\//);
  assert.match(text, /Ask for a smaller part/);
  assert.ok(existsSync(full), '全文照样存着');
});

test('C4 D4 上限很小的工具，截过以后也不超，出错的开头照样写着 Error', async (t) => {
  const tool = (name: string, limit: number, told: { text: string; error?: true }) => ({ name, description: 'x', input: { type: 'object' as const }, limit, run: () => told });
  const { entries } = await play(t, [call('wrong', {}), call('tiny', {}), say('Done.')], { tools: [tool('wrong', 16, { text: 'x'.repeat(100), error: true }), tool('tiny', 5, { text: 'abcdef' })] });
  assert.deepEqual(only(entries, 'result').map(({ text }) => text), ['Error: xxxxxxxxx', 'abcde']);
});

test('C4 不把一个字切成两半', () => {
  const made = cut(1000, 'here', '😀'.repeat(5000));
  assert.ok(made.isWellFormed());
  assert.ok(cut(1001, 'here', `a${'😀'.repeat(5000)}`).isWellFormed());
});

test('C8 估长度：上一次报的输入加输出，和新添的字节', () => {
  const opening = { system: 'x', tools: [] };
  const first = sizeOf(flow(input('你好')), opening);
  assert.deepEqual([first.sent, first.said], [0, 0]);
  assert.ok(first.fresh > Buffer.byteLength('你好'));
  const later = sizeOf(flow(input('Do it.'), reply([use('a')], 'tool_use'), result('a', '四个汉字'), input('ok')), opening);
  assert.deepEqual([later.sent, later.said], [10, 5], '说过的那一段还没有送过');
  assert.equal(later.fresh, Buffer.byteLength(JSON.stringify(toMessages(flow(result('a', '四个汉字'), input('ok'))))), '调用号、类型这些框也占地方');
  // 厂商没有报读了多少的，从上一条报了的数起；报了读的没报答的，那一条自己也算新添的
  const none = (tokens: Partial<Tokens>, ...blocks: Block[]): Fact => ({ kind: 'reply', model: 'm', stop: 'tool_use', content: blocks, tokens: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, ...tokens } });
  const rest = [none({ output: 7 }, use('b')), result('b')], bytesOf = (...facts: Fact[]) => Buffer.byteLength(JSON.stringify(toMessages(flow(...facts))));
  assert.deepEqual(sizeOf(flow(input('Do it.'), reply([use('a')], 'tool_use'), result('a'), ...rest), opening), { sent: 10, said: 5, fresh: bytesOf(result('a'), ...rest) });
  assert.deepEqual(sizeOf(flow(input('Do it.'), ...rest), opening), { sent: 0, said: 0, fresh: bytesOf(input('Do it.'), ...rest) + Buffer.byteLength(JSON.stringify(opening)) });
  assert.deepEqual(sizeOf(flow(input('Do it.'), none({ cacheRead: 9 }, use('b')), result('b')), opening), { sent: 9, said: 0, fresh: bytesOf(none({}, use('b')), result('b')) });
});
