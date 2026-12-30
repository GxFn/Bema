// 打转、上限、收场的次序（契约 D7 到 D9）。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { builtin, openAgent, type Run, type Tool } from '../src/index.ts';
import { clock } from '../src/native.ts';
import { alive, call, childOf, folder, lines, MODEL, notedIn, only, play, say, sh, SPARE, stage, until, usd, vendorOf, type Played, type Turn } from './help.ts';

const told = ({ entries }: Pick<Played, 'entries'>, like: RegExp) => only(entries, 'input').filter(({ from, text }) => from === 'program' && like.test(text));

test('D7 一字不差地叫同一条失败的命令：第五次提醒，只提醒一句，第九次收场 stuck', async (t) => {
  const played = await play(t, [sh('cat nothing.txt')]);
  assert.deepEqual([played.outcome.ended, played.vendor.requests.length], ['stuck', 9]);
  const [reminder, ...more] = told(played, /brought nothing new/);
  assert.deepEqual(more, []);
  const seenBefore = (one: unknown) => played.entries.slice(0, played.entries.indexOf(one as never)).filter(({ kind }) => kind === 'result').length;
  assert.equal(seenBefore(reminder), 5);
  assert.deepEqual(told(played, /same command again and again/).map(seenBefore), [4], '同一条命令连着叫，另数一遍');
});

test('D7 同一条命令一字不差地连着叫，成也好败也好，结果次次不一样也数：第四次提醒，满二十次收场 stuck；中间叫过别的、人说了新话的，从零数', async (t) => {
  const roll = 'echo $RANDOM$RANDOM$RANDOM';
  for (const command of [roll, `${roll}; exit 1`]) {
    const polled = await play(t, (seen) => sh(command, { wait: seen.n + 1 }));   // 等多久不一样，还是同一条
    assert.deepEqual([polled.outcome.ended, polled.vendor.requests.length, told(polled, /same command again and again/).length, told(polled, /brought nothing new/).length], ['stuck', 20, 1, 0]);
    assert.match(polled.vendor.requests[4]!.last, /same command again and again\. If you are waiting for something, wait for it inside one command/);
    assert.ok(polled.outcome.why.includes(`20 次：${command}`), polled.outcome.why);
  }
  const mixed = await play(t, (seen) => seen.n === 40 ? say('Done.') : sh(seen.n % 4 === 3 ? 'echo other $RANDOM' : roll));
  assert.deepEqual([mixed.outcome.ended, told(mixed, /./)], ['done', []]);
  // 一条回复里就有二十个的，也先提醒，再停
  assert.deepEqual([(await play(t, [{ acts: Array.from({ length: 20 }, () => ({ shell: roll })) }, say('Done.')])).outcome.ended], ['done']);
  // 改了名、包了一层的 shell 也数
  const bash: Tool = { ...builtin.shell, name: 'bash', run: (input, context) => builtin.shell.run(input, context) }, renamed = await play(t, () => call('bash', { command: roll }), { tools: [bash] });
  assert.deepEqual([renamed.outcome.ended, renamed.vendor.requests.length, told(renamed, /same command again and again/).length], ['stuck', 20, 1]);
  // 不是 shell 的，参数碰巧也叫 command，不数
  let times = 0;
  const poll: Tool = { name: 'poll', description: 'x', input: { type: 'object' }, run: () => `${++times}` }, own = await play(t, (seen) => seen.n === 25 ? say('Done.') : call('poll', { command: 'status' }), { tools: [poll] });
  assert.deepEqual([own.outcome.ended, times, told(own, /./)], ['done', 25, []]);

  let run!: Run;
  const vendor = await vendorOf(t, (seen) => { if (seen.n % 3 === 2) run.steer(`Still there, ${seen.n}?`); return seen.n === 30 ? say('Done.') : sh('cat nothing.txt'); }), { agent, dir } = stage(t, vendor.config);
  run = agent.run({ task: 'Do it.', fence: 'open', cwd: dir });
  const outcome = await run.outcome;
  assert.deepEqual([outcome.ended, only(agent.entries(run.id), 'input').filter(({ from }) => from === 'program').length], ['done', 0], '三次就有人说一句，两样都数不到四');
});

test('D7 结果次次不一样的，不算原地打转，哪怕结果里的字和调用号一样；只有全文在哪个文件不一样的，算', async (t) => {
  let n = 0;
  const poll: Tool = { name: 'poll', description: 'x', input: { type: 'object' }, run: () => String(++n) }, long: Tool = { ...poll, name: 'long', limit: 200, run: () => 'same '.repeat(200) };
  const polled = await play(t, [...Array.from({ length: 9 }, (_, i) => call('poll', {}, String(i + 1))), say('Done.')], { tools: [poll, builtin.read] });
  assert.deepEqual([polled.outcome.ended, only(polled.entries, 'result').map(({ text }) => text)], ['done', Array.from({ length: 9 }, (_, i) => String(i + 1))], polled.outcome.why);
  const same = await play(t, () => call('long', {}), { tools: [long, builtin.read] });
  assert.deepEqual([same.outcome.ended, same.vendor.requests.length], ['stuck', 9]);
});

test('D7 同一条命令连着叫，中间换了章也接着数：第四次提醒，满二十次收场', async (t) => {
  let ran = 0;
  const played = await play(t, (seen) => /Write the handover for this work/.test(seen.last) ? say(['Goal', 'Findings', 'Changes', 'Unfinished', 'Next'].map((head) => `## ${head}\nStep ${ran}.`).join('\n')) : ++ran > 20 ? say('Done.') : { ...sh('echo x >> n; wc -l < n'), tokens: { input: 200_000 } });
  assert.deepEqual([played.outcome.ended, lines(join(played.dir, 'n')).length, told(played, /same command again and again/).length], ['stuck', 20, 1], played.outcome.why);
  assert.ok(only(played.entries, 'chapter').length >= 19);
});

