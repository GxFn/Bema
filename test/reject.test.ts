// 厂商不收里面的字（契约 B2 的两种 400、J2）：工具结果里有的，换掉再问；答的话被拦下的，当拒答。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { latest, recordOf, toMessages } from '../src/context/index.ts';
import type { Config, Entry, Run, Tool } from '../src/index.ts';
import type { Of } from '../src/types.ts';
import { call, head, killed, lines, MODEL, only, play, rawVendor, say, sh, SPARE, stage, tail, usd, vendorOf, words, type Script, type Seen, type Turn } from './help.ts';

const BAD = 'zq-7718-refused', NOTE = '## Goal\nFinish it.\n## Findings\nNone.\n## Changes\nNone.\n## Unfinished\nThe rest.\n## Next\nGo on.';
const no = (message = 'Content Exists Risk', status = 400): Turn => ({ acts: [], trouble: { status, body: JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message } }) } });
/** 请求里只要有那几个字就不收，别的照脚本 */
const picky = (script: Script): Script => (seen) => seen.raw.includes(BAD) ? no() : script(seen);
const refused = (requests: Seen[]) => requests.filter(({ raw }) => raw.includes(BAD)).length;
/** 印出那几个字，自己的命令里不写全 */
const show = 'printf "zq-7718-%s\\n" refused', wanted = (seen: Seen) => /Write the handover for this work|cannot be used as the handover/.test(seen.last), fresh = (seen: Seen) => seen.turn === 0 && /<task>/.test(seen.last) && !wanted(seen);
const models = (compactAt: number): Partial<Config> => ({ models: Object.fromEntries([MODEL, SPARE].map((name) => [name, { vendor: 'fake', window: 1_000_000, maxOutput: 32_000, compactAt, usd }])) }), pair: Partial<Config> = { routes: { main: [{ model: MODEL, effort: 'high' }, { model: SPARE, effort: 'high' }] } };
const long = (mark: string | number) => `echo ${mark} >> log.txt; head -c 8000 /dev/zero | tr '\\0' 'x'`;

test('B2 厂商不收刚添的工具结果：几个调用各补一条，写明不收、全文在哪，再问一次就过；工具不重跑，流水里原来的还在', async (t) => {
  const { outcome, entries, vendor, dir, events } = await play(t, picky((seen) => [{ acts: [{ shell: `${show}; echo one >> log.txt` }, { shell: `head -c 40000 /dev/zero | tr '\\0' 'y'; echo two >> log.txt` }] }, say('Done.')][seen.turn]!)), [, before, after] = vendor.requests as [Seen, Seen, Seen];
  assert.deepEqual([outcome.ended, vendor.requests.length, lines(join(dir, 'log.txt'))], ['done', 3, ['one', 'two']]);
  assert.deepEqual(after.results.map(({ id }) => id), before.results.map(({ id }) => id), '次序照旧，一个调用一条');
  assert.deepEqual(after.body.messages.slice(0, -1), before.body.messages.slice(0, -1), '前面的一个字没动');
  const files = after.results.map(({ text, error }) => { assert.ok(error && /^Error: .*refused.*did run/.test(text), text); return readFileSync(/The whole result is in (\S+\.txt)\./.exec(text)![1]!, 'utf8'); });
  assert.match(files[0]!, new RegExp(`${BAD}\n`));
  assert.equal(files[1]!.length, 40_000, '早就有全文的，不拿截过的去盖');
  const kept = only(entries, 'result');
  assert.deepEqual([kept.length, kept[0]!.call === kept[2]!.call, kept[0]!.text.includes(BAD), events.some((event) => event.type === 'notice' && /Content Exists Risk/.test(event.text))], [4, true, true, true]);
});

test('B2 没有跑过的调用，换掉的那一条不说它跑过了', async (t) => {
  for (const first of [{ ...call('write', { path: 'p', content: 'x' }), stop: 'max_tokens' }, call('absent', {})] satisfies Turn[]) {
    const { outcome, vendor } = await play(t, [first, no(), say('Done.')]), [, before, after] = vendor.requests as [Seen, Seen, Seen];
    assert.deepEqual([outcome.ended, before.results[0]!.error], ['done', true]);
    assert.match(after.results[0]!.text, /refused/);
    assert.doesNotMatch(after.results[0]!.text, /did run/);
  }
});

