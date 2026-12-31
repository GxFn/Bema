// 交格式化的结果，和说到此为止的工具（契约 D10、D11）
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { alive, call, folder, killed, lines, only, play, say, sh, stage, until, vendorOf, type Script, type Turn } from './help.ts';
import { builtin, UsageError, type JsonSchema, type Run, type Tool } from '../src/index.ts';
import { HEADS, NOT_LAST, REFUSED } from '../src/loop/words.ts';
import { Store } from '../src/store/index.ts';

const PORT: JsonSchema = { type: 'object', required: ['port'], properties: { port: { type: 'integer' }, why: { type: 'string' } } };
const both = (...turns: Turn[]): Turn => ({ acts: turns.flatMap(({ acts }) => acts) });
const last = <T>(list: T[]) => list.at(-1)!;
const texts = (entries: Parameters<typeof only>[0]) => only(entries, 'result').map(({ tool, text, error }) => [tool, error, text] as const);

test('D10 要了格式化的结果就多一样 finish：交上来、过了格式就收场，结果和收场在同一个事务里', async (t) => {
  // 结果写进去、收场还没有写的那一刻，另开一个连接看：还看不到它
  const seen: number[] = [], { add } = Store.prototype;
  t.mock.method(Store.prototype, 'add', function (this: Store, ...given: Parameters<typeof add>) {
    const entry = add.apply(this, given), beside = entry.kind === 'result' && entry.tool === 'finish' ? new DatabaseSync(join(this.home, 'bema.sqlite'), { readOnly: true }) : null;
    if (beside) { seen.push(beside.prepare('select id from entries where id = ?').all(entry.id).length); beside.close(); }
    return entry;
  });
  const { outcome, entries, vendor, events } = await play(t, [sh('echo 4711'), call('finish', { port: 4711, why: 'printed' })], { result: PORT });
  assert.deepEqual([outcome.ended, outcome.result, vendor.requests.length, seen], ['done', { port: 4711, why: 'printed' }, 2, [0]]);
  const spec = vendor.requests[0]!.body.tools.find(({ name }: { name: string }) => name === 'finish');
  assert.deepEqual(spec.input_schema, PORT);
  const [result, end] = entries.slice(-2);
  assert.ok(result?.kind === 'result' && result.tool === 'finish' && result.end && !result.error && end?.kind === 'end');
  assert.deepEqual(end.result, { port: 4711, why: 'printed' });
  assert.equal(events.filter(({ type }) => type === 'result').length, 2);
});

test('D10 顶层不是普通对象的格式包一层，交回时拆开；里面指着自己的 $ref 照样管用', async (t) => {
  const tree: JsonSchema = { type: 'array', items: { $ref: '#/$defs/node' }, $defs: { node: { type: 'object', required: ['name'], additionalProperties: false, properties: { name: { type: 'string' }, under: { type: 'array', items: { $ref: '#/$defs/node' } } } } } };
  const good = [{ name: 'a', under: [{ name: 'b' }] }];
  const { outcome, entries } = await play(t, [call('finish', { result: [{ name: 'a', under: [{ nam: 'b' }] }] }), call('finish', { result: good })], { result: tree });
  assert.deepEqual([outcome.ended, outcome.result], ['done', good]);
  assert.match(texts(entries)[0]![2], /^Error: wrong input for finish: .*under\.0.*name/);
  // 当数据写着的 $ref 不是引用，不跟着挪；叫 const 的字段是一样东西，它里面的照挪
  const data: JsonSchema = { type: 'array', $defs: { n: { type: 'number' } }, items: { anyOf: [{ const: { $ref: '#' } }, { enum: [{ $ref: '#/a' }] }, { type: 'object', required: ['const'], properties: { const: { $ref: '#/$defs/n' } } }] } }, sent = [{ $ref: '#' }, { $ref: '#/a' }, { const: 1 }];
  const literal = await play(t, [call('finish', { result: [{ $ref: '#/properties/result' }] }), call('finish', { result: [{ const: 'x' }] }), call('finish', { result: sent })], { result: data });
  assert.deepEqual([literal.outcome.result, texts(literal.entries).map(([, error]) => error)], [sent, [true, true, false]]);
  const either = await play(t, [call('finish', { result: 7 })], { result: { anyOf: [{ type: 'object' }, { type: 'number' }] } });
  assert.deepEqual([either.outcome.ended, either.outcome.result], ['done', 7]);
});