test('D7 换了章从头认：上一章出现过的，这一章头一次来算新东西，后面四次没有新东西才提醒', async (t) => {
  const look: Tool = { name: 'look', description: 'x', input: { type: 'object' }, readOnly: true, run: ({ n }) => `file ${n}` }, heads = ['Goal', 'Findings', 'Changes', 'Unfinished', 'Next'].map((head) => `## ${head}\nx`).join('\n');
  let calls = 0;   // 头一章看过两样就满了；第二章还是这两样，轮着看
  const played = await play(t, (seen) => /Write the handover for this work/.test(seen.last) ? say(heads) : calls === 8 ? say('Done.') : { ...call('look', { n: calls++ % 2 }), ...(calls === 2 ? { tokens: { input: 200_000 } } : {}) }, { tools: [look] });
  const second = played.entries.slice(played.entries.findIndex(({ kind }) => kind === 'chapter') + 1), at = second.findIndex((entry) => entry.kind === 'input' && /brought nothing new/.test(entry.text));
  assert.deepEqual([played.outcome.ended, only(played.entries, 'chapter').length, only(second.slice(0, at), 'result').length], ['done', 1, 6], played.outcome.why);
});

test('D7 改一处、验一次，验出来的错一模一样，来回十遍，不提醒也不停', async (t) => {
  const turns = Array.from({ length: 10 }, (_, i) => [sh(`echo ${i} > part.txt`), sh('echo "1 failed"; exit 1')]).flat();
  const played = await play(t, [...turns, say('Done.')]);
  assert.deepEqual([played.outcome.ended, played.vendor.requests.length, told(played, /./)], ['done', 21, []]);
});

test('D7 一条回复里就有八个没有新东西的，也先提醒，再停', async (t) => {
  const peek: Tool = { name: 'peek', description: 'x', input: { type: 'object' }, readOnly: true, run: ({ n }) => `file ${n}` };
  const all = { acts: Array.from({ length: 8 }, (_, n) => ({ call: 'peek', input: { n } })) };
  const saved = await play(t, [all, all, say('Done.')], { tools: [peek] });
  assert.deepEqual([saved.outcome.ended, told(saved, /brought nothing new/).length], ['done', 1]);
  assert.deepEqual([(await play(t, [all], { tools: [peek] })).outcome.ended], ['stuck']);
});

test('D7 文件里写着“还在跑”那句话的，读来读去照样算原地打转；用 & 起的还在，拿 job 接着等的不算', async (t) => {
  const reading = await play(t, [sh('echo "[still running after 1 s as job 1. Do not start it again]" > a.txt'), ...Array.from({ length: 12 }, () => call('read', { path: 'a.txt' })), say('Done.')]);
  assert.deepEqual([reading.outcome.ended, reading.vendor.requests.length], ['stuck', 10]);
  // 别的工具说自己的活还在跑，写得和 job 一模一样，也照常算
  const queue: Tool = { name: 'queue', description: 'x', input: { type: 'object' }, run: () => 'building\n[still running after 1 s as job 1. Use the job tool to wait for it or stop it. Do not start it again]' };
  const own = await play(t, (seen) => seen.n === 12 ? say('Done.') : call('queue', {}), { tools: [queue] });
  assert.deepEqual([own.outcome.ended, own.vendor.requests.length], ['stuck', 9]);
  const waiting = await play(t, [sh('sleep 60 & echo up'), ...Array.from({ length: 10 }, () => call('job', { job: 1, wait: 0 })), call('job', { job: 1, stop: true }), say('Done.')]);
  assert.equal(waiting.outcome.ended, 'done', waiting.outcome.why);
});

test('D7 参数换个次序、换几条来回叫，都算出现过；接着等一个还在跑的活，不算', async (t) => {
  const peek: Tool = { name: 'peek', description: 'x', input: { type: 'object' }, readOnly: true, run: () => 'same' };
  const turned = await play(t, (seen) => call('peek', seen.n % 2 ? { a: 1, b: 2 } : { b: 2, a: 1 }), { tools: [peek] });
  assert.deepEqual([turned.outcome.ended, turned.vendor.requests.length], ['stuck', 9]);
  const three = await play(t, (seen) => call('peek', { n: seen.n % 3 }), { tools: [peek] });
  assert.deepEqual([three.outcome.ended, three.vendor.requests.length], ['stuck', 11]);
  for (const name of ['job', 'wait']) {   // 改了名的也认得
    const waiting = await play(t, [sh('sleep 60', { wait: 0 }), ...Array.from({ length: 12 }, () => call(name, { job: 1, wait: 0 })), call(name, { job: 1, stop: true }), say('Done.')], { tools: [builtin.shell, { ...builtin.job, name }] });
    assert.deepEqual([waiting.outcome.ended, told(waiting, /./)], ['done', []], name);
  }
});

test('D8 轮数：到八成提醒一次；最后一次先说明白，工具表照旧，最大输出八千，叫了工具也不跑', async (t) => {
  const played = await play(t, (seen) => sh(`echo ${seen.n} >> log.txt`), { limits: { turns: 10 } }), { requests } = played.vendor;
  assert.deepEqual([played.outcome.ended, played.outcome.cause, played.outcome.turns, requests.length], ['limit', 'turns', 10, 10]);
  assert.equal(told(played, /80% of the 10 replies/).length, 1);
  assert.match(requests[8]!.last, /80% of the 10 replies/);
  assert.match(requests[9]!.last, /This is your last reply: no more tools will be run/);
  assert.deepEqual(requests[9]!.body.tools, requests[0]!.body.tools);
  assert.deepEqual([requests[8]!.body.max_tokens, requests[9]!.body.max_tokens], [32_000, 8000]);
  const last = only(played.entries, 'result').at(-1)!;
  assert.ok(last.error && /not run: this was the last reply/.test(last.text));
});