test('B2 D8 换过了还是 400，才算重来也没用，最后一次也一样；没有刚添的工具结果，当场收；额度用完的 400、别的 4xx 不换', async (t) => {
  const [still, bare, last, other, broke] = await Promise.all([
    play(t, (seen) => seen.turn === 0 ? { acts: [{ shell: 'echo a' }, { shell: 'echo b' }] } : no()), play(t, [no()]), play(t, (seen) => seen.turn === 0 ? sh('echo a') : no(), { limits: { turns: 2 } }), play(t, (seen) => seen.turn === 0 ? sh('echo a') : no('Nope', 422)),
    play(t, (seen) => seen.turn === 0 ? sh('echo a') : no('Your credit balance is too low')),
  ]);
  assert.deepEqual([still, bare, last, other, broke].map(({ outcome: { ended, cause }, vendor, entries }) => [ended, cause, vendor.requests.length, only(entries, 'result').length]), [['vendor', 'request', 3, 4], ['vendor', 'request', 1, 0], ['vendor', 'request', 3, 2], ['vendor', 'request', 2, 1], ['vendor', 'quota', 2, 1]]);
  assert.match(still.outcome.why, /Content Exists Risk/);
});

test('B2 两种没有明说的 400：刚添过工具结果的，先换掉；换过还是 400、长度又到了窗口八成的，才当太长。最后一次撞上，也换掉再问，不当太长', async (t) => {
  const near: Partial<Config> = { models: { [MODEL]: { vendor: 'fake', window: 128_000, maxOutput: 32_000, compactAt: 90_000, usd } } }, first = { ...sh(show), tokens: { input: 75_000, output: 50 } };   // 七万五加三万二，过了八成
  const cause = (played: Awaited<ReturnType<typeof play>>) => [played.outcome.ended, played.outcome.cause, played.outcome.text, only(played.entries, 'chapter').length, refused(played.vendor.requests)];
  const [words, last, size] = await Promise.all([
    play(t, picky((seen) => seen.turn === 0 ? first : say('Done.')), {}, near), play(t, picky((seen) => seen.turn === 0 ? first : say('Done.')), { limits: { turns: 2 } }, near),
    play(t, (seen) => wanted(seen) ? seen.tools.length > 0 ? no('Odd.') : say(NOTE) : fresh(seen) ? say('Done.') : seen.turn === 0 ? first : no('Odd.'), {}, near),
  ]);
  assert.deepEqual([cause(words), cause(last)], [['done', undefined, 'Done.', 0, 1], ['limit', 'turns', 'Done.', 0, 1]]);
  assert.deepEqual([size.outcome.ended, only(size.entries, 'chapter').map(({ because }) => because), size.vendor.requests.slice(1).map((seen) => [wanted(seen), seen.tools.length > 0, seen.raw.includes(BAD)])], ['done', ['full'], [[false, true, true], [false, true, false], [true, true, false], [true, false, false], [false, true, false]]], size.outcome.why);
  // 只剩一次的，不为它开新的一章：换掉再问还是不收，就收场
  const spent = await play(t, (seen) => seen.turn === 0 ? first : no('Odd.'), { limits: { turns: 2 } }, near);
  assert.deepEqual([spent.outcome.ended, spent.outcome.cause, only(spent.entries, 'chapter').length, spent.vendor.requests.length], ['vendor', 'request', 0, 3]);
});

