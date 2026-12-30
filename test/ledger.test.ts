// 流水（契约 A）。
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { builtin, openAgent } from '../src/index.ts';
import { clock } from '../src/native.ts';
import { Store } from '../src/store/index.ts';
import { folder, head, killed, only, play, rawVendor, say, sh, stage, tail, use, vendorOf, words } from './help.ts';

const open = (home: string) => new DatabaseSync(join(home, 'bema.sqlite'), { timeout: 5000 });

test('A1 流水只追加：改和删都被库自己拒绝，一件事一行', async (t) => {
  const { home, entries } = await play(t, [sh('echo hi'), say('Done.')]);
  assert.deepEqual(entries.map((entry) => entry.kind), ['input', 'reply', 'result', 'reply', 'end']);
  const db = open(home);
  t.after(() => db.close());
  for (const change of ["update entries set data = '{}'", 'delete from entries', "update sessions set spec = '{}'", "update sessions set opening = '{}'", 'delete from sessions', 'update calls set usd = 0', 'delete from calls']) assert.throws(() => db.exec(change), /流水只追加/, change);
});

test('A2 先记后做：叫之前有账，跑之前有回复，再叫之前有结果', async (t) => {
  let home = '';
  const look = (sql: string) => { const db = open(home); try { return Object.values(db.prepare(sql).get()!)[0]; } finally { db.close(); } };
  const seen: unknown[] = [];
  const vendor = await rawVendor(t, (_, n) => {
    seen.push(['叫模型时，没结清的账', look('select count(*) from calls where settled is null'), '已有的结果', look("select count(*) from entries where kind = 'result'")]);
    return n === 0 ? [head({ input_tokens: 5, output_tokens: 1 }), { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'one', name: 'peek', input: {} } }, { type: 'content_block_stop', index: 0 }, ...tail('tool_use', { output_tokens: 3 })]
      : [head({ input_tokens: 5, output_tokens: 1 }), { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }, { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } }, { type: 'content_block_stop', index: 0 }, ...tail('end_turn', { output_tokens: 3 })];
  });
  const set = stage(t, vendor.config);
  home = set.home;
  const peek = { name: 'peek', description: 'Look.', input: { type: 'object' }, run: () => { seen.push(['跑工具时，已有的回复', look("select count(*) from entries where kind = 'reply'"), '没结清的账', look('select count(*) from calls where settled is null')]); return 'ok'; } };
  const { ended } = await set.agent.run({ task: 'Peek.', tools: [peek] }).outcome;
  assert.equal(ended, 'done');
  assert.deepEqual(seen, [['叫模型时，没结清的账', 1, '已有的结果', 0], ['跑工具时，已有的回复', 1, '没结清的账', 0], ['叫模型时，没结清的账', 1, '已有的结果', 1]]);
});

test('A1 说过的话、命令的输出都在库里：数据夹是使用者自己先建好的，别的使用者也读不到它', async (t) => {
  const { home } = await play(t, [say('Hi.')], { tools: [] });
  assert.equal(statSync(join(home, 'bema.sqlite')).mode & 0o777, 0o600);
});

test('H1 A2 插的话，从信箱里取走和记进流水在同一个事务里：记不进去，话还在信箱里，修好了接着跑再送', async (t) => {
  const vendor = await vendorOf(t, (seen) => {
    if (seen.n > 0) return say('Heard you.');
    run.steer('One more thing.');
    db.exec("create trigger boom before insert on entries when new.kind = 'input' begin select raise(abort, 'no room'); end");
    return say('Done.');
  }), { agent, home } = stage(t, vendor.config), run = agent.run({ task: 'Do it.', tools: [] }), db = open(home), inbox = () => db.prepare('select count(*) as n from inbox').get()!.n;
  t.after(() => db.close());
  const { ended, why, session } = await run.outcome;
  assert.equal(ended, 'broken');
  assert.match(why, /no room/);
  assert.equal(inbox(), 1);
  db.exec('drop trigger boom');
  assert.equal((await agent.resume(session).outcome).text, 'Heard you.');
  assert.deepEqual([inbox(), only(agent.entries(session), 'input').filter(({ from }) => from === 'user').map(({ text }) => text)], [0, ['Do it.', 'One more thing.']]);
});