test('D8 最后一次：标着 last 的才跑；空的、截断的、厂商忙的，都不再来', async (t) => {
  let kept = '';
  const keep: Tool = { name: 'keep', description: 'x', input: { type: 'object' }, last: true, run: ({ text }) => { kept = text; return 'kept'; } };
  const one = await play(t, [{ acts: [{ shell: 'touch ran' }, { call: 'keep', input: { text: 'half done' } }] }], { tools: [builtin.shell, keep], limits: { turns: 1 } });
  assert.deepEqual([one.outcome.ended, one.outcome.cause, one.vendor.requests.length, kept, existsSync(join(one.dir, 'ran'))], ['limit', 'turns', 1, 'half done', false]);
  for (const turn of [say(''), { ...say('And'), stop: 'max_tokens' }, { acts: [], trouble: { status: 529 } }, { ...say('No.'), stop: 'refusal' }] as Turn[]) {
    const { outcome, vendor } = await play(t, [turn], { limits: { turns: 1 } });
    assert.deepEqual([outcome.ended, outcome.cause, vendor.requests.length], ['limit', 'turns', 1], JSON.stringify(turn));
  }
});

test('D8 最后一次只有一回：答过了，怎么收的场、换没换地方、人又说了什么都不看，没给更高的那一样就不再叫模型；新的话记下了，给了更高的再答', async (t) => {
  let run!: Run;
  const tool = (name: string, more: Partial<Tool>): Tool => ({ name, description: 'x', input: { type: 'object' }, run: () => 'ok', ...more });
  const tools = [tool('wait', { run: (_, { signal }) => new Promise((done) => { signal.addEventListener('abort', () => done('')); }) }), tool('halt', { last: true, run: () => { void run.stop(); return 'Halted.'; } }), tool('publish', { last: true, run: () => ({ text: 'Published.', end: true }) })];
  const higher = { usd: 5, turns: 9, minutes: 5 }, note = '## Goal\nx\n## Findings\nx\n## Changes\nx\n## Unfinished\nx\n## Next\nx';
  for (const [what, limits] of [['turns', { turns: 1 }], ['usd', { usd: 1e-6 }], ['minutes', { minutes: 0.005 }]] as const) {
    const others = Object.fromEntries(Object.entries(higher).filter(([name]) => name !== what));
    for (const [last, ended, more] of [['halt', 'stopped', {}], ['halt', 'stopped', { say: 'Also the port.' }], ['halt', 'stopped', { cwd: folder(t) }], ['halt', 'stopped', { limits: others }], ['publish', 'broken', {}], ['publish', 'done', { say: 'Also the port.' }]] as const) {
      const how = JSON.stringify([what, last, ended, more]);
      const vendor = await vendorOf(t, (seen) => /Write the handover/.test(seen.last) ? say(note) : /last reply/.test(seen.last) && !/Continue/.test(seen.last) ? call(last, {}) : what === 'minutes' && seen.n === 0 ? call('wait', {}) : say('Done.')), { agent } = stage(t, vendor.config);
      run = agent.run({ task: 'Do it.', tools, limits, check: () => { if (ended === 'broken') throw new Error('no disk'); return null; } });
      assert.equal((await run.outcome).ended, ended, how);
      const asked = vendor.requests.length, again = await agent.resume(run.id, { tools, check: () => null, ...more }).outcome;
      assert.deepEqual([again.ended, again.cause, vendor.requests.length, only(agent.entries(run.id), 'chapter').length], ['limit', what, asked, 0], how);
      assert.equal(again.text, '', how);
      assert.ok(!only(agent.entries(run.id), 'input').some(({ text }) => text === 'Continue.'), how);
      if (what === 'usd') assert.match(again.why, /上限至少要 \$/);
      const { ended: then } = await agent.resume(run.id, { tools, check: () => null, limits: { [what]: higher[what] } }).outcome;
      assert.deepEqual([then, vendor.requests.length], ['done', asked + ('cwd' in more ? 2 : 1)], how);
      if ('say' in more) assert.match(vendor.requests.at(-1)!.last, /Also the port\./, how);
    }
  }
});

test('D8 J2 拒答的时候正好送来了话，带上再问的那一次就是最后一次：照样问，不照拒答的那一条收', async (t) => {
  let run!: Run;
  const vendor = await vendorOf(t, (seen) => { if (seen.n > 0) return say('Half of it.'); run.steer('It is my own server.'); return { ...say('No.'), stop: 'refusal' }; }), { agent } = stage(t, vendor.config);
  run = agent.run({ task: 'Do it.', tools: [], limits: { turns: 2 } });
  const { ended, cause, text } = await run.outcome;
  assert.deepEqual([ended, cause, text, vendor.requests.length], ['limit', 'turns', 'Half of it.', 2]);
  assert.match(vendor.requests[1]!.last, /This is your last reply/);
});

test('D8 最后一次还没答成就叫停的，不算用掉：接着跑再给一次；再停再接，就没有了', async (t) => {
  let run!: Run;
  const vendor = await vendorOf(t, (seen) => seen.n === 0 ? { ...say('Half of it.'), trouble: { stallAfter: 0.5 } } : say('The rest.')), { agent } = stage(t, vendor.config);
  run = agent.run({ task: 'Do it.', tools: [], limits: { turns: 1 } });
  await until(() => vendor.requests.length === 1);
  await run.stop();
  const { ended, cause, text, turns } = await agent.resume(run.id).outcome;
  assert.deepEqual([ended, cause, text, turns, vendor.requests.length], ['limit', 'turns', 'The rest.', 1, 2]);
});

test('D8 说过“只剩这一次”、没答就叫停了的，接着跑时钱又够了（配置里的价改低了）：照平常接着做，那一回不算用掉', async (t) => {
  const vendor = await vendorOf(t, (seen) => seen.n === 0 ? { ...say('Half of it.'), trouble: { stallAfter: 0.5 } } : seen.n < 3 ? call('look', { n: seen.n }) : say('Done.')), { agent, home } = stage(t, vendor.config), look: Tool = { name: 'look', description: 'x', input: { type: 'object' }, run: () => 'ok' };
  const run = agent.run({ task: 'Do it.', tools: [look], limits: { usd: 0.01 } });
  await until(() => vendor.requests.length === 1);
  await run.stop();
  const cheap = openAgent({ home, config: { ...vendor.config, models: { [MODEL]: { ...vendor.config.models[MODEL]!, usd: [{ input: 0.003, cacheRead: 0.001, cacheWrite: 0.003, output: 0.012 }] } } } });
  t.after(() => cheap.close());
  const { ended, text } = await cheap.resume(run.id, { tools: [look] }).outcome;
  assert.deepEqual([/last reply/.test(vendor.requests[0]!.last), ended, text, vendor.requests.length], [true, 'done', 'Done.', 4]);
});