test('B2 以后一条为准：整理、换一家、断了再接，厂商不收的那条都不再送；写交接的时候碰上，也换掉再写', async (t) => {
  // 换过以后又走几步，整理一次
  const later = await play(t, picky((seen) => wanted(seen) ? say(NOTE) : fresh(seen) ? say('Done.') : sh(seen.turn === 0 ? show : long(seen.turn))), {}, models(14_000));
  assert.deepEqual([later.outcome.ended, only(later.entries, 'chapter').length, refused(later.vendor.requests)], ['done', 1, 1], later.outcome.why);
  // 刚印出来就该整理：头一次要交接带着它
  const now = await play(t, picky((seen) => wanted(seen) ? say(NOTE) : fresh(seen) ? say('Done.') : { ...sh(show), tokens: { input: 14_000 } }), {}, models(14_000));
  assert.deepEqual([now.outcome.ended, only(now.entries, 'chapter').length, now.vendor.requests.map((seen) => [wanted(seen), seen.raw.includes(BAD)])], ['done', 1, [[false, false], [true, true], [true, false], [false, false]]], now.outcome.why);
  // 第一家收了，倒了；第二家不收，看的是文字版
  const moved = await play(t, (seen) => seen.body.model === MODEL ? seen.turn === 0 ? sh(show) : no('Come back tomorrow', 402) : seen.raw.includes(BAD) ? no() : wanted(seen) ? say(NOTE) : say('Done.'), {}, pair);
  assert.deepEqual([moved.outcome.ended, moved.outcome.text, only(moved.entries, 'chapter').length, moved.vendor.requests.filter(({ raw, body }) => body.model === SPARE && raw.includes(BAD)).length], ['done', 'Done.', 1, 1], moved.outcome.why);
  // 换掉以后断了
  const { outcome, vendor } = await killed(t, picky((seen) => seen.turn === 0 ? sh(show) : seen.turn === 1 ? sh('echo two >> log.txt; sleep 30') : say('Done.')), ({ dir }) => { try { return lines(join(dir, 'log.txt')).length > 0; } catch { return false; } });
  assert.deepEqual([outcome.ended, refused(vendor.requests)], ['done', 1]);
});

test('B2 厂商不收程序说的话：核验退回的话，也换掉再问；和工具结果一起添的（后台的活结束的那一句），一起换；新的一章里也不带', async (t) => {
  const job: Turn = { acts: [{ call: 'shell', input: { command: 'sleep 0.2', wait: 0 } }, { shell: `sleep 0.7; ${show}` }] }, said = ({ entries }: { entries: Entry[] }) => only(entries, 'input').filter(({ from }) => from === 'program');
  const near: Partial<Config> = { models: { [MODEL]: { vendor: 'fake', window: 128_000, maxOutput: 32_000, compactAt: 90_000, usd } } }, first = { ...job, tokens: { input: 75_000, output: 50 } };
  const twice = () => { let n = 0; return () => n++ === 0 ? `It printed ${BAD}` : null; };
  const [ended, last, check, blind, page] = await Promise.all([
    play(t, picky((seen) => seen.turn === 0 ? job : say('Done.'))), play(t, picky((seen) => seen.turn === 0 ? job : say('Done.')), { limits: { turns: 2 } }),
    play(t, picky(() => say('Done.')), { check: twice() }), play(t, picky(() => say('Done.')), { tools: [], check: twice() }),
    play(t, (seen) => seen.raw.includes(BAD) ? no() : wanted(seen) ? seen.tools.length > 0 ? no('Odd.') : say(NOTE) : fresh(seen) ? say('Done.') : seen.turn === 0 ? first : no('Odd.'), {}, near),
  ]);
  assert.deepEqual([ended, last, check, blind, page].map(({ outcome: { ended, cause, text }, vendor }) => [ended, cause, text, refused(vendor.requests)]), [['done', undefined, 'Done.', 1], ['limit', 'turns', 'Done.', 1], ['done', undefined, 'Done.', 1], ['done', undefined, 'Done.', 1], ['done', undefined, 'Done.', 1]]);
  for (const played of [ended, check]) {
    const [was, now] = said(played) as [Of<'input'>, Of<'input'>], file = /The whole message is in (\S+\.txt)\. /.exec(now.text)![1]!;
    assert.deepEqual([now.instead, was.text.includes(BAD), now.text.includes(BAD), readFileSync(file, 'utf8')], [was.id, played === check, false, was.text]);
    assert.equal(dirname(file), join(played.home, 'output', played.outcome.session));
  }
  assert.deepEqual([only(ended.entries, 'result').length, ended.vendor.requests.at(-1)!.results.map(({ text }) => /did run/.test(text))], [4, [true, true]], '一起换，只问一次');
  assert.match(ended.vendor.requests.at(-1)!.last, /^Left out: the model service refused/m);
  assert.deepEqual([last.vendor.requests.length, /This is your last reply/.test(last.vendor.requests.at(-1)!.last)], [3, true], '只剩这一次的那句留着，还作数：答完就收');
  assert.doesNotMatch(said(blind).at(-1)!.text, /\.txt/, '读不了文件的，不提文件');
  assert.deepEqual(only(page.entries, 'chapter').map(({ because, opening }) => [because, /<not_done>\nLeft out: /.test(opening)]), [['full', true]]);
});

