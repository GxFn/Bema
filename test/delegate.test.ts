// 派活（契约 I）、排队，和给程序用的那几样
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Store } from '../src/store/index.ts';
import { alive, call, childOf, folder, killed, lines, only, play, say, sh, stage, until, usd, vendorOf, type Script, type Seen, type Turn } from './help.ts';
import { openAgent, type Tool } from '../src/index.ts';

const give = (...tasks: string[]) => call('delegate', { tasks });
/** 上级和子会话各演各的：子会话的题面以 Child 开头 */
const cast = (parent: (seen: Seen) => Turn | Promise<Turn>, child: (seen: Seen, name: string) => Turn | Promise<Turn>): Script => (seen) => { const name = /^Child (\w+)/m.exec(seen.first)?.[1]; return name ? child(seen, name) : parent(seen); };
const reports = (text: string) => text.split(/^(?=## Task )/m).map((part) => part.trim());

test('I1 一次派几件，一起跑，等齐了一起回；每份回报最多八千字，全文在文件里', async (t) => {
  const waiting = new Set<string>();
  const { outcome, entries, events, home } = await play(t, cast(
    (seen) => seen.turn === 0 ? give('Child a: count.', 'Child b: count.', 'Child c: count.') : say('All three are in.'),
    async (_, name) => { waiting.add(name); await until(() => waiting.size === 3); return say(name === 'b' ? `${'long line\n'.repeat(2000)}END` : `Counted ${name}.`); },
  ), { delegate: {} });
  assert.equal(outcome.ended, 'done');
  const [result] = only(entries, 'result'), [a, b, c] = reports(result!.text);
  assert.deepEqual([a, c, result!.error], ['## Task 1: done\nCounted a.', '## Task 3: done\nCounted c.', false]);
  assert.ok(b!.length < 8100 && b!.includes('characters left out here') && b!.endsWith('END'), String(b!.length));
  assert.equal(readFileSync(/The whole result is in (\S+)]/.exec(b!)![1]!, 'utf8').length, 20_003);
  assert.ok(/The whole result is in (\S+)]/.exec(b!)![1]!.startsWith(home));
  const child = `${outcome.session}.${result!.call}.1`;
  assert.deepEqual(events.filter(({ session }) => session === child).map(({ type }) => type).filter((type) => type !== 'thinking'), ['start', 'text', 'usage', 'end']);
  assert.deepEqual([outcome.turns, outcome.text], [5, 'All three are in.']);
});

test('A8 I1 回报太长、全文又存不了：收场 broken，不写成这样工具的错接着跑', async (t) => {
  let home = '';
  const vendor = await vendorOf(t, cast((seen) => seen.turn === 0 ? give('Child a: look.') : say('Done.'), () => { rmSync(join(home, 'output'), { recursive: true, force: true }); writeFileSync(join(home, 'output'), 'not a folder'); return say('w'.repeat(9000)); }));
  const set = stage(t, vendor.config);
  home = set.home;
  const { ended, why } = await set.agent.run({ task: 'Do it.', tools: [], delegate: {} }).outcome;
  assert.equal(ended, 'broken');
  assert.match(why, /全文存不了/);
});

test('I1 同时跑几个照 parallel，走哪条路由照 route；Outcome 的 models 只写自己答过的', async (t) => {
  let now = 0, most = 0;
  const models = new Set<string>();
  const { outcome, vendor } = await play(t, cast(
    (seen) => seen.turn === 0 ? give(...'abcde'.split('').map((name) => `Child ${name}: wait.`)) : say('Done.'),
    async (seen) => { models.add(seen.body.model); most = Math.max(most, ++now); await new Promise((done) => setTimeout(done, 60)); now--; return say('ok'); },
  ), { delegate: { route: 'cheap', parallel: 2 } }, { routes: { main: [{ model: 'deepseek-flash', effort: 'high' }], cheap: [{ model: 'deepseek-v4-pro', effort: 'low' }] } });
  assert.deepEqual([outcome.ended, most, [...models], vendor.requests.length, outcome.models], ['done', 2, ['deepseek-v4-pro'], 7, ['deepseek-flash']]);
});