test('D8 说过“只剩这一次”、没答就被强杀了的，接着跑换了便宜的模型，开了新的一章：那里头一条回复不是最后一次，照平常做完', async (t) => {
  const note = say('## Goal\nx\n## Findings\nx\n## Changes\nx\n## Unfinished\nx\n## Next\nx'), cheap = { [SPARE]: { vendor: 'fake', window: 1_000_000, maxOutput: 32_000, compactAt: 200_000, usd: [{ input: 0.003, cacheRead: 0.001, cacheWrite: 0.003, output: 0.012 }] } };
  const vendor = await vendorOf(t, (seen) => /Write the handover/.test(seen.last) ? note : seen.n === 0 ? { ...sh('echo 0'), tokens: { input: 1000, output: 8000 } } : seen.n === 1 ? { ...say('Half of it.'), trouble: { stallAfter: 0.5 } } : seen.n < 5 ? sh(`echo ${seen.n}`) : say('Done.')), set = stage(t, vendor.config);
  const child = childOf(t, set, { id: 'cut', task: 'Do it.', fence: 'open', cwd: set.dir, limits: { usd: 0.03 } });
  await until(() => vendor.requests.length === 2);
  child.kill('SIGKILL');
  await once(child, 'exit');
  const other = openAgent({ home: set.home, config: { ...vendor.config, models: { ...vendor.config.models, ...cheap }, routes: { main: [{ model: SPARE, effort: 'high' }] } } });
  t.after(() => other.close());
  const { ended, text, why } = await other.resume('cut').outcome;
  assert.deepEqual([/last reply/.test(vendor.requests[1]!.last), ended, text, only(other.entries('cut'), 'chapter').length], [true, 'done', 'Done.', 1], why);
});

test('D8 最后一次就是最后一次：后台还有活、核验不过，都不再问；叫停了，后面的工具不再跑', async (t) => {
  const hand = (seen: string[], wait?: Promise<unknown>): Tool => ({ name: 'hand', description: 'x', input: { type: 'object' }, last: true, run: async ({ text }) => { seen.push(text); await wait; return { text: 'Taken.', end: true }; } });
  const once = { limits: { turns: 2 } }, turns = [sh('sleep 60', { wait: 0 }), call('hand', { text: 'half' }), say('Never asked.')];
  const [good, bad] = await Promise.all([null, 'not good enough'].map((verdict) => play(t, turns, { ...once, tools: [builtin.shell, hand([])], check: () => verdict })));
  assert.deepEqual([good!.outcome.ended, good!.vendor.requests.length], ['done', 2]);
  assert.match(good!.outcome.why, /停掉了还在跑的：sleep 60/);
  assert.deepEqual([bad!.outcome.ended, bad!.outcome.cause, bad!.vendor.requests.length], ['limit', 'turns', 2]);
  assert.match(bad!.outcome.why, /not good enough/);

  const seen: string[] = [], vendor = await vendorOf(t, [{ acts: [{ call: 'hand', input: { text: 'one' } }, { call: 'hand', input: { text: 'two' } }] }]), { agent } = stage(t, vendor.config);
  const run = agent.run({ task: 'Do it.', tools: [hand(seen, new Promise(() => {}))], limits: { turns: 1 } });
  await until(() => seen.length === 1);
  const at = Date.now();
  assert.equal((await run.stop()).ended, 'stopped');
  assert.ok(Date.now() - at < 2000);
  assert.deepEqual(seen, ['one']);
});

test('D8 钱：花掉的加这一次，再加多答一次，超了就是最后一次；合起来不超过上限', async (t) => {
  // 每次输入一千、输出一千，约 0.0015 美元；答一次最多八千输出，要 0.0096。0.03 够答几次，不够一直答
  const played = await play(t, (seen) => ({ ...sh(`echo ${seen.n}`), tokens: { input: 1000, output: 1000 } }), { limits: { usd: 0.03 } });
  const { outcome, vendor } = played, asked = vendor.requests.map(({ body }) => body.max_tokens as number);
  assert.deepEqual([outcome.ended, outcome.cause], ['limit', 'usd']);
  assert.ok(outcome.usd <= 0.03, `${outcome.usd}`);
  assert.ok(vendor.requests.length > 3);
  assert.ok(asked.every((most) => most >= 8000));
  assert.ok(asked[0]! < 32_000, '一开始就把最大输出收小了，好占得下');
  assert.match(vendor.requests.at(-1)!.last, /The money for this session is used up/);
});

test('D8 最后一次，答、跑工具、核验合起来最多五分钟，不是一样五分钟', async (t) => {
  let skipped = 0;
  const real = clock.awake, pass = async () => { skipped += 120_000; await sleep(700); };   // 三样各两分钟。闹钟每 0.2 秒看一眼，掐了再等 0.3 秒
  t.mock.method(clock, 'awake', () => real.call(clock) + skipped);
  t.mock.method(clock, 'slept', () => 0);
  const vendor = await vendorOf(t, async () => { await pass(); return { acts: [{ call: 'note', input: {} }, { call: 'finish', input: { n: 1 } }] }; }), { agent } = stage(t, vendor.config);
  const note: Tool = { name: 'note', description: 'x', input: { type: 'object' }, last: true, run: async () => { await pass(); return 'kept'; } };
  const outcome = await agent.run({ task: 'Do it.', tools: [note], limits: { turns: 1 }, result: { type: 'object', properties: { n: { type: 'number' } } }, check: async () => { await pass(); return null; } }).outcome;
  assert.deepEqual([outcome.ended, outcome.cause, only(agent.entries(outcome.session), 'result')[0]!.text], ['limit', 'turns', 'kept'], outcome.why);
});