test('D7 厂商一直不收的，换掉的那条不多数一遍：一样在第五次提醒，第九次停', async (t) => {
  const { outcome, entries } = await play(t, picky(() => sh(show))), at = entries.findIndex((entry) => entry.kind === 'input' && /brought nothing new/.test(entry.text));
  assert.deepEqual([outcome.ended, only(entries, 'reply').length, only(entries.slice(0, at), 'reply').length], ['stuck', 9, 5]);
});

test('C6 连文字版的交接也不收的，不带工具结果、不带程序说的话，再问一次；还不收，收场 vendor', async (t) => {
  const go = (spare: (seen: Seen) => Turn) => play(t, (seen) => seen.body.model === MODEL ? [sh(show), sh('echo two'), no('Come back tomorrow', 402)][seen.turn]! : spare(seen), {}, pair);
  const { outcome, entries, vendor } = await go((seen) => seen.raw.includes(BAD) ? no() : wanted(seen) ? say(NOTE) : say('Done.')), asked = vendor.requests.filter(({ body }) => body.model === SPARE);
  assert.deepEqual([outcome.ended, outcome.text, only(entries, 'chapter').length], ['done', 'Done.', 1], outcome.why);
  assert.deepEqual(asked.map((seen) => [wanted(seen), seen.raw.includes(BAD)]), [[true, true], [true, true], [true, false], [false, false]], '先换掉刚添的那条，再不带结果');
  assert.match(asked[2]!.last, /zq-7718-%s[^]*its result is left out here[^]*echo two/, '跑过什么还在');
  const never = await go(() => no());
  assert.deepEqual([never.outcome.ended, never.outcome.cause, never.vendor.requests.length], ['vendor', 'request', 3 + 3]);
  // 前几章的开头里，有以前看过的东西：从头写起，不带它
  let id = 0;
  const line = (fact: object) => ({ id: ++id, session: 's', at: id, ...fact }) as Entry, step = (n: number) => [line({ kind: 'reply', model: MODEL, content: [{ type: 'text', text: `Step ${n}.` }, { type: 'tool_use', id: `c${n}`, name: 'shell', input: `{"command":"run ${n}"}` }], stop: 'tool_use', tokens: { input: 1, cacheRead: 0, cacheWrite: 0, output: 1 } }), line({ kind: 'result', call: `c${n}`, tool: 'shell', text: BAD, error: false })];
  const all = [line({ kind: 'input', from: 'user', text: 'The task.' }), ...step(1), line({ kind: 'chapter', because: 'full', opening: `The task.\n${BAD}` }), line({ kind: 'input', from: 'program', text: `It printed ${BAD}` }), line({ kind: 'input', from: 'user', text: 'Hurry.' }), ...step(2)], bare = recordOf(all, 5000, true);
  assert.doesNotMatch(bare, new RegExp(BAD));
  assert.match(bare, /The task\.[^]*Step 1\.[^]*run 1[^]*Hurry\.[^]*Step 2\.[^]*run 2/);
  assert.match(recordOf(all, 5000), new RegExp(BAD), '对照：平常的带着');
});

test('C6 J2 接在后面问被拦下，另开一次写的又不能用，或者又放不下：不是拒答，收场 too_long；两次都拦下的才是 refused', async (t) => {
  const blocked = no('Output blocked by content filtering policy'), ends = await Promise.all([say(`${NOTE}\n${'n'.repeat(9000)}`), no('prompt is too long'), blocked].map((apart) => play(t, (seen) => wanted(seen) ? seen.tools.length > 0 ? blocked : apart : sh(long(seen.turn)), {}, models(12_000))));
  assert.deepEqual(ends.map(({ outcome }) => [outcome.ended, outcome.cause]), [['too_long', undefined], ['too_long', undefined], ['refused', undefined]]);
});