test('D10 包了一层，还是照使用者写的那份格式核：写明的是哪一版、$id、$anchor 都管用', async (t) => {
  const $schema = 'https://json-schema.org/draft/2020-12/schema', node = { type: 'object', required: ['name'], properties: { name: { type: 'string' } } };
  // 一对一对的：要 [字, 数]
  const pairs = { $schema, type: 'array', items: { type: 'array', prefixItems: [{ type: 'string' }, { type: 'number' }], items: false, minItems: 2 } };
  const { outcome, entries, vendor } = await play(t, [call('finish', { result: [[1, 'a']] }), call('finish', { result: [['a', 1]] })], { tools: [], result: pairs });
  assert.deepEqual([outcome.ended, outcome.result], ['done', [['a', 1]]]);
  assert.match(texts(entries)[0]![2], /^Error: wrong input for finish: result\.0\.0 must be string; result\.0\.1 must be number/);
  const sent = vendor.requests[0]!.body.tools[0].input_schema;
  assert.deepEqual([sent.$schema, '$schema' in sent.properties.result], [$schema, false]);
  const kinds: [JsonSchema, unknown, unknown][] = [
    [{ $id: 'https://example.com/list.json', type: 'array', items: { $ref: '#/$defs/node' }, $defs: { node } }, [{ name: 'a' }], [{ nam: 'a' }]],
    [{ $schema, type: 'array', items: { $ref: '#node' }, $defs: { node: { $anchor: 'node', ...node } } }, [{ name: 'a' }], [{ nam: 'a' }]],
    [{ type: 'array', items: { $ref: '#' } }, [[], [[]]], [[], [7]]],
  ];
  for (const [result, right, wrong] of kinds) {
    const { outcome, entries } = await play(t, [call('finish', { result: wrong }), call('finish', { result: right })], { tools: [], result });
    assert.deepEqual([outcome.ended, outcome.result, texts(entries).map(([, error]) => error)], ['done', right, [true, false]], JSON.stringify(result));
  }
});

test('D10 顶层的属性名厂商不收的，也包一层；格式本身不合规矩的，开工时当场报', async (t) => {
  const result: JsonSchema = { type: 'object', required: ['标题'], properties: { 标题: { type: 'string' } } }, { outcome, agent, vendor } = await play(t, [call('finish', { result: { 标题: 'x' } })], { result });
  assert.deepEqual([outcome.ended, outcome.result], ['done', { 标题: 'x' }], outcome.why);
  const pair = { $schema: 'http://json-schema.org/draft-07/schema#', type: 'object', properties: { pair: { type: 'array', items: [{ type: 'string' }, { type: 'number' }] } } };
  assert.throws(() => agent.run({ task: 'x', tools: [], result: pair }), (error) => error instanceof UsageError && /结果的格式 result 不对：.*pair\/items/.test(error.message));
  assert.equal(vendor.requests.length, 1);
});

