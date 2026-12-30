// 循环（契约 D1 到 D6）。
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { builtin, type Tool } from '../src/index.ts';
import { nameOf } from '../src/place/index.ts';
import { Store } from '../src/store/index.ts';
import { call, head, lines, MODEL, only, play, rawVendor, say, sh, stage, tail, until, use, vendorOf, words, type Turn } from './help.ts';

const mine = (name: string, run: Tool['run'], more: Partial<Tool> = {}): Tool => ({ name, description: 'x', input: { type: 'object' }, run, ...more });
const src = join(import.meta.dirname, '../src');
const code = Object.fromEntries(readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.ts')).map((name) => [name, readFileSync(join(src, name), 'utf8')]));

test('D1 只有一个循环：叫模型的只有一处，跑工具的只有一处', () => {
  const where = (use: RegExp) => Object.keys(code).filter((name) => use.test(code[name]!.replace(/^import .*$/gm, '')));
  assert.deepEqual(where(/\battempt\(/), ['loop/ask.ts']);
  assert.deepEqual(where(/\btool\.run\(/), ['loop/run.ts']);
  assert.deepEqual(where(/\bnext\(live\.entries/), ['loop/session.ts']);
});

test('D2 自己的毛病收场 broken，带着调用栈，不抛', async (t) => {
  const vendor = await vendorOf(t, () => {
    const db = new DatabaseSync(join(set.home, 'bema.sqlite'));
    db.exec('drop table inbox');
    db.close();
    return say('Done.');
  }), set = stage(t, vendor.config);
  const { ended, why } = await set.agent.run({ task: 'Do it.', tools: [] }).outcome;
  assert.equal(ended, 'broken');
  assert.match(why, /inbox/);
  assert.match(why, /\n\s+at .*store\/index\.ts/);
});

test('D3 截断的回复，里面的工具一个都不跑，各回一条错误，叫它重发、写少一点', async (t) => {
  const { dir, entries, outcome } = await play(t, [{ acts: [{ say: 'Writing.' }, { shell: 'touch one' }, { torn: '{"command": "touch tw' }], stop: 'max_tokens' }, sh('touch three'), say('Done.')]);
  assert.deepEqual(readdirSync(dir), ['three']);
  const [one, two] = only(entries, 'result');
  for (const result of [one!, two!]) assert.ok(result.error && /output limit.*Send it again and write less/.test(result.text));
  assert.deepEqual([outcome.ended, outcome.text], ['done', 'Done.']);
});

test('D3 只有字的叫它接着写，几段连起来才是一次回答；只有思考的叫它少想', async (t) => {
  const { outcome, vendor } = await play(t, [sh('true'), { acts: [{ say: 'The first half, ' }], stop: 'max_tokens' }, { acts: [{ think: 'Still thinking' }], stop: 'max_tokens' }, say('and the second.')]);
  assert.deepEqual([outcome.ended, outcome.text], ['done', 'The first half, and the second.']);
  assert.match(vendor.requests[2]!.last, /Go on exactly where it stopped/);
  assert.match(vendor.requests[3]!.last, /Think less and act now/);
});

test('D3 连着第三次截断的时候正好有人插话，照样收场；话记下了，接着跑时带上', async (t) => {
  const vendor = await vendorOf(t, ({ n }) => { if (n === 2) run.steer('More, please.'); return n < 3 ? { ...say('x'), stop: 'max_tokens' } : say('Done.'); }), { agent } = stage(t, vendor.config), run = agent.run({ task: 'Do it.', tools: [] });
  const { ended, cause } = await run.outcome;
  assert.deepEqual([ended, cause, vendor.requests.length], ['limit', 'truncated', 3]);
  assert.equal((await agent.resume(run.id).outcome).ended, 'done');
  assert.match(vendor.requests[3]!.last, /More, please\.$/);
});

test('D3 连着三次都截断，收场 limit；中间有一次说完了的，重新数', async (t) => {
  const cut: Turn = { acts: [{ say: 'And ' }], stop: 'max_tokens' };
  const over = await play(t, [cut]);
  assert.deepEqual([over.outcome.ended, over.outcome.cause, over.outcome.text, over.vendor.requests.length], ['limit', 'truncated', 'And And And ', 3]);
  assert.equal((await play(t, [cut, cut, sh('true'), cut, cut, say('done.')])).outcome.ended, 'done');
});

test('D4 每个调用恰好一条结果，次序照原来的：抛错的、参数不对的、没有的工具、坏的 JSON、不是对象的', async (t) => {
  const tools = [builtin.shell, mine('throws', () => { throw new Error('no luck'); }), mine('rejects', async () => { await sleep(5); throw 'plain string'; }), mine('odd', () => ({ text: 42 }) as any), mine('empty', () => '')];
  const acts: Turn['acts'] = [{ call: 'throws', input: {}, id: 'a' }, { call: 'shell', input: { cmd: 'ls' }, id: 'b' }, { call: 'fly', input: {}, id: 'c' }, { torn: '{"command": "ls', id: 'd' }, { call: 'shell', input: ['ls'], id: 'e' }, { call: 'rejects', input: {}, id: 'f' }, { call: 'odd', input: {}, id: 'g' }, { call: 'empty', input: {}, id: 'h' }, { shell: 'echo fine', id: 'i' }];
  const { entries, vendor, outcome } = await play(t, [{ acts }, say('Done.')], { tools });
  assert.equal(outcome.ended, 'done');
  const results = only(entries, 'result');
  assert.deepEqual(results.map((result) => [result.call, result.error]), [['a', true], ['b', true], ['c', true], ['d', true], ['e', true], ['f', true], ['g', true], ['h', false], ['i', false]]);
  const said = results.map(({ text }) => text);
  assert.equal(said[0], 'Error: no luck');
  assert.match(said[1]!, /wrong input for shell: input must have required property 'command'/);
  assert.match(said[2]!, /no tool named fly\. The tools are: shell, throws, rejects, odd, empty/);
  assert.match(said[3]!, /not a valid JSON object/);
  assert.match(said[4]!, /not a valid JSON object/);
  assert.deepEqual(said.slice(5), ['Error: plain string', 'Error: the tool gave back {"text":42}, which is not text', '(no output)', 'fine\n[exit code 0]']);
  const calls = only(entries, 'reply')[0]!.content.filter(({ type }) => type === 'tool_use');
  assert.deepEqual([calls[3]!.input, calls[4]!.input], ['{"command": "ls', '["ls"]'], '流水里存原文');
  const sent = vendor.requests[1]!.body.messages[1].content.filter(({ type }: any) => type === 'tool_use');
  assert.deepEqual([sent[3].input, sent[4].input], [{ unparsed: '{"command": "ls' }, { unparsed: '["ls"]' }]);
});

test('C4 D4 我们自己退回的话也照工具的结果截：几千个许的值、几百样工具，留头留尾，全文存着', async (t) => {
  const many = Array.from({ length: 6000 }, (_, i) => `value-${i}`), picky: Tool = { name: 'picky', description: 'x', input: { type: 'object', properties: { one: { enum: many } } }, run: () => 'ok' };
  const { entries } = await play(t, [{ acts: [{ call: 'picky', input: { one: 'none of them' } }, { call: 'fly', input: {} }] }, say('Done.')], { tools: [picky, ...Array.from({ length: 300 }, (_, i) => mine(`a-tool-with-a-long-name-${i}-${'x'.repeat(90)}`, () => 'ok'))] });
  const [wrong, none] = only(entries, 'result').map(({ text }) => text) as [string, string], full = only(entries, 'result').map((one) => readFileSync(one.full!, 'utf8'));
  assert.match(wrong, /^Error: wrong input for picky: one must be equal to one of the allowed values: \["value-0","value-1"/);
  assert.match(none, /^Error: there is no tool named fly\. The tools are: picky, a-tool-with-a-long-name-0-x+, /);
  for (const [i, text] of [wrong, none].entries()) assert.deepEqual([text.length <= 30_000, text.slice(-50), text.includes('Ask for a smaller part')], [true, full[i]!.slice(-50), true]);
  assert.match(full[0]!, /"value-0",("value-\d+",){5998}"value-5999"/);
});

test('D4 抛出来的不管是什么，都写成字，原因也写上；会话不死', async (t) => {
  const down = Object.assign(new AggregateError([new Error('connect ECONNREFUSED ::1:80'), new Error('connect ECONNREFUSED 127.0.0.1:80')]), { code: 'ECONNREFUSED' }), loop = new Error('round');
  loop.cause = loop;
  const bad: [unknown, RegExp][] = [
    [Object.assign(new Error('x'), { message: null }), /^Error: null$/], [Object.assign(new Error('x'), { message: ['name is required', 'age is required'] }), /^Error: \[ 'name is required', 'age is required' \]$/],
    [Object.assign(Object.create(null), { code: 7 }), /code: 7/], [{ status: 404, detail: 'gone' }, /status: 404, detail: 'gone'/], [undefined, /^Error: undefined$/], [new TypeError(''), /^Error: TypeError$/],
    [new TypeError('fetch failed', { cause: new Error('bad port') }), /^Error: fetch failed: bad port$/], [down, /^Error: connect ECONNREFUSED ::1:80: connect ECONNREFUSED 127\.0\.0\.1:80$/], [loop, /^Error: round$/],
  ];
  const { entries, outcome } = await play(t, [{ acts: bad.map((_, n) => ({ call: 'throws', input: { n } })) }, say('Done.')], { tools: [mine('throws', ({ n }) => { throw bad[n]![0]; })] });
  assert.equal(outcome.ended, 'done', outcome.why);
  for (const [n, { text, error }] of only(entries, 'result').entries()) { assert.ok(error); assert.match(text, bad[n]![1]); }
});

test('E1 参数里直接写着的整数，绝对值超过 2^53 的，变成 JavaScript 的数再写出去就不一定是它了：不跑，叫它写成字符串', async (t) => {
  const ran: unknown[] = [], tools = [builtin.shell, mine('look', (input) => { ran.push(input); return 'ok'; }, { input: { type: 'object', properties: { command: { type: ['string', 'integer'] }, note: { type: 'string' } } } })];
  tools[0] = { ...tools[1]!, name: 'shell' };   // torn 只叫得动 shell
  // 2 的 60 次方变成数还是它，写出去就是另外几个字了
  const over = ['1234567890123456789', '1152921504606846976', '9007199254740993', '-9007199254740993', '9007199254740993.0', '9007199254740993e0', '1e400', '-1e400'], fine = ['{"command": 9007199254740992, "note": "1234567890123456789"}', '{"command": -9007199254740992}', '{"command": "x", "rate": 1e30}'];
  const { entries } = await play(t, [{ acts: [...over.map((number) => `{"command": "x", "deep": [{"id": ${number}}]}`), ...fine].map((torn) => ({ torn })) }, say('Done.')], { tools });
  assert.deepEqual(only(entries, 'result').map(({ text }) => text), [...over.map((number) => `Error: the number ${number} is too large to be passed on exactly, so the call was not run. If that field takes text, send it as a string`), ...fine.map(() => 'ok')]);
  assert.deepEqual(ran, [{ command: 9007199254740992, note: '1234567890123456789' }, { command: -9007199254740992 }, { command: 'x', rate: 1e30 }]);
});

test('D4 工具名不合规矩的，流水里存原文，送回去时换干净，会话接得下去', async (t) => {
  const names = ['shell.run 到月球', 'n'.repeat(129), '', 'fine-One_2'], { entries, vendor, outcome } = await play(t, [{ acts: names.map((name) => ({ call: name, input: {} })) }, say('Done.')]);
  assert.equal(outcome.ended, 'done');
  const namesIn = (content: any[]) => content.filter(({ type }) => type === 'tool_use').map(({ name }) => name);
  assert.deepEqual(namesIn(only(entries, 'reply')[0]!.content), names);
  assert.deepEqual(namesIn(vendor.requests[1]!.body.messages[1].content), ['shell_run____', 'n'.repeat(128), '_', 'fine-One_2']);
  assert.ok(only(entries, 'result').every(({ error, text }, i) => error && text.includes(`there is no tool named ${names[i]}. `)));
});

test('D4 没有名字的调用，当名字是空的：结果写明没有这个工具，会话接得下去', async (t) => {
  const tokens = { input_tokens: 10, output_tokens: 5 }, { bodies, config } = await rawVendor(t, (_, n) => n === 0 ? [head(tokens), ...use(0, 'call_1', undefined as any, '{}'), ...tail('tool_use', tokens)] : [head(tokens), ...words(0, 'Done.'), ...tail('end_turn', tokens)]);
  const { agent } = stage(t, config), outcome = await agent.run({ id: 'one', task: 'Do it.', tools: [mine('work', () => 'ok')] }).outcome;
  assert.equal(outcome.ended, 'done', outcome.why);
  assert.equal(bodies[1].messages[1].content[0].name, '_');
  assert.match(only(agent.entries('one'), 'result')[0]!.text, /no tool named \. The tools are: work/);
});

test('D4 停因不认得的回复，里面的调用一个都不跑，照实写没有跑；还没写就断了的，接着跑也不补跑', async (t) => {
  const ran: string[] = [], tools = [mine('fetch', () => { ran.push('fetch'); return 'ok'; }, { repeatable: true }), mine('work', () => { ran.push('work'); return 'ok'; })];
  const note = ['Goal', 'Findings', 'Changes', 'Unfinished', 'Next'].map((one) => `## ${one}\nx`).join('\n');
  const { agent, home, outcome, entries, vendor } = await play(t, (seen) => seen.n === 0 ? { acts: [{ call: 'fetch', input: {} }, { call: 'work', input: {} }], stop: 'pause_turn' } : say(note), { tools });
  assert.deepEqual([outcome.ended, outcome.cause, entries.map(({ kind }) => kind)], ['vendor', 'stop_reason', ['input', 'reply', 'result', 'result', 'end']]);
  for (const { error, text } of only(entries, 'result')) assert.ok(error && /was not run/.test(text), text);
  assert.equal((await agent.resume(outcome.session, { tools }).outcome).ended, 'done');
  assert.deepEqual([ran, vendor.requests[1]!.raw.match(/was not run/g)?.length], [[], 2]);
  const store = new Store(home, false);   // 回复落了盘，结果还没写就断了
  store.add(outcome.session, { kind: 'input', from: 'user', text: 'More.' });
  store.add(outcome.session, { kind: 'reply', model: MODEL, stop: 'pause_turn', tokens: { input: 1, cacheRead: 0, cacheWrite: 0, output: 1 }, content: tools.map(({ name }) => ({ type: 'tool_use', id: `late_${name}`, name, input: '{}' })) });
  store.close();
  assert.equal((await agent.resume(outcome.session, { tools }).outcome).cause, 'stop_reason');
  assert.deepEqual([ran, only(agent.entries(outcome.session), 'result').filter(({ call, text }) => /^late_/.test(call) && /was not run/.test(text)).length], [[], 2]);
});

test('H2 D4 被打断的，留住跑到一半的输出，写明是叫停还是时间到了、可能做了一部分；没轮到的写没有跑，会话接得下去', async (t) => {
  const partly = 'It may be partly done: look at how things are now before you go on';
  const vendor = await vendorOf(t, (seen) => seen.turn === 0 ? { acts: [{ shell: 'echo began; sleep 60; echo never' }, { shell: 'touch late' }] } : say('Done.')), set = stage(t, vendor.config);
  const run = set.agent.run({ task: 'Do it.', fence: 'open', cwd: set.dir });
  for await (const event of run) if (event.type === 'output') void run.stop();
  assert.equal((await run.outcome).ended, 'stopped');
  const [one, two] = only(set.agent.entries(run.id), 'result');
  assert.deepEqual([one!.error, one!.text], [true, `Error: began\n[interrupted: the session was stopped. ${partly}]`]);
  assert.ok(two!.error && /not run: the session was stopped/.test(two!.text), two!.text);
  assert.equal(existsSync(join(set.dir, 'late')), false);
  assert.equal((await set.agent.resume(run.id).outcome).ended, 'done');

  const late = await play(t, [{ acts: [{ shell: 'echo began; sleep 60' }, { shell: 'touch late' }] }, say('Out of time.')], { limits: { minutes: 0.01 } });
  assert.equal(only(late.entries, 'result')[1]!.text, 'Error: not run: the time for this session is used up');
  assert.equal(only(late.entries, 'result')[0]!.text, `Error: began\n[interrupted: the time for this session is used up. ${partly}]`);
  // 使用者的工具照着 signal 抛错的，写的是一样的话
  // 抛自己那一句的、自己收了手好好交回的，也写明；说到此为止的，是做完了，标着出错的不算
  const how: Record<string, Tool['run']> = {
    own: (_, { signal }) => new Promise((_done, fail) => { signal.addEventListener('abort', () => fail(new Error('The operation was aborted'))); }),
    kept: (_, { signal }) => new Promise((done) => { signal.addEventListener('abort', () => done('migrated 3 of 10')); }),
    over: (_, { signal }) => new Promise((done) => { signal.addEventListener('abort', () => done({ text: 'Handed in.', end: true })); }),
    failed: (_, { signal }) => new Promise((done) => { signal.addEventListener('abort', () => done({ text: 'No title.', error: true, end: true })); }),
  };
  for (const [name, want] of [['own', `Error: The operation was aborted\n[interrupted: the time for this session is used up. ${partly}]`], ['kept', `Error: migrated 3 of 10\n[interrupted: the time for this session is used up. ${partly}]`], ['over', 'Handed in.'], ['failed', `Error: No title.\n[interrupted: the time for this session is used up. ${partly}]`]] as const) {
    assert.equal(only((await play(t, [call(name, {}), say('Out of time.')], { tools: [mine(name, how[name]!)], limits: { minutes: 0.01 } })).entries, 'result')[0]!.text, want);
  }
  const heeds = mine('heeds', (_, { signal }) => new Promise((_done, fail) => { signal.addEventListener('abort', () => fail(signal.reason)); }));
  assert.equal(only((await play(t, [call('heeds', {}), say('Out of time.')], { tools: [heeds], limits: { minutes: 0.01 } })).entries, 'result')[0]!.text, `Error: interrupted: the time for this session is used up. ${partly}`);
});

test('D4 每条 result 事件前面都有同号的 tool 事件，只报一次：没有跑的、退回去的也是，听的人照它认是哪样工具', async (t) => {
  const hand = (...ids: string[]): Turn => ({ acts: ids.map((id, n) => ({ call: 'finish', input: id === 'odd' ? {} : { n }, id })) }), result = { type: 'object', required: ['n'], properties: { n: { type: 'number' } } };
  let checks = 0;
  const { events, outcome } = await play(t, [{ acts: [{ shell: 'echo a', id: 'cut' }], stop: 'max_tokens' }, hand('one', 'two'), { acts: [{ shell: 'false', id: 'bad' }, { call: 'finish', input: { n: 1 }, id: 'early' }] }, hand('odd'), hand('refused'), hand('good')], { result, check: () => ++checks === 1 ? 'Not yet.' : null });
  assert.equal(outcome.ended, 'done', outcome.why);
  const told = events.flatMap((event) => event.type === 'tool' || event.type === 'result' ? [`${event.type} ${event.call}`] : []);
  assert.deepEqual(['cut', 'one', 'two', 'bad', 'early', 'odd', 'refused', 'good'].map((id) => told.filter((one) => one.endsWith(` ${id}`))), ['cut', 'one', 'two', 'bad', 'early', 'odd', 'refused', 'good'].map((id) => [`tool ${id}`, `result ${id}`]));
});

test('D4 使用者的工具不理 signal 的，不等它', async (t) => {
  let given: AbortSignal | undefined;
  const vendor = await vendorOf(t, [call('deaf', {})]), set = stage(t, vendor.config);
  const run = set.agent.run({ task: 'Do it.', tools: [mine('deaf', (_, { signal }) => { given = signal; return new Promise(() => {}); })] });
  await until(() => given);
  const at = Date.now();
  assert.equal((await run.stop()).ended, 'stopped');
  assert.ok(Date.now() - at < 2000 && given!.aborted);
  assert.equal(only(set.agent.entries(run.id), 'result')[0]!.text, 'Error: interrupted: the session was stopped. It may be partly done: look at how things are now before you go on');
});

test('D5 调用号一个会话里不重：前面用过的、同一条里重的，落盘之前改掉，只差大小写的也算；没重的，什么字都不动', async (t) => {
  const seen: string[] = [], note = mine('note', (_, context) => { seen.push(context.call); return 'ok'; });
  // functions.note:0 这种号 Claude 不给也不收，给的那一家自己收：别的规矩照查
  const vendor = await vendorOf(t, [{ acts: [{ call: 'note', input: {}, id: 'same' }, { call: 'note', input: {}, id: 'same' }] }, { acts: [{ call: 'note', input: {}, id: 'SAME' }, { call: 'note', input: {}, id: 'functions.note:0' }] }, say('Done.')], { strict: false });
  const { agent } = stage(t, vendor.config), outcome = await agent.run({ task: 'Do it.', tools: [note] }).outcome, entries = agent.entries(outcome.session);
  assert.equal(outcome.ended, 'done');
  assert.deepEqual(vendor.mains().flatMap(({ wrong }) => wrong), ['调用号不合规矩：functions.note:0']);
  assert.equal(new Set(seen.map((id) => id.toLowerCase())).size, 4);
  assert.deepEqual([seen[0], seen[3]], ['same', 'functions.note:0']);
  assert.deepEqual(only(entries, 'result').map((result) => result.call), seen);
  assert.deepEqual(vendor.requests[2]!.body.messages.flatMap(({ content }: any) => content).filter(({ type }: any) => type === 'tool_use').map(({ id }: any) => id), seen);
});

test('D5 A4 两个号存在盘上会是同一个文件的，后一个也改：全文各是各的，收了场接着跑也一样', async (t) => {
  const odd = 'x'.repeat(101), long = mine('long', (_, { call }) => (call === odd ? 'A' : 'B').repeat(500), { limit: 200 });
  const { outcome, entries, agent } = await play(t, [call('long', {}, odd), call('long', {}, nameOf(odd)), say('Done.'), call('long', {}, nameOf(odd)), say('Done.')], { tools: [long] });
  await agent.resume(outcome.session, { say: 'Again.', tools: [long] }).outcome;
  const all = only(agent.entries(outcome.session), 'result');
  assert.equal(entries.length < agent.entries(outcome.session).length, true);
  assert.deepEqual(all.map(({ full }) => readFileSync(full!, 'utf8')), ['A', 'B', 'B'].map((one) => one.repeat(500)));
});

test('D6 只读的连着几个一起跑，最多八个；别的一个一个来；结果次序照原来的', async (t) => {
  let now = 0;
  const peaks: Record<string, number> = {}, order: string[] = [];
  const busy = (name: string): Tool['run'] => async ({ n }) => {
    order.push(`${name}${n}`);
    peaks[name] = Math.max(peaks[name] ?? 0, ++now);
    await sleep(name === 'look' ? 60 - n * 5 : 15);
    now--;
    return `${name} ${n}`;
  };
  const tools = [mine('look', busy('look'), { readOnly: true }), mine('act', busy('act'))];
  const { entries } = await play(t, [{ acts: [...Array.from({ length: 10 }, (_, n) => ({ call: 'look', input: { n } })), { call: 'act', input: { n: 0 } }, { call: 'act', input: { n: 1 } }, { call: 'look', input: { n: 10 } }] }, say('Done.')], { tools });
  assert.deepEqual(peaks, { look: 8, act: 1 });
  assert.deepEqual(only(entries, 'result').map(({ text }) => text), [...Array.from({ length: 10 }, (_, n) => `look ${n}`), 'act 0', 'act 1', 'look 10']);
  assert.deepEqual(order.slice(-3), ['act0', 'act1', 'look10']);
});

test('D6 自带的 read 是只读的，shell 不是：前面的命令做完，后面的才读得到', async (t) => {
  const { entries, dir } = await play(t, [{ acts: [{ shell: 'sleep 0.2; echo late > a.txt' }, { call: 'read', input: { path: 'a.txt' } }] }, say('Done.')]);
  assert.match(only(entries, 'result')[1]!.text, /^late\n/);
  assert.deepEqual(lines(join(dir, 'a.txt')), ['late']);
});