test('C3 一个调用两条结果的只送后一条，位置还在原处；C4 读不了文件的会话，不提文件', async (t) => {
  let id = 0;
  const line = (fact: object) => ({ id: ++id, session: 's', at: id, ...fact }) as Entry, result = (name: string, text: string) => line({ kind: 'result', call: name, tool: 'x', text, error: false });
  const all = [line({ kind: 'input', from: 'user', text: 'Go.' }), line({ kind: 'reply', model: MODEL, content: ['a', 'b'].map((name) => ({ type: 'tool_use', id: name, name: 'x', input: '{}' })), stop: 'tool_use', tokens: { input: 1, cacheRead: 0, cacheWrite: 0, output: 1 } }), result('a', 'old a'), result('b', 'old b'), line({ kind: 'input', from: 'user', text: 'More.' }), result('a', 'new a'), result('b', 'new b')];
  assert.deepEqual(latest(all).map(({ id }) => id), [1, 2, 6, 7, 5]);
  assert.deepEqual(toMessages(all).at(-1)!.content.map((block: any) => block.text ?? block.content[0].text), ['new a', 'new b', 'More.']);
  const peek: Tool = { name: 'peek', description: 'x', input: { type: 'object' }, run: () => BAD }, vendor = await vendorOf(t, picky((seen) => seen.turn === 0 ? call('peek', {}, 'functions.peek:0') : say('Done.')), { strict: false }), { agent, home } = stage(t, vendor.config);
  const outcome = await agent.run({ task: 'Do it.', tools: [peek] }).outcome, entries = agent.entries(outcome.session);
  assert.equal(outcome.ended, 'done');
  assert.equal(dirname(only(entries, 'result').at(-1)!.full!), join(home, 'output', outcome.session));
  assert.match(basename(only(entries, 'result').at(-1)!.full!), /^[0-9a-f]{16}\.txt$/, '号不能当文件名的（契约 A4）');
  assert.match(vendor.requests.at(-1)!.results[0]!.text, /refused[^/]*did run[^/]*$/);
  assert.deepEqual([...new Set(vendor.mains().flatMap(({ wrong }) => wrong))], ['调用号不合规矩：functions.peek:0'], '别的规矩照查');
});

test('B2 J2 原文里有 content filtering policy 的 400，是答的话被拦下了，当拒答：换下一行，没有就收场 refused；不换工具结果，流里来的也认', async (t) => {
  const blocked = no('Output blocked by content filtering policy'), alone = await play(t, (seen) => seen.turn === 0 ? sh('echo a') : blocked), moved = await play(t, (seen) => seen.body.model === MODEL ? seen.turn === 0 ? sh('echo a') : blocked : wanted(seen) ? say(NOTE) : say('Second.'), {}, pair);
  assert.deepEqual([alone.outcome.ended, alone.outcome.cause, alone.vendor.requests.length, only(alone.entries, 'result').length], ['refused', undefined, 2, 1]);
  assert.match(alone.outcome.why, /content filtering policy/);
  assert.deepEqual([only(alone.entries, 'reply').length, alone.outcome.turns, moved.outcome.models], [1, 1, [MODEL, SPARE]], '拦下的那次没有回复，不算一轮');
  assert.deepEqual([moved.outcome.ended, moved.outcome.text, only(moved.entries, 'switch').length, only(moved.entries, 'result').length], ['done', 'Second.', 1, 1]);
  const never = await play(t, (seen) => seen.body.model === MODEL ? blocked : say('Second.'), {}, pair);
  assert.deepEqual([never.outcome.text, never.outcome.models, never.outcome.turns], ['Second.', [SPARE], 1], '一次也没有答过的那一家，不算用过');
  // 拦下的时候正好又来了话的，带上再问，不收场
  const vendor = await vendorOf(t, (seen) => { if (seen.n > 0) return say('Done.'); talk.steer('Say it another way.'); return blocked; }), talk: Run = stage(t, vendor.config).agent.run({ task: 'Do it.', tools: [] }), { ended } = await talk.outcome;
  assert.deepEqual([ended, vendor.requests.length], ['done', 2]);
  assert.match(vendor.requests[1]!.last, /another way/);
  // 写交接被拦下的，另开一次
  const handed = await play(t, (seen) => wanted(seen) ? seen.tools.length > 0 ? blocked : say(NOTE) : fresh(seen) ? say('Done.') : sh(long(seen.turn)), {}, models(12_000));
  assert.deepEqual([handed.outcome.ended, only(handed.entries, 'chapter').length], ['done', 1], handed.outcome.why);
  const stream = await rawVendor(t, () => [head({ input_tokens: 9, output_tokens: 1 }), ...words(0, 'The licence says'), { type: 'error', error: { type: 'invalid_request_error', message: 'Output blocked by content filtering policy' } }, ...tail('end_turn', {})]), cut = stage(t, stream.config), outcome = await cut.agent.run({ task: 'Do it.', tools: [] }).outcome;
  assert.deepEqual([outcome.ended, outcome.text, outcome.tokens.input, stream.bodies.length], ['refused', '', 9, 1]);
});