test('D10 先过格式，再过核验：不过的，差在哪写在这条结果里；退回的次数用完，收场 no_result', async (t) => {
  const asked: unknown[] = [];
  const check = ({ result, text }: { result?: unknown; text: string }) => { asked.push([result, text]); return (result as { port: number }).port === 3 ? null : `port ${(result as { port: number }).port} is taken`; };
  const good = await play(t, [call('finish', { port: 'x' }), both(say('Try one.'), call('finish', { port: 1 })), call('finish', { port: 3 })], { result: PORT, check });
  assert.deepEqual([good.outcome.ended, good.outcome.result, asked], ['done', { port: 3 }, [[{ port: 1 }, 'Try one.'], [{ port: 3 }, 'Try one.']]]);
  assert.match(texts(good.entries)[0]![2], /^Error: wrong input for finish: port must be integer/);
  assert.match(texts(good.entries)[1]![2], /^Error: The answer was checked and is not accepted yet:\nport 1 is taken$/);
  const bad = await play(t, (seen) => call('finish', { port: seen.n + 10 }), { result: PORT, check, checkTimes: 2 });
  assert.deepEqual([bad.outcome.ended, 'result' in bad.outcome, bad.vendor.requests.length], ['no_result', false, 3]);
  assert.match(bad.outcome.why, /port 12 is taken/);
  assert.deepEqual(only(bad.entries, 'result').map(({ error }) => error), [true, true, true]);
});

test('D9 D10 C4 核验说的差在哪，交回去时一个字不少：一整份测试输出，要紧的在最后；长过三万的照工具的结果截，写明全文在哪', async (t) => {
  const why = (n: number) => `${Array.from({ length: n }, (_, i) => `ok ${i} - some passing test with a name`).join('\n')}\nnot ok ${n} - expected 107, got 100`, said = [why(200), why(2000)];
  const { entries, outcome } = await play(t, [call('finish', { n: 1 }), call('finish', { n: 2 }), call('finish', { n: 3 })], { result: { type: 'object', properties: { n: { type: 'number' } } }, check: () => said.shift() ?? null });
  const [short, long] = only(entries, 'result') as [any, any];
  assert.equal(outcome.ended, 'done', outcome.why);
  assert.ok(short.text.endsWith(`\n${why(200)}`) && short.full === undefined, short.text.slice(-200));
  assert.ok(long.text.length <= 30_000 && long.text.includes('\nok 0 - ') && long.text.endsWith('\nnot ok 2000 - expected 107, got 100') && long.text.includes(`The whole result is in ${long.full}`), long.text.slice(-200));
  assert.ok(readFileSync(long.full, 'utf8').endsWith(why(2000)));
});

test('D10 和别的工具一起叫的，别的先跑，都没出错才算数；一条里交两次的都不算', async (t) => {
  const { outcome, entries, dir } = await play(t, [
    both(call('finish', { port: 1 }), sh('echo first >> log; exit 0')),
  ], { result: PORT });
  assert.deepEqual([outcome.ended, outcome.result, lines(`${dir}/log`)], ['done', { port: 1 }, ['first']]);
  assert.deepEqual(texts(entries).map(([tool]) => tool), ['shell', 'finish']);
  const failed = await play(t, [both(call('finish', { port: 1 }), call('read', { path: 'nowhere' })), both(call('finish', { port: 2 }), call('finish', { port: 3 })), call('finish', { port: 4 })], { result: PORT });
  assert.deepEqual([failed.outcome.ended, failed.outcome.result], ['done', { port: 4 }]);
  assert.deepEqual(texts(failed.entries).map(([tool, error]) => `${tool} ${error}`), ['read true', 'finish true', 'finish true', 'finish true', 'finish false']);
  assert.match(texts(failed.entries)[1]![2], /another call in the same reply failed/);
  assert.match(texts(failed.entries)[2]![2], /more than once/);
  // 一个都不跑的，照原来的次序各回一条，不把 finish 挪到最后
  const cut = await play(t, [{ ...both(call('finish', { port: 1 }), sh('echo ran >> log')), stop: 'max_tokens' }, call('finish', { port: 2 })], { result: PORT });
  assert.deepEqual([cut.outcome.result, texts(cut.entries).map(([tool, error]) => `${tool} ${error}`), existsSync(`${cut.dir}/log`)], [{ port: 2 }, ['finish true', 'shell true', 'finish false'], false]);
  // 退出码不是零的命令、被停掉的活，也算没成
  const bash: Tool = { ...builtin.shell, name: 'bash', run: (input, context) => builtin.shell.run(input, context) };   // 改了名、包了一层的也认得
  for (const broken of [sh('echo "[exit code 0]"; exit 3'), sh('kill -9 $$'), call('bash', { command: 'exit 3' })]) {
    const { outcome, entries } = await play(t, [both(broken, call('finish', { port: 1 })), call('finish', { port: 2 })], { result: PORT, tools: [builtin.shell, bash] });
    assert.deepEqual([outcome.result, texts(entries).map(([, error]) => error)], [{ port: 2 }, [false, true, false]]);
    assert.match(texts(entries)[1]![2], /another call in the same reply failed/);
  }
});

