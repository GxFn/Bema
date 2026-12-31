// 插话、叫停、接着跑，和几个进程一起用（契约 A6 到 A8、H1 到 H5、H7、H8）。
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { builtin, openAgent, UsageError, type Entry, type Event, type Resume, type Run, type Tool } from '../src/index.ts';
import { Store } from '../src/store/index.ts';
import { hashOf } from '../src/tools/index.ts';
import { alive, call, childOf, killed, lines, MODEL, notedIn, only, play, say, sh, stage, until, vendorOf, type Script, type Seen, type Stage, type Turn } from './help.ts';

const cli = join(import.meta.dirname, '../src/cli.ts');
const object = { type: 'object' };
const stalled: Turn = { acts: [{ say: 'Never heard.' }], trouble: { stallAfter: 0 } };
/** 叫停要多久，毫秒 */
const stopping = async (run: Run) => { const at = Date.now(), outcome = await run.stop(); return { ms: Date.now() - at, outcome }; };
const results = (entries: Entry[]) => only(entries, 'result').map(({ text }) => text);

test('A6 一个会话同时只有一个在跑它的：第二个来的立刻报错，说出是哪个进程；主人没了，位子就空出来', async (t) => {
  const vendor = await vendorOf(t, (seen) => seen.n === 0 ? stalled : say('Done.')), set = stage(t, vendor.config);
  const child = childOf(t, set, { id: 'one', task: 'Do it.', tools: [] });
  await until(() => vendor.requests.length === 1);
  assert.throws(() => set.agent.resume('one'), new RegExp(`正在跑，在进程 ${child.pid} 里`));
  assert.throws(() => set.agent.run({ id: 'one', task: 'Do it.', tools: [] }), new RegExp(`进程 ${child.pid} `));
  child.kill('SIGKILL');
  await once(child, 'exit');
  assert.equal((await set.agent.resume('one').outcome).ended, 'done');
});

test('A6 先占住位子，再看流水：占的前一刻别人刚收了场，不再跑一遍', async (t) => {
  const vendor = await vendorOf(t, [say('Done.')]), set = stage(t, vendor.config), other = new Store(set.home, false), { tx } = Store.prototype;
  t.after(() => { Store.prototype.tx = tx; other.close(); });
  const again = async (open: () => Run) => {
    // 头一个事务开始之前，别的进程写下了收场
    Store.prototype.tx = function (work) { Store.prototype.tx = tx; other.add('one', { kind: 'end', ended: 'done', why: 'by the other one', blocked: null }); return tx.call(this, work) as never; };
    return (await open().outcome).why;
  };
  assert.equal((await set.agent.run({ id: 'one', task: 'Do it.', tools: [] }).outcome).ended, 'done');
  other.add('one', { kind: 'input', from: 'user', text: 'More.' });   // 看上去还没收场
  assert.equal(await again(() => set.agent.resume('one')), 'by the other one');
  other.add('one', { kind: 'input', from: 'user', text: 'More.' });
  assert.equal(await again(() => set.agent.run({ id: 'one', task: 'Do it.', tools: [] })), 'by the other one');
  assert.equal(vendor.requests.length, 1);
  assert.equal(other.session('one')!.holder, null, '没有事要做的，位子让出来');
});

test('A6 两边同时开同一个新号：查的时候还没有，写的时候别人抢先开了，后到的说出是哪个进程在跑', async (t) => {
  const vendor = await vendorOf(t, [stalled]), set = stage(t, vendor.config), first = openAgent({ home: set.home, config: set.config }), { session } = Store.prototype, spec = { id: 'same', task: 'Do it.', tools: [] };
  t.after(() => { Store.prototype.session = session; return first.close(); });
  Store.prototype.session = function (id) { Store.prototype.session = session; const row = session.call(this, id); first.run(spec); return row; };
  assert.throws(() => set.agent.run(spec), (error) => error instanceof UsageError && error.message === `会话 same 正在跑，在进程 ${process.pid} 里`);
});

test('A7 几个进程同时用一个数据夹，各跑各的，流水和账都不串', async (t) => {
  const vendor = await vendorOf(t, (seen) => seen.turn < 4 ? { ...sh(`echo ${seen.turn} >> ${/file-\w+/.exec(seen.first)![0]}`), tokens: { input: 1000, output: 10 } } : { ...say('Done.'), tokens: { input: 1000, output: 10 } }), set = stage(t, vendor.config);
  const script = (names: string[]) => `import { openAgent } from ${JSON.stringify(join(import.meta.dirname, '../src/index.ts'))};
const agent = openAgent(${JSON.stringify({ home: set.home, config: set.config })});
await Promise.all(${JSON.stringify(names)}.map((name) => agent.run({ id: name, task: 'Write ' + name, fence: 'open', cwd: ${JSON.stringify(set.dir)}, group: 'all' }).outcome));
await agent.close();`;
  const names = [0, 1, 2].map((p) => [0, 1, 2].map((i) => `file-${p}${i}`));
  await Promise.all(names.map((mine) => once(spawn(process.execPath, ['--input-type=module', '-e', script(mine)], { stdio: 'inherit' }), 'exit')));
  const all = set.agent.sessions({ group: 'all' });
  assert.equal(all.length, 9);
  for (const { id, outcome } of all) {
    assert.deepEqual([outcome?.ended, outcome?.turns, lines(join(set.dir, id))], ['done', 5, ['0', '1', '2', '3']], id);
    assert.deepEqual(set.agent.entries(id).map(({ kind }) => kind), ['input', ...Array.from({ length: 4 }, () => ['reply', 'result']).flat(), 'reply', 'end']);
  }
  assert.deepEqual([set.agent.cost().reduce((sum, { calls }) => sum + calls, 0), vendor.requests.length], [45, 45]);
});