test('D8 H7 收过一次 limit、给了更高的接着跑：过了五分钟才又到顶的，照样给最后一次', async (t) => {
  let skipped = 0;
  const real = clock.awake;
  t.mock.method(clock, 'awake', () => real.call(clock) + skipped);
  const build: Tool = { name: 'build', description: 'x', input: { type: 'object' }, run: async () => { skipped += 6 * 60_000; await sleep(500); return 'built'; } };   // 闹钟每 0.2 秒看一眼
  const vendor = await vendorOf(t, (seen) => /This is your last reply/.test(seen.last) ? say(`Here is how far I got: ${seen.n}.`) : call('build', {})), { agent } = stage(t, vendor.config);
  const { session } = await agent.run({ task: 'Do it.', tools: [build], limits: { turns: 1 } }).outcome, { ended, cause, text, why } = await agent.resume(session, { tools: [build], limits: { turns: 3 } }).outcome;
  assert.deepEqual([ended, cause, text, vendor.requests.length], ['limit', 'turns', 'Here is how far I got: 2.', 3], why);
});

test('D8 说过“只剩这一次”、没答就被强杀了的，接着跑换了工作目录，先要写交接：五分钟从重新问它最后一次起数，交接写了多久不算', async (t) => {
  let skipped = 0;
  const real = clock.awake;
  t.mock.method(clock, 'awake', () => real.call(clock) + skipped);
  t.mock.method(clock, 'slept', () => 0);
  const vendor = await vendorOf(t, async (seen) => {
    if (/Write the handover/.test(seen.last)) { skipped += 6 * 60_000; await sleep(700); return say('## Goal\nx\n## Findings\nx\n## Changes\nx\n## Unfinished\nx\n## Next\nx'); }
    return seen.n === 0 ? sh('echo one') : seen.n === 1 ? { ...say('Never heard.'), trouble: { stallAfter: 0.5 } } : say('Here is how far I got.');
  }), set = stage(t, vendor.config), child = childOf(t, set, { id: 'cut', task: 'Do it.', fence: 'open', cwd: set.dir, limits: { turns: 2 } });
  await until(() => vendor.requests.length === 2);
  child.kill('SIGKILL');
  await once(child, 'exit');
  const { ended, cause, text, why } = await set.agent.resume('cut', { cwd: folder(t) }).outcome;
  assert.deepEqual([ended, cause, text], ['limit', 'turns', 'Here is how far I got.'], why);
});

test('D8 H7 两样一起到了顶的，都说出来；接着跑，两样都要给更高的，只给一样的不许接', async (t) => {
  const vendor = await vendorOf(t, [say('Half.'), say('Done.')]), { agent } = stage(t, vendor.config), { ended, cause, turns, why, session } = await agent.run({ task: 'Do it.', tools: [], limits: { turns: 1, minutes: 1e-9 } }).outcome;
  assert.deepEqual([ended, cause, turns], ['limit', 'minutes', 1]);
  assert.match(why, /时间用到了上限.*轮数用到了上限/);
  assert.match(vendor.requests[0]!.last, /The time for this session is used up.*The number of replies for this session is used up/);
  assert.throws(() => agent.resume(session, { limits: { minutes: 5 } }), /turns 的上限到了顶（1）/);
  assert.throws(() => agent.resume(session, { limits: { turns: 5 } }), /minutes 的上限到了顶/);
  assert.deepEqual([(await agent.resume(session, { limits: { minutes: 5, turns: 5 } }).outcome).ended, vendor.requests.length], ['done', 2]);
});

test('D8 时间到了：命令停掉，正在流的断掉，在等的不等了，然后照样给最后一次', async (t) => {
  const limits = { minutes: 1.5 / 60 }, bye = say('Here is how far I got.');
  const [command, stream, busy] = await Promise.all([
    play(t, (seen) => seen.n === 0 ? sh('echo $$ > pid; echo begun; sleep 30') : bye, { limits }),
    play(t, (seen) => seen.n === 0 ? { acts: [{ say: 'One, two' }], trouble: { stallAfter: 3 } } : bye, { limits }),
    play(t, (seen) => seen.n === 0 ? { acts: [], trouble: { status: 529, headers: { 'retry-after': '60' } } } : bye, { limits }),
  ]);
  for (const { outcome, vendor } of [command, stream, busy]) {
    assert.deepEqual([outcome.ended, outcome.cause, outcome.text, vendor.requests.length], ['limit', 'minutes', 'Here is how far I got.', 2]);
    assert.ok(outcome.ms > 1400 && outcome.ms < 4000, `${outcome.ms} 毫秒`);
    assert.match(vendor.requests[1]!.last, /The time for this session is used up.*what is left to do\.$/, '还作数的，后面不接别的话');
  }
  const [{ text, error }] = only(command.entries, 'result') as [any];
  assert.ok(error && /begun[\s\S]*interrupted/.test(text), text);
  const { outcome } = await play(t, [bye], { limits: { minutes: 1e-6 } });   // 一开工就到点了
  assert.deepEqual([outcome.cause, outcome.text], ['minutes', 'Here is how far I got.']);
});

test('D9 收场前一刻送到的话，收进来接着跑', async (t) => {
  let run: Run, checked = 0;
  const vendor = await vendorOf(t, [say('Done.'), say('That too.')]), { agent } = stage(t, vendor.config);
  run = agent.run({ task: 'Do it.', tools: [], check: () => { if (checked++ === 0) assert.equal(run.steer('One more thing.'), true); return null; } });
  const outcome = await run.outcome;
  assert.deepEqual([outcome.ended, outcome.text, checked], ['done', 'That too.', 2]);
  assert.equal(vendor.requests[1]!.last, 'One more thing.');
  assert.equal(run.steer('Too late.'), false);
});