test('D10 E2 外面包了一层、又添了字的，一样工具里先后跑两条的，上限短到放不下的：命令没有成，结果里照样写着退出码，同一批的 finish 照样不算数', async (t) => {
  const run = async (input: any, context: any) => (await builtin.shell.run(input, context)) as { text: string };
  const shells: [Tool, RegExp][] = [
    [{ ...builtin.shell, run: async (input, context) => ({ text: `${(await run(input, context)).text}\n[log]` }) }, /\[exit code 3\]\n\[log\]\n\[a command in this call failed: exit code 3\]$/],
    [{ ...builtin.shell, run: async (input, context) => ({ text: `${(await run(input, context)).text}\n${(await run({ command: 'true' }, context)).text}` }) }, /\[exit code 3\]\n\[exit code 0\]\n\[a command in this call failed: exit code 3\]$/],
    [{ ...builtin.shell, limit: 5 }, /\[a command in this call failed: exit code 3\]$/],
    [{ ...builtin.shell, limit: 200, run: async (input, context) => ({ text: `${(await run(input, context)).text}\n${'more '.repeat(1000)}` }) }, /\[a command in this call failed: exit code 3\]$/],
  ];
  for (const [shell, says] of shells) {
    const { outcome, entries } = await play(t, [both(sh('exit 3'), call('finish', { port: 1 })), both(sh('true'), call('finish', { port: 2 }))], { result: PORT, tools: [shell] }), [first, refused] = texts(entries);
    assert.match(first![2], says);
    assert.match(refused![2], /another call in the same reply failed/);
    assert.deepEqual([outcome.ended, outcome.result], ['done', { port: 2 }], outcome.why);
  }
});

test('D10 这时信箱里有话的，收下但不收场，看过话再交一次', async (t) => {
  let run!: { steer(text: string): boolean };
  const vendor = await vendorOf(t, [call('finish', { port: 1 }), call('finish', { port: 2 })]), { agent, dir } = stage(t, vendor.config);
  const mine = agent.run({ task: 'Find a port.', cwd: dir, fence: 'open', result: PORT, check: ({ result }) => { if ((result as { port: number }).port === 1) assert.equal(run.steer('Not below 2, please.'), true); return null; } });
  run = mine;
  const outcome = await mine.outcome;
  assert.deepEqual([outcome.ended, outcome.result], ['done', { port: 2 }]);
  assert.match(vendor.requests[1]!.last, /Not below 2, please\./);
  assert.match(texts(agent.entries(outcome.session))[0]![2], /^Accepted, but something new was said/);
  assert.equal(only(agent.entries(outcome.session), 'result')[0]!.end, undefined);
});

test('D10 没叫它就想收场的，催两次；还不叫，收场 no_result', async (t) => {
  const late = await play(t, [say('Done.'), say('Really done.'), call('finish', { port: 5 })], { result: PORT });
  assert.deepEqual([late.outcome.ended, late.outcome.result, late.vendor.requests.length], ['done', { port: 5 }, 3]);
  const never = await play(t, [say('Done.')], { result: PORT });
  assert.deepEqual([never.outcome.ended, never.vendor.requests.length], ['no_result', 3]);
});