test('A2 写回复和结清账在同一个事务里：回复写不进去，账也没有结', async (t) => {
  let home = '';
  const { config } = await rawVendor(t, () => {
    const db = open(home);
    db.exec("create trigger boom before insert on entries when new.kind = 'reply' begin select raise(abort, 'no room'); end");
    db.close();
    return [head({ input_tokens: 5, output_tokens: 1 }), ...tail('end_turn', { output_tokens: 3 })];
  });
  const set = stage(t, config);
  home = set.home;
  const { ended, why } = await set.agent.run({ task: 'Hello.', tools: [] }).outcome;
  assert.equal(ended, 'broken');
  assert.match(why, /no room/);
  const db = open(home);
  t.after(() => db.close());
  assert.equal(db.prepare('select settled from calls').get()!.settled, null);
});

test('A2 提交没成的，不当成有过：最后的话里没有那条没记上的回复', async (t) => {
  let home = '';
  const { config } = await rawVendor(t, () => {
    const db = open(home);
    // 提交的那一刻才出错：外键查到最后才查
    db.exec("create table trap (id text references sessions (id) deferrable initially deferred); create trigger late after insert on entries when new.kind = 'reply' begin insert into trap values ('nobody'); end");
    db.close();
    return [head({ input_tokens: 5, output_tokens: 1 }), ...words(0, 'Never kept.'), ...tail('end_turn', { output_tokens: 3 })];
  });
  const set = stage(t, config);
  home = set.home;
  const { ended, text, session } = await set.agent.run({ task: 'Hello.', tools: [] }).outcome;
  assert.deepEqual([ended, text], ['broken', '']);
  assert.deepEqual(set.agent.entries(session).map(({ kind }) => kind), ['input', 'end']);
});

test('A2 G4 答完了落地，和记上账是同一刻：听的人每听到一句就看一眼账，不会当成没人管的替它结清', async (t) => {
  const tokens = { input_tokens: 100, output_tokens: 20 }, { config } = await rawVendor(t, () => [head(tokens), ...words(0, 'hi ').flatMap((event) => event.type === 'content_block_delta' ? Array(20).fill(event) : [event]), ...tail('end_turn', tokens)]), ends: string[] = [];
  for (let ticks = 0; ticks < 10; ticks++) {   // 早几拍晚几拍看，都要对
    const { agent, home } = stage(t, config), beside = openAgent({ home, config });
    for (const eye of [agent, beside]) {
      const run = agent.run({ task: 'Say hi.', tools: [] });
      for await (const _ of run) { for (let i = 0; i < ticks; i++) await null; eye.cost(); }
      ends.push((await run.outcome).ended);
    }
    await beside.close();
  }
  assert.deepEqual(ends, Array(20).fill('done'));
});

test('G4 两个进程同时替没了主人的调用结清：后到的照先到的，查账不抛错', (t) => {
  const home = folder(t), first = new Store(home, true);
  first.create({ id: 's', parent: null, group: null, spec: {} });
  first.openCall({ session: 's', root: 's', group: null, model: 'm', purpose: 'turn', likely: 0.1, worst: 0.2, tokens: { input: 10, cacheRead: 0, cacheWrite: 0, output: 5 } });
  first.close();
  const one = new Store(home, false), other = new Store(home, false), alive = one.alive.bind(one);
  t.after(() => { one.close(); other.close(); });
  t.mock.method(one, 'alive', (lock: string) => { const held = alive(lock); if (!held) assert.equal(other.cost()[0]!.usd, 0.1); return held; });
  assert.equal(one.cost()[0]!.usd, 0.1);
});

test('D8 被强杀的那一段也算在跑的时间里：最后一条流水以后又跑了多久，隔两秒记一次；排着队的不算', async (t) => {
  const beats = (home: string) => { const db = open(home); try { return db.prepare('select beat, (select awake from entries where session = sessions.id order by entries.id desc limit 1) as last from sessions').get() as { beat: number | null; last: number } | undefined; } finally { db.close(); } };
  let ran = 0;
  const { outcome } = await killed(t, [sh('sleep 60'), say('Done.')], ({ home }) => { const { beat = null, last = 0 } = beats(home) ?? {}; return beat !== null && (ran = beat - last) > 1500; });
  assert.equal(outcome.ended, 'done');
  assert.ok(outcome.ms >= ran && outcome.ms < ran + 5000, `强杀以前跑了 ${ran} 毫秒，一共算了 ${outcome.ms}`);
  // 自己收了场的，中间的空档不算
  const home = folder(t), store = new Store(home, true), at = clock.awake();
  t.after(() => store.close());
  store.create({ id: 's', parent: null, group: null, spec: {} });
  store.take('s');
  store.add('s', { kind: 'input', from: 'user', text: 'x' });
  t.mock.method(clock, 'awake', () => at + 60_000);
  store.beat('s');
  store.free('s');
  store.take('s');
  assert.equal(store.ran('s'), 0);
});

