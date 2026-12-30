// 过关线第六关的 1 到 5：别的程序拿它当底子用，每件一条测试
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { call, lines, only, say, sh, stage, until, vendorOf, type Seen } from './help.ts';
import { UsageError, type Outcome, type Tool } from '../src/index.ts';

const nameIn = (seen: Seen) => /^(?:Word|Job) (\w+)/m.exec(seen.first)![1]!;

test('I5 第六关一，当库用：一个程序开二十个会话同时跑，各只有它给的工具，合计花费不超过一个数', async (t) => {
  const look = (seen: Seen) => ({ ...(seen.turn === 0 ? call('lookup', { word: nameIn(seen) }) : call('finish', { meaning: seen.results[0]!.text })), tokens: { input: 1000, output: 1000 } });
  const vendor = await vendorOf(t, look), { agent } = stage(t, vendor.config), names = Array.from({ length: 20 }, (_, i) => `w${i}`);
  const lookup: Tool = { name: 'lookup', description: 'Look a word up.', input: { type: 'object', required: ['word'], properties: { word: { type: 'string' } } }, readOnly: true, run: ({ word }) => `${word} means ${word.toUpperCase()}` };
  const batch = (group: string, groupUsd: number) => Promise.all(names.map((word) => agent.run({
    id: `${group}-${word}`, group, groupUsd, task: `Word ${word}: say what it means.`, tools: [lookup],
    result: { type: 'object', required: ['meaning'], properties: { meaning: { type: 'string' } } }, check: ({ result }) => (result as { meaning: string }).meaning.includes(word.toUpperCase()) ? null : 'wrong word',
  }).outcome));
  const all = await batch('rich', 1);
  assert.deepEqual(all.map(({ ended, result }) => [ended, result]), names.map((word) => ['done', { meaning: `${word} means ${word.toUpperCase()}` }]));
  for (const { body } of vendor.requests) assert.deepEqual(body.tools.map(({ name }: { name: string }) => name), ['lookup', 'finish']);
  const spent = (group: string) => agent.cost({ group }).reduce((sum, { usd }) => sum + usd, 0);
  assert.ok(Math.abs(spent('rich') - all.reduce((sum, { usd }) => sum + usd, 0)) < 1e-9 && spent('rich') <= 1);
  // 钱只够一部分的：一分不超，做不成的明白说是这一批的钱用完了
  const poor = await batch('poor', 0.05);
  assert.ok(spent('poor') <= 0.05, String(spent('poor')));
  assert.deepEqual([...new Set(poor.map(({ ended, cause }) => `${ended} ${cause ?? ''}`))].toSorted(), ['done ', 'limit group']);
  assert.equal(agent.sessions({ group: 'poor' }).length, 20);
});

test('I2 第六关二，各看各的：一个角色看得到的材料，另一个看不到；程序查得出谁看过什么', async (t) => {
  const vendor = await vendorOf(t, (seen) => seen.turn === 0 ? call('open_material', { name: 'brief' }) : say('Read it.')), { agent } = stage(t, vendor.config);
  const from = (material: Record<string, string>): Tool => ({ name: 'open_material', description: 'Open a piece of material.', input: { type: 'object', required: ['name'], properties: { name: { type: 'string' } } }, readOnly: true, run: ({ name }) => material[name] ?? { text: `there is no ${name}`, error: true } });
  const roles = { finder: from({ brief: 'RED: the handler is registered in init.' }), judge: from({ brief: 'BLUE: judge the rule, not the finder.' }) };
  const outcomes = await Promise.all(Object.entries(roles).map(([id, tool]) => agent.run({ id, task: `Job ${id}: read your brief.`, system: `You are the ${id}.`, tools: [tool] }).outcome));
  assert.deepEqual(outcomes.map(({ ended }) => ended), ['done', 'done']);
  for (const { raw, first } of vendor.requests) assert.doesNotMatch(raw, first.includes('Job finder') ? /BLUE|You are the judge/ : /RED|You are the finder/);
  const saw = (word: string) => agent.sessions().filter(({ id }) => agent.entries(id).some((entry) => entry.kind === 'result' && entry.text.includes(word))).map(({ id }) => id);
  assert.deepEqual([saw('RED'), saw('BLUE')], [['finder'], ['judge']]);
  assert.deepEqual(agent.sessions().map(({ system }) => /You are the \w+/.exec(system)![0]).toSorted(), ['You are the finder', 'You are the judge']);
});

test('H7 第六关三，交回来先核：不过就退回写明差什么，同一个会话接着改；改不好的、接手时忘了给核验的，不冒充成功', async (t) => {
  const vendor = await vendorOf(t, (seen) => call('finish', { rule: nameIn(seen) === 'bad' ? '' : /too short/.test(seen.raw) ? 'a long enough rule' : 'x' })), { agent } = stage(t, vendor.config);
  const result = { type: 'object', required: ['rule'], properties: { rule: { type: 'string' } } }, check = ({ result }: { result?: unknown }) => (result as { rule: string }).rule.length > 5 ? null : 'the rule is too short';
  const good = await agent.run({ id: 'good', task: 'Job good: write a rule.', tools: [], result, check }).outcome;
  assert.deepEqual([good.ended, good.result, good.turns, agent.sessions().length], ['done', { rule: 'a long enough rule' }, 2, 1]);
  const bad = await agent.run({ id: 'bad', task: 'Job bad: write a rule.', tools: [], result, check, checkTimes: 1 }).outcome;
  assert.deepEqual([bad.ended, 'result' in bad], ['no_result', false]);
  assert.match(bad.why, /the rule is too short/);
  assert.throws(() => agent.resume('bad', { say: 'Try again.' }), (error) => error instanceof UsageError && /核验/.test(error.message));
});