test('D10 只剩这一次：finish 还交得了，算 done；同一条里没让跑的不算出错；不交、交得不对的，收场 limit', async (t) => {
  const work = sh('echo x >> log'), limits = { turns: 2 };
  const { outcome, vendor, dir } = await play(t, [work, both(sh('echo late >> log'), call('finish', { port: 9 }))], { result: PORT, limits });
  assert.deepEqual([outcome.ended, outcome.result, lines(`${dir}/log`)], ['done', { port: 9 }, ['x']]);
  assert.match(vendor.requests[1]!.last, /last reply: of the tools, only finish will still be run/);
  for (const turn of [say('Out of time.'), call('finish', { port: 'nine' })]) {
    const bad = await play(t, [work, turn], { result: PORT, limits });
    assert.deepEqual([bad.outcome.ended, bad.outcome.cause, 'result' in bad.outcome, bad.vendor.requests.length], ['limit', 'turns', false, 2]);
  }
  const refused = await play(t, [work, call('finish', { port: 9 })], { result: PORT, limits, check: () => 'no good' });
  assert.deepEqual([refused.outcome.ended, refused.outcome.cause], ['limit', 'turns']);
  assert.match(refused.outcome.why, /no good/);
});

test('D10 不是最后一次的，别的工具报的错写得和“最后一次不许叫”一字不差，照样算出错', async (t) => {
  const bad: Tool = { name: 'bad', description: 'x', input: { type: 'object' }, run: () => ({ text: NOT_LAST, error: true }) };
  const { outcome, entries } = await play(t, [both(call('bad', {}), call('finish', { port: 1 })), call('finish', { port: 2 })], { tools: [bad], result: PORT });
  assert.deepEqual([outcome.ended, outcome.result, only(entries, 'result').map(({ error }) => error)], ['done', { port: 2 }, [true, true, false]]);
});

test('D9 没有要格式化的结果，使用者自己的工具叫 finish：它报的错不占核验退回的次数', async (t) => {
  let asked = 0;
  const mine: Tool = { name: 'finish', description: 'x', input: { type: 'object' }, run: () => { throw new Error(`${REFUSED} by someone else`); } };
  const { outcome } = await play(t, [{ acts: [1, 2, 3].map((n) => ({ call: 'finish', input: { n } })) }, say('One.'), say('Two.')], { tools: [mine], check: () => ++asked > 1 ? null : 'not yet' });
  assert.deepEqual([outcome.ended, asked], ['done', 2], outcome.why);
});

test('D9 最后一次里交成了，信箱里还有话的：照样收，写明还有几句没看；接着跑先看它', async (t) => {
  const vendor = await vendorOf(t, [call('finish', { port: 1 }), call('finish', { port: 8 })]), { agent } = stage(t, vendor.config), check = () => null;
  const run: Run = agent.run({ id: 'mail', task: 'Find a port.', tools: [], limits: { turns: 1 }, result: PORT, check: () => { run.steer('Not below 2, please.'); return null; } }), first = await run.outcome;
  assert.deepEqual([first.ended, first.result], ['done', { port: 1 }]);
  assert.match(first.why, /信箱里还有 1 句话没有收/);
  const second = await agent.resume('mail', { check, limits: { turns: 5 } }).outcome;
  assert.deepEqual([second.ended, second.result, second.why], ['done', { port: 8 }, '做完了']);
  assert.match(vendor.requests[1]!.last, /Not below 2, please\./);
  assert.equal((await agent.resume('mail', { check }).outcome).turns, 2);
});