test('D9 后台还有活在跑：头一次不收，告诉它是哪几个；再说完就收，why 里写停掉了哪几个，进程真的没了', async (t) => {
  const played = await play(t, [sh('echo $$; exec sleep 300', { wait: 0 }), sh('sleep 0.3'), say('Done.'), say('Done, really.')]);
  assert.deepEqual([played.outcome.ended, played.outcome.text], ['done', 'Done, really.']);
  assert.match(played.vendor.requests[3]!.last, /still running:\n- job 1: echo \$\$; exec sleep 300\n.*they will be stopped\.\nOnly your last reply is kept as the answer\./, '前面答的不会一起交出去，要跟它说明白');
  assert.match(played.outcome.why, /停掉了还在跑的：echo \$\$; exec sleep 300/);
  const pid = Number(only(played.entries, 'result')[0]!.full && (await import('node:fs')).readFileSync(only(played.entries, 'result')[0]!.full!, 'utf8').split('\n')[0]);
  assert.ok(pid > 0);
  assert.deepEqual(await alive(pid), []);
  // 问过它才停的：库里划掉，接着跑时不再说（契约 H4）
  assert.deepEqual(notedIn(played.home), []);
  await played.agent.resume(played.outcome.session, { say: 'Go on.' }).outcome;
  assert.equal(played.vendor.requests.at(-1)!.last, 'Go on.');
});

test('D9 命令早就退了、它用 & 起的服务还在：也算还在跑，头一次不收；why 里写停掉了，进程真的没了', async (t) => {
  const { outcome, vendor, dir } = await play(t, [sh('sleep 300 & echo $! > pid'), say('The server is running.'), say('Done.')]);
  assert.match(vendor.requests[2]!.last, /still running:\n- job 1: sleep 300 & echo \$! > pid\n/);
  assert.match(outcome.why, /停掉了还在跑的：sleep 300/);
  assert.deepEqual(await alive(Number(lines(join(dir, 'pid'))[0])), []);
});

test('D9 核验：说不过就接着改，过了才收；退回的次数用完，收场 no_result，写最后差在哪', async (t) => {
  const answers: string[] = [];
  const passed = await play(t, [say('A.'), say('B.'), say('C.')], { tools: [], check: ({ text }) => { answers.push(text); return text === 'C.' ? null : `${text} is not C`; } });
  assert.deepEqual([passed.outcome.ended, answers], ['done', ['A.', 'B.', 'C.']]);
  assert.match(passed.vendor.requests[1]!.last, /not accepted yet:\nA\. is not C\nOnly your last reply is kept as the answer\./);
  const never = await play(t, [say('A.')], { tools: [], checkTimes: 2, check: async () => 'still wrong' });
  assert.deepEqual([never.outcome.ended, never.vendor.requests.length], ['no_result', 3]);
  assert.match(never.outcome.why, /2 次.*still wrong/);
});

test('D9 退回几次只数核验退回的：别的工具的报错碰巧以那句话开头，不占次数', async (t) => {
  const inner: Tool = { name: 'inner', description: 'x', input: { type: 'object' }, run: () => { throw new Error('The answer was checked and is not accepted yet: by another one'); } };
  let times = 0;
  const { outcome } = await play(t, [{ acts: [1, 2, 3].map((n) => ({ call: 'inner', input: { n } })) }, say('A.'), say('B.')], { tools: [inner], check: () => ++times > 1 ? null : 'not yet' });
  assert.deepEqual([outcome.ended, times], ['done', 2], outcome.why);
});

test('D9 核验交回的只认一句话和 null：没写 return 的、交回别的，都算它坏了，收场 broken，写明该交回什么', async (t) => {
  for (const [odd, said] of [[undefined, 'undefined'], [true, 'true'], [{ ok: true }, '{ ok: true }'], [0, '0']] as const) {
    const { outcome } = await play(t, [say('A.')], { tools: [], check: async () => odd as any });
    assert.equal(outcome.ended, 'broken', said);
    assert.equal(outcome.why, `核验交回的是 ${said}。过了交回 null，没过交回一句话，说差在哪`);
  }
});

test('D2 D9 核验自己抛了错：收场 broken，不当成过，写明是核验抛的，带着调用栈；抛的不是错误的，写它的字；位子放开，修好了接得上', async (t) => {
  for (const [thrown, why] of [[new Error('the checker fell over'), /^核验抛了错：Error: the checker fell over\n\s+at .*close\.test\.ts/], ['port is wrong', /^核验抛了错：port is wrong$/], [undefined, /^核验抛了错：undefined$/], [null, /^核验抛了错：null$/]] as const) {
    const { outcome, agent } = await play(t, [say('A.')], { tools: [], check: () => { throw thrown; } });
    assert.equal(outcome.ended, 'broken');
    assert.match(outcome.why, why);
    assert.equal((await agent.resume(outcome.session, { check: () => null }).outcome).ended, 'done');
  }
});

test('H2 D8 叫停了、到点了，核验才抛错的，当没有结果：叫停的收 stopped，到点的照样给最后一次', async (t) => {
  const vendor = await vendorOf(t, (seen) => say(/last reply/.test(seen.last) ? 'Out of time.' : 'Done.')), { agent } = stage(t, vendor.config);
  const halted: Run = agent.run({ task: 'Do it.', tools: [], check: () => { void halted.stop(); throw new Error('given up'); } });
  assert.equal((await halted.outcome).ended, 'stopped');
  const late = agent.run({ task: 'Do it.', tools: [], limits: { minutes: 1 / 60 }, check: async () => { await sleep(due - performance.now()); throw new Error('given up'); } }), due = performance.now() + 1030;
  const { ended, cause, text } = await late.outcome;
  assert.deepEqual([ended, cause, text], ['limit', 'minutes', 'Out of time.']);
});