test('B6 叫到一半自己坏了的，账也结清，照占住的数记', async (t) => {
  let asked = false;
  const { config } = await rawVendor(t, () => { asked = true; return [head({ input_tokens: 9, output_tokens: 1 })]; }), set = stage(t, config), real = clock.awake;
  t.mock.method(clock, 'awake', () => { if (!asked) return real.call(clock); asked = false; throw new Error('坏在自己手里'); });
  const { ended, why } = await set.agent.run({ task: 'Hello.', tools: [] }).outcome;
  assert.equal(ended, 'broken');
  assert.match(why, /坏在自己手里/);
  const db = open(set.home);
  t.after(() => db.close());
  const { settled, estimated, usd, likely } = db.prepare('select * from calls').get() as Record<string, number>;
  assert.ok(settled && estimated === 1 && usd! > 0 && usd === likely, `${usd}`);
});

test('A8 G4 库写不进去过一阵：没记上的那一笔，库好了就结清，不叫同一批的一直等；位子也空出来，同一个进程里接得上', async (t) => {
  let home = '';
  const { bodies, config } = await rawVendor(t, (_, n) => { if (n === 0) chmodSync(home, 0o500); return [head({ input_tokens: 9, output_tokens: 1 }), ...words(0, 'Hello.'), ...tail('end_turn', { output_tokens: 5 })]; });
  const { agent, ...set } = stage(t, config), spec = { task: 'x', tools: [], group: 'all' };
  home = set.home;
  const cut = await agent.run({ ...spec, id: 'a', groupUsd: 0.045 }).outcome;
  chmodSync(home, 0o700);
  assert.equal(cut.ended, 'broken');
  // 花了多少没有人知道，照最坏的算，剩下的不够再叫一次：当场说，不等
  const next = await agent.run({ ...spec, id: 'b', limits: { minutes: 0.1 } }).outcome, db = open(home);
  t.after(() => db.close());
  assert.deepEqual([next.ended, next.cause], ['limit', 'group'], next.why);
  assert.deepEqual({ ...db.prepare("select estimated, usd = likely as held, error from calls where session = 'a'").get() }, { estimated: 1, held: 1, error: '答回来了，没能记进库' });
  assert.deepEqual([(await agent.resume('a', { groupUsd: 1 }).outcome).ended, bodies.length], ['done', 2]);
});

test('A4 调用号不能当文件名的，流水里记的、送回去的还是原来的号，全文和派出去的会话换个名字存，不跑到别的夹里去', async (t) => {
  const odd = ['', 'functions.shell:0', '../../../out', '号', 'x'.repeat(101)], fine = ['x'.repeat(100), 'toolu_01-aZ'], ids = [...odd, ...fine], named = (id: string) => odd.includes(id) ? createHash('sha256').update(id).digest('hex').slice(0, 16) : id;
  const big = { name: 'big', description: 'x', input: { type: 'object' as const }, limit: 200, run: () => 'line\n'.repeat(200) }, end = [...tail('tool_use', { output_tokens: 5 })], start = head({ input_tokens: 9, output_tokens: 1 }), done = [start, ...words(0, 'long line\n'.repeat(2000)), ...tail('end_turn', { output_tokens: 5 })];
  for (const [name, input, holds] of [['shell', { command: 'seq 1 9000' }, '1\n2\n3\n'], ['big', {}, 'line\nline\n'], ['delegate', { tasks: ['Child: go.'] }, 'long line\n']] as const) {
    const { config, bodies } = await rawVendor(t, (body, n) => n === 0 ? [start, ...ids.flatMap((id, i) => use(i, id, name, JSON.stringify(input))), ...end] : done), { agent, dir, home } = stage(t, config);
    const { session, ended, why } = await agent.run({ task: 'Do it.', fence: 'open', cwd: dir, tools: [builtin.shell, big], delegate: {} }).outcome, results = only(agent.entries(session), 'result'), out = join(home, 'output'), part = name === 'delegate' ? '.1' : '';
    assert.equal(ended, 'done', why);
    assert.deepEqual(results.map(({ call }) => call), ids);
    const sent = bodies.findLast(({ messages }) => messages.length === 3).messages;
    assert.deepEqual([sent[1].content.map(({ id }: any) => id), sent[2].content.flatMap(({ tool_use_id }: any) => tool_use_id ?? [])], [ids, ids]);
    assert.deepEqual(readdirSync(join(out, session)).sort(), ids.map((id) => `${named(id)}${part}.txt`).sort(), name);
    for (const id of ids) assert.ok(readFileSync(join(out, session, `${named(id)}${part}.txt`), 'utf8').startsWith(holds));
    if (name !== 'delegate') assert.deepEqual(results.map(({ full }) => full), ids.map((id) => join(out, session, `${named(id)}.txt`)));
    else assert.deepEqual(agent.sessions().flatMap(({ id, parent }) => parent ? [id] : []).sort(), ids.map((id) => `${session}.${named(id)}.1`).sort());
  }
});