test('I2 子会话只看得到自己的题面；工具、围栏、网络不超过上级，不能再往下派', async (t) => {
  const mine: Tool = { name: 'lookup', description: 'Look a word up.', input: { type: 'object' }, readOnly: true, run: () => 'found' };
  const { outcome, vendor, agent } = await play(t, cast(
    (seen) => seen.turn === 0 ? { acts: [{ say: 'SECRET plan of the parent.' }, { call: 'delegate', input: { tasks: ['Child a: look it up.'] } }] } : say('Done.'),
    (seen) => seen.turn === 0 ? call('lookup', {}) : say('Looked.'),
  ), { task: 'The parent task with PRIVATE words.', tools: [mine], cwd: undefined, fence: 'read-only', network: 'off', system: 'You are a librarian.', result: undefined, delegate: {}, remember: undefined });
  assert.equal(outcome.ended, 'done');
  const children = vendor.requests.filter(({ first }) => first.includes('Child a'));
  assert.equal(children.length, 2);
  for (const { raw, body } of children) {
    assert.doesNotMatch(raw, /SECRET|PRIVATE/);
    assert.deepEqual(body.tools.map(({ name }: { name: string }) => name), ['lookup']);
    assert.match(raw, /You are a librarian/);
  }
  const info = agent.sessions().find(({ parent }) => parent)!;
  assert.equal(info.parent, outcome.session);
});

test('I2 派活那一刻上级剩下的钱、轮数和时间，最多八成给它们', async (t) => {
  const { outcome, agent } = await play(t, cast((seen) => seen.turn === 0 ? give('Child a: go on for ever.') : say('It ran out.'), (seen) => sh(`echo ${seen.turn}`)), { delegate: {}, limits: { usd: 5, turns: 21, minutes: 10 } });
  const child = agent.sessions().find(({ parent }) => parent)!;
  // 派的时候用了一轮，剩二十，八成是十六：整棵树到十七为止，子会话答十六轮
  assert.deepEqual([child.outcome!.ended, child.outcome!.cause, child.outcome!.turns], ['limit', 'turns', 16]);
  assert.deepEqual([outcome.ended, outcome.turns], ['done', 18]);
  const poor = await play(t, cast((seen) => seen.turn === 0 ? give('Child a: go on for ever.') : say('It ran out.'), (seen) => ({ ...sh(`echo ${seen.turn}`), tokens: { input: 16_000 * (seen.turn + 1), cached: 16_000 * seen.turn, output: Math.min(15_000, seen.body.max_tokens) } })), { delegate: {}, limits: { usd: 0.4 } });
  const spent = poor.agent.sessions().find(({ parent }) => parent)!.outcome!;
  assert.deepEqual([spent.ended, spent.cause, poor.outcome.ended], ['limit', 'usd', 'done']);
  assert.ok(spent.usd <= 0.32 && spent.usd > 0.27 && poor.outcome.usd <= 0.4, `${spent.usd} ${poor.outcome.usd}`);
});

test('G1 派出去的也算在会话的上限里：钱和轮数，几个一起花也不超，上级还留得下最后一次', async (t) => {
  // 每一次都把许它的输出用满
  const full = (turn: Turn, seen: Seen): Turn => ({ ...turn, tokens: { input: 1000, output: seen.body.max_tokens } });
  const eight = give(...'abcdefgh'.split('').map((name) => `Child ${name}: go on for ever.`)), delegate = { parallel: 4 };
  for (const cap of [0.03, 0.1, 0.4]) {
    const { outcome, agent } = await play(t, cast((seen) => seen.turn === 0 ? { ...eight, tokens: { input: 1000, output: 100 } } : full(say('All in.'), seen), (seen) => full(sh(`echo ${seen.turn}`), seen)), { delegate, limits: { usd: cap } });
    assert.ok(outcome.usd <= cap, `上限 ${cap}，花了 ${outcome.usd}`);
    assert.equal(outcome.text, 'All in.');
    assert.ok(agent.sessions().filter(({ parent }) => parent).every(({ outcome }) => outcome!.ended === 'limit' && outcome!.cause === 'usd' && !outcome!.why.includes('这一批')), '没有写一批的，不说一批的钱');
  }
  for (const [turns, all] of [[2, 2], [4, 4], [12, 10], [21, 18]] as const) {
    const { outcome, agent } = await play(t, cast((seen) => seen.turn === 0 ? eight : say('All in.'), (seen) => sh(`echo ${seen.turn}`)), { delegate, limits: { turns } });
    assert.deepEqual([outcome.turns, outcome.text], [all, 'All in.'], `上限 ${turns} 轮`);
    assert.ok(agent.sessions().filter(({ parent }) => parent).every(({ outcome }) => outcome!.ended === 'limit' && outcome!.cause === 'turns'));
  }
});