test('D9 交的时候后台还有活在跑，头一次不收，告诉它是哪几个；再交就收，进程真的没了', async (t) => {
  const { outcome, entries, dir } = await play(t, [sh('echo $$ > pid; exec sleep 60', { wait: 0 }), call('finish', { port: 1 }), call('finish', { port: 1 })], { result: PORT });
  assert.equal(outcome.ended, 'done');
  assert.match(texts(entries)[1]![2], /^Error: These commands are still running:\n- job 1: echo/);
  assert.match(outcome.why, /停掉了还在跑的/);
  assert.deepEqual(await alive(Number(lines(`${dir}/pid`)[0])), []);
});

test('H4 断在核验中间的，拿原来的参数重新核一遍', async (t) => {
  const setup = `export const more = { result: ${JSON.stringify(PORT)}, check: () => new Promise(() => {}) };`;
  const checked: unknown[] = [];
  const { outcome, asked, vendor } = await killed(t, [call('finish', { port: 8 })], ({ agent }, requests) => requests.length === 1 && agent.entries('cut').at(-1)?.kind === 'reply', { setup, check: ({ result }) => { checked.push(result); return null; } });
  assert.deepEqual([outcome.ended, outcome.result, checked, vendor.requests.length - asked], ['done', { port: 8 }, [{ port: 8 }], 0]);
});

test('H4 H6 断在核验中间，接着跑时换了工作目录的：旧目录里交的不核，写明没有核，开新的一章再问；换了以后又断过一次的也一样', async (t) => {
  for (const twice of [false, true]) {
    const setup = `export const more = { result: ${JSON.stringify(PORT)}, check: () => new Promise(() => {}) };`, next = folder(t), checked: unknown[] = [];
    const note = say(HEADS.map((head) => `## ${head}\nx`).join('\n')), script: Script = (seen) => /Write the handover/.test(seen.last) ? note : call('finish', { port: seen.n });
    const { outcome, entries } = await killed(t, script, ({ agent }, requests) => requests.length === 1 && agent.entries('cut').at(-1)?.kind === 'reply', { setup, ...(twice ? {} : { cwd: next }), check: ({ result }) => { checked.push(result); return null; } }, ({ home }) => {
      if (!twice) return;
      const store = new Store(home, false);   // 换了地方，刚记下就又断了
      store.add('cut', { kind: 'resume', cwd: next });
      store.close();
    });
    assert.deepEqual([outcome.ended, outcome.result, checked], ['done', { port: 2 }, [{ port: 2 }]], outcome.why);
    assert.match(texts(entries)[0]![2], /^Error: not checked: it was handed in while working in another copy of the directory/);
    assert.deepEqual(only(entries, 'chapter').map(({ because }) => because), ['place']);
  }
});

test('D4 D9 核验自己抛了错、交回的不像样，也给 finish 那个调用一条结果；修好了接得上', async (t) => {
  for (const check of [() => { throw new Error('boom'); }, () => undefined as any]) {
    const { outcome, entries, agent } = await play(t, [call('finish', { port: 1 }, 'c'), call('finish', { port: 2 })], { tools: [], result: PORT, check });
    assert.deepEqual([outcome.ended, only(entries, 'result').map(({ call, error, text }) => [call, error, /^Error: not checked: the check itself broke/.test(text)])], ['broken', [['c', true, true]]]);
    const later = await agent.resume(outcome.session, { check: () => null }).outcome;
    assert.deepEqual([later.ended, later.result], ['done', { port: 2 }]);
  }
});

test('D10 给核验的是一份抄本：它改了、删了里面的，交出去的还是过了格式的那一份', async (t) => {
  const list: JsonSchema = { type: 'object', required: ['ports'], properties: { ports: { type: 'array', items: { type: 'integer' } } } };
  const { outcome, entries } = await play(t, [call('finish', { ports: [1, 2] })], { tools: [], result: list, check: ({ result }) => { (result as any).ports.length = 0; delete (result as any).ports; return null; } });
  assert.deepEqual([outcome.ended, outcome.result, only(entries, 'end')[0]!.result], ['done', { ports: [1, 2] }, { ports: [1, 2] }]);
});