test('A7 宿主自己把数据夹拷一份，别的进程再来看一眼：以后写的，别人照样看得到', async (t) => {
  const count = (home: string) => spawnSync(process.execPath, ['-e', `const db = new (require('node:sqlite').DatabaseSync)(${JSON.stringify(join(home, 'bema.sqlite'))}); console.log(db.prepare('select count(*) as n from entries').get().n); db.close()`], { encoding: 'utf8' }).stdout.trim();
  let home = '';
  const backup = { name: 'backup', description: 'x', input: { type: 'object' }, run: () => { cpSync(home, `${home}-copy`, { recursive: true }); return count(home); } };
  const vendor = await vendorOf(t, (seen) => seen.n === 0 ? { acts: [{ call: 'backup', input: {} }] } : seen.n < 4 ? sh(`echo ${seen.n}`) : say('Done.')), set = stage(t, vendor.config);
  home = set.home;
  const { ended, session } = await set.agent.run({ task: 'Do it.', fence: 'open', cwd: set.dir, tools: [builtin.shell, backup] }).outcome;
  assert.equal(ended, 'done');
  assert.equal(count(home), String(set.agent.entries(session).length));
});

test('A6 位子只放自己占的那一个', (t) => {
  const home = folder(t), [one, other] = [new Store(home, true), new Store(home, true)];
  t.after(() => { one.close(); other.close(); });
  one.create({ id: 'a', parent: null, group: null, spec: {} });
  one.take('a');
  other.free('a');
  assert.throws(() => other.take('a'), /正在跑/);
});

test('A3 回复整条落盘：不认得的块和字段照存照传；断了的不算回复，钱照记', async (t) => {
  const odd = { type: 'hologram', shape: { sides: 7 }, note: 'keep me' };
  const { config, bodies } = await rawVendor(t, (_, n) => n === 0 ? [
    head({ input_tokens: 5, output_tokens: 1 }), { type: 'content_block_start', index: 0, content_block: odd }, { type: 'content_block_stop', index: 0 },
    { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'one', name: 'peek', input: {}, caller: { type: 'direct' } } }, { type: 'content_block_stop', index: 1 }, ...tail('tool_use', { output_tokens: 3 }),
  ] : [head({ input_tokens: 5, output_tokens: 1 }), { type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'ok' } }, { type: 'content_block_stop', index: 0 }, ...tail('end_turn', { output_tokens: 3 })]);
  const { agent } = stage(t, config);
  const { session } = await agent.run({ task: 'Peek.', tools: [{ name: 'peek', description: 'Look.', input: { type: 'object' }, run: () => 'ok' }] }).outcome;
  assert.deepEqual(only(agent.entries(session), 'reply')[0]!.content, [odd, { type: 'tool_use', id: 'one', name: 'peek', input: '{}', caller: { type: 'direct' } }]);
  assert.deepEqual(bodies[1].messages[1].content, [odd, { type: 'tool_use', id: 'one', name: 'peek', input: {}, caller: { type: 'direct' } }]);

  const cut = await play(t, (seen) => ({ acts: [{ say: 'A rather long answer that is cut on its way here. '.repeat(6) }], ...(seen.n === 0 ? { trouble: { cutAfter: 0.7 } } : {}) }));
  assert.equal(only(cut.entries, 'reply').length, 1);
  const db = open(cut.home);
  t.after(() => db.close());
  const rows = db.prepare('select estimated, usd, output, error from calls order by id').all();
  assert.equal(rows.length, 2);
  assert.ok(rows[0]!.estimated === 1 && Number(rows[0]!.usd) > 0 && Number(rows[0]!.output) > 10 && rows[0]!.error);
  assert.ok(rows[1]!.estimated === 0 && rows[1]!.error === null);
});