test('D8 几个一起跑的，每个都说得上最后一句：先到的不把别人的那一份用掉', async (t) => {
  const spent = (turn: Turn, seen: Seen): Turn => ({ ...turn, tokens: { input: 1000, output: seen.body.max_tokens } });
  for (const limits of [{ usd: 0.1 }, { turns: 12 }]) {
    const { outcome, agent } = await play(t, cast((seen) => seen.turn === 0 ? { ...give(...'abcd'.split('').map((name) => `Child ${name}: go on for ever.`)), tokens: { input: 1000, output: 100 } } : say('All in.'),
      async (seen, name) => { await new Promise((done) => setTimeout(done, 300)); return seen.last.includes('last reply') ? spent(say(`${name} ran out.`), seen) : spent(sh(`echo ${seen.turn}`), seen); }), { delegate: {}, limits });
    assert.equal(outcome.text, 'All in.');
    assert.deepEqual(agent.sessions().filter(({ parent }) => parent).map(({ outcome }) => outcome!.text), ['a ran out.', 'b ran out.', 'c ran out.', 'd ran out.'], JSON.stringify(limits));
  }
});

test('D8 G3 兄弟在路上占着的不算花掉的：不会有谁提前被告知用完。剩得不多的平分，一起跑；最少的那一份都不够分的，等兄弟结清再叫，不多放', async (t) => {
  const dear = [{ input: 1.32, cacheRead: 0.044, cacheWrite: 1.32, output: 3.96 }], tokens = { input: 100, output: 10 };
  for (const [limit, together] of [[0.5, 4], [0.28, 2]] as const) {
    const met = [0, 0, 0, 0];   // 第几步，有几个来问过
    let now = 0, most = 0, whole = true;
    const { outcome, agent, vendor } = await play(t, cast((seen) => ({ ...seen.turn === 0 ? give(...'abcd'.split('').map((name) => `Child ${name}: three steps.`)) : say('All in.'), tokens }),
      async (seen, name) => {
        most = Math.max(most, ++now); met[seen.turn]!++;
        // 四个一起放得下的，每一步都等齐了再答：有一个拦在外面，就等不齐。放不下的，在路上多留一会儿，多放了看得见；正好几个撞在一起，契约没有许
        if (together < 4) await new Promise((done) => setTimeout(done, 40));
        else whole &&= await until(() => met[seen.turn] === 4).then(() => true, () => false);
        now--;
        return { ...seen.turn < 3 ? sh(`echo ${name} ${seen.turn}`) : say(`${name} took three steps.`), tokens };
      }),
    { delegate: {}, limits: { usd: limit } }, { models: { 'deepseek-flash': { vendor: 'fake', window: 1_000_000, maxOutput: 32_000, compactAt: 200_000, usd: dear } } });
    assert.deepEqual([outcome.ended, whole], ['done', true], `上限 ${limit}`);
    assert.ok(most <= together, `上限 ${limit}，一起放了 ${most} 个`);
    assert.deepEqual(agent.sessions().filter(({ parent }) => parent).map(({ outcome }) => outcome!.text), ['a', 'b', 'c', 'd'].map((name) => `${name} took three steps.`), `上限 ${limit}`);
    assert.ok(vendor.requests.every(({ raw }) => !raw.includes('is used')));
  }
});