test('D9 不是做完了的收场，临时夹留着，接着跑还用得上；做完了才删', async (t) => {
  const { outcome, agent } = await play(t, (seen) => seen.n === 0 ? sh('echo kept > $TMPDIR/note; echo $TMPDIR') : seen.n === 2 ? sh('cat $TMPDIR/note') : say('Done.'), { limits: { turns: 2 } });
  assert.equal(outcome.ended, 'limit');
  assert.equal((await agent.resume(outcome.session, { limits: { turns: 9 } }).outcome).ended, 'done');
  const [tmp, note] = only(agent.entries(outcome.session), 'result').map(({ text }) => text.split('\n')[0]!);
  assert.deepEqual([note, tmp!.includes('bema-'), existsSync(tmp!)], ['kept', true, false]);
});

test('D9 临时夹里有不许写的夹，还有一个谁也删不掉的文件：补得上权限的照删，照样收 done', async (t) => {
  const { outcome, entries } = await play(t, [sh('mkdir $TMPDIR/shut; touch $TMPDIR/shut/in $TMPDIR/kept; chflags uchg $TMPDIR/kept; chmod 500 $TMPDIR/shut; echo $TMPDIR'), say('Done.')]), tmp = only(entries, 'result')[0]!.text.split('\n')[0]!;
  try { assert.deepEqual([outcome.ended, readdirSync(tmp)], ['done', ['kept']]); } finally { execFileSync('/usr/bin/chflags', ['nouchg', join(tmp, 'kept')]); }
});

test('D9 删临时夹，连补权限带再删一共等十秒：到了当场就停，没删完的留下，照样收 done', async (t) => {
  let shut = '';
  const budgets: number[] = [], vendor = await vendorOf(t, [sh('mkdir $TMPDIR/shut; cd $TMPDIR/shut; seq 10000 | xargs touch; chmod 500 .; pwd'), say('Done.')]), { agent, dir } = stage(t, vendor.config);
  const run = agent.run({ task: 'Do it.', fence: 'open', cwd: dir, check: () => { shut = only(agent.entries(run.id), 'result')[0]!.text.split('\n')[0]!; return null; } });
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {   // 权限刚补上，十秒就到了
    const over = new AbortController(), look = setInterval(() => { if ((statSync(shut, { throwIfNoEntry: false })?.mode ?? 0o200) & 0o200) { clearInterval(look); over.abort(); } }, 1);
    budgets.push(ms);
    return over.signal;
  });
  assert.equal((await run.outcome).ended, 'done');
  const left = existsSync(shut) ? readdirSync(shut).length : 0;
  await sleep(300);
  assert.deepEqual([budgets, left > 0, readdirSync(shut).length], [[10_000], true, left], '到点以后没有人还在后面删');
});

test('H2 D9 核验过了才看到叫停的，活是做完的，照 done 收', async (t) => {
  const vendor = await vendorOf(t, [say('Done.')]), { agent } = stage(t, vendor.config), run: Run = agent.run({ task: 'Do it.', tools: [], check: () => { void run.stop(); return null; } });
  assert.deepEqual([(await run.outcome).ended, vendor.requests.length], ['done', 1]);
});

test('H2 D9 叫停落在核验里：没过的收 stopped，退回的次数用完了、只剩这一次的也是，差什么记下了；过了又有新话的也收 stopped，话留着；过了没有话的、只剩这一次又过了的，照 done 收', async (t) => {
  const publish: Tool = { name: 'publish', description: 'x', input: { type: 'object' }, last: true, run: () => ({ text: 'Published.', end: true }) }, tools = [publish];
  const result = { type: 'object', properties: { port: { type: 'integer' } } }, ways = [[say('Done.'), {}], [call('finish', { port: 1 }), { result }], [call('publish', {}), {}]] as const;
  for (const [way, spec] of ways) for (const [more, at, verdict, said, want] of [
    [{}, 1, 'part 1 is missing', false, 'stopped'],
    [{ checkTimes: 1 }, 2, 'part 2 is missing', false, 'stopped'],
    [{ limits: { turns: 1 } }, 1, 'part 1 is missing', false, 'stopped'],
    [{}, 1, null, true, 'stopped'],
    [{}, 1, null, false, 'done'],
    [{ limits: { turns: 1 } }, 1, null, true, 'done'],
  ] as const) {
    const how = JSON.stringify([way, more, verdict, said]);
    if ('limits' in more && way === ways[0][0]) continue;   // 最后一次里只说了话的，不核验，直接收 limit
    let times = 0;
    const vendor = await vendorOf(t, [way]), { agent } = stage(t, vendor.config);
    const run: Run = agent.run({ task: 'Do it.', tools, ...spec, ...more, check: () => { if (++times < at) return 'not yet'; if (said) run.steer('Also the port.'); void run.stop(); return verdict; } }), { ended, why } = await run.outcome;
    assert.deepEqual([ended, times, vendor.requests.length], [want, at, at], how + why);
    if (want === 'done') continue;
    assert.equal((await agent.resume(run.id, { tools, limits: { turns: 9 }, check: () => null }).outcome).ended, 'done', how);
    assert.equal(vendor.requests.length, at + 1, how);
    assert.match(vendor.requests.at(-1)!.last, verdict ? new RegExp(verdict) : /Also the port\./, how);
  }
});