test('A4 完整的输出在文件里，流水里只有给模型看的那一份', async (t) => {
  const { home, outcome, entries } = await play(t, [sh('seq 1 20000'), say('Done.')]);
  const [result] = only(entries, 'result');
  assert.ok(result!.text.length <= 30_000);
  assert.equal(result!.full, join(home, 'output', outcome.session, `${result!.call}.txt`));
  assert.equal(readFileSync(result!.full!, 'utf8'), Array.from({ length: 20000 }, (_, i) => `${i + 1}\n`).join(''));
});

test('A5 主人在不在，看锁：进程没了，锁自己开', async (t) => {
  const home = folder(t), store = new Store(home, true);
  t.after(() => store.close());
  const script = `const { Store } = await import(${JSON.stringify(join(import.meta.dirname, '../src/store/index.ts'))}); const store = new Store(${JSON.stringify(home)}, true); console.log(store.lock); setInterval(() => store.lock, 1000);`;
  const other = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => other.kill('SIGKILL'));
  const lock = String(await new Promise((done) => other.stdout.once('data', done))).trim();
  assert.notEqual(lock, store.lock);
  assert.ok(store.alive(lock) && store.alive(store.lock) && !store.alive('1-00000000'));
  assert.match(lock, new RegExp(`^${other.pid}-`), '号里说得出是哪个进程');
  readFileSync(join(home, 'locks', store.lock));   // 同一个进程里读一下锁文件，锁还在
  assert.equal(spawnSync(process.execPath, ['--input-type=module', '-e', `const { Store } = await import(${JSON.stringify(join(import.meta.dirname, '../src/store/index.ts'))}); console.log(new Store(${JSON.stringify(home)}, false).alive(${JSON.stringify(store.lock)}))`], { encoding: 'utf8' }).stdout, 'true\n');
  const gone = new Promise((done) => other.once('exit', done));
  other.kill('SIGKILL');
  await gone;
  assert.equal(store.alive(lock), false);
  // 进程号轮到别人用了：号里的进程活着，锁没有人握，就是没有主人
  const stale = `${process.pid}-0000abcd`;
  writeFileSync(join(home, 'locks', stale), '');
  assert.deepEqual([store.alive(stale), existsSync(join(home, 'locks', stale))], [false, false]);
});

test('A5 会话、在路上的调用、起的命令，都记着是哪把锁的', async (t) => {
  let home = '';
  const holders = () => { const db = open(home); try { return Object.fromEntries(['sessions', 'calls', 'processes'].map((table) => [table, db.prepare(`select holder from ${table}`).all().map((row) => row.holder)])); } finally { db.close(); } };
  const seen: Record<string, unknown[]>[] = [];
  const vendor = await vendorOf(t, (asked) => { seen.push(holders()); return asked.n === 0 ? sh('sleep 60', { wait: 0 }) : say('Done.'); }), set = stage(t, vendor.config);
  home = set.home;
  assert.equal((await set.agent.run({ task: 'Hello.', fence: 'open', cwd: set.dir }).outcome).ended, 'done');
  const [lock] = seen[0]!.sessions as [string];
  assert.match(lock, new RegExp(`^${process.pid}-`));
  assert.deepEqual(seen[0], { sessions: [lock], calls: [lock], processes: [] });
  assert.deepEqual(seen[1], { sessions: [lock], calls: [lock, lock], processes: [lock] });
  assert.deepEqual(holders(), { sessions: [null], calls: [lock, lock, lock], processes: [] }, '收了场，位子空出来，命令一条不剩');
});