test('D8 G3 I2 最大输出不到八千的模型，留给最后一次的照它的最大输出算：钱还够，不早早说完，派出去的也一样', async (t) => {
  const small = { models: { 'deepseek-flash': { vendor: 'fake', window: 1_000_000, maxOutput: 1000, compactAt: 200_000, usd } } }, tokens = { input: 1000, output: 10 };
  const { outcome, agent, vendor } = await play(t, cast((seen) => ({ ...seen.turn === 0 ? give('Child a: two steps.') : say('All in.'), tokens }), (seen) => ({ ...seen.turn < 2 ? sh(`echo ${seen.turn}`) : say('Two steps.'), tokens })), { delegate: {}, limits: { usd: 0.0115 } }, small);   // 上级看回报要留三厘八
  assert.deepEqual(agent.sessions().map(({ outcome }) => [outcome!.ended, outcome!.text]), [['done', 'All in.'], ['done', 'Two steps.']], outcome.why);
  assert.ok(vendor.requests.every(({ raw }) => !raw.includes('is used')));
});

test('I3 子会话坏了不连累上级：回报里写明怎么收的场，坏在我们自己手里的带上为什么，只带头一行；别的照跑', async (t) => {
  const { seal } = Store.prototype;
  t.mock.method(Store.prototype, 'seal', function (this: Store, ...[id, opening]: Parameters<Store['seal']>) { if (id.endsWith('.4')) throw new Error('disk full'); seal.call(this, id, opening); });
  const { outcome, entries } = await play(t, cast((seen) => seen.turn === 0 ? give('Child a: fail.', 'Child b: work.', 'Child c: refuse.', 'Child d: break.') : say('Three failed.'),
    (_, name) => name === 'a' ? { acts: [], trouble: { status: 401, body: 'no key' } } : name === 'c' ? { acts: [{ say: 'No.' }], stop: 'refusal' } : say('Worked.')), { delegate: {} });
  assert.equal(outcome.ended, 'done');
  const told = reports(only(entries, 'result')[0]!.text);
  assert.deepEqual(told.map((text) => text.split('\n')[0]), ['## Task 1: not finished, it ended with vendor (auth)', '## Task 2: done', '## Task 3: not finished, it ended with refused', '## Task 4: not finished, it ended with broken: Error: disk full']);
  assert.equal(told[3]!.split('\n').slice(1).join('\n'), '(it said nothing)', '调用栈不给模型看');
});

test('I3 上级停，子会话都停，进程一个不剩', async (t) => {
  const vendor = await vendorOf(t, cast(() => give('Child a: sleep.', 'Child b: sleep.'), () => sh(`trap '' TERM; echo $$ >> pids; while :; do sleep 0.1; done`))), { agent, dir } = stage(t, vendor.config);
  const run = agent.run({ task: 'Give it away.', cwd: dir, fence: 'open', delegate: {} }), pids = join(dir, 'pids');
  await until(() => existsSync(pids) && lines(pids).length === 2);
  const at = performance.now(), outcome = await run.stop();
  assert.ok(performance.now() - at < 2000);
  assert.equal(outcome.ended, 'stopped');
  assert.deepEqual(await alive(...lines(pids).map(Number)), []);
  assert.deepEqual(agent.sessions().map(({ outcome }) => outcome?.ended), ['stopped', 'stopped', 'stopped']);
});

test('I3 H2 叫停的时候，做完的那几件回报还在；没做完的、没轮到的写明白，没轮到的不再开', async (t) => {
  const vendor = await vendorOf(t, cast(() => give('Child a: quick.', 'Child b: stubborn.', 'Child c: wait.'), (_, name) => name === 'a' ? say('IMPORTANT finding.') : sh(`trap 'sleep 0.6; exit' TERM; echo $$ > pid; while :; do sleep 0.05; done`))), { agent, dir } = stage(t, vendor.config);
  const run = agent.run({ task: 'Give it away.', cwd: dir, fence: 'open', delegate: { parallel: 1 } });
  await until(() => existsSync(join(dir, 'pid')));
  const outcome = await run.stop(), [result] = only(agent.entries(outcome.session), 'result');
  assert.deepEqual([outcome.ended, result!.error], ['stopped', true]);
  assert.equal(result!.text, 'Error: interrupted: the session was stopped. It may be partly done: look at how things are now before you go on\n\n## Task 1: done\nIMPORTANT finding.\n\n## Task 2: interrupted\n\n## Task 3: not started');
  assert.deepEqual([await alive(Number(lines(join(dir, 'pid'))[0])), agent.sessions().length], [[], 3], '上级和头两件');
});