test('D10 核验到一半叫停的：这次没有核，接着跑时要再交', async (t) => {
  const vendor = await vendorOf(t, [call('finish', { port: 1 }), call('finish', { port: 1 })]), { agent, dir } = stage(t, vendor.config);
  let asked = 0;
  const run = agent.run({ id: 'halt', task: 'Find a port.', cwd: dir, fence: 'open', result: PORT, check: () => { asked++; return new Promise<null>(() => {}); } });
  await until(() => asked === 1);
  assert.equal((await run.stop()).ended, 'stopped');
  assert.match(last(only(agent.entries('halt'), 'result')).text, /^Error: not checked/);
  const outcome = await agent.resume('halt', { check: () => null }).outcome;
  assert.deepEqual([outcome.ended, outcome.result], ['done', { port: 1 }]);
});

test('D10 格式写得不对、自己的工具也叫 finish 的，开工时就说', (t) => {
  const { agent } = stage(t, { vendors: { fake: { url: 'http://127.0.0.1:1', key: 'BEMA_TEST_KEY' } }, models: { m: { vendor: 'fake', window: 1e6, maxOutput: 32_000, compactAt: 200_000 } }, routes: { main: [{ model: 'm', effort: 'high' }] } });
  const mine: Tool = { name: 'finish', description: 'x', input: { type: 'object' }, run: () => '' };
  assert.throws(() => agent.run({ task: 'x', tools: [], result: { type: 'object', properties: { a: { $ref: '#/$defs/none' } } } }), (error) => error instanceof UsageError && /result/.test(error.message));
  assert.throws(() => agent.run({ task: 'x', tools: [mine], result: PORT }), (error) => error instanceof UsageError && /都叫 finish/.test(error.message));
  for (const odd of [null, false, 'object', 3, [PORT]]) assert.throws(() => agent.run({ task: 'x', tools: [], result: odd as any }), (error) => error instanceof UsageError && /result.*要一个对象/.test(error.message), JSON.stringify(odd));
});

test('D11 工具说到此为止：同一批里别的跑完、都落了盘，不再叫模型，算 done', async (t) => {
  const stopper: Tool = { name: 'publish', description: 'Publish.', input: { type: 'object' }, run: () => ({ text: 'Published.', end: true }) };
  const echo: Tool = { name: 'echo', description: 'Echo.', input: { type: 'object' }, run: () => 'echoed' };
  const { outcome, entries, vendor } = await play(t, [both(say('Publishing.'), call('publish', {}), call('echo', {}))], { tools: [stopper, echo], cwd: undefined });
  assert.deepEqual([outcome.ended, outcome.text, vendor.requests.length], ['done', 'Publishing.', 1]);
  assert.deepEqual(texts(entries).map(([tool, , text]) => [tool, text]), [['publish', 'Published.'], ['echo', 'echoed']]);
  assert.deepEqual(entries.map(({ kind }) => kind), ['input', 'reply', 'result', 'result', 'end']);
});

test('D11 标着出错的，说到此为止不作数：照平常的出错结果交给模型，接着跑', async (t) => {
  const stopper: Tool = { name: 'publish', description: 'Publish.', input: { type: 'object' }, run: ({ title }) => title ? { text: 'Published.', end: true } : { text: 'There is no title.', error: true, end: true } };
  const { outcome, entries, vendor } = await play(t, [call('publish', {}), call('publish', { title: 'x' })], { tools: [stopper], cwd: undefined });
  assert.deepEqual(only(entries, 'result').map(({ text, error, end }) => [text, error, end]), [['Error: There is no title.', true, undefined], ['Published.', false, true]]);
  assert.deepEqual([outcome.ended, vendor.requests.length], ['done', 2]);
});