test('A8 数据夹没了、磁盘满了，立刻收场 broken，说清楚，不带着没记上的事往下做', async (t) => {
  for (const lose of [(home: string) => rmSync(home, { recursive: true }), (home: string) => renameSync(home, `${home}-moved`)]) {
    const vendor = await vendorOf(t, (seen) => { if (seen.n === 2) lose(set.home); return sh(`echo ${seen.n} >> log.txt`); }), set = stage(t, vendor.config);   // 第三次正在路上的时候
    const { ended, why } = await set.agent.run({ task: 'Do it.', fence: 'open', cwd: set.dir }).outcome;
    assert.equal(ended, 'broken');
    assert.match(why, /数据夹 .*写不进去/);
    assert.deepEqual([vendor.requests.length, lines(join(set.dir, 'log.txt'))], [3, ['0', '1']]);   // 答的记不下来，就不照它做，也不再叫
  }
  // 一个文件最多写两百多 KB 的进程：数据库写到那里就写不进去了
  const vendor = await vendorOf(t, (seen) => sh(`echo ${seen.n} >> log.txt; head -c 20000 /dev/zero | tr '\\0' 'x'`)), set = stage(t, vendor.config);
  const script = `import { openAgent } from ${JSON.stringify(join(import.meta.dirname, '../src/index.ts'))};
const agent = openAgent(${JSON.stringify({ home: set.home, config: set.config })});
console.log(JSON.stringify(await agent.run({ id: 'full', task: 'Do it.', fence: 'open', cwd: ${JSON.stringify(set.dir)} }).outcome));
await agent.close();`;
  const child = spawn('/bin/bash', ['-c', 'ulimit -f 500; exec "$0" --input-type=module -e "$1"', process.execPath, script], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  child.stdout.on('data', (chunk) => { out += chunk; });
  const [code] = await once(child, 'exit') as [number];
  const { ended, why, turns, usd } = JSON.parse(out), [{ calls, usd: due }] = set.agent.cost() as [any];
  assert.deepEqual([code, ended], [0, 'broken']);
  assert.match(why, /disk/);
  assert.ok(turns > 0 && turns <= calls && usd > 0 && Math.abs(usd - due) < 1e-9, `${turns} 轮，$${usd}；账上 ${calls} 次，$${due}`);
  // 跑过的每一条，回复都先落了盘
  assert.ok(lines(join(set.dir, 'log.txt')).length <= only(set.agent.entries('full'), 'reply').length);
});

test('H1 厂商忙、在等着重来的时候插的话，重来那一次就带上', async (t) => {
  const vendor = await vendorOf(t, (seen) => seen.n === 0 ? { acts: [], trouble: { status: 529, headers: { 'retry-after': '0.5' } } } : say('Done.')), { agent } = stage(t, vendor.config);
  const run = agent.run({ task: 'Do it.', tools: [] });
  await until(() => vendor.requests.length === 1);
  assert.equal(run.steer('In blue.'), true);
  assert.equal((await run.outcome).ended, 'done');
  assert.deepEqual([vendor.requests.length, vendor.requests[1]!.last], [2, 'Do it.\nIn blue.']);
});

test('H1 模型拒答的那一刻送到的话，带上再问，不收 refused', async (t) => {
  const vendor = await vendorOf(t, (seen) => { if (seen.n > 0) return say('Done.'); run.steer('Never mind that part, do the rest.'); return { ...say('I cannot.'), stop: 'refusal' }; }), { agent } = stage(t, vendor.config);
  const run = agent.run({ task: 'Do it.', tools: [] });
  assert.equal((await run.outcome).ended, 'done');
  assert.deepEqual(vendor.requests.map(({ last }) => last), ['Do it.', 'Do it.\nNever mind that part, do the rest.']);
});

test('H1 插话：正在跑的这一批做完就送到，模型正在说的说完就送到，恰好一次', async (t) => {
  const vendor = await vendorOf(t, (seen) => seen.n === 0 ? { acts: [{ shell: 'sleep 0.4; echo a' }, { shell: 'echo b' }] } : seen.n === 1 ? { ...say('Working on it, slowly.'), trouble: { drip: 40 } } : say('Done.')), set = stage(t, vendor.config);
  const run = set.agent.run({ task: 'Do it.', fence: 'open', cwd: set.dir }), sent: [string, boolean][] = [];
  for await (const event of run) {
    if (event.type === 'tool' && sent.length === 0) sent.push(['While it runs.', run.steer('While it runs.')]);
    if (event.type === 'text' && sent.length === 1) sent.push(['While it speaks.', run.steer('While it speaks.')]);
  }
  assert.deepEqual(sent, [['While it runs.', true], ['While it speaks.', true]]);
  assert.equal((await run.outcome).ended, 'done');
  const [, second, third] = vendor.requests;
  assert.deepEqual(second!.body.messages.at(-1).content.map((block: any) => block.type), ['tool_result', 'tool_result', 'text']);
  assert.equal(second!.body.messages.at(-1).content.at(-1).text, 'While it runs.');
  assert.equal(third!.last, 'While it speaks.');
  assert.equal(only(set.agent.entries(run.id), 'input').length, 3);
});

test('H2 叫停两秒内停下：断流、停命令、在等的不等，不理 signal 的工具和核验也不等', async (t) => {
  const deaf: Tool = { name: 'deaf', description: 'x', input: object, run: () => new Promise(() => {}) };
  const cases: [string, Turn[], object, (run: Run, requests: Seen[]) => unknown][] = [
    ['断流', [stalled], {}, (_, requests) => requests.length === 1],
    ['停命令，不肯走的也停', [sh(`trap '' TERM; echo $$ > pid; while :; do sleep 0.1; done`)], {}, () => existsSync(join(set.dir, 'pid'))],
    ['在等着重来', [{ acts: [], trouble: { status: 529, headers: { 'retry-after': '60' } } }], {}, (_, requests) => requests.length === 1 && sleep(50).then(() => true)],
    ['自己的工具', [call('deaf', {})], { tools: [deaf] }, (_, requests) => requests.length === 1 && sleep(50).then(() => true)],
    ['核验', [say('Done.')], { tools: [], check: () => new Promise(() => {}) }, (_, requests) => requests.length === 1 && sleep(50).then(() => true)],
  ];
  let set!: Stage;
  for (const [name, turns, spec, ready] of cases) {
    const vendor = await vendorOf(t, turns);
    set = stage(t, vendor.config);
    const run = set.agent.run({ task: 'Do it.', fence: 'open', cwd: set.dir, ...spec });
    await until(() => ready(run, vendor.requests));
    const { ms, outcome } = await stopping(run);
    assert.equal(outcome.ended, 'stopped', name);
    assert.ok(ms < 2000, `${name}：${ms} 毫秒`);
    for (const { text, error } of only(set.agent.entries(run.id), 'result')) assert.ok(error && /interrupted/.test(text), text);
    if (existsSync(join(set.dir, 'pid'))) assert.deepEqual(await alive(Number(readFileSync(join(set.dir, 'pid'), 'utf8'))), []);
  }
});

test('H3 别的进程送来的话和叫停，一秒内看到；没在跑的，明白说没在跑', async (t) => {
  const vendor = await vendorOf(t, (seen) => /Look here/.test(seen.last) ? stalled : sh(`sleep 0.2; echo ${seen.n}`)), set = stage(t, vendor.config);
  const run = set.agent.run({ id: 'here', task: 'Do it.', fence: 'open', cwd: set.dir });
  const bema = (...args: string[]) => new Promise<{ status: number | null; out: string }>((done) => { let out = ''; const child = spawn(process.execPath, [cli, ...args, '--home', set.home]); child.stdout.on('data', (chunk) => { out += chunk; }); child.on('close', (status) => done({ status, out })); });
  await until(() => vendor.requests.length === 1);
  assert.equal((await bema('say', 'here', 'Look here.')).status, 0);
  const said = Date.now();
  await until(() => vendor.requests.at(-1)!.last.includes('Look here.'));
  assert.ok(Date.now() - said < 1000);
  assert.equal((await bema('stop', 'here')).status, 0);
  const at = Date.now();
  assert.equal((await run.outcome).ended, 'stopped');
  assert.ok(Date.now() - at < 1000 + 2000);
  for (const args of [['say', 'here', 'Hello?'], ['stop', 'here']]) {
    const { status, out } = await bema(...args);
    assert.equal(status, 1);
    assert.match(out, /没在跑/);
  }
  assert.equal(set.agent.entries('here').filter((entry) => entry.kind === 'input' && entry.text === 'Hello?').length, 0);
});

test('H3 看信箱那一下库出了错，下一次照样看', async (t) => {
  const vendor = await vendorOf(t, [stalled]), set = stage(t, vendor.config), { waiting } = Store.prototype, other = new Store(set.home, false);
  t.after(() => { Store.prototype.waiting = waiting; other.close(); });
  let failed = 0;
  Store.prototype.waiting = () => { failed++; throw new Error('database is locked'); };
  const run = set.agent.run({ id: 'one', task: 'Do it.', tools: [] });
  await until(() => failed > 0);
  Store.prototype.waiting = waiting;
  assert.equal(other.post('one', 'stop'), true);
  await until(() => set.agent.session('one')!.outcome);
  assert.equal((await run.outcome).ended, 'stopped');
});

test('H3 叫停说送到了，会话没看到就自己做完了：照实收 done，那一条下次接着跑时作废', async (t) => {
  const vendor = await vendorOf(t, (seen) => seen.n === 1 ? sh('sleep 0.8') : say('Done.')), set = stage(t, vendor.config), other = new Store(set.home, false);
  t.after(() => other.close());
  let sent = false;
  const run: Run = set.agent.run({ task: 'Do it.', fence: 'open', cwd: set.dir, check: () => { sent = other.post(run.id, 'stop'); return null; } });
  assert.deepEqual([(await run.outcome).ended, sent], ['done', true]);
  assert.equal((await set.agent.resume(run.id, { say: 'Go on.', check: () => null }).outcome).ended, 'done');
});

test('H4 断在半路的，本来就跑不起来的照实说为什么：没有这样工具、参数坏的，不说成不知道跑完没有；接上的时候早到点了也一样', async (t) => {
  const acts: Turn['acts'] = [{ shell: 'echo $$ > pid; sleep 30' }, { call: 'fly', input: {} }, { torn: '{"command": "ls' }, { call: 'shell', input: { cmd: 'ls' } }];
  const { outcome, entries } = await killed(t, [{ acts }, say('Done.')], ({ dir }) => existsSync(join(dir, 'pid')), { limits: { minutes: 1e-6 } }), [hit, none, torn, odd] = results(entries);
  assert.equal(outcome.cause, 'minutes');
  assert.match(hit!, /not known whether it finished/);
  assert.match(none!, /no tool named fly/);
  assert.match(torn!, /not a valid JSON object/);
  assert.match(odd!, /wrong input for shell/);
});

test('H4 断在截断的回复、最后一次的回复后面的：里面的调用照平时那样写明为什么没有跑，不说不知道', async (t) => {
  const { agent, home, dir, outcome: { session } } = await play(t, [say('Done.')], { limits: { turns: 50 } }), store = new Store(home, false), tokens = { input: 1, cacheRead: 0, cacheWrite: 0, output: 1 };
  t.after(() => store.close());
  const late = (call: string, stop: string) => store.add(session, { kind: 'reply', model: MODEL, stop, tokens, content: [{ type: 'tool_use', id: call, name: 'shell', input: '{"command":"echo ran >> log"}' }] });
  store.add(session, { kind: 'input', from: 'user', text: 'More.' });
  late('cut', 'max_tokens');
  assert.equal((await agent.resume(session).outcome).ended, 'done');
  store.add(session, { kind: 'input', from: 'program', text: 'The number of replies for this session is used up. This is your last reply: no more tools will be run.', last: true });
  late('last', 'tool_use');
  const { ended, cause } = await agent.resume(session).outcome, [cut, last] = results(agent.entries(session));
  assert.deepEqual([ended, cause, existsSync(join(dir, 'log'))], ['limit', 'turns', false]);
  assert.match(cut!, /ran into the output limit, so this call was not run/);
  assert.match(last!, /not run: this was the last reply/);
  // 接着跑时又给了更高的，那一次还是最后一次：没让跑的照样写没有跑
  assert.equal((await agent.resume(session, { limits: { turns: 99 } }).outcome).ended, 'done');
  store.add(session, { kind: 'input', from: 'program', text: 'The number of replies for this session is used up. This is your last reply: no more tools will be run.', last: true });
  late('raised', 'tool_use');
  assert.equal((await agent.resume(session, { limits: { turns: 999 } }).outcome).ended, 'done');
  assert.match(results(agent.entries(session)).at(-1)!, /not run: this was the last reply/);
});

test('H4 断在命令中间的，不重跑，如实说不知道；已经有结果的不重跑', async (t) => {
  const again = await killed(t, [sh('echo one >> log.txt'), sh('echo two >> log.txt; echo $$ > pid; sleep 30; echo late >> log.txt'), say('Done.')], ({ dir }) => existsSync(join(dir, 'pid')));
  assert.equal(again.outcome.ended, 'done');
  assert.deepEqual(lines(join(again.dir, 'log.txt')), ['one', 'two']);
  assert.match(results(again.entries)[1]!, /^Error: .*not known whether it finished/);
  assert.deepEqual(await alive(Number(readFileSync(join(again.dir, 'pid'), 'utf8'))), [], '留下的命令要清掉（契约 F7）');
  assert.equal(again.vendor.requests.length - again.asked, 1);
});

test('H4 标着 repeatable 的重跑，号和上次一样', async (t) => {
  const setup = `import { appendFileSync } from 'node:fs';
export const more = () => ({ tools: [{ name: 'fetch', description: 'x', input: { type: 'object' }, repeatable: true, run: (input, { call }) => { appendFileSync(process.env.HOME_LOG ?? input.log, call + '\\n'); return new Promise(() => {}); } }] });`;
  const log = join((await import('node:os')).tmpdir(), `bema-fetch-${process.pid}.txt`);
  t.after(() => rmSync(log, { force: true }));
  const fetch: Tool = { name: 'fetch', description: 'x', input: object, repeatable: true, run: (input, { call }) => { writeFileSync(log, `${readFileSync(log, 'utf8')}${call}\n`); return 'fetched'; } };
  const again = await killed(t, [call('fetch', { log }), say('Done.')], () => existsSync(log) && lines(log).length === 1, { setup, tools: [fetch] });
  assert.deepEqual([again.outcome.ended, results(again.entries)], ['done', ['fetched']]);
  const [first, second] = lines(log);
  assert.equal(first, second);
});

test('H4 断在叫模型的时候：再叫一次；断掉的那一次照占住的数记，标成估的', async (t) => {
  const again = await killed(t, (seen) => seen.n === 0 ? sh('echo one') : seen.n === 1 ? stalled : say('Done.'), (_, requests) => requests.length === 2);
  assert.deepEqual([again.outcome.ended, again.vendor.requests.length], ['done', 3]);
  assert.equal(again.vendor.requests[2]!.raw, again.vendor.requests[1]!.raw);
  const [{ calls, tokens }] = again.agent.cost() as [any];
  assert.equal(calls, 3);
  assert.ok(tokens.output >= 32_000, '断掉的那次按占住的最大输出算');
});

test('H4 断在一次回答的两段中间：接着写完，几段还是连成一次', async (t) => {
  const { outcome } = await killed(t, [{ acts: [{ say: 'Half of ' }], stop: 'max_tokens' }, stalled, say('the answer.')], (_, requests) => requests.length === 2);
  assert.deepEqual([outcome.ended, outcome.text], ['done', 'Half of the answer.']);
});

test('H4 断在收场途中：话说完了还没收，接着收，不再叫模型', async (t) => {
  const setup = `import { writeFileSync } from 'node:fs';
export const more = () => ({ tools: [], check: ({ text }) => { writeFileSync(${JSON.stringify(join((await import('node:os')).tmpdir(), `bema-check-${process.pid}`))}, text); return new Promise(() => {}); } });`;
  const mark = join((await import('node:os')).tmpdir(), `bema-check-${process.pid}`);
  t.after(() => rmSync(mark, { force: true }));
  const seen: string[] = [];
  const again = await killed(t, [say('All done.')], () => existsSync(mark), { setup, check: ({ text }) => { seen.push(text); return null; } });
  assert.deepEqual([again.outcome.ended, again.outcome.text, again.vendor.requests.length, seen], ['done', 'All done.', 1, ['All done.']]);
});

test('H4 断在只差写收场的那一下：话说完了的、工具说到此为止的，照收 done；“只剩这一次”答的，照收 limit；都不再叫模型', async (t) => {
  const run = () => ({ text: 'Published.', end: true }), publish: Tool = { name: 'publish', description: 'x', input: object, run };
  for (const [turn, limits, want] of [[say('Done.'), {}, ['done', 'Done.']], [call('publish', {}), {}, ['done', '']], [say('Half of it.'), { turns: 1 }, ['limit', 'Half of it.']]] as const) {
    const vendor = await vendorOf(t, [turn]), set = stage(t, vendor.config);
    const child = childOf(t, set, { id: 'cut', task: 'Do it.', limits }, `const { Store } = await import(${JSON.stringify(import.meta.resolve('../src/store/index.ts'))}), { add } = Store.prototype;
Store.prototype.add = function (session, fact) { if (fact.kind === 'end') process.kill(process.pid, 'SIGKILL'); return add.call(this, session, fact); };
export const more = { tools: [{ ...${JSON.stringify(publish)}, run: ${run} }] };`);
    await once(child, 'exit');
    assert.deepEqual(only(set.agent.entries('cut'), 'end'), []);
    const { ended, text } = await set.agent.resume('cut', { tools: [publish] }).outcome;
    assert.deepEqual([ended, text, vendor.requests.length], [...want, 1]);
  }
});

test('H4 D8 “只剩这一次”答完，断在只差写收场的那一下，又给了更高的：话说完了的，记一句 Continue. 接着问；工具说到此为止的，照旧不叫模型，只是核验不过还能接着改。给的不是到了顶的那一样，还是最后一次；又给了新话的，记下，不答', async (t) => {
  const run = () => ({ text: 'Published.', end: true }), publish: Tool = { name: 'publish', description: 'x', input: object, last: true, run }, half = say('Half of it.'), end = call('publish', {});
  for (const [turn, more, verdicts, want] of [
    [half, { limits: { turns: 9 } }, [null], ['done', undefined, 'Done.', 2]],
    [half, { limits: { usd: 9 } }, [], ['limit', 'turns', 'Half of it.', 1]],
    [half, { say: 'Also the port.' }, [], ['limit', 'turns', '', 1]],
    [end, { limits: { turns: 9 } }, [null], ['done', undefined, '', 1]],
    [end, { limits: { turns: 9 } }, ['the title is missing', null], ['done', undefined, 'Done.', 2]],
    [end, { limits: { usd: 9 } }, ['the title is missing'], ['limit', 'turns', '', 1]],
    [end, { say: 'Also the port.' }, [], ['limit', 'turns', '', 1]],
  ] as const) {
    const vendor = await vendorOf(t, [turn, say('Done.')]), set = stage(t, vendor.config), left: (string | null)[] = [...verdicts], how = JSON.stringify([turn, more, verdicts]);
    const child = childOf(t, set, { id: 'cut', task: 'Do it.', limits: { turns: 1 } }, `const { Store } = await import(${JSON.stringify(import.meta.resolve('../src/store/index.ts'))}), { add } = Store.prototype;
Store.prototype.add = function (session, fact) { if (fact.kind === 'end') process.kill(process.pid, 'SIGKILL'); return add.call(this, session, fact); };
export const more = { tools: [{ ...${JSON.stringify(publish)}, run: ${run} }] };`);
    await once(child, 'exit');
    const { ended, cause, text } = await set.agent.resume('cut', { tools: [publish], check: () => left.shift()!, ...more }).outcome;
    assert.deepEqual([ended, cause, text, vendor.requests.length, left], [...want, []], how);
    if (turn === half && vendor.requests[1]) assert.equal(vendor.requests[1].last, 'Continue.');
    if ('say' in more) assert.equal(only(set.agent.entries('cut'), 'input').at(-1)!.text, more.say, how);
  }
});

test('H4 D8 “只剩这一次”答完，断在 finish 的核验里、断在答的是拒答的那一下，又给了更高的：它就不是最后一次了，核验不过的接着改，过了又有话的先看话，拒答的接着问', async (t) => {
  const result = { type: 'object', required: ['port'], properties: { port: { type: 'number' } } } as const, finish = (port: number) => call('finish', { port });
  for (const [turn, more, verdict, want] of [
    [finish(1), {}, 'the port is wrong', ['done', { port: 2 }, 2]],
    [finish(1), { say: 'Also the host.' }, null, ['done', { port: 2 }, 2]],
    [finish(1), {}, null, ['done', { port: 1 }, 1]],
    [{ ...say('No.'), stop: 'refusal' }, {}, null, ['done', { port: 2 }, 2]],
  ] as const) {
    const vendor = await vendorOf(t, [turn, finish(2)]), set = stage(t, vendor.config), how = JSON.stringify([turn, more, verdict]);
    const child = childOf(t, set, { id: 'cut', task: 'Which port?', tools: [], result, limits: { turns: 1 } }, `const { Store } = await import(${JSON.stringify(import.meta.resolve('../src/store/index.ts'))}), { add } = Store.prototype;
Store.prototype.add = function (session, fact) { if (fact.kind === 'result' || fact.kind === 'end') process.kill(process.pid, 'SIGKILL'); return add.call(this, session, fact); };
export const more = { check: () => null };`);
    await once(child, 'exit');
    const outcome = await set.agent.resume('cut', { check: ({ result }) => (result as { port: number }).port === 2 ? null : verdict, limits: { turns: 9 }, ...more }).outcome;
    assert.deepEqual([outcome.ended, outcome.result, vendor.requests.length], want, `${how} ${outcome.why}`);
    if ('say' in more) assert.match(vendor.requests[1]!.last, /Also the host\./);
  }
});

test('H4 D8 到点以后的最后一次，断在工具里、断在 finish 的核验里，没给更多时间就接着跑：许重跑的照样跑，结果照样核，不说成到点了', async (t) => {
  const waits = (_: unknown, { signal }: { signal: AbortSignal }) => new Promise<string>((done) => { signal.addEventListener('abort', () => done('')); }), keeps = () => 'kept';
  const wait = { name: 'wait', description: 'x', input: object }, keep = { name: 'keep', description: 'x', input: object, last: true, repeatable: true }, result = { type: 'object', properties: { port: { type: 'number' } } } as const;
  for (const broken of ['keep', 'finish']) {
    const vendor = await vendorOf(t, [call('wait', {}), { acts: [{ call: 'keep', input: {} }, { call: 'finish', input: { port: 1 } }] }]), set = stage(t, vendor.config);
    const child = childOf(t, set, { id: 'cut', task: 'Which port?', result, limits: { minutes: 0.03 } }, `const { Store } = await import(${JSON.stringify(import.meta.resolve('../src/store/index.ts'))}), { add } = Store.prototype;
Store.prototype.add = function (session, fact) { if (fact.kind === 'result' && fact.tool === '${broken}') process.kill(process.pid, 'SIGKILL'); return add.call(this, session, fact); };
export const more = { check: () => null, tools: [{ ...${JSON.stringify(wait)}, run: ${waits} }, { ...${JSON.stringify(keep)}, run: ${keeps} }] };`);
    await once(child, 'exit');
    const outcome = await set.agent.resume('cut', { check: () => null, tools: [{ ...wait, run: waits }, { ...keep, run: keeps }] }).outcome, told = only(set.agent.entries('cut'), 'result').filter(({ tool }) => tool === 'keep').map(({ text }) => text);
    assert.deepEqual([outcome.ended, outcome.result, told, vendor.requests.length], ['done', { port: 1 }, ['kept'], 2], `${broken} ${outcome.why}`);
  }
});

test('H4 D8 “只剩这一次”问到一半断了，没给更高的、给了新话：还是最后一次，新话带上再问', async (t) => {
  const { outcome, vendor, asked } = await killed(t, (seen) => seen.n === 0 ? { ...say('Half.'), trouble: { stallAfter: 0.5 } } : say('Said.'), (_, requests) => requests.length === 1, { say: 'Also the port.', setup: 'export const more = { limits: { turns: 1 } };' });
  assert.deepEqual([outcome.ended, outcome.cause, outcome.text, asked, vendor.requests.length], ['limit', 'turns', 'Said.', 1, 2]);
  assert.match(vendor.requests[1]!.last, /This is your last reply[^]*Also the port\./);
});

test('H4 断的时候还在后台跑的活，清掉，写一句告诉模型；断之前送来的话还在', async (t) => {
  const again = await killed(t, (seen) => seen.n === 0 ? sh('echo $$ > pid; exec sleep 300', { wait: 0 }) : seen.n === 1 ? stalled : say('Done.'), ({ dir, home }, requests) => {
    if (requests.length < 2 || !existsSync(join(dir, 'pid'))) return false;
    assert.equal(spawnSync(process.execPath, [cli, 'say', 'cut', 'Paint it red.', '--home', home]).status, 0);   // 它正等着厂商，还没有收
    return true;
  }, {}, ({ agent, home }) => {
    assert.equal(only(agent.entries('cut'), 'input').some(({ text }) => text === 'Paint it red.'), false, '断的时候话还在信箱里');
    assert.equal(spawnSync(process.execPath, [cli, 'say', 'cut', 'x', '--home', home]).status, 1, '断了以后送不进去');
  });
  assert.equal(again.outcome.ended, 'done');
  assert.deepEqual(await alive(Number(readFileSync(join(again.dir, 'pid'), 'utf8'))), []);
  assert.match(again.vendor.requests[2]!.last, /background commands:\n- job 1 was still running, and has been stopped\. Start it again if you still need it: echo \$\$ > pid; exec sleep 300/);
  assert.deepEqual(only(again.entries, 'input').filter(({ from }) => from === 'user').map(({ text }) => text), ['Do the work.', 'Paint it red.']);
  assert.match(again.vendor.requests[2]!.last, /Paint it red\./);
  // 只说一次
  await again.agent.resume('cut', { say: 'Go on.' }).outcome;
  assert.doesNotMatch(again.vendor.requests.at(-1)!.last, /background/);
});

test('H4 断的时候留在后台的，怎么样了各说各的，自己完了的不叫它再起一遍；结果早说过、也没留下什么的，一个字不提', async (t) => {
  const wait = (file: string) => `until [ -e ${file} ]; do sleep 0.02; done`, later = { wait: 0 };
  const commands = ['exec sleep 300', `${wait('cut')}; sleep 300 & touch two`, `${wait('cut')}; touch three`, 'sleep 0.3 & echo four >> log.txt', 'sleep 300 & echo five', 'echo six', `${wait('late')}; touch seven`];
  const again = await killed(t, (seen) => seen.n === 0 ? { acts: commands.map((shell, i) => ({ shell, ...([0, 1, 2, 6].includes(i) ? { more: later } : {}) })) } : seen.n === 1 ? stalled : say('Done.'), async ({ dir }, requests) => {
    if (requests.length < 2) return false;
    writeFileSync(join(dir, 'late'), '');   // 第七个，在它问模型的时候完的：还没有来得及说
    await until(() => existsSync(join(dir, 'seven')));
    await sleep(300);
    return true;
  }, {}, async ({ dir }) => { writeFileSync(join(dir, 'cut'), ''); await until(() => ['two', 'three'].every((name) => existsSync(join(dir, name)))); await sleep(100); });
  assert.equal(again.outcome.ended, 'done');
  const note = again.vendor.requests[2]!.last, of = (i: number) => commands[i - 1]!;
  assert.deepEqual(note.split('\n').filter((line) => line.startsWith('- job')), [
    `- job 1 was still running, and has been stopped. Start it again if you still need it: ${of(1)}`,
    `- job 2 had ended by itself. The processes it left behind have been stopped: ${of(2)}`,
    `- job 3 ended in the meantime. How it ended is not known: ${of(3)}`,
    `- job 5 had ended by itself. The processes it left behind have been stopped: ${of(5)}`,
    `- job 7 ended in the meantime. How it ended is not known: ${of(7)}`,
  ], note);
  assert.deepEqual(lines(join(again.dir, 'log.txt')), ['four']);
});

test('H4 D9 不是做完了的收场，我们停掉的后台活，接着跑时各说一句，只说一次；正跑着被打断的那一条，它的结果里写着，不再说；以后开工不回头翻它们', async (t) => {
  const commands = ['exec sleep 300', 'sleep 300 & echo two', 'until [ -e go ]; do sleep 0.02; done; echo $$ > three', 'echo four', 'touch busy; sleep 300'];
  const vendor = await vendorOf(t, (seen) => seen.n === 0 ? { acts: commands.map((shell, i) => ({ shell, ...([0, 2].includes(i) ? { more: { wait: 0 } } : {}) })) } : say('Done.')), set = stage(t, vendor.config);
  const run = set.agent.run({ task: 'Do it.', fence: 'open', cwd: set.dir });
  await until(() => existsSync(join(set.dir, 'busy')));
  writeFileSync(join(set.dir, 'go'), '');
  await until(async () => { const pid = existsSync(join(set.dir, 'three')) && Number(readFileSync(join(set.dir, 'three'), 'utf8')); return pid && (await alive(pid)).length === 0; });
  assert.equal((await run.stop()).ended, 'stopped');
  const other = new Store(set.home, false);
  t.after(() => other.close());
  assert.deepEqual([other.left(), notedIn(set.home)], [[], commands.slice(0, 3)], '停完了，只等告诉模型');
  assert.equal((await set.agent.resume(run.id).outcome).ended, 'done');
  assert.deepEqual(vendor.requests[1]!.last.split('\n').filter((line) => line.startsWith('- job')), [
    `- job 1 was still running, and has been stopped. Start it again if you still need it: ${commands[0]}`,
    `- job 2 had ended by itself. The processes it left behind have been stopped: ${commands[1]}`,
    `- job 3 ended in the meantime. How it ended is not known: ${commands[2]}`,
  ]);
  await set.agent.resume(run.id, { say: 'Go on.' }).outcome;
  assert.equal(vendor.requests[2]!.raw.split('background commands').length, 2);
  assert.deepEqual(notedIn(set.home), []);
});

test('H4 E4 正用 job 等着一个后台的活，叫停了：那条结果只说等到一半，活停掉了，接着跑时照样告诉它', async (t) => {
  const vendor = await vendorOf(t, [sh('exec sleep 300', { wait: 0 }), call('job', { job: 1 }), say('Done.')]), set = stage(t, vendor.config), run = set.agent.run({ task: 'Do it.', fence: 'open', cwd: set.dir });
  for await (const event of run) if (event.type === 'tool' && event.name === 'job') setTimeout(() => void run.stop(), 50);
  assert.equal((await run.outcome).ended, 'stopped');
  assert.equal((await set.agent.resume(run.id).outcome).ended, 'done');
  assert.match(vendor.requests[2]!.last, /interrupted: the session was stopped[^]*- job 1 was still running, and has been stopped\. Start it again if you still need it: exec sleep 300/);
});

test('H4 D8 到点停掉的后台活，给了更多时间接着跑，说的是还在跑、被停掉的，不说成自己完了；正跑着被打断的那一条不再说', async (t) => {
  const wary = `trap '' TERM; while :; do sleep 0.1; done`;   // 停它要半秒：问最后那一次的时候还没有停完，答完的时候早没了
  const vendor = await vendorOf(t, (seen) => seen.n === 0 ? sh(wary, { wait: 0 }) : seen.n === 1 ? sh('sleep 300') : seen.n === 2 ? sleep(1500, say('Out of time.')) : say('Done.')), set = stage(t, vendor.config);
  const { cause, session } = await set.agent.run({ task: 'Do it.', fence: 'open', cwd: set.dir, limits: { minutes: 0.05 } }).outcome;
  assert.equal(cause, 'minutes');
  assert.equal((await set.agent.resume(session, { limits: { minutes: 5 } }).outcome).ended, 'done');
  assert.deepEqual(vendor.requests[3]!.last.split('\n').filter((line) => line.startsWith('- job')), [`- job 1 was still running, and has been stopped. Start it again if you still need it: ${wary}`]);
});

test('F7 H4 被打断的命令，还没停完就一直记着：这时候被强杀，下次开工停得掉它；结果里说过了，不再说一遍', async (t) => {
  const vendor = await vendorOf(t, [sh(`trap '' TERM; echo $$ > pid; while :; do sleep 0.1; done`), say('Done.')]), set = stage(t, vendor.config), { agent } = set;
  // 被打断的那条结果一写下，就被强杀：停它要半秒，还没停完
  const child = childOf(t, set, { id: 'cut', task: 'Do it.', fence: 'open', cwd: set.dir, limits: { minutes: 0.05 } }, `const { Store } = await import(${JSON.stringify(import.meta.resolve('../src/store/index.ts'))}), { add } = Store.prototype;
Store.prototype.add = function (session, fact) { if (fact.kind === 'result') setImmediate(() => process.kill(process.pid, 'SIGKILL')); return add.call(this, session, fact); };
export const more = {};`);
  await once(child, 'exit');
  const pid = Number(readFileSync(join(set.dir, 'pid'), 'utf8'));
  assert.deepEqual([(await alive(pid)).length > 0, notedIn(set.home).length], [true, 1]);
  assert.equal((await agent.resume('cut', { limits: { minutes: 5 } }).outcome).ended, 'done');
  assert.deepEqual([await alive(pid), notedIn(set.home)], [[], []]);
  assert.match(vendor.requests.at(-1)!.raw, /interrupted: the time for this session is used up/);
  assert.doesNotMatch(vendor.requests.at(-1)!.raw, /background commands/);
});

test('F7 H4 被强杀留下的，头一个来清的停过就好了，后来开工不再回头翻；接着跑时照样告诉模型', async (t) => {
  const vendor = await vendorOf(t, (seen) => seen.n === 0 ? sh('echo $$ > pid; exec sleep 300', { wait: 0 }) : seen.n === 1 ? stalled : say('Done.')), set = stage(t, vendor.config), child = childOf(t, set, { id: 'cut', task: 'Do it.', fence: 'open', cwd: set.dir });
  await until(() => vendor.requests.length === 2 && existsSync(join(set.dir, 'pid')));
  child.kill('SIGKILL');
  await once(child, 'exit');
  const store = new Store(set.home, false);
  t.after(() => store.close());
  assert.equal(store.left().length, 1);
  const { agent } = stage(t, set.config, dirname(set.home));   // 开一个 Agent 就清
  await until(() => store.left().length === 0);
  assert.deepEqual([await alive(Number(readFileSync(join(set.dir, 'pid'), 'utf8'))), notedIn(set.home).length], [[], 1]);
  assert.equal((await agent.resume('cut').outcome).ended, 'done');
  assert.match(vendor.requests[2]!.last, /- job 1 was still running, and has been stopped/);
});

test('H5 变了的文件再多也一个不少：长过三万字的截短，写明全在哪个文件', async (t) => {
  const names = (n: number, width: number) => Array.from({ length: n }, (_, i) => `${String(i).padStart(3, '0')}-${'n'.repeat(width)}`);
  for (const [n, width] of [[52, 1], [200, 180]] as const) {
    const files = names(n, width), vendor = await vendorOf(t, [{ acts: files.map((path) => ({ call: 'read', input: { path } })) }, say('Read.'), say('Done.')]), { agent, dir } = stage(t, vendor.config);
    for (const name of files) writeFileSync(join(dir, name), 'a');
    const { session } = await agent.run({ task: 'Do it.', cwd: dir, fence: 'open' }).outcome;
    for (const name of files) writeFileSync(join(dir, name), 'b');
    await agent.resume(session, { say: 'Go on.' }).outcome;
    const said = only(agent.entries(session), 'input').find(({ text }) => text.startsWith('The session was interrupted'))!.text, kept = /The whole result is in (\S+\.txt)/.exec(said)?.[1];
    assert.deepEqual([kept !== undefined, said.length <= 30_000], [n === 200, true]);
    assert.deepEqual((kept ? readFileSync(kept, 'utf8') : said).match(/^- .*$/gm), files.map((name) => `- ${dir}/${name}`));
  }
});

test('H5 接着跑之前先对文件：读过、写过的，和上次不一样了，列给模型；没变的不列；变成了管道的，不卡在那里', async (t) => {
  const script: Script = (seen) => seen.n === 0 ? { acts: [{ call: 'write', input: { path: 'made.txt', content: 'mine' } }, { call: 'read', input: { path: 'kept.txt' } }, { call: 'read', input: { path: 'gone.txt' } }, { call: 'read', input: { path: 'given.txt' } }, { call: 'read', input: { path: 'pipe.txt' } }] } : seen.n === 1 ? stalled : say('Done.');
  const vendor = await vendorOf(t, script), set = stage(t, vendor.config);
  for (const name of ['kept', 'gone', 'given', 'pipe']) writeFileSync(join(set.dir, `${name}.txt`), name);
  const run = set.agent.run({ task: 'Do it.', fence: 'open', cwd: set.dir });
  await until(() => vendor.requests.length === 2);
  await run.stop();
  writeFileSync(join(set.dir, 'made.txt'), 'yours');
  for (const name of ['gone', 'pipe']) rmSync(join(set.dir, `${name}.txt`));
  spawnSync('/usr/bin/mkfifo', [join(set.dir, 'pipe.txt')]);
  await set.agent.resume(run.id).outcome;
  const { last } = vendor.requests[2]!;
  assert.match(last, /not as they were when you last read or wrote them:/);
  assert.deepEqual(last.match(/^- .*$/gm), [`- ${set.dir}/made.txt`, `- ${set.dir}/gone.txt (cannot be read any more)`, `- ${set.dir}/pipe.txt`]);
  // 流水里记着碰过的文件那时的样子
  const { path, hash } = only(set.agent.entries(run.id), 'result')[0]!.files![0]!;
  assert.deepEqual([path, hash], [join(set.dir, 'made.txt'), hashOf(Buffer.from('mine'))]);
});

test('H5 换过地方的，只对换了以后碰过的：以前碰的在另一份里；路径和原来一样也算换过', async (t) => {
  for (const same of [true, false]) {
    const vendor = await vendorOf(t, [call('read', { path: 'before.txt' }), say('Read.'), say(['Goal', 'Findings', 'Changes', 'Unfinished', 'Next'].map((head) => `## ${head}\nx`).join('\n')), call('read', { path: 'after.txt' }), say('Read.'), say('Done.')]);
    const { agent, dir } = stage(t, vendor.config), next = same ? dir : `${dir}-2`;
    mkdirSync(next, { recursive: true });
    for (const path of [join(dir, 'before.txt'), join(next, 'after.txt')]) writeFileSync(path, 'a');
    const { session } = await agent.run({ task: 'Do it.', cwd: dir, fence: 'open' }).outcome;
    writeFileSync(join(dir, 'before.txt'), 'b');
    await agent.resume(session, { cwd: next, say: 'Go on.' }).outcome;
    assert.doesNotMatch(vendor.requests.slice(3).map(({ last }) => last).join('\n'), /not as they were/);
    writeFileSync(join(next, 'after.txt'), 'b');
    assert.equal((await agent.resume(session, { say: 'Go on.' }).outcome).text, 'Done.');
    assert.deepEqual(vendor.requests.at(-1)!.last.match(/^- .*$/gm), [`- ${next}/after.txt`]);
  }
});

test('H7 接着跑要给全：少一样自己的工具、少了核验就抛错，说出缺什么，一次模型也不叫；做完了、只等原样交回的也查', async (t) => {
  const mine: Tool = { name: 'mine', description: 'As it was.', input: object, run: () => 'ok' };
  const vendor = await vendorOf(t, (seen) => seen.n === 0 ? stalled : say('Done.')), set = stage(t, vendor.config);
  const run = set.agent.run({ task: 'Do it.', tools: [builtin.read, mine], cwd: set.dir, fence: 'open', check: () => null });
  await until(() => vendor.requests.length === 1);
  await run.stop();
  assert.throws(() => set.agent.resume(run.id), (error: Error) => error instanceof UsageError && /工具 mine、核验 check/.test(error.message));
  assert.throws(() => set.agent.resume(run.id, { tools: [mine] }), /核验 check/);
  assert.throws(() => set.agent.resume('nobody'), /没有会话 nobody/);
  assert.equal(vendor.requests.length, 1);
  // 按名字对，说明和参数表用存下的
  assert.equal((await set.agent.resume(run.id, { tools: [{ ...mine, description: 'Changed.' }], check: () => null }).outcome).ended, 'done');
  assert.equal(vendor.requests[1]!.body.tools[1].description, 'As it was.');
  assert.throws(() => set.agent.resume(run.id), /工具 mine、核验 check/);
  assert.equal((await set.agent.resume(run.id, { tools: [mine], check: () => null }).outcome).ended, 'done');
  assert.equal(vendor.requests.length, 2);
});

test('H7 H8 开会话时用的是自带的，接着跑给了包过一层的：用给的那一样，不悄悄照原样跑', async (t) => {
  for (const how of ['resume', 'run'] as const) {
    const vendor = await vendorOf(t, (seen) => seen.n === 0 ? stalled : seen.n === 1 ? sh('touch made') : say('Done.')), set = stage(t, vendor.config), asked: string[] = [];
    const spec = { id: 'one', task: 'Do it.', cwd: set.dir, fence: 'open' } as const, child = childOf(t, set, spec);
    await until(() => vendor.requests.length === 1);
    child.kill('SIGKILL');
    await once(child, 'exit');
    const guarded: Tool = { ...builtin.shell, run: ({ command }) => { asked.push(command); return 'Not here.'; } };
    await (how === 'resume' ? set.agent.resume('one', { tools: [guarded] }) : set.agent.run({ ...spec, tools: [guarded, builtin.job, builtin.read, builtin.edit, builtin.write] })).outcome;
    assert.deepEqual([asked, results(set.agent.entries('one')), existsSync(join(set.dir, 'made'))], [['touch made'], ['Not here.'], false], how);
  }
});

test('H7 limit 收场的，要给更高的那一样才许接；新的总数记进流水，断了也算数；截断的不用给', async (t) => {
  const vendor = await vendorOf(t, (seen) => sh(`echo ${seen.n}`)), set = stage(t, vendor.config);
  const run = set.agent.run({ task: 'Do it.', fence: 'open', cwd: set.dir, limits: { turns: 2, usd: 5 } });
  assert.deepEqual([(await run.outcome).cause, vendor.requests.length], ['turns', 2]);
  for (const more of [{}, { limits: { usd: 10 } }, { limits: { turns: 2 } }, { say: 'Go on.' }]) assert.throws(() => set.agent.resume(run.id, more), /turns 的上限到了顶（2）/);
  assert.throws(() => set.agent.resume(run.id, { limits: { turns: NaN } }), /turns/);
  const on = await set.agent.resume(run.id, { limits: { turns: 4 } }).outcome;
  assert.deepEqual([on.cause, on.turns, vendor.requests.length], ['turns', 4, 4]);
  assert.match(vendor.requests[2]!.last, /Continue\.$/);
  const over = await play(t, [{ ...say('And '), stop: 'max_tokens' }]);
  assert.equal(over.outcome.cause, 'truncated');
  await over.agent.resume(over.outcome.session).outcome;
  assert.equal(over.vendor.requests.length, 6);
});

test('H7 D8 “只剩这一次”没有答成，给了更高的上限又给了新话的，也告诉它那句作废了', async (t) => {
  const vendor = await vendorOf(t, (seen) => /last reply/.test(seen.last) && !/Continue/.test(seen.last) ? { acts: [], trouble: { status: 529 } } : seen.turn === 0 ? sh('echo one') : say('Done.')), set = stage(t, vendor.config);
  const run = set.agent.run({ task: 'Do it.', fence: 'open', cwd: set.dir, limits: { turns: 2 } });
  assert.deepEqual([(await run.outcome).cause, (await set.agent.resume(run.id, { limits: { turns: 9 }, say: 'Also check the port.' }).outcome).ended], ['turns', 'done']);
  assert.match(vendor.requests.at(-1)!.last, /This is your last reply[^]*Also check the port\.\nContinue\.$/);
});

test('H7 D8 “只剩这一次”问到一半断了，给了更高的上限接着跑：不再是最后一次', async (t) => {
  const { outcome, vendor, asked } = await killed(t, (seen) => seen.turn === 0 ? sh('echo one') : /last reply/.test(seen.last) && !/Continue/.test(seen.last) ? { ...say('Half.'), trouble: { stallAfter: 0.5 } } : seen.turn === 1 ? sh('echo two') : say('Done.'),
    (_, requests) => requests.length === 2, { limits: { turns: 9 }, setup: 'export const more = { limits: { turns: 2 } };' });
  assert.deepEqual([outcome.ended, outcome.text, asked, vendor.requests.length], ['done', 'Done.', 2, 4]);
  assert.match(vendor.requests[2]!.last, /This is your last reply[^]*\nContinue\.$/);
});

test('H7 done 收场的，没给新话，把那份 Outcome 原样交回，不叫模型；给了新话接着跑', async (t) => {
  const { agent, outcome, vendor } = await play(t, [say('Done.'), say('More done.')]);
  const run = agent.resume(outcome.session), events: Event[] = [];
  for await (const event of run) events.push(event);
  assert.deepEqual([await run.outcome, events.map(({ type }) => type), vendor.requests.length], [outcome, ['end'], 1]);
  assert.equal(run.steer('Hello?'), false);
  const more = await agent.resume(outcome.session, { say: 'And the rest.' }).outcome;
  assert.deepEqual([more.ended, more.text, more.turns, vendor.requests[1]!.last], ['done', 'More done.', 2, 'And the rest.']);
});

test('H7 G1 做完了的，接着跑只给了新的上限：照旧原样交回，不叫模型，可是记进流水、改了库里的；再问还是那一份，一样的不多记', async (t) => {
  const { agent, outcome, vendor } = await play(t, [{ ...say('Done.'), tokens: { input: 1000, output: 8000 } }], { tools: [], group: 'all', groupUsd: 0.0195, limits: { turns: 2 } }), { session } = outcome, next = { task: 'Next.', tools: [], group: 'all' };
  assert.equal((await agent.run(next).outcome).cause, 'group', '剩下的不够再叫一次');
  assert.throws(() => agent.resume(session, { groupUsd: -1 }), /groupUsd 要一个大于零的数/);
  const more = { groupUsd: 0.065, limits: { turns: 5 } };
  for (let i = 0; i < 2; i++) assert.deepEqual(await agent.resume(session, more).outcome, outcome);
  assert.deepEqual(only(agent.entries(session), 'resume').map(({ limits, groupUsd }) => ({ limits, groupUsd })), [more]);
  assert.deepEqual([vendor.requests.length, agent.session(session)!.outcome, await agent.resume(session).outcome, await agent.run({ id: session, task: 'Do the work.' }).outcome], [1, outcome, outcome, outcome]);
  assert.equal((await agent.run(next).outcome).ended, 'done', '同一批的照新的上限');
  assert.deepEqual(await agent.resume(session, { groupUsd: 0.065, limits: { turns: 6 } }).outcome, outcome);
  assert.deepEqual(only(agent.entries(session), 'resume').slice(1).map(({ limits, groupUsd }) => [limits, groupUsd]), [[{ turns: 6 }, undefined]], '两样里只改了一样的，只记那一样');
  const said = await agent.resume(session, { say: 'More.' }).outcome;
  assert.deepEqual([said.ended, said.turns, only(agent.entries(session), 'input').at(-1)!.text], ['done', 2, 'More.'], '轮数的新上限作数');
});

test('H7 收了场的原样交回：派出去的后来自己又接着跑过，它花的不算进来', async (t) => {
  const { agent, outcome } = await play(t, [call('delegate', { tasks: ['Look.'] }, 'c'), say('Seen.'), say('Both done.'), say('Seen again.')], { tools: [], delegate: {} }), child = `${outcome.session}.c.1`;
  assert.equal(outcome.turns, 3);
  await new Promise((done) => setTimeout(done, 5));
  assert.equal((await agent.resume(child, { say: 'Look again.' }).outcome).turns, 2);
  assert.deepEqual([await agent.resume(outcome.session).outcome, agent.session(outcome.session)!.outcome], [outcome, outcome]);
});

test('H7 做完了的，只给一份新的工作目录，也接着跑；H8 同一个号再开一次，换了地方的也是', async (t) => {
  const { agent, dir, vendor, outcome: { session } } = await play(t, (seen) => seen.tools.length > 0 && !/Write the handover/.test(seen.last) ? say(`Answer ${seen.n}.`) : say('## Goal\nx\n## Findings\nx\n## Changes\nx\n## Unfinished\nx\n## Next\nx')), next = `${dir}-2`;
  mkdirSync(next);
  assert.equal((await agent.resume(session, { cwd: next }).outcome).text, 'Answer 2.');
  assert.equal(agent.session(session)!.cwd, next);
  assert.equal((await agent.resume(session, { cwd: next }).outcome).text, 'Answer 4.', '路径一样也算换了一份');
  const spec = { id: session, task: 'Do the work.', fence: 'open' as const }, asked = vendor.requests.length;
  assert.equal((await agent.run({ ...spec, cwd: next }).outcome).text, 'Answer 4.');
  assert.equal((await agent.run({ id: session, task: 'Do the work.' }).outcome).text, 'Answer 4.', '没给的，照最后一次用的，不取当前目录');
  assert.equal(vendor.requests.length, asked, '一样的当没换');
  assert.equal((await agent.run({ ...spec, cwd: dir }).outcome).text, 'Answer 6.');
  assert.throws(() => agent.run({ ...spec, cwd: `${dir}-gone` }), /工作目录 .* 不在/);
  // 到了顶的，换了地方也要给更高的上限
  const poor = await play(t, (seen) => sh(`echo ${seen.n}`), { limits: { turns: 1 } });
  assert.throws(() => poor.agent.run({ id: poor.outcome.session, task: 'Do the work.', fence: 'read-only', cwd: poor.dir, limits: { turns: 1 } }), /turns 的上限到了顶（1）/);
});

test('H7 工作目录没了的，接着跑当场说，不空跑', async (t) => {
  const { agent, dir, vendor, outcome: { session } } = await play(t, [say('Done.')]);
  rmSync(dir, { recursive: true });
  assert.throws(() => agent.resume(session, { say: 'More.' }), (error: Error) => error instanceof UsageError && /工作目录 .* 不在/.test(error.message));
  assert.equal(vendor.requests.length, 1);
  assert.equal((await agent.resume(session).outcome).ended, 'done', '上次的结果照样交得回');
});

test('H8 收了场的，工作目录没了也交得回结果；结果的格式改了的抛错', async (t) => {
  const vendor = await vendorOf(t, [call('finish', { port: 1 })]), { agent, dir } = stage(t, vendor.config), result = { type: 'object', required: ['port'], properties: { port: { type: 'integer' } } };
  const spec = { id: 'one', task: 'Think.', cwd: dir, fence: 'open' as const, result }, first = await agent.run(spec).outcome;
  rmSync(dir, { recursive: true });
  assert.deepEqual(await agent.run(spec).outcome, first);
  assert.throws(() => agent.run({ ...spec, result: { type: 'array' } }), /结果的格式 result 和这次的不一样/);
  assert.throws(() => agent.run({ ...spec, id: 'two' }), /工作目录 .* 不在/);
});

test('H8 接着跑的时候，核验最多退回几次也照这次给的', async (t) => {
  let checks = 0, hang = true;
  const vendor = await vendorOf(t, (seen) => hang ? { ...say('x'), trouble: { quiet: 60 } } : say(`try ${seen.turn}`)), set = stage(t, vendor.config), spec = { id: 'r', task: 'Find it.', tools: [], checkTimes: 1 };
  const child = childOf(t, set, spec, 'export const more = { check: () => "no" };');
  await until(() => vendor.requests.length === 1);
  child.kill('SIGKILL');
  await once(child, 'exit');
  hang = false;
  const outcome = await set.agent.run({ ...spec, checkTimes: 6, check: () => ++checks < 4 ? `not yet ${checks}` : null }).outcome;
  assert.deepEqual([outcome.ended, checks], ['done', 4]);
});

test('H8 同一个号再开一次：收了场的交回原样，没收场的接着跑，题面不一样的抛错', async (t) => {
  const again = await killed(t, (seen) => seen.n === 0 ? sh('echo one >> log.txt') : seen.n === 1 ? stalled : say('Done.'), (_, requests) => requests.length === 2);
  const spec = { id: 'cut', task: 'Do the work.', fence: 'open', cwd: again.dir } as const;
  const same = await again.agent.run(spec).outcome;
  assert.deepEqual([same, again.vendor.requests.length], [again.outcome, 3]);
  assert.throws(() => again.agent.run({ ...spec, task: 'Something else.' }), (error: Error) => error instanceof UsageError && /题面和这次的不一样/.test(error.message));

  const vendor = await vendorOf(t, (seen) => seen.n === 0 ? sh('echo one >> log.txt') : seen.n === 1 ? stalled : say('Done.')), set = stage(t, vendor.config);
  const twice = { id: 'twice', task: 'Do the work.', fence: 'open', cwd: set.dir, limits: { turns: 9 } } as const, child = childOf(t, set, twice);
  await until(() => vendor.requests.length === 2);
  child.kill('SIGKILL');
  await once(child, 'exit');
  const outcome = await set.agent.run(twice).outcome;
  assert.deepEqual([outcome.ended, lines(join(set.dir, 'log.txt')), vendor.requests[2]!.raw === vendor.requests[1]!.raw], ['done', ['one'], true]);
  assert.deepEqual(only(set.agent.entries('twice'), 'resume').map(({ id, at, session, ...entry }) => entry), [{ kind: 'resume' }], '一样的不当新上限，也不当换了目录');

  // 围栏、网络和存着的不一样，就是换了（契约 H6）
  const other = await vendorOf(t, (seen) => seen.n === 0 ? stalled : say('Done.')), place = stage(t, other.config), half = childOf(t, place, { id: 'place', task: 'Do the work.', cwd: place.dir, tools: [] });
  await until(() => other.requests.length === 1);
  half.kill('SIGKILL');
  await once(half, 'exit');
  assert.equal((await place.agent.run({ id: 'place', task: 'Do the work.', cwd: place.dir, tools: [], fence: 'read-only' }).outcome).ended, 'done');
  assert.deepEqual(only(place.agent.entries('place'), 'resume').map(({ cwd, fence, network }) => [cwd, fence, network]), [[undefined, 'read-only', undefined]]);
  assert.match(other.requests[1]!.last, /You can write only in \$TMPDIR\. Network: this machine only/);
});

test('H8 同一个号再开一次，开会话时就定死的几样写了又不一样的抛错，收没收场都一样：悄悄照旧的跑，人还以为换了。没写的照旧；比的是作数的值', async (t) => {
  const { agent, home, dir, vendor } = await play(t, [say('Done.')]), skills = join(dir, 'skills'), link = join(dir, 'link'), store = new Store(home, false);
  t.after(() => store.close());
  mkdirSync(skills);
  writeFileSync(join(skills, 'SKILL.md'), '---\nname: one\ndescription: The first.\n---\n');
  symlinkSync(skills, link);
  const cases: [stored: object, same: object[], other: object[]][] = [
    [{}, [{ route: 'main', trustProject: false, skills: [], answer: 'reply' }, { system: undefined }], [{ route: 'other' }, { system: 'Be long.' }, { system: '' }, { skills: [skills] }, { answer: 'tool' }, { delegate: {} }, { remember: 'here' }, { remember: '' }, { trustProject: true }]],
    [{ system: 'Be brief.', trustProject: true, skills: [skills], answer: 'tool', delegate: {}, remember: 'here' }, [{}, { system: 'Be brief.', trustProject: true, skills: [link], answer: 'tool', delegate: { parallel: 4, route: 'main' }, remember: 'here' }],
      [{ system: '' }, { trustProject: false }, { skills: [] }, { answer: 'reply' }, { delegate: { parallel: 2 } }, { delegate: { route: 'other' } }, { remember: 'there' }]],
    [{ system: '', delegate: { parallel: 2 } }, [{ system: '' }, { delegate: { route: undefined, parallel: 2 } }], [{ system: 'Be long.' }, { delegate: {} }]],
  ];
  for (const [i, [stored, same, other]] of cases.entries()) {
    const spec = { task: 'Do the work.', fence: 'open' as const, cwd: dir }, ended = `ended${i}`, cut = `cut${i}`, outcome = await agent.run({ ...spec, ...stored, id: ended }).outcome, asked = vendor.requests.length;
    store.create({ id: cut, parent: null, group: null, spec: store.session(ended)!.spec });   // 开了会话就断了的
    store.add(cut, { kind: 'input', from: 'user', text: spec.task });
    for (const id of [ended, cut]) for (const more of other) {
      assert.throws(() => agent.run({ ...spec, ...more, id }), (error) => error instanceof UsageError && error.message.startsWith(`会话 ${id} 开过了，${Object.keys(more)[0]} 和这次的不一样`), JSON.stringify([stored, more]));
    }
    for (const more of same) assert.deepEqual(await agent.run({ ...spec, ...more, id: ended }).outcome, outcome, JSON.stringify([stored, more]));
    assert.equal(vendor.requests.length, asked);
    assert.equal((await agent.run({ ...spec, ...same[0], id: cut }).outcome).ended, 'done');
  }
});

test('H8 G1 同一个号再开、原样交回的那一次写了 groupUsd：改库里的、记一条，一次模型也不叫，怎么收的场都一样。limits 不记；和库里一样的不另记；以后该接着跑的照样接得上', async (t) => {
  const peek: Tool = { name: 'peek', description: 'x', input: { type: 'object' }, run: () => 'ok' }, half: Turn = { acts: [{ say: 'Half of it.' }, { call: 'peek', input: {} }], tokens: { input: 1000, output: 8000 } };   // 花掉 0.0099
  const ways: [ended: string, cause: string | undefined, first: Turn[], spec: object, more: Resume, refused?: RegExp][] = [
    ['done', undefined, [say('Done.')], {}, { say: 'More.' }],
    ['limit', 'group', [half], { groupUsd: 0.0195 }, {}],                                                   // 一批的已经放宽，不用再给
    ['limit', 'turns', [half], { limits: { turns: 1 } }, { limits: { turns: 5 } }, /turns 的上限到了顶（1）/],    // 会话自己的还是要给
    ['vendor', 'stop_reason', [{ ...half, stop: 'pause_turn' }], {}, {}],
    ['refused', undefined, [{ ...half, stop: 'refusal' }], {}, {}],
    ['no_result', undefined, [say('Done.')], { check: () => 'no', checkTimes: 1 }, { check: () => null, say: 'More.' }],
  ];
  for (const [ended, cause, first, more, next, refused] of ways) for (const waiting of [false, true]) {
    const { agent, home, vendor, outcome } = await play(t, (seen) => first[seen.n] ?? say(/Write the handover/.test(seen.last) ? '## Goal\nx\n## Findings\nx\n## Changes\nx\n## Unfinished\nx\n## Next\nx' : 'Going on.'), { tools: [peek], group: 'all', groupUsd: 0.9, ...more }), { session } = outcome, asked = vendor.requests.length, name = `${ended} ${cause} ${waiting}`;
    assert.deepEqual([outcome.ended, outcome.cause], [ended, cause], outcome.why);
    const store = new Store(home, false), spec = { id: session, task: 'Do the work.', group: 'all' }, before = agent.entries(session);
    t.after(() => store.close());
    if (waiting) store.post(session, 'say', 'One more thing.', true);   // 信箱里还有没收的话的，也一样
    for (const again of [{ limits: { turns: 9 } }, { groupUsd: 0.5, limits: { turns: 9 } }, { groupUsd: 0.5 }, {}]) assert.deepEqual(await agent.run({ ...spec, ...again }).outcome, outcome, name);
    assert.deepEqual([agent.session(session)!.outcome, vendor.requests.length, store.capOf('all')], [outcome, asked, 0.5], name);
    assert.deepEqual(agent.entries(session).slice(before.length).map(({ id, at, session, ...entry }) => entry), [{ kind: 'resume', groupUsd: 0.5 }], name);
    assert.throws(() => agent.run({ ...spec, groupUsd: -1 }), /groupUsd 要一个大于零的数/);
    const give = { tools: [peek], ...(more as Resume).check ? { check: () => null } : {}, ...next };
    if (refused) assert.throws(() => agent.resume(session, { ...give, limits: {} }), refused, name);
    const went = await agent.resume(session, give).outcome;
    assert.deepEqual([went.ended, went.text, only(agent.entries(session), 'resume').length], ['done', 'Going on.', 2], `${name}：${went.why}`);
  }
});

test('H8 H7 刚接着跑、只记下了新的上限就被强杀的，不是收着场：同一个号再开一次，接着跑', async (t) => {
  const { agent, home, vendor, outcome: { session } } = await play(t, (seen) => seen.n === 0 ? { ...say(' '), stop: 'pause_turn' } : say('Going on.'), { tools: [], group: 'all', groupUsd: 0.5 }), other = new Store(home, false);
  other.take(session);
  other.setCap('all', session, 0.9);
  other.add(session, { kind: 'resume', groupUsd: 0.9 });
  other.close();   // 位子没有还，锁放开了：和强杀留下的一样
  assert.equal(agent.session(session)!.outcome, undefined);
  const { ended, text } = await agent.run({ id: session, task: 'Do the work.', tools: [] }).outcome;
  assert.deepEqual([ended, text, vendor.requests.length], ['done', 'Going on.', 2]);
});

test('H8 G1 同一个号再开一次，写的 group 和上次不一样的抛错：不然钱记在旧的一批，上限也写到旧的那一批头上；没写的照上次的', async (t) => {
  for (const [group, said] of [['monday', /算在 monday 这一批里.*tuesday/], [undefined, /没有算在哪一批里.*tuesday/]] as const) {
    const { agent, dir, outcome } = await play(t, [say('Done.')], { id: 'one', ...(group ? { group } : {}) }), spec = { id: 'one', task: 'Do the work.', fence: 'open' as const, cwd: dir };
    assert.throws(() => agent.run({ ...spec, group: 'tuesday', groupUsd: 5 }), said);
    assert.deepEqual([(await agent.run(spec).outcome).ended, agent.session('one')!.group], [outcome.ended, group]);
  }
});