test('I2 时间分到哪一刻为止，不是每件各给一份：上级到点以前，它们都收了场，回报一份不少', async (t) => {
  const { outcome, entries, agent } = await play(t, cast((seen) => seen.turn === 0 ? give('Child a: quick.', 'Child b: slow.', 'Child c: never.') : say('My last words.'),
    (seen, name) => name === 'a' ? seen.turn === 0 ? sh('sleep 1') : say('IMPORTANT finding.') : seen.last.includes('last reply') ? say('b ran out.') : sh('sleep 30')), { delegate: { parallel: 1 }, limits: { minutes: 0.05 } });
  assert.deepEqual([outcome.ended, outcome.text], ['done', 'My last words.']);
  assert.ok(outcome.ms < 3000, `${outcome.ms}`);
  assert.deepEqual(reports(only(entries, 'result')[0]!.text), ['## Task 1: done\nIMPORTANT finding.', '## Task 2: not finished, it ended with limit (minutes)\nb ran out.', '## Task 3: not started']);
  assert.equal(agent.sessions().length, 3);
});

test('I1 题面是空的退回去重写；开不成的写明没开成，原因用中文说给人听', async (t) => {
  const small = { models: { 'deepseek-flash': { vendor: 'fake', window: 1_000_000, maxOutput: 32_000, compactAt: 20_000 } } };
  const { outcome, entries, events } = await play(t, cast((seen) => seen.turn === 0 ? give('  ') : seen.turn === 1 ? give('Child a: work.', `Child b: ${'long '.repeat(3900)}`) : say('One failed.'), () => say('Worked.')), { delegate: { parallel: 1_000_000_000 } }, small);
  assert.equal(outcome.ended, 'done');
  const [blank, mixed] = only(entries, 'result');
  assert.match(blank!.text, /^Error: wrong input for delegate: tasks\.0 must match pattern/);
  assert.deepEqual(reports(mixed!.text), ['## Task 1: done\nWorked.', '## Task 2: could not be started']);
  assert.ok(only(entries, 'result').every(({ text }) => !/\p{Script=Han}/u.test(text)));
  assert.ok(events.some((event) => event.type === 'notice' && /第 2 件开不了：题面太长/.test(event.text)));
});

test('G5 接着跑才给钱的上限的，派出去的那条路由没有价也不许', async (t) => {
  const vendor = await vendorOf(t, [say('Done.')]), { config } = vendor, free = { ...config.models['deepseek-v4-pro']!, usd: undefined };
  const { agent, dir } = stage(t, { ...config, models: { ...config.models, 'deepseek-v4-pro': free }, routes: { ...config.routes, cheap: [{ model: 'deepseek-v4-pro', effort: 'low' }] } });
  const spec = { id: 'free', task: 'Work.', cwd: dir, fence: 'open' as const, delegate: { route: 'cheap' } };
  assert.throws(() => agent.run({ ...spec, limits: { usd: 1 } }), /deepseek-v4-pro 没有写价/);
  assert.equal((await agent.run(spec).outcome).ended, 'done');
  assert.throws(() => agent.resume('free', { say: 'More.', limits: { usd: 1 } }), /deepseek-v4-pro 没有写价/);
});

test('I4 上级断了再接，不重派，不漏收：做完的取回来，没做完的接着做', async (t) => {
  let stuck = true;
  const script = cast((seen) => seen.turn === 0 ? give('Child a: quick.', 'Child b: slow.') : say('Both are in.'),
    (seen, name) => name === 'a' ? say('Quick one done.') : seen.turn === 0 ? sh('echo once >> slow.log') : stuck ? { ...say('x'), trouble: { quiet: 60_000 } } : say('Slow one done.'));
  const { outcome, entries, vendor, dir, agent } = await killed(t, script, ({ agent }) => agent.sessions().filter(({ parent }) => parent).some(({ id }) => id.endsWith('.1') && agent.session(id)!.outcome) && agent.sessions().some(({ id }) => id.endsWith('.2') && agent.entries(id).some(({ kind }) => kind === 'result')),
    { setup: 'export const more = { delegate: {} };' }, () => { stuck = false; });
  assert.equal(outcome.ended, 'done');
  assert.deepEqual(reports(only(entries, 'result')[0]!.text), ['## Task 1: done\nQuick one done.', '## Task 2: done\nSlow one done.']);
  assert.deepEqual(lines(join(dir, 'slow.log')), ['once']);
  assert.equal(vendor.requests.filter(({ first }) => first.includes('Child a')).length, 1);
  assert.equal(agent.sessions().length, 3);
});