test('D11 到此为止也照收场的次序：核验不过的接着改；最后一次里交成了的，算 done', async (t) => {
  let good = false;
  const stopper: Tool = { name: 'publish', description: 'Publish.', input: { type: 'object' }, last: true, run: () => ({ text: 'Published.', end: true }) };
  const { outcome, vendor } = await play(t, [call('publish', {}), call('publish', {})], { tools: [stopper], cwd: undefined, check: () => { const was = good; good = true; return was ? null : 'the title is missing'; } });
  assert.deepEqual([outcome.ended, vendor.requests.length], ['done', 2]);
  assert.match(vendor.requests[1]!.last, /the title is missing/);
  const final = await play(t, [call('publish', {})], { tools: [stopper], cwd: undefined, limits: { turns: 1 } });
  assert.deepEqual([final.outcome.ended, final.vendor.requests.length], ['done', 1]);
  // 要了格式化的结果，说到此为止的却不是 finish：没有交，又只剩这一次，不再催
  const owed = await play(t, [call('publish', {})], { tools: [stopper], cwd: undefined, result: PORT, limits: { turns: 1 } });
  assert.deepEqual([owed.outcome.ended, owed.outcome.cause, owed.vendor.requests.length], ['limit', 'turns', 1]);
  assert.match(owed.outcome.why, /格式化的结果没有交/);
});

test('D9 D11 answer 写 tool 的，后台还有活、核验没过退回去的话，末尾都没有“留下的只有最后一次回复”那一句；没写的、写 reply 的照旧有。接着跑照开会话时定的', async (t) => {
  const whole = 'Only your last reply is kept as the answer. When you finish again, give the whole answer in it, not only what changed.';
  for (const answer of [undefined, 'reply', 'tool'] as const) {
    let handed = false;
    const publish: Tool = { name: 'publish', description: 'Publish.', input: { type: 'object' }, run: () => { handed = true; return { text: 'Published.', end: true }; } }, more = { tools: [builtin.shell, builtin.job, publish], check: () => handed ? null : 'Nothing is published yet. Use the publish tool.' };
    const { outcome, vendor, agent } = await play(t, [sh('exec sleep 60', { wait: 0 }), say('Here it is.'), say('Here it is.'), call('publish', {}), say('Here it is.'), call('publish', {})], { ...more, answer });
    handed = false;
    const later = await agent.resume(outcome.session, { ...more, say: 'Publish it once more.' }).outcome, tail = answer === 'tool' ? '' : `\n${whole}`, refused = `The answer was checked and is not accepted yet:\nNothing is published yet. Use the publish tool.${tail}`;
    assert.deepEqual([outcome.ended, later.ended], ['done', 'done'], `${answer}：${outcome.why} ${later.why}`);
    assert.deepEqual([2, 3, 5].map((n) => vendor.requests[n]!.last), [`These commands are still running:\n- job 1: exec sleep 60\nWait for them or stop them with the job tool. If you finish again without that, they will be stopped.${tail}`, refused, refused], `${answer}`);
    assert.equal(vendor.requests.some(({ raw }) => raw.includes(whole)), answer !== 'tool', `${answer}`);
  }
});

test('D9 answer 只认 reply、tool：写了别的当场报用法错，开过的号也一样；它是开会话时定的，接着跑时写不了。一次模型也不叫', async (t) => {
  const { agent, vendor, outcome } = await play(t, [say('Done.')], { tools: [] });
  for (const odd of ['finish', '', null]) for (const id of ['new', outcome.session]) assert.throws(() => agent.run({ id, task: 'Do the work.', tools: [], answer: odd as any }), (error) => error instanceof UsageError && error.message === `answer 只能是 reply、tool，给的是 ${odd}`, `${odd} ${id}`);
  assert.throws(() => agent.resume(outcome.session, { say: 'More.', answer: 'tool' } as object), (error) => error instanceof UsageError && /^resume 里没有 answer，只有 say、/.test(error.message));
  assert.equal(vendor.requests.length, 1);
});