test('H9 第六关四，跑几小时，断了再接：程序随机时刻被强杀几回，照原样再跑一遍就接着做到底；做过的不重做，账对得上', async (t) => {
  const STEPS = 6, names = ['a', 'b', 'c', 'd', 'e'], KILLS = 4;
  const vendor = await vendorOf(t, (seen) => ({ ...(seen.turn < STEPS ? sh(`sleep 0.03; echo ${nameIn(seen)}${seen.turn} >> log.txt; sleep 0.02`) : say('All done.')), tokens: { input: 1000, output: 100 } }));
  const { agent, home, dir, config } = stage(t, vendor.config);
  const program = () => spawn(process.execPath, ['--input-type=module', '-e', `import { openAgent } from ${JSON.stringify(join(import.meta.dirname, '../src/index.ts'))};
const agent = openAgent(${JSON.stringify({ home, config, parallel: 3 })});
const runs = ${JSON.stringify(names)}.map((id) => agent.run({ id, task: 'Job ' + id + ': do the steps.', cwd: ${JSON.stringify(dir)}, fence: 'open' }));
console.log(JSON.stringify(await Promise.all(runs.map(({ outcome }) => outcome))));
await agent.close();`], { stdio: ['ignore', 'pipe', 'inherit'] });
  for (let n = 0; n < KILLS; n++) {
    const asked = vendor.requests.length, child = program();
    await until(() => vendor.requests.length > asked + 2);
    await sleep(Math.random() * 150);
    child.kill('SIGKILL');
    await once(child, 'exit');
  }
  const child = program();
  let out = '';
  child.stdout.on('data', (chunk) => { out += chunk; });
  await once(child, 'close');
  const outcomes = JSON.parse(out) as Outcome[], log = lines(join(dir, 'log.txt'));
  assert.deepEqual(outcomes.map(({ session, ended, text }) => [session, ended, text]), names.map((name) => [name, 'done', 'All done.']));
  for (const name of names) for (const [i, { text }] of only(agent.entries(name), 'result').entries()) {
    const times = log.filter((line) => line === `${name}${i}`).length;
    assert.ok(/not known whether it finished/.test(text) ? times <= 1 : times === 1, `${name}${i} 做了 ${times} 次：${text}`);
  }
  const calls = agent.cost().reduce((sum, row) => sum + row.calls, 0), least = names.length * (STEPS + 1);
  assert.ok(calls >= least && calls <= least + KILLS * 3, `叫了 ${calls} 次`);
  assert.ok(Math.abs(agent.cost().reduce((sum, { usd }) => sum + usd, 0) - outcomes.reduce((sum, { usd }) => sum + usd, 0)) < 1e-9);
});

test('H6 第六关五，换一份新副本接手：换路径、原路径换内容，会话都知道，不会以为改动还在', async (t) => {
  const note = say('## Goal\nx\n## Findings\nx\n## Changes\nWrote made.txt.\n## Unfinished\nx\n## Next\nx');
  const vendor = await vendorOf(t, (seen) => seen.last.includes('Write the handover') ? note : seen.turn === 0 && !seen.first.includes('It is another copy') ? call('write', { path: 'made.txt', content: 'mine' }) : say('Seen.'));
  const { agent, dir } = stage(t, vendor.config), next = `${dir}-2`;
  await agent.run({ id: 'copy', task: 'Job copy: write made.txt.', cwd: dir, fence: 'open' }).outcome;
  renameSync(dir, next);        // 旧的没了，新的一份在别处，里面没有它的改动
  rmSync(join(next, 'made.txt'));
  for (const was of [dir, `${dir} and ${next}`]) {
    assert.equal((await agent.resume('copy', { cwd: next, say: 'Go on.' }).outcome).ended, 'done');
    const { opening } = only(agent.entries('copy'), 'chapter').at(-1)!;
    assert.match(opening, new RegExp(`The working directory is ${next}\\..*This replaces`));
    assert.match(opening, new RegExp(`It is another copy, even if the path is the same\\. The work so far was done in ${was}: what was changed there is not here`));
    assert.match(opening, new RegExp(`Files changed in the earlier copy in ${dir} [^\n]*: ${join(dir, 'made.txt')}\n`));
  }
  // 没说换，可是里面的东西不一样了：对文件时看得出来
  await agent.run({ id: 'same', task: 'Job same: write made.txt.', cwd: next, fence: 'open' }).outcome;
  rmSync(next, { recursive: true });
  mkdirSync(next);
  assert.equal(existsSync(join(next, 'made.txt')), false);
  await agent.resume('same', { say: 'Go on.' }).outcome;
  assert.match(vendor.requests.at(-1)!.last, new RegExp(`not as they were[^]*${join(next, 'made.txt')} \\(cannot be read any more\\)`));
});