test('I4 派活要用的号，别人先开过一个会话了：不拿它的答案当回报，也不换号，这一件报错，说出撞了哪个号；别的照派', async (t) => {
  const vendor = await vendorOf(t, cast((seen) => /Task 1/.test(seen.first) ? say('OLD') : seen.turn === 0 ? { acts: [{ call: 'delegate', input: { tasks: ['Task 1', 'Child b: look.'] }, id: 'c' }] } : say('Done.'), () => say('NEW'))), { agent } = stage(t, vendor.config);
  assert.equal((await agent.run({ id: 'p.c.1', task: 'Task 1', tools: [] }).outcome).text, 'OLD');
  const run = agent.run({ id: 'p', task: 'Do it.', tools: [], delegate: {} }), told: string[] = [];
  for await (const event of run) if (event.type === 'notice') told.push(event.text);
  assert.deepEqual(reports(only(agent.entries('p'), 'result')[0]!.text), ['## Task 1: could not be started: another session already has the id p.c.1', '## Task 2: done\nNEW']);
  assert.ok(told.some((text) => /第 1 件开不了：.*p\.c\.1/.test(text)), told.join());
  assert.equal(only(agent.entries('p.c.1'), 'reply').length, 1);
});

test('I4 上级换了一份工作目录，子会话也换，做完了的也是，路径一样也算', async (t) => {
  let stuck = true;
  const note = say('## Goal\nx\n## Findings\nx\n## Changes\nx\n## Unfinished\nx\n## Next\nx'), moved = (seen: Seen) => seen.first.includes('It is another copy');
  const vendor = await vendorOf(t, cast((seen) => seen.last.includes('Write the handover') ? note : moved(seen) ? say('All in.') : give('Child a: quick.', 'Child b: slow.'),
    (seen, name) => seen.last.includes('Write the handover') ? note : moved(seen) ? say(`Done here: ${name}.`) : name === 'a' ? say('Quick one done.') : seen.turn === 0 ? sh('echo once >> slow.log') : stuck ? { ...say('x'), trouble: { quiet: 60_000 } } : say('did not move')));
  const set = stage(t, vendor.config), { agent, dir } = set, of = (n: number) => agent.sessions().find(({ id }) => id.endsWith(`.${n}`))?.id;
  const child = childOf(t, set, { id: 'cut', task: 'Do the work.', fence: 'open', cwd: dir, delegate: {} });
  await until(() => of(1) && agent.session(of(1)!)!.outcome && of(2) && agent.entries(of(2)!).some(({ kind }) => kind === 'result'));
  child.kill('SIGKILL');
  await once(child, 'exit');
  stuck = false;
  const outcome = await agent.resume('cut', { cwd: dir }).outcome;
  assert.deepEqual([outcome.ended, outcome.text, lines(join(dir, 'slow.log'))], ['done', 'All in.', ['once']]);
  assert.match(only(agent.entries('cut'), 'result')[0]!.text, /## Task 1: done\nDone here: a\.\n\n## Task 2: done\nDone here: b\./, '在旧目录里做完的，改动不在新的里');
  assert.deepEqual([of(1)!, of(2)!, 'cut'].map((id) => only(agent.entries(id), 'chapter').map(({ because }) => because)), [['place'], ['place'], ['place']]);
});

test('I4 上级断的时候已经收了 limit 的子会话，换了工作目录、又没有更高的可给它的，那份回报照样收得到，不写成开不了', async (t) => {
  const note = say('## Goal\nx\n## Findings\nx\n## Changes\nx\n## Unfinished\nx\n## Next\nx');
  const vendor = await vendorOf(t, cast((seen) => seen.last.includes('Write the handover') ? note : seen.n === 0 ? give('Child a: count.') : say('Read it.'), (seen) => /last reply/.test(seen.last) ? say('IMPORTANT: the port is 8080.') : seen.last === 'Continue.' ? say('All counted.') : sh(`echo ${seen.n}`))), set = stage(t, vendor.config), { agent } = set;
  // 子会话的回报正要记下就断
  const child = childOf(t, set, { id: 'cut', task: 'Give it away.', fence: 'open', cwd: set.dir, delegate: {}, limits: { turns: 6 } }, `const { Store } = await import(${JSON.stringify(import.meta.resolve('../src/store/index.ts'))}), { add } = Store.prototype;
Store.prototype.add = function (session, fact) { if (fact.kind === 'result' && fact.tool === 'delegate') process.kill(process.pid, 'SIGKILL'); return add.call(this, session, fact); };
export const more = {};`);
  await once(child, 'exit');
  const { id, outcome: first } = agent.sessions().find(({ parent }) => parent)!, asked = vendor.requests.filter(({ first }) => first.includes('Child a')).length;
  assert.deepEqual([first!.ended, first!.cause], ['limit', 'turns']);
  const { why } = await agent.resume('cut', { cwd: folder(t) }).outcome;
  assert.deepEqual(only(agent.entries('cut'), 'result').map(({ text }) => text), ['## Task 1: not finished, it ended with limit (turns)\nIMPORTANT: the port is 8080.'], why);
  assert.equal(vendor.requests.filter(({ first }) => first.includes('Child a')).length, asked, '没有再叫它');
  const other = openAgent({ home: set.home, config: vendor.config });
  t.after(() => other.close());
  assert.equal((await other.resume(id, { limits: { turns: 99 } }).outcome).text, 'All counted.', '它的位子放开了，别的进程也接得走');
});

test('I4 只告诉子会话一次“换了一份”：上级换过目录以后又断，已经跟着换了的、换了以后才开的，都不再说', async (t) => {
  let round = 1;
  const note = say('## Goal\nx\n## Findings\nx\n## Changes\nx\n## Unfinished\nx\n## Next\nx'), hang = { ...say('x'), trouble: { quiet: 60 } };
  // 第一回只开了 a；第二回换了目录，a 做完，b 开了；第三回目录没有再换，b 做完
  const vendor = await vendorOf(t, cast((seen) => seen.last.includes('Write the handover') ? note : /Task 1:/.test(seen.raw) ? say('All in.') : give('Child a: first.', 'Child b: second.'),
    (seen, name) => seen.last.includes('Write the handover') ? note : name === 'a' ? (round === 1 ? seen.turn === 0 ? sh('echo old > old.txt') : hang : say('a is done.')) : round === 3 ? say('b is done.') : seen.turn === 0 ? sh('echo new > new.txt') : hang));
  const set = stage(t, vendor.config), { agent, dir } = set, next = `${dir}-2`, of = (n: number) => agent.sessions().find(({ id }) => id.endsWith(`.${n}`))?.id;
  mkdirSync(next);
  const spec = { id: 'cut', task: 'Do the work.', fence: 'open' as const, delegate: { parallel: 1 } }, results = (id?: string) => id ? only(agent.entries(id), 'result').length : 0;
  const kill = async (cwd: string, when: () => unknown) => { const child = childOf(t, set, { ...spec, cwd }); await until(when); child.kill('SIGKILL'); await once(child, 'exit'); round++; };
  await kill(dir, () => results(of(1)) === 1 && vendor.requests.length === 3);
  assert.equal(of(2), undefined);
  await kill(next, () => results(of(2)) === 1);
  const outcome = await agent.run({ ...spec, cwd: next }).outcome;
  assert.deepEqual([outcome.ended, outcome.text], ['done', 'All in.']);
  assert.deepEqual([of(1)!, of(2)!].map((id) => only(agent.entries(id), 'chapter').map(({ because }) => because)), [['place'], []]);
});

test('H8 等子会话的时候断了：等的那一段也算跑过的时间', async (t) => {
  let quick = false;
  const { outcome, agent, home } = await killed(t, cast((seen) => seen.turn === 0 ? give('Child a: go.') : say('All in.'), (seen) => quick ? say('done') : sh(`sleep 0.5; echo ${seen.turn}`)),
    ({ agent }) => { const child = agent.sessions().find(({ parent }) => parent); return child && only(agent.entries(child.id), 'result').length === 3; }, { setup: 'export const more = { delegate: {}, limits: { minutes: 0.5 } };' }, () => { quick = true; });
  const { id, outcome: child } = agent.sessions().find(({ parent }) => parent)!, store = new Store(home, false);
  t.after(() => store.close());
  assert.ok(child!.ms >= 1500 && outcome.ms >= child!.ms, `上级 ${outcome.ms}，子会话 ${child!.ms}`);
  // 写给它的是总数，它跑过的一段要加回去，不然等于扣了两遍
  const first = store.session(id)!.spec.limits.minutes! * 60_000, later = only(agent.entries(id), 'resume')[0]!.limits!.minutes! * 60_000;
  assert.ok(later > first - 800, `头一次许到 ${first} 毫秒，接着跑许到 ${later}`);
});

test('I5 同时最多跑几个照 parallel，多的排队；派出去的不占位子；排队的叫得停、插得进话，等的时间不算', async (t) => {
  let now = 0, most = 0;
  const vendor = await vendorOf(t, async (seen) => { most = Math.max(most, ++now); await new Promise((done) => setTimeout(done, seen.n === 0 ? 1500 : 0)); now--; return say(`heard ${/Extra: (\w+)/.exec(seen.raw)?.[1] ?? 'nothing'}`); }), { dir } = stage(t, vendor.config), one = openAgent({ home: join(dir, '../one'), config: vendor.config, parallel: 1 });
  t.after(() => one.close());
  const runs = ['a', 'b', 'c'].map((name) => one.run({ id: name, task: `Task ${name}.`, cwd: dir, fence: 'open' }));
  assert.equal(runs[1]!.steer('Extra: words'), true);
  await until(() => vendor.requests.length === 1);   // 头一个占着位子，后两个真的排上了
  const stopped = await runs[2]!.stop();
  assert.deepEqual([stopped.ended, vendor.requests.length <= 1], ['stopped', true]);
  const [first, second] = await Promise.all(runs.slice(0, 2).map(({ outcome }) => outcome));
  assert.deepEqual([first!.text, second!.text, most], ['heard nothing', 'heard words', 1]);
  assert.ok(second!.ms < 1200, `第二个排了一秒半，不该算进去：${second!.ms}`);
  const vendor2 = await vendorOf(t, cast((seen) => seen.turn === 0 ? give(...'wxyz'.split('').map((name) => `Child ${name}: do it.`)) : say('Four done.'), () => say('ok')));
  const tight = openAgent({ home: join(dir, '../tight'), config: vendor2.config, parallel: 1 });
  t.after(() => tight.close());
  const outcome = await tight.run({ task: 'Give four away.', cwd: dir, fence: 'open', delegate: {} }).outcome;
  assert.deepEqual([outcome.ended, outcome.text], ['done', 'Four done.']);
});

test('I5 核验里、自己的工具里再开的会话不排队：外面那个占着位子在等它', async (t) => {
  const vendor = await vendorOf(t, (seen) => /Judge/.test(seen.first) ? say('fine') : seen.turn === 0 ? call('second_opinion', {}) : say('My answer.')), { home } = stage(t, vendor.config), agent = openAgent({ home, config: vendor.config, parallel: 1 });
  t.after(() => agent.close());
  const judge = async () => (await agent.run({ task: 'Judge this.', tools: [] }).outcome).text;
  const outcomes = await Promise.all(['a', 'b'].map((id) => agent.run({ id, task: `Task ${id}.`, tools: [{ name: 'second_opinion', description: 'Ask.', input: { type: 'object' }, run: judge }], check: async () => await judge() === 'fine' ? null : 'bad' }).outcome));
  assert.deepEqual(outcomes.map(({ ended }) => ended), ['done', 'done']);
  assert.equal(agent.sessions().length, 6);
});