test('H2 H4 D11 工具说到此为止，正赶上叫停：结果照原样记，会话收 stopped；接着跑不再叫模型，从核验接着走，核验到一半又叫停的也一样', async (t) => {
  let run: Run;
  const publish: Tool = { name: 'publish', description: 'x', input: { type: 'object' }, run: () => { void run.stop(); return { text: 'Published.', end: true }; } };
  for (const refuse of [false, true]) {
    const vendor = await vendorOf(t, [{ acts: [{ say: 'Publishing.' }, { call: 'publish', input: {} }] }, say('Fixed.')]), { agent } = stage(t, vendor.config), tools = [publish];
    run = agent.run({ task: 'Do it.', tools, check: () => null });
    assert.equal((await run.outcome).ended, 'stopped');
    assert.deepEqual(only(agent.entries(run.id), 'result').map(({ text, error, end }) => [text, error, end]), [['Published.', false, true]]);
    const again: Run = agent.resume(run.id, { tools, check: () => { void again.stop(); return new Promise(() => {}); } });
    assert.equal((await again.outcome).ended, 'stopped');
    assert.equal(vendor.requests.length, 1);
    const seen: string[] = [], { ended, text } = await agent.resume(run.id, { tools, check: ({ text }) => { seen.push(text); return refuse && seen.length === 1 ? 'the title is missing' : null; } }).outcome;
    assert.deepEqual([ended, text, seen, vendor.requests.length], refuse ? ['done', 'Fixed.', ['Publishing.', 'Fixed.'], 2] : ['done', 'Publishing.', ['Publishing.'], 1]);
  }
});

test('H4 D8 “只剩这一次”里说到此为止，正赶上叫停：接着跑照最后一次收，核验过了是 done，不过是 limit，都不再叫模型；给了更高的上限才接着改', async (t) => {
  const wait: Tool = { name: 'wait', description: 'x', input: { type: 'object' }, run: (_, { signal }) => new Promise((done) => { signal.addEventListener('abort', () => done('')); }) };
  const publish: Tool = { name: 'publish', description: 'x', input: { type: 'object' }, last: true, run: () => { if (asked() === 2) void run.stop(); return { text: 'Published.', end: true }; } };
  let run!: Run, asked!: () => number;
  for (const [limits, verdicts, more, want] of [
    [{ minutes: 0.03 }, [null], {}, ['done', undefined, 2]],
    [{ turns: 2 }, ['the title is missing', null], {}, ['limit', 'turns', 2]],
    [{ turns: 2 }, ['the title is missing', null], { limits: { turns: 9 } }, ['done', undefined, 3]],
  ] as const) {
    const vendor = await vendorOf(t, (seen) => call(seen.n === 0 ? limits.turns ? 'none' : 'wait' : 'publish', {})), { agent } = stage(t, vendor.config), left: (string | null)[] = [...verdicts];
    asked = () => vendor.requests.length;
    run = agent.run({ task: 'Do it.', tools: [wait, publish], check: () => null, limits });
    assert.deepEqual([(await run.outcome).ended, asked()], ['stopped', 2]);
    const { ended, cause } = await agent.resume(run.id, { tools: [wait, publish], check: async () => { if (limits.minutes) await sleep(500); return left.shift()!; }, ...more }).outcome;
    assert.deepEqual([ended, cause, asked()], want, JSON.stringify([limits, more]));
  }
});

test('H2 H4 D11 叫停以后才说到此为止，可是标着出错的、同一批里后面还有没跑的：接着跑照样问模型；停的时候送来的话也先看', async (t) => {
  let run: Run;
  const end = (error: boolean, text?: string): Tool => ({ name: 'publish', description: 'x', input: { type: 'object' }, run: () => { if (text) run.steer(text); void run.stop(); return { text: 'Handed in.', end: true, error }; } });
  for (const [tool, acts, results, asked] of [
    [end(true), 1, [/^Error: Handed in\.\n\[interrupted: the session was stopped/], /Handed in/],
    [end(false), 2, [/^Handed in\.$/, /not run: the session was stopped/], /not run/],
    [end(false, 'Not yet, please.'), 1, [/^Handed in\.$/], /Not yet, please\./],
  ] as const) {
    const vendor = await vendorOf(t, [{ acts: Array.from({ length: acts }, () => ({ call: 'publish', input: {} })) }, say('Done.')]), { agent } = stage(t, vendor.config);
    run = agent.run({ task: 'Do it.', tools: [tool] });
    assert.equal((await run.outcome).ended, 'stopped');
    const got = only(agent.entries(run.id), 'result').map(({ text }) => text);
    assert.equal(got.length, results.length);
    results.forEach((like, i) => assert.match(got[i]!, like));
    assert.deepEqual([(await agent.resume(run.id, { tools: [tool] }).outcome).ended, vendor.requests.length], ['done', 2]);
    assert.match(vendor.requests[1]!.last, asked);
  }
});

test('H2 D4 D10 说到此为止的和 finish 在同一条回复里，跑到前一样就叫停了：finish 也记一条结果，写明没有跑', async (t) => {
  let run!: Run;
  const publish: Tool = { name: 'publish', description: 'x', input: { type: 'object' }, run: () => { void run.stop(); return { text: 'Published.', end: true }; } };
  const vendor = await vendorOf(t, [{ acts: [{ call: 'publish', input: {} }, { call: 'finish', input: { port: 1 } }] }]), { agent } = stage(t, vendor.config);
  run = agent.run({ task: 'Do it.', tools: [publish], result: { type: 'object', properties: { port: { type: 'integer' } } } });
  assert.equal((await run.outcome).ended, 'stopped');
  assert.deepEqual(only(agent.entries(run.id), 'result').map(({ text }) => text), ['Published.', 'Error: not run: the session was stopped']);
});

test('D9 别的收场不看信箱：没收的话留着，why 里说还有几句，下次接着跑先收', async (t) => {
  let run: Run;
  const slow: Tool = { name: 'slow', description: 'x', input: { type: 'object' }, async run() { run.steer('First.'); run.steer('Second.'); void run.stop(); await sleep(50); return 'ok'; } };
  const vendor = await vendorOf(t, [call('slow', {}), say('Done.')]), { agent } = stage(t, vendor.config);
  run = agent.run({ task: 'Do it.', tools: [slow] });
  const outcome = await run.outcome;
  assert.equal(outcome.ended, 'stopped');
  assert.match(outcome.why, /还有 2 句话没有收/);
  assert.equal((await agent.resume(run.id, { tools: [slow] }).outcome).ended, 'done');
  const { content } = vendor.requests[1]!.body.messages.at(-1);
  assert.deepEqual(content.slice(1).map(({ text }: any) => text), ['First.', 'Second.']);
});
