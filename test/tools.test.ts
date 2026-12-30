// 自带的工具（契约 E）。命令多在 open 一档里跑，围栏另有测试。
import assert from 'node:assert/strict';
import fs, { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { basename, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { test, type TestContext } from 'node:test';
import { once } from 'node:events';
import { builtin, type Event, type Fence, type Tool } from '../src/index.ts';
import { cleaner } from '../src/place/clean.ts';
import { openPlace, replace, type Place } from '../src/place/index.ts';
import { compile, settle, withBench, type Bench } from '../src/tools/index.ts';
import type { Scrub } from '../src/types.ts';
import { call, childOf, folder, lines, noFence, only, play, say, sh, stage, until, vendorOf, type Turn } from './help.ts';

/** 要紧的几条，围着、不围各跑一遍 */
const FENCES: Fence[] = noFence ? ['open'] : ['open', 'workspace'];
/** 不经过模型，直接拿一样工具来用。出错的交回错误那句话 */
const bench = async (t: TestContext, fence: Fence = 'open', scrub: Scrub = { redact: (text) => text, held: () => 0 }, git = false) => {
  let opened: Place | undefined;
  t.after(() => opened?.close(false));   // 先停，再删它的夹
  const base = folder(t), dir = join(base, 'work');
  mkdirSync(dir);
  if (git) execFileSync('/usr/bin/git', ['init', '-q', dir]);
  const place = opened = await openPlace({ cwd: dir, tag: `${basename(base)}-tmp`, output: join(base, 'output'), fence, network: 'local', hidden: [join(base, 'home')], hide: [], config: null, signal: new AbortController().signal, scrub, first: 1, started() {}, exited() {}, gone() {} });
  const seen: Bench['seen'] = new Map();
  let serial = 0;
  const use = async (name: keyof typeof builtin, input: object) => {
    const got = compile(builtin[name].input)(input);
    if ('wrong' in got) return `Error: ${got.wrong}`;
    const context = { session: 's', call: `c${++serial}`, signal: new AbortController().signal, progress: () => {} }, bench: Bench = { place, scrub, limit: builtin[name].limit ?? 30_000, follow: 'job', seen, files: [], outputs: [], failed: [] };
    try {
      const told = await builtin[name].run(got.input, withBench(context, bench));
      settle(bench, false);
      return typeof told === 'string' ? told : told.text;
    } catch (error) { settle(bench, true); return `Error: ${(error as Error).message}`; }
  };
  const put = (path: string, content: string | Buffer) => { writeFileSync(join(dir, path), content); return path; };
  return { dir, tmp: place.tmp, place, use, put, text: (path: string) => readFileSync(join(dir, path), 'utf8') };
};

/** 钟由测试拨：定时器响了才走，走的正好是它定的那么久，真等的不超过 most 毫秒。交回一共走了多少 */
const dial = (t: TestContext, most = Infinity) => {
  const began = Date.now(), real = setTimeout;
  let gone = 0;
  t.mock.method(Date, 'now', () => began + gone);
  t.mock.method(globalThis, 'setTimeout', ((run: () => void, ms: number) => real(() => { gone += ms; run(); }, Math.min(ms, most))) as typeof setTimeout);
  return () => gone;
};

test('E1 过了的一个字不动', () => {
  const check = compile({ type: 'object', properties: { n: { type: ['string', 'number'] }, list: { type: 'array' } } }), input = { n: '3', list: [1, '2', null], more: 'null' };
  const got = check(input);
  assert.ok('input' in got && got.input === input);
  assert.deepEqual(input, { n: '3', list: [1, '2', null], more: 'null' });
});

test('E1 不过才修，只修这几样；修不好的写明哪个字段、要什么', () => {
  const check = compile({
    type: 'object', required: ['path', 'must'], additionalProperties: false,
    properties: {
      path: { type: 'string' }, must: { type: 'integer' }, on: { type: 'boolean' }, tags: { type: 'array', items: { type: 'string' } }, ids: { type: 'array' }, spec: { type: 'object', properties: { deep: { type: 'number' } } },
      edits: { type: 'array', items: { type: 'object', required: ['old'], additionalProperties: false, properties: { old: { type: 'string' }, all: { type: 'boolean' } } } }, mode: { enum: ['a', 'b'] }, only: { const: true }, ref: { $ref: '#/$defs/there' }, either: { anyOf: [{ type: 'number' }, { type: 'boolean' }] },
    },
    $defs: { there: { type: 'object' } },
  });
  const good = (input: object, want: object) => assert.deepEqual(check(input), { input: want });
  const bad = (input: object, why: RegExp) => { const got = check(input); assert.ok('wrong' in got, JSON.stringify(got)); assert.match(got.wrong, why); };
  good({ path: 'a', must: '12', on: 'True' }, { path: 'a', must: 12, on: true });
  good({ path: 'a', must: 1, tags: '["x","y"]', spec: '{"deep":"2.5"}' }, { path: 'a', must: 1, tags: ['x', 'y'], spec: { deep: 2.5 } });
  good({ path: 'a', must: 1, tags: 'x' }, { path: 'a', must: 1, tags: ['x'] });
  good({ path: 'a', must: 1, tags: '[id].tsx' }, { path: 'a', must: 1, tags: ['[id].tsx'] });   // 方括号开头的文件名
  for (const tags of ["['x', 'y']", '["x", "y"', '[x, y]', '[1, 2']) bad({ path: 'a', must: 1, tags }, /tags must be array/);   // 没写好的一列，不当成一个
  good({ path: 'a', must: 1, edits: { old: 'o', all: 'false' } }, { path: 'a', must: 1, edits: [{ old: 'o', all: false }] });
  good({ path: 'a', must: 1, on: null, tags: null, mode: null, only: null, ref: null }, { path: 'a', must: 1 });
  bad({ path: 'a' }, /required property 'must'/);
  bad({ path: 'a', must: null }, /required property 'must'/);
  bad({ path: 'a', must: 1, edits: '[{"old": "half' }, /edits must be array/);
  bad({ path: 'a', must: '1.5' }, /must must be integer/);
  bad({ path: 7, must: 1 }, /path must be string/);
  bad({ path: 'a', must: 1, mode: 'c' }, /mode must be equal to one of.*\["a","b"\]/);
  bad({ path: 'a', must: 1, only: false }, /only must be equal to constant: true/);
  // 变成数，写出去就不是它了：写成字符串的、包在字符串里的都一样，不修
  for (const must of ['1234567890123456789', '1152921504606846976', '-9007199254740993', '9007199254740993e0', '9007199254740993.0', '900719925474099.3e1']) bad({ path: 'a', must }, /must must be integer/);
  good({ path: 'a', must: '9007199254740992' }, { path: 'a', must: 9007199254740992 });
  good({ path: 'a', must: '12.0', spec: '{"deep":"1.5e30"}' }, { path: 'a', must: 12, spec: { deep: 1.5e30 } });
  bad({ path: 'a', must: 1, ids: '[1, 1234567890123456789]' }, /ids must be array/);
  bad({ path: 'a', must: 1, spec: '{"id": 1234567890123456789}' }, /spec must be object/);
  good({ path: 'a', must: 1, ids: '["1234567890123456789"]' }, { path: 'a', must: 1, ids: ['1234567890123456789'] });
  bad({ path: 'a', must: 1, either: '3' }, /either/);
  bad({ path: 'a', must: 1, edits: [{ all: true }] }, /edits\.0 must have required property 'old'/);
  // 多出来的是它要的一样东西：不替它去掉，写明是哪一个、认得的有哪几个。给的是 null 也一样
  for (const reason of ['why not', null]) bad({ path: 'a', must: '1', reason }, /^input has no field "reason"\. Its fields are: path, must, on, tags, ids, spec, edits, mode, only, ref, either$/);
  bad({ path: 'a', must: 1, undefined: null }, /^input has no field "undefined"/);
  bad({ path: 'a', must: 1, edits: { old: 'o', new: 'n' } }, /^edits\.0 has no field "new"\. Its fields are: old, all$/);
  assert.deepEqual(compile({ type: 'object', allOf: [{ properties: { a: {} } }], unevaluatedProperties: false })({ a: 1, b: 2 }), { wrong: 'input must NOT have unevaluated properties: "b"' });
});

test('E1 参数叫 constructor、toString 的，和别的一样：没给就是没给', () => {
  const check = compile({ type: 'object', required: ['toString'], properties: { constructor: { type: 'string' }, toString: { type: 'string' } } });
  assert.deepEqual(check({ toString: 'a' }), { input: { toString: 'a' } });
  assert.deepEqual(check({ constructor: 'Ferrari' }), { wrong: "input must have required property 'toString'" });
});

test('E1 几样里选一样的，那一处和它里面的都不修，经过 $ref 的也不修：修了，可能就换了一样；别处照修', () => {
  const of = (properties: object) => ({ type: 'object', properties, additionalProperties: false }), check = compile({
    type: 'object', properties: { where: { anyOf: [{ $ref: '#/$defs/text' }, { $ref: '#/$defs/number' }] }, limit: { type: 'integer' } },
    $defs: { text: of({ equals: { type: 'string' }, limit: { type: 'integer' } }), number: of({ equals: { type: 'number' }, limit: { type: 'string' }, page: of({ size: { type: 'integer' } }) }) },
  });
  assert.deepEqual(check({ where: { equals: '00123' }, limit: '10' }), { input: { where: { equals: '00123' }, limit: 10 } });
  for (const where of [{ equals: '00123', limit: '10' }, { equals: 1, page: { size: '3' } }]) { const got = check({ where }); assert.ok('wrong' in got && /where must match a schema in anyOf/.test(got.wrong), JSON.stringify(got)); }
});

test('E1 allOf 的每一样都得过，里面的照常修，经过 $ref 的也修；它里面要是还有几样里选一样的，那一处不修', () => {
  const check = compile({
    type: 'object', properties: { deep: { allOf: [{ $ref: '#/$defs/sized' }] } }, allOf: [{ properties: { n: { type: 'integer' }, on: { type: 'boolean' } } }, { properties: { either: { anyOf: [{ type: 'number' }, { type: 'boolean' }] } } }],
    $defs: { sized: { type: 'object', properties: { size: { type: 'integer' } } } },
  });
  assert.deepEqual(check({ n: '3', on: null, deep: { size: '7' } }), { input: { n: 3, deep: { size: 7 } } });
  assert.deepEqual(check({ n: '3', either: '3' }), { wrong: 'either must be number; either must be boolean; either must match a schema in anyOf' });
  // 反过来，选一样的里面有 allOf，照样不修
  const inside = compile({ type: 'object', properties: { x: { oneOf: [{ allOf: [{ properties: { n: { type: 'integer' } }, required: ['n'] }] }, { required: ['text'] }] } } })({ x: { n: '3' } });
  assert.ok('wrong' in inside && /x must match exactly one schema in oneOf/.test(inside.wrong), JSON.stringify(inside));
});

test('E1 参数表没有写 $schema 的，照 2020-12；写明是 draft-07 或更早的，照 draft-07；别的写法都照 2020-12', () => {
  const pair = [{ type: 'number' }, { type: 'number' }], ok = (schema: object, point: unknown) => 'input' in compile({ type: 'object', properties: { point: { type: 'array', ...schema } } })({ point });
  assert.deepEqual([ok({ prefixItems: pair, items: false }, [1, 2]), ok({ prefixItems: pair, items: false }, [1, 2, 3])], [true, false]);
  // 一对数，两版的写法不一样：一版认得的，另一版要么编不了，要么当没有写
  for (const $schema of ['http://json-schema.org/draft-07/schema#', 'http://json-schema.org/draft-06/schema', 'http://json-schema.org/draft-04/schema#']) {
    const old = compile({ $schema, type: 'object', properties: { point: { type: 'array', items: pair, additionalItems: false } } });
    assert.deepEqual(['input' in old({ point: [1, 2] }), 'input' in old({ point: [1, 2, 3] })], [true, false], $schema);
  }
  for (const $schema of ['https://json-schema.org/draft/2020-12/schema', 'https://json-schema.org/draft/2019-09/schema', 'http://json-schema.org/schema#', 'x']) {
    const now = compile({ $schema, type: 'object', properties: { point: { type: 'array', prefixItems: pair, items: false } } });
    assert.deepEqual(['input' in now({ point: [1, 2] }), 'input' in now({ point: [1, 2, 3] })], [true, false], $schema);
  }
});

for (const fence of FENCES) test(`E2 每条命令一个新的 bash，从工作目录起，输入是空的，总写退出码，两路输出并成一路（${fence}）`, async (t) => {
  // 外面自己设了的，也照我们的：外面碰巧一样，少设了哪个就看不出来
  const ours = ['CI', 'PAGER', 'GIT_EDITOR', 'GIT_TERMINAL_PROMPT', 'NO_COLOR'], was = ours.map((name) => process.env[name]);
  t.after(() => { for (const [i, name] of ours.entries()) if (was[i] === undefined) delete process.env[name]; else process.env[name] = was[i]; });
  for (const name of ours) process.env[name] = 'outside';
  const { use, dir, tmp } = await bench(t, fence);
  assert.equal(await use('shell', { command: 'cd /; X=1; exit 3' }), '[exit code 3]');
  assert.equal(await use('shell', { command: 'pwd; echo "[$X]"; echo $BASH_VERSION | cut -c1; shopt -q nullglob || echo *.nothing' }), `${dir}\n[]\n3\n*.nothing\n[exit code 0]`);
  assert.equal(await use('shell', { command: 'cat; read x; echo "got $?"' }), 'got 1\n[exit code 0]');
  assert.equal(await use('shell', { command: `/usr/bin/perl -e 'print -c STDIN ? "device" : "pipe or socket"'` }), 'device\n[exit code 0]', '输入是管道、套接字的，不带路径的 rg 去读它，不搜目录');
  assert.equal(await use('shell', { command: 'echo a; echo b >&2; echo c; echo d >&2; printf e' }), 'a\nb\nc\nd\ne\n[exit code 0]');
  assert.match(await use('shell', { command: 'if then' }), /syntax error[\s\S]*\[exit code 2\]$/);
  assert.equal(await use('shell', { command: 'kill -9 $$' }), '[killed by SIGKILL]');
  assert.equal(await use('shell', { command: 'echo $CI $PAGER $GIT_EDITOR $GIT_TERMINAL_PROMPT $NO_COLOR; (cd "$TMPDIR" && pwd -P); which rg > /dev/null && echo found' }), `true cat true 0 1\n${tmp}\nfound\n[exit code 0]`);
});

for (const fence of FENCES) test(`E3 到时候没跑完，不杀，先交回：已有的输出、活的号；wait 是 0 就一开始放后台（${fence}）`, async (t) => {
  const { use, dir } = await bench(t, fence);
  const first = await use('shell', { command: 'echo began; sleep 2; echo ended | tee done.txt', wait: 1 });
  assert.equal(first, 'began\n[still running after 1 s as job 1. Use the job tool to wait for it or stop it. Do not start it again]');
  const at = Date.now();
  assert.match(await use('shell', { command: 'sleep 30', wait: 0 }), /^\[running in the background as job 2\./);
  assert.ok(Date.now() - at < 500);
  assert.equal(await use('job', { job: 1 }), 'ended\n[exit code 0]');
  assert.deepEqual(lines(join(dir, 'done.txt')), ['ended']);
});

for (const fence of FENCES) test(`E3 命令退出以后，输出安静满 200 毫秒就交回；留下的子进程一直在写的，等到 wait；还有人留着的，写明是几号活（${fence}）`, async (t) => {
  const { use } = await bench(t, fence);
  const time = async (command: string, wait: number) => { const at = Date.now(), text = await use('shell', { command, wait }); return { text, ms: Date.now() - at }; };
  const held = await time('sleep 30 & echo quick', 20);
  assert.equal(held.text, 'quick\n[exit code 0; processes it started are still running, as job 1. Only the job tool can stop them]');
  assert.ok(held.ms >= 200 && held.ms < 3000, `${held.ms} 毫秒`);
  // 分一个身留下接着写，不起别的程序：机器忙的时候，起一个 sleep 就过了 200 毫秒
  const late = await time(`/usr/bin/perl -e '$| = 1; print "quick\\n"; exit if fork; for (1 .. 8) { select undef, undef, undef, 0.05; print "late $_\\n" }'`, 20);
  assert.equal(late.text, `quick\n${[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `late ${n}\n`).join('')}[exit code 0]`);
  const noisy = await time(`/usr/bin/perl -e '$| = 1; print "more\\n"; exit 4 if fork; while (1) { select undef, undef, undef, 0.02; print "more\\n" }'`, 1);
  assert.match(noisy.text, /more\n\[exit code 4; processes it started are still running, as job 3\. Only the job tool can stop them\]$/);
  assert.ok(noisy.ms >= 1000 && noisy.ms < 3000, `${noisy.ms} 毫秒`);
});

test('E3 没有给 wait 的等 120 秒；最多许 1,800 秒，多一秒就退回', async (t) => {
  const { use } = await bench(t);
  assert.equal(await use('shell', { command: 'echo x', wait: 1800 }), 'x\n[exit code 0]');
  assert.equal(await use('job', { job: 1, wait: 1800 }), '[exit code 0]');
  for (const input of [{ command: 'echo x', wait: 1801 }, { job: 1, wait: 1801 }]) assert.equal(await use('job' in input ? 'job' : 'shell', input), 'Error: wait must be <= 1800');
  const gone = dial(t, 300);
  assert.match(await use('shell', { command: 'sleep 60' }), /^\[still running after 120 s as job 2\./);
  assert.equal(gone(), 120_000);
  assert.match(await use('job', { job: 2 }), /^\[still running after 120 s as job 2\./);
  assert.equal(gone(), 240_000);
});

test('E3 命令退了、还有人攥着输出的，安静满的正好是 200 毫秒：钟定住了量，不看机器忙不忙', async (t) => {
  const { use } = await bench(t), gone = dial(t);
  assert.match(await use('shell', { command: 'sleep 60 & exit 0' }), /^\[exit code 0; processes it started are still running, as job 1\./);
  assert.equal(gone(), 200);
});

test('E4 job：接着等，等到出现某段字，看上次以后的新输出，停', async (t) => {
  const { use, place } = await bench(t);
  await use('shell', { command: 'echo one; sleep 0.4; echo "server is ready"; sleep 0.4; echo two; sleep 60; echo never', wait: 0 });
  await until(() => statSync(place.jobs[0]!.file).size > 0);
  assert.match(await use('job', { job: 1, wait: 0 }), /^one\n\[running in the background as job 1/);
  assert.match(await use('job', { job: 1, until: 'is ready' }), /^server is ready\n\[the text appeared, still running as job 1/);
  assert.match(await use('job', { job: 1, wait: 1 }), /^two\n\[still running after 1 s as job 1/);
  assert.equal(await use('job', { job: 1, stop: true }), '[killed by SIGTERM]');
  assert.match(await use('job', { job: 1 }), /^\[killed by SIGTERM\]$/, '看过的不重复');
  assert.match(await use('job', { job: 9 }), /no job 9\. Jobs: 1/);
  assert.match(await (await bench(t)).use('job', { job: 1 }), /no job 1\. No command has been started/);
});

test('E2 工作目录被命令删掉了：再叫命令，说清楚为什么起不来，会话照走', async (t) => {
  const { outcome, entries } = await play(t, [sh('d="$PWD"; cd /; rm -rf "$d"'), sh('echo x'), say('Done.')], { fence: 'open' });
  assert.equal(outcome.ended, 'done');
  assert.match(only(entries, 'result')[1]!.text, /^Error: the working directory \S+ no longer exists, so no command can start in it/);
});

test('自带的工具单拿出来叫：说清楚要包在哪一样里', async () => {
  await assert.rejects(async () => builtin.shell.run({ command: 'echo x' }, {} as Parameters<Tool['run']>[1]), /only inside a tool made from it/);
});

test('E4 一条命令写过了 100 MB，停掉，写明为什么：没有人看着，一条 yes 几分钟就写满硬盘', async (t) => {
  const { use, place } = await bench(t), said = await use('shell', { command: 'yes "line after line after line"; echo never' });
  assert.match(said.slice(-200), /\n\[killed by SIG(TERM|KILL), stopped because its output passed 100 MB\]$/);
  const size = statSync(place.jobs[0]!.file).size / 1024 / 1024;
  assert.ok(size <= 100 && size > 99.9, `${size} MB`);
});

test('E4 命令自己早退了，它留下的把输出写满了的，也写明是因为这个停的', async (t) => {
  const { use, put } = await bench(t);
  assert.match(await use('shell', { command: '(while [ ! -f go ]; do sleep 0.02; done; exec yes "line after line") & exit 0' }), /exit code 0; processes it started are still running/);
  put('go', '');
  assert.match((await use('job', { job: 1, wait: 60 })).slice(-200), /\n\[exit code 0, stopped because its output passed 100 MB\]$/);
});

test('E9 命令退了、还有人攥着输出的：切在中间的那个字，后半截来了照样拼得上', async (t) => {
  const { use, put, place } = await bench(t);
  await use('shell', { command: String.raw`printf 'one \344'; (while [ ! -f go ]; do sleep 0.02; done; printf '\275\240\n') & exit 0` });
  put('go', '');
  assert.equal(await use('job', { job: 1, wait: 5 }), '你\n[exit code 0]');
  assert.equal(readFileSync(place.jobs[0]!.file, 'utf8'), 'one 你\n');
});

test('E4 E9 还没有换行的那半行，来看的时候一个字不少；等的那段字在里面，也等得到', async (t) => {
  const { use } = await bench(t);
  assert.match(await use('shell', { command: 'printf "Listening on 3000"; sleep 30', wait: 1 }), /^Listening on 3000\n\[still running/);
  assert.match(await use('shell', { command: 'printf "Name: "; sleep 30', wait: 0 }), /running in the background/);
  assert.match(await use('job', { job: 2, wait: 10, until: 'Name: ' }), /^Name: \n\[the text appeared/);
});

test('E4 E9 还没有换行的那半行马上就在文件里：我们叫模型去看的就是那个文件。还在跑的，退了、还有人攥着管道的，都一样', async (t) => {
  const see = (text: string) => { const [file] = /\/\S+\.txt/.exec(text)!; return sh(`for i in $(seq 100); do [ -s ${file} ] && break; sleep 0.05; done; echo "<$(cat ${file})>"`); };
  const { entries } = await play(t, (seen) => [
    () => sh('printf "Listening on 3000"; sleep 30', { wait: 0 }), () => see(JSON.stringify(seen.results)),
    () => sh('sleep 30 & printf "answer 42"; exit 1', { wait: 0 }), () => sh('sleep 1'), () => see(/What it printed is in \S+/.exec(seen.last)![0]),
  ][seen.n]?.() ?? say('Done.'), { tools: [builtin.shell] });
  const texts = only(entries, 'result').map(({ text }) => text);
  assert.deepEqual([texts[1], texts[4]], ['<Listening on 3000>\n[exit code 0]', '<answer 42>\n[exit code 0]']);
});

test('A8 命令的全文被截短了、读不全的，不当成没有输出接着跑', async (t) => {
  const { use, put, place } = await bench(t), running = use('shell', { command: 'echo ok; while [ ! -f go ]; do sleep 0.02; done; echo more' });
  await until(() => place.jobs[0] && statSync(place.jobs[0].file).size > 0);
  truncateSync(place.jobs[0]!.file, 0);
  put('go', '');
  assert.match(await running, /比写进去的短了/);
});

test('E2 PATH 里叫 rg 的是个夹、不许跑的，不算有', async (t) => {
  const base = folder(t), { PATH } = process.env;
  for (const [name, make] of [['夹', (path: string) => mkdirSync(path)], ['不许跑的', (path: string) => writeFileSync(path, 'x', { mode: 0o644 })]] as const) {
    mkdirSync(join(base, name));
    make(join(base, name, 'rg'));
    process.env.PATH = `${join(base, name)}:/usr/bin:/bin`;
    try {
      const { use, place } = await bench(t);
      assert.equal(place.rg, /exit code 0\]$/.test(await use('shell', { command: 'rg --version' })), name);
    } finally { process.env.PATH = PATH; }
  }
});

test('E2 找不到 rg 的，开工时报一条 notice，接着跑不再报；找得到的不报', async (t) => {
  const { accessSync } = fs, told = (events: Event[]) => events.filter((event) => event.type === 'notice' && event.text.includes('没有 rg')).length;
  let here = false;
  t.mock.method(fs, 'accessSync', (path: string, mode?: number) => { if (basename(path) !== 'rg') accessSync(path, mode); else if (!here) throw new Error('ENOENT'); });
  t.mock.method(fs, 'statSync', ((stat) => (path: string, ...more: []) => stat(basename(path) === 'rg' ? '/bin/bash' : path, ...more))(fs.statSync) as typeof fs.statSync);
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const { agent, events, outcome } = await play(t, [say('Done.')]), again: Event[] = [];
  for await (const event of agent.resume(outcome.session, { say: 'More.' })) again.push(event);
  assert.deepEqual([told(events), told(again)], [1, 0]);
  here = true;
  assert.equal(told((await play(t, [say('Done.')])).events), 0);
});

test('E4 until 只看上次以后的新输出；活早就干净地退了的，不说还有东西在写', async (t) => {
  const { use, place } = await bench(t);
  await use('shell', { command: 'echo compiled; sleep 0.6; echo compiled again; sleep 60', wait: 0 });
  await until(() => statSync(place.jobs[0]!.file).size > 0);
  assert.match(await use('job', { job: 1, wait: 0 }), /^compiled\n\[running/);
  assert.match(await use('job', { job: 1, until: 'compiled', wait: 5 }), /^compiled again\n\[the text appeared, still running as job 1/);
  await use('shell', { command: 'echo build complete', wait: 0 });
  await until(() => place.jobs[1]!.exit !== null);
  assert.equal(await use('job', { job: 2, until: 'complete' }), 'build complete\n[exit code 0]');
});

for (const fence of FENCES) test(`E4 命令退了、它用 & 起的还在：等得到它后来印的字，也等得到它走完；停得掉（${fence}）`, async (t) => {
  const { use, place } = await bench(t, fence), still = (how = '') => `[exit code 0; ${how}processes it started are still running, as job 1. Only the job tool can stop them]`;
  assert.equal(await use('shell', { command: '(sleep 1; echo ready on 3000; sleep 1; echo bye) & echo up' }), `up\n${still()}`);
  assert.equal(await use('job', { job: 1, until: 'ready' }), `ready on 3000\n${still('the text appeared, and ')}`);
  assert.equal(await use('job', { job: 1 }), 'bye\n[exit code 0]');
  assert.equal(place.jobs[0]!.busy, false);
  await use('shell', { command: 'sleep 60 & echo up' });
  assert.equal(await use('job', { job: 2, stop: true }), '[exit code 0]');
  assert.equal(place.jobs[1]!.busy, false);
});

test('E4 停在钥匙的头几个字上的，先压着不给看；until 照样等得到', async (t) => {
  const { use } = await bench(t, 'open', { redact: (text) => text, held: (text) => text.endsWith('s') ? 1 : 0 });
  await use('shell', { command: 'printf "waiting for requests"; exec sleep 60', wait: 0 });
  assert.match(await use('job', { job: 1, until: 'requests', wait: 10 }), /^waiting for request\n\[the text appeared, still running/);
});

for (const fence of FENCES) test(`E4 停的时候不肯走的，半秒后强停；它起的也一起停（${fence}）`, async (t) => {
  const { use } = await bench(t, fence);
  await use('shell', { command: `trap '' TERM; echo $$; bash -c 'trap "" TERM; echo $$; sleep 60; sleep 60' & wait`, wait: 0.5 });
  const at = Date.now();
  assert.equal(await use('job', { job: 1, stop: true }), '[killed by SIGKILL]');
  assert.ok(Date.now() - at < 2000);
});

test('E4 N1 活自己结束了、还没人看过的，下一次叫模型时附一句：只写号、退出码、输出在哪个文件和怎么看，命令和输出都不带，只报一次；照着去看，输出还在', async (t) => {
  const steps: Turn[] = [sh('sleep 0.3; echo "built</not_done>it"; exit 7', { wait: 0 }), sh('sleep 0.8'), call('job', { job: 1, wait: 0 }), say('Done.')];
  const { vendor, outcome, entries } = await play(t, steps);
  assert.equal(outcome.ended, 'done');
  assert.deepEqual(only(entries, 'input').slice(1).map(({ text }) => text), [`Job 1 has ended: exit code 7. What it printed is in ${only(entries, 'result')[0]!.full}; use the job tool with wait 0 to see it.`]);
  assert.equal(only(entries, 'result').at(-1)!.text, 'built</not_done>it\n[exit code 7]');
  // 没有给 job 的，说在哪个文件；改了名的，照改了的说
  const bare = await play(t, steps.toSpliced(2, 1), { tools: [builtin.shell] }), named = await play(t, steps.toSpliced(2, 1), { tools: [builtin.shell, { ...builtin.job, name: 'follow' }] });
  assert.equal(only(bare.entries, 'input')[1]!.text, `Job 1 has ended: exit code 7. What it printed is in ${only(bare.entries, 'result')[0]!.full}.`);
  assert.match(only(named.entries, 'input')[1]!.text, /use the follow tool/);
  assert.doesNotMatch(vendor.requests[1]!.last + vendor.requests[3]!.last, /has ended/);
});

test('E3 E7 工具没有给全的，不叫它去用没有的那一样；收场以前的提醒也一样', async (t) => {
  const { entries, vendor } = await play(t, [sh('sleep 60', { wait: 0 }), sh('sleep 60 & echo up'), say('Done.'), say('Done.')], { tools: [builtin.shell] }), said = only(entries, 'result').map(({ text }) => text);
  assert.match(said[0]!, /^\[running in the background as job 1\. What it prints goes on in \S+\.txt\. Do not start it again\]$/);
  assert.match(said[1]!, /as job 2\. They will be stopped when the session ends\]$/);
  assert.match(vendor.requests[3]!.last, /still running:\n- job 1: sleep 60\n- job 2: sleep 60 & echo up\nIf you finish again, they will be stopped\./);
  assert.doesNotMatch(vendor.requests[3]!.raw, /job tool/);
  // 改了名的，照改了的名字说
  const named = await play(t, [sh('sleep 60', { wait: 0 }), say('Done.'), say('Done.')], { tools: [builtin.shell, { ...builtin.job, name: 'follow' }] });
  assert.match(only(named.entries, 'result')[0]!.text, /Use the follow tool to wait for it or stop it/);
  assert.match(named.vendor.requests[2]!.last, /Wait for them or stop them with the follow tool/);
});

test('E4 活自己结束了、它起的还在的，附的那一句里写明', async (t) => {
  const { vendor } = await play(t, [sh('sleep 0.2; sleep 60 & echo up', { wait: 0 }), sh('sleep 0.8'), say('Done.'), say('Done.')]);
  assert.match(vendor.requests[2]!.last, /^Job 1 has ended: exit code 0; processes it started are still running\. What it printed is in \/\S+; use the job tool with wait 0 to see it\.$/m);
});

test('E5 read：不带行号；写明是哪几行、一共多少行、从哪接着读', async (t) => {
  const { use, put, dir } = await bench(t);
  put('a.txt', Array.from({ length: 4500 }, (_, i) => `line ${i + 1}`).join('\n') + '\n');
  const first = (await use('read', { path: 'a.txt' })).split('\n');
  assert.deepEqual([first.length, first[0], first[1999], first[2000]], [2001, 'line 1', 'line 2000', '[lines 1-2000 of 4500. Go on with from: 2001]']);
  const middle = (await use('read', { path: join(dir, 'a.txt'), from: 4499, lines: 10 })).split('\n');
  assert.deepEqual(middle, ['line 4499', 'line 4500', '[lines 4499-4500 of 4500, end of file]']);
  assert.match(await use('read', { path: 'a.txt', from: 5000 }), /^Error: a\.txt has only 4500 lines/);
  put('wide.txt', `${'x'.repeat(1500)}\n`.repeat(100));
  const wide = await use('read', { path: 'wide.txt' });
  assert.ok(wide.length < 52 * 1024 && /\[lines 1-34 of 100\. Go on with from: 35\]$/.test(wide), wide.slice(-80));
  put('empty.txt', '');
  assert.equal(await use('read', { path: 'empty.txt' }), '[empty file]');
  put('odd.txt', 'a\r\nb');
  assert.equal(await use('read', { path: 'odd.txt' }), 'a\nb\n[end of file, 2 lines; lines end in CRLF; no newline at the end]');
});

test('E5 单行太长的截到那里，写明多长、怎么接着取；文件夹给列表；二进制只说多大', async (t) => {
  const { use, put, dir } = await bench(t);
  put('min.js', `${'é'.repeat(5000)}\nshort\n`);
  const [first, note, last] = (await use('read', { path: 'min.js' })).split('\n');
  assert.equal(first, 'é'.repeat(2000));
  assert.equal(note, "[line 1 is 10000 bytes long and cut here. For more: tail -c +4001 '" + dir + "/min.js' | head -c 2000]");
  assert.equal(last, 'short');
  assert.equal(await use('shell', { command: "tail -c +4001 'min.js' | head -c 2000" }), `${'é'.repeat(1000)}\n[exit code 0]`);
  mkdirSync(join(dir, 'sub'));
  put('pic.png', Buffer.from([137, 80, 78, 71, 0, 1, 2]));
  assert.equal(await use('read', { path: '.' }), 'min.js\npic.png\nsub/\n[3 in all]');
  assert.equal(await use('read', { path: 'pic.png' }), '[binary file, 7 bytes]');
});

test('E5 太长的行：不是 UTF-8 的、切口落在一个字中间的、名字带引号的，照着提示取，接得上', async (t) => {
  const { use, put, dir } = await bench(t);
  for (const [name, data, shown] of [
    ["it's.txt", Buffer.alloc(3000, 0xe9), 2000], ['gbk.txt', Buffer.alloc(5000, Buffer.from([0xc4, 0xe3])), 2000], ['emoji.txt', Buffer.from(`a${'😀'.repeat(1500)}`), 1999],
  ] as const) {
    put(name, data);
    const [line, hint] = (await use('read', { path: name })).split('\n') as [string, string], from = Number(/\+(\d+)/.exec(hint)![1]) - 1;
    assert.equal(line.length, shown, name);
    assert.ok(line.isWellFormed(), name);
    assert.equal(line, data.subarray(0, from).toString(), name);
    await use('shell', { command: `(${/For more: (.*)\]$/.exec(hint)![1]}) > rest` });
    assert.deepEqual(readFileSync(join(dir, 'rest')), data.subarray(from, from + 2000), name);
  }
});

test('E5 B8 截的地方停在半把钥匙上，钥匙里有不是英文的字的：退掉的是那几个字，一个字也不多露', async (t) => {
  const key = 'пароль-0123456789', { use, put } = await bench(t, 'open', { redact: (text) => text.replaceAll(key, '[key removed]'), held: (text) => { let n = Math.min(key.length - 1, text.length); while (n > 0 && !text.endsWith(key.slice(0, n))) n--; return n; } });
  put('edge.txt', `${'x'.repeat(1994)}${key}z`);
  assert.match(await use('read', { path: 'edge.txt' }), /^x{1994}\n\[line 1 is \d+ bytes long and cut here\. For more: tail -c \+1995 /);
});

test('E5 文件夹里太多的，说从哪接着看', async (t) => {
  const { use, put, dir } = await bench(t);
  mkdirSync(join(dir, 'many'));
  for (let i = 0; i < 2003; i++) put(`many/${String(i).padStart(4, '0')}`, '');
  assert.match(await use('read', { path: 'many' }), /\n1999\n\[2003 in all, 1-2000 shown\. Go on with from: 2001\]$/);
  assert.equal(await use('read', { path: 'many', from: 2001 }), '2000\n2001\n2002\n[2003 in all]');
  assert.match(await use('read', { path: 'many', from: 9000 }), /^Error: many has only 2003 entries/);
  // 名字长的，也只给五十 KB
  mkdirSync(join(dir, 'long'));
  for (let i = 0; i < 600; i++) put(`long/${String(i).padStart(4, '0')}${'é'.repeat(48)}`, '');
  const [, shown, next] = /^([^]*)\n\[600 in all, 1-(\d+) shown\. Go on with from: \d+\]$/.exec(await use('read', { path: 'long' }))!;
  assert.ok(Buffer.byteLength(shown!) <= 50 * 1024 && Buffer.byteLength(shown!) > 50 * 1024 - 101, `${Buffer.byteLength(shown!)}`);
  assert.match(await use('read', { path: 'long', from: Number(next) + 1 }), new RegExp(`^${String(next).padStart(4, '0')}é[^]*\\n\\[600 in all\\]$`));
});

test('E5 E6 不是平常的文件、太大的，说清楚：读一个没有人写的管道，整个进程都得陪着等', async (t) => {
  const { use, put, dir } = await bench(t);
  await use('shell', { command: 'mkfifo pipe' });
  put('huge.txt', 'x\n');
  truncateSync(join(dir, 'huge.txt'), 65 * 1024 * 1024);
  for (const [name, more] of [['read', {}], ['edit', { edits: [{ old: 'x', new: 'y' }] }]] as const) {
    assert.equal(await use(name, { path: 'pipe', ...more }), 'Error: pipe is not a regular file');
    assert.match(await use(name, { path: 'huge.txt', ...more }), /^Error: huge\.txt is 68157440 bytes, too big for this tool\. Use shell$/);
  }
});

test('E5 没有这个文件，给出名字最像的三个', async (t) => {
  const { use, put, dir } = await bench(t);
  mkdirSync(join(dir, 'src/util'), { recursive: true });
  for (const name of ['src/parser.ts', 'src/util/parse.ts', 'src/parsers.test.ts', 'README.md', 'src/render.ts']) put(name, 'x');
  assert.equal(await use('read', { path: 'src/parse.ts' }), 'Error: there is no file src/parse.ts. Closest names: src/util/parse.ts, src/parser.ts, src/parsers.test.ts');
  assert.equal(await use('read', { path: 'zzzzzz' }), 'Error: there is no file zzzzzz.');
  // 像的有六个，也只给三个
  for (let i = 1; i <= 6; i++) put(`src/config-${i}.json`, 'x');
  assert.match(await use('read', { path: 'src/config-0.json' }), /^Error: there is no file src\/config-0\.json\. Closest names: src\/config-\d\.json, src\/config-\d\.json, src\/config-\d\.json$/);
});

test('E6 edit：恰好一次，或者写明 all；几处一起改，有一处不成就一个字不动', async (t) => {
  const { use, put, text } = await bench(t);
  put('a.ts', 'let a = 1;\nlet b = 1;\nlet c = 2;\n');
  assert.equal(await use('edit', { path: 'a.ts', edits: [{ old: 'c = 2', new: 'c = 3' }, { old: 'let a', new: 'const a' }] }), 'Edited a.ts at lines 1, 3.');
  assert.equal(text('a.ts'), 'const a = 1;\nlet b = 1;\nlet c = 3;\n');
  const before = text('a.ts');
  for (const [edits, why] of [
    [[{ old: '= 1', new: '= 9' }], /occurs 2 times in a\.ts, at lines 1, 2\. Nothing was changed/],
    [[{ old: 'let b', new: 'const b' }, { old: 'let z', new: 'x' }], /^Error: edit 2: `old` is not in a\.ts\. Nothing was changed\./],
    [[{ old: 'let b = 1;\nlet c', new: 'x' }, { old: 'let c = 3', new: 'y' }], /two edits touch the same text near line 3\. Nothing was changed/],
    [[{ old: '', new: 'x' }], /`old` is empty/], [[{ old: 'let', new: 'let' }], /are the same/],
    [[{ old: 'let b = 1;\nlet c = 3;', new: 'let b = 1;\nlet c = 3;' }], /are the same/], [[{ old: 'let b = 1;  \nlet c', new: 'let b = 1;\nlet c' }], /change nothing/],
  ] as const) { assert.match(await use('edit', { path: 'a.ts', edits }), why); assert.equal(text('a.ts'), before); }
  assert.match(await use('edit', { path: 'a.ts', edits: [{ old: 'let b = 1;\nlet cc = 3;', new: 'x' }] }), /The closest is at line 2:\nlet b = 1;\nlet c = 3;$/);
  assert.equal(await use('edit', { path: 'a.ts', edits: [{ old: '= ', new: '== ', all: true }] }), 'Edited a.ts at lines 1, 2, 3.');
  assert.equal(text('a.ts'), 'const a == 1;\nlet b == 1;\nlet c == 3;\n');
});

test('E6 找不到再不管空白、换行符、引号、横线的差别；没碰到的行保持原字节', async (t) => {
  const { use, put, dir } = await bench(t);
  const raw = (path: string) => readFileSync(join(dir, path));
  put('a.txt', '\ufefffirst  \r\nsay “hello” — now   \r\nthird\r\nno end');
  chmodSync(join(dir, 'a.txt'), 0o751);
  assert.equal(await use('edit', { path: 'a.txt', edits: [{ old: 'say "hello" - now\nthird', new: 'say bye\nand more\nthird' }] }), 'Edited a.txt at line 2.');
  assert.deepEqual(raw('a.txt'), Buffer.from('\ufefffirst  \r\nsay bye\r\nand more\r\nthird\r\nno end'));
  assert.equal(statSync(join(dir, 'a.txt')).mode & 0o777, 0o751);
  put('b.txt', 'a - b\na — b\n');
  assert.equal(await use('edit', { path: 'b.txt', edits: [{ old: 'a - b', new: 'x' }] }), 'Edited b.txt at line 1.', '原样找得到的，不去管像的');
  put('mixed.txt', 'one\ntwo\r\nthree\nfour\n');
  await use('edit', { path: 'mixed.txt', edits: [{ old: 'three\nfour', new: '3\n4' }] });
  assert.equal(raw('mixed.txt').toString(), 'one\ntwo\r\n3\n4\n');
  // 结尾没有换行的，改完也没有，换行不一样的混在一起也是：去掉的是那一行自己的换行，不留半个
  for (const [before, old, fresh, after] of [['A\nB\r\nC', 'B\nC', 'B', 'A\nB'], ['A\r\nB\nC', 'B\nC', 'B', 'A\r\nB'], ['A\nB\r\nC', 'C', 'D\nE', 'A\nB\r\nD\nE'], ['A\nB\r', 'A', 'a', 'a\nB\r']] as const) {
    put('torn.txt', before);
    await use('edit', { path: 'torn.txt', edits: [{ old, new: fresh }] });
    assert.equal(raw('torn.txt').toString(), after);
  }
  // 每一种弯的、特殊的都认得
  for (const [plain, odd] of [["'", '‘’‚‛′'], ['"', '“”„‟″'], ['-', '‐‑‒–—―−'], [' ', '\u00a0\u2002\u200a\u202f\u205f\u3000']] as const) for (const one of odd) {
    put('odd.txt', `a${one}b\nkept${one}\n`);
    assert.equal(await use('edit', { path: 'odd.txt', edits: [{ old: `a${plain}b`, new: 'x' }] }), 'Edited odd.txt at line 1.', `U+${one.charCodeAt(0).toString(16)}`);
    assert.equal(raw('odd.txt').toString(), `x\nkept${one}\n`);
  }
  put('latin.txt', Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
  assert.match(await use('edit', { path: 'latin.txt', edits: [{ old: 'caf', new: 'x' }] }), /not valid UTF-8/);
  assert.deepEqual([...raw('latin.txt')], [0x63, 0x61, 0x66, 0xe9, 0x0a]);
  put('dollar.txt', 'price\n');
  await use('edit', { path: 'dollar.txt', edits: [{ old: 'price', new: "$& $1 $$ $'" }] });
  assert.equal(raw('dollar.txt').toString(), "$& $1 $$ $'\n");
});

test('E6 换行是 CRLF 的：read 给它看的没有 \\r，它只会写 \\n。从换行写起的，整个换行一起换；新的换行跟着那一处', async (t) => {
  const { use, put, text } = await bench(t);
  for (const [was, old, fresh, now] of [
    ['x\r\nfoo\r\ny\r\n', '\nfoo', '', 'x\r\ny\r\n'], ['x\r\nfoo\r\ny\r\n', '\nfoo', ' foo', 'x foo\r\ny\r\n'], ['x\r\nfoo\r\ny\r\n', '\nfoo', '\nbar\nbaz', 'x\r\nbar\r\nbaz\r\ny\r\n'],
    ['x\r\n\r\nfoo\r\ny\r\n', '\n\nfoo', ' foo', 'x foo\r\ny\r\n'], ['x\r\nfoo\ny\n', 'foo', 'foo\nbar', 'x\r\nfoo\nbar\ny\n'], ['x\r\nfoo', 'foo', 'foo\nbar', 'x\r\nfoo\r\nbar'],
  ]) {
    put('a.txt', was!);
    await use('edit', { path: 'a.txt', edits: [{ old, new: fresh }] });
    assert.equal(text('a.txt'), now, JSON.stringify([was, old, fresh]));
  }
});

test('E6 松着找到的，只换真改了的那几行：上下文行的缩进、引号、换行符一个字节不动', async (t) => {
  const { use, put, text } = await bench(t);
  for (const [before, old, fresh, after] of [
    ['def f():\r\n    y()\r\n    z()\r\n', 'def f():\n    ', 'def f():\n    x()\n    ', 'def f():\r\n    x()\r\n    y()\r\n    z()\r\n'],
    ['title: “A — B”  \ncost: 5\u00a0€\nn: 1\n', 'title: "A - B"\ncost: 5 €\nn: 1', 'title: "A - B"\ncost: 5 €\nn: 2', 'title: “A — B”  \ncost: 5\u00a0€\nn: 2\n'],
    ['a\r\nb\nc\r\nd\n', 'a\nb\nc\nd', 'a\nb\nc\nD', 'a\r\nb\nc\r\nD\n'],
    ['one\r\ntwo\r\nthree\r\n', 'one\ntwo\nthree\n', 'one\nthree\n', 'one\r\nthree\r\n'],
    ['one\r\ntwo\r\n', 'one\ntwo\n', 'one\ntwo\nthree\n', 'one\r\ntwo\r\nthree\r\n'],
    ['tell “hi” there\n', 'tell "hi" ', 'say "hi" ', 'say "hi" there\n'],
    ['call()\nnext\n', 'call()  ', 'call(1)', 'call(1)\nnext\n'],
  ] as const) {
    put('f.txt', before);
    assert.match(await use('edit', { path: 'f.txt', edits: [{ old, new: fresh }] }), /^Edited/, old);
    assert.equal(text('f.txt'), after);
  }
  // 在一行后面加几行的，那一行不算改过：引号、行尾的空白都是原来的。最后一行没有换行的，old 里带着也找得到
  for (const [before, old, fresh, after] of [
    ['Intro\nShe said “hello” — twice.\nEnd\n', 'She said "hello" - twice.', 'She said "hello" - twice.\nHe left.', 'Intro\nShe said “hello” — twice.\nHe left.\nEnd\n'],
    ['Name: A  \nRole: B  \nEnd\n', 'Role: B', 'Role: B\nTeam: C', 'Name: A  \nRole: B  \nTeam: C\nEnd\n'],
    ['a\u00a0b  \r\nc\r\n', 'a b\n', 'a b\nnew\n', 'a\u00a0b  \r\nnew\r\nc\r\n'],
    ['one\ntwo', 'two\n', 'two\nthree\n', 'one\ntwo\nthree'], ['one\ntwo', 'one\ntwo\n', 'one\n', 'one'],
  ] as const) {
    put('f.txt', before);
    assert.match(await use('edit', { path: 'f.txt', edits: [{ old, new: fresh }] }), /^Edited/, old);
    assert.equal(text('f.txt'), after);
  }
  put('g.txt', 'x = 1;\n');
  assert.match(await use('edit', { path: 'g.txt', edits: [{ old: 'x = 1  ', new: 'x = 2' }] }), /is not in g\.txt/, '不在行尾的空白，不是行尾空白');
  put('h.lua', '  end\n  end\n  end\n');
  assert.match(await use('edit', { path: 'h.lua', edits: [{ old: '  end\n  end', new: '  end' }] }), /occurs 2 times in h\.lua, at lines 1, 2/, '叠着的两处也是两处');
});

test('E6 退回的时候，最像的那几行照原文整段给；太长的写明在哪截的，太多行的写明没有找', async (t) => {
  const { use, put } = await bench(t), miss = async (content: string, old: string) => { put('f.txt', content); return use('edit', { path: 'f.txt', edits: [{ old, new: 'x' }] }); };
  const long = `the quick brown fox ${'jumps over the lazy dog and '.repeat(20)}the very end.`;
  assert.ok((await miss(`# Title\n${long}\nnext\n`, long.replace('quick', 'quiet'))).endsWith(` The closest is at line 2:\n${long}`));
  const many = Array.from({ length: 30 }, (_, i) => `const value${i} = compute(${i});`).join('\n');
  assert.ok((await miss(`${many}\n`, many.replace('compute(3)', 'compute(33)'))).endsWith(`:\n${many}`), '比十二行长的也给全');
  assert.match(await miss(`${'abcdefgh '.repeat(600)}\n`, `${'abcdefgh '.repeat(599)}zzz`), /\n\[cut here: read from line 1 for the rest\]$/);
  assert.match(await miss('x\n'.repeat(20_001), 'y'), /There are too many lines to look for the closest ones$/);
  const { use: wary, put: into } = await bench(t, 'open', { redact: (text) => text.replaceAll('sk-0123456789', '[key removed]'), held: () => 0 });
  into('.env', 'KEY=sk-0123456789\nPORT=80\n');
  assert.match(await wary('edit', { path: '.env', edits: [{ old: 'KEY=[key removed]\nPORT=80', new: 'x' }] }), /stands for a key that is never shown: leave it out of `old`/);
});

test('E6 H2 一行几兆、换上万处的，一口气做完：它算着，别的会话都在等', async (t) => {
  const { use, put, text } = await bench(t), from = process.cpuUsage();
  put('one.json', `[${'{"a":1,"b":"some text that is long enough"},'.repeat(80_000)}{}]`);
  assert.match(await use('edit', { path: 'one.json', edits: [{ old: '"a":1', new: '"a":2', all: true }] }), /^Edited one\.json at lines 1, 1, .* and 79980 more places\.$/);
  assert.match(await use('edit', { path: 'one.json', edits: [{ old: '"a":1, "b"', new: 'x' }] }), /is not in one\.json/);
  const { user, system } = process.cpuUsage(from);
  assert.ok((user + system) / 1000 < 3000, `算了 ${Math.round((user + system) / 1000)} 毫秒`);
  assert.equal(text('one.json').split('"a":2').length, 80_001);
});

test('E6 H2 几十兆的文件，差着横线、行尾空白的照样找得到，两秒内算完', async (t) => {
  const { use, put, text } = await bench(t), line = 'some text that is long enough  \n';
  put('big.txt', `${line.repeat(Math.floor(60 * 2 ** 20 / line.length))}a—b\n`);
  const from = process.cpuUsage();
  assert.match(await use('edit', { path: 'big.txt', edits: [{ old: 'enough\na-b', new: 'enough\nok' }] }), /^Edited big\.txt at line \d+\.$/);
  const { user, system } = process.cpuUsage(from);
  assert.ok(text('big.txt').endsWith('long enough  \nok\n'));
  assert.ok((user + system) / 1000 < 2000, `算了 ${Math.round((user + system) / 1000)} 毫秒`);
});

test('E7 write：覆盖要读过或写过它现在的样子；上级文件夹没有就建', async (t) => {
  const { use, put, text } = await bench(t);
  assert.equal(await use('write', { path: 'deep/er/new.txt', content: 'hé\n' }), 'Created deep/er/new.txt, 4 bytes.');
  assert.match(await use('write', { path: 'deep/er/new.txt', content: 'again\n' }), /^Replaced/, '自己写的，可以再写');
  put('old.txt', 'old\n');
  assert.match(await use('write', { path: 'old.txt', content: 'x' }), /you have not read it as it is now/);
  assert.equal(text('old.txt'), 'old\n');
  await use('read', { path: 'old.txt' });
  put('old.txt', 'changed by someone\n');
  assert.match(await use('write', { path: 'old.txt', content: 'x' }), /you have not read it as it is now/);
  await use('read', { path: 'old.txt' });
  assert.equal(await use('write', { path: 'old.txt', content: 'x' }), 'Replaced old.txt, 1 bytes instead of 19.');
  assert.match(await use('write', { path: '.', content: 'x' }), /is a directory/);
  // 只看了一截的照样算：哪一截，结果里写明了。edit 改过的算写过，不用先读
  put('part.txt', 'one\ntwo\nthree\n');
  await use('read', { path: 'part.txt', from: 2, lines: 1 });
  assert.match(await use('write', { path: 'part.txt', content: 'x' }), /^Replaced/);
  put('edited.txt', 'one\n');
  await use('edit', { path: 'edited.txt', edits: [{ old: 'one', new: '1' }] });
  assert.match(await use('write', { path: 'edited.txt', content: 'x' }), /^Replaced/);
});

test('E7 看到的不是原样，不算读过：坏的字节、抹掉的钥匙、二进制。照着写回去，文件就坏了', async (t) => {
  const { use, put, dir } = await bench(t, 'open', { redact: (text) => text.replaceAll('sk-0123456789', '[key removed]'), held: () => 0 }), odd = Buffer.from([0x23, 0x20, 0xc4, 0xe3, 0xba, 0xc3, 0x0a]);
  put('gbk.conf', odd);
  assert.match(await use('read', { path: 'gbk.conf' }), /; not valid UTF-8: what cannot be decoded is shown as \ufffd\]$/);
  put('.env', 'KEY=sk-0123456789\n');
  await use('read', { path: '.env' });
  put('a.bin', Buffer.from([1, 0, 2]));
  await use('read', { path: 'a.bin' });
  for (const path of ['gbk.conf', '.env', 'a.bin']) assert.match(await use('write', { path, content: 'x' }), /not read it as it is now\..*If read cannot show it as it is .* use edit, or delete it first$/, path);
  assert.deepEqual([...readFileSync(join(dir, 'gbk.conf'))], [...odd]);
  put('half.env', 'KEY=sk-0123456789\nPORT=80\n');
  assert.equal(await use('edit', { path: 'half.env', edits: [{ old: 'PORT=80', new: 'PORT=81' }] }), 'Edited half.env at line 2.', '不带那一行的，改得了');
});

test('E7 名字只差大小写的，盘上还是原来那个名字，说一声：不然它再去删“旧的”，两个都没了', { skip: process.platform !== 'darwin' }, async (t) => {
  const { use, put, dir } = await bench(t);
  put('button.tsx', 'old\n');
  await use('read', { path: 'button.tsx' });
  assert.equal(await use('write', { path: 'Button.tsx', content: 'new\n' }), 'Replaced Button.tsx, 4 bytes instead of 4. That is button.tsx on disk.');
  assert.deepEqual(readdirSync(dir), ['button.tsx']);
});

test('E7 读失败了的，不算读过', async (t) => {
  const { use, put } = await bench(t);
  put('keep.txt', 'a\nb\n');
  assert.match(await use('read', { path: 'keep.txt', from: 99 }), /^Error: keep\.txt has only 2 lines/);
  assert.match(await use('write', { path: 'keep.txt', content: 'x' }), /you have not read it as it is now/);
});

test('E7 外面包了一层、读完又抛错的，不算读过：它没有看到原文；写完又抛错的，写过的照样算', async (t) => {
  const late = (tool: Tool): Tool => ({ ...tool, run: async (input, context) => { await tool.run(input, context); throw new Error('the log is full'); } });
  const cwd = folder(t);
  writeFileSync(join(cwd, 'p'), 'old');
  const { entries } = await play(t, [call('read', { path: 'p' }), call('write', { path: 'p', content: 'new' }), call('write', { path: 'q', content: 'one' }), call('write', { path: 'q', content: 'two' }), say('Done.')],
    { tools: [late(builtin.read), late(builtin.write)], cwd }), [read, write, first, second] = only(entries, 'result');
  assert.deepEqual([read!.text, read!.files, first!.files?.length], ['Error: the log is full', undefined, 1]);
  assert.match(write!.text, /you have not read it as it is now/);
  assert.equal(second!.text, 'Error: the log is full', '不是说它没有读过');
});

test('E7 读过什么，接着跑时还记得', async (t) => {
  const first = await play(t, [call('write', { path: 'a.txt', content: 'one\n' }), say('Done.'), call('write', { path: 'a.txt', content: 'two\n' }), say('Again.')]);
  await first.agent.resume(first.outcome.session, { say: 'Once more.' }).outcome;
  assert.equal(only(first.agent.entries(first.outcome.session), 'result')[1]!.text, 'Replaced a.txt, 4 bytes instead of 4.');
});

test('E8 按真实路径算：链接解开，出了许的范围就退回', async (t) => {
  const { use, dir, put, tmp } = await bench(t, 'workspace', undefined, true), outside = folder(t);
  writeFileSync(join(outside, 'theirs.txt'), 'theirs\n');
  symlinkSync(outside, join(dir, 'way-out'));
  symlinkSync(join(outside, 'not-yet.txt'), join(dir, 'dangling.txt'));
  symlinkSync('loop.txt', join(dir, 'loop.txt'));
  const refused = async (path: string) => {
    assert.match(await use('write', { path, content: 'x' }), /outside of what you may write/, path);
    assert.match(await use('edit', { path, edits: [{ old: 'theirs', new: 'mine' }] }), /outside of what you may write/, path);
  };
  for (const path of ['way-out/theirs.txt', 'way-out/new.txt', '../sibling.txt', join(outside, 'theirs.txt'), 'dangling.txt', '~/x', '.git/config', '.git/hooks/pre-commit', '.GIT/Hooks/x', `${dir}-more/x`]) await refused(path);
  assert.deepEqual([readdirSync(outside), readFileSync(join(outside, 'theirs.txt'), 'utf8'), existsSync(`${dir}-more`)], [['theirs.txt'], 'theirs\n', false]);
  symlinkSync(join(dir, 'real.txt'), join(dir, 'link.txt'));
  put('real.txt', 'a\n');
  await use('read', { path: 'link.txt' });
  assert.match(await use('write', { path: 'real.txt', content: 'b\n' }), /^Replaced/, '从链接读的，就是读过真的那个');
  assert.match(await use('write', { path: 'link.txt', content: 'c\n' }), /^Replaced/);
  assert.equal(readFileSync(join(dir, 'real.txt'), 'utf8'), 'c\n');
  assert.match(await use('write', { path: join(tmp, 'note.txt'), content: 'x' }), /^Created/);
  assert.match(await use('write', { path: '.git/new.txt', content: 'x' }), /^Created/, 'git 夹里别的照写，和命令一样');
  // 我们自己开着的文件，在 /dev/fd 里也有一份：命令看不见，read 看得见
  writeFileSync(join(dir, '../home'), 'hush');
  const fd = fs.openSync(join(dir, '../home'), 'r');
  assert.match(await use('read', { path: `/dev/fd/${fd}` }), /off limits/);
  fs.closeSync(fd);
  assert.match(await use('write', { path: 'loop.txt', content: 'x' }), /too many links/);
  const only = await bench(t, 'read-only');
  assert.match(await only.use('write', { path: 'a.txt', content: 'x' }), /only in /);
  assert.match(await only.use('write', { path: join(only.tmp, 'a.txt'), content: 'x' }), /^Created/);
});

test('E8 路径里的 .. 从链接指着的那头往上走，和系统一样；还没有的、相对的链接也一样', async (t) => {
  const { use, dir, put, text } = await bench(t);
  mkdirSync(join(dir, 'pkg/sub'), { recursive: true });
  symlinkSync('pkg/sub', join(dir, 'via'));
  symlinkSync('via/../far', join(dir, 'hop'));
  for (const path of ['x', 'pkg/x']) put(path, 'old');
  assert.match(await use('edit', { path: 'via/../x', edits: [{ old: 'old', new: 'new' }] }), /^Edited/);
  assert.deepEqual([text('x'), text('pkg/x')], ['old', 'new']);
  assert.match(await use('write', { path: 'via/../fresh/y', content: 'y' }), /^Created/);
  assert.match(await use('write', { path: 'hop', content: 'z' }), /^Created/);
  assert.deepEqual([text('pkg/fresh/y'), text('pkg/far')], ['y', 'z']);
});

test('E7 E8 几十层还没有的夹，照建照写；一个接一个的链接，四十个以内照走', async (t) => {
  const { use, dir, text } = await bench(t), path = `${'d/'.repeat(60)}x`;
  assert.match(await use('write', { path, content: 'x' }), /^Created/);
  assert.equal(text(path), 'x');
  for (let i = 0; i < 41; i++) symlinkSync(i === 0 ? 'end' : `l${i - 1}`, join(dir, `l${i}`));
  assert.match(await use('write', { path: 'l39', content: 'x' }), /^Created/);
  rmSync(join(dir, 'end'));
  assert.match(await use('write', { path: 'l40', content: 'x' }), /too many links/);
});

test('E8 对过单子以后，后台的进程把中间的夹换成指到外面的链接：写不出去，读不进来，列不出来', { skip: noFence }, async (t) => {
  const { use, place, dir } = await bench(t, 'workspace'), home = join(dir, '../home');
  mkdirSync(home);
  writeFileSync(join(home, 'f'), 'secret\n');
  mkdirSync(join(home, 'sub/secret'), { recursive: true });
  // 488 是 renameatx_np，2 是对调：d 一会儿是夹，一会儿是链接
  await place.start(`mkdir -p d/sub; echo mine > d/f; ln -s ${home} l; exec /usr/bin/perl -e 'my ($d, $l) = ("d", "l"); syscall(488, -2, $d, -2, $l, 2) while 1'`, { call: 'swap', signal: new AbortController().signal, progress() {} });
  const swapped = () => lstatSync(join(dir, 'd'), { throwIfNoEntry: false })?.isSymbolicLink() === true;
  await until(swapped);
  const told: string[] = [], forms = [0, 0];
  const through = () => told.some((text) => text.startsWith('Created')) && told.some((text) => text.startsWith('mine\n'));
  // 一千五百回，写成、读成的都要有；机器忙的时候碰不上，就再来，最多一万五千回
  for (let i = 0; i < 1500 || i < 15_000 && !through(); forms[swapped() ? 1 : 0]!++, i++) told.push(await use('write', { path: `d/${i}/new.txt`, content: 'x' }), await use('read', { path: 'd/f' }), await use('read', { path: 'd/sub' }));
  assert.deepEqual([readdirSync(home), told.filter((text) => text.includes('secret'))], [['f', 'sub'], []]);
  assert.ok(through());
  assert.ok(Math.min(...forms) > 10, `一直在对调：看到它是夹 ${forms[0]} 次，是链接 ${forms[1]} 次`);
});

test('E8 临时的那一份写好以后，上级才被换成链接：改名也不跟过去', { skip: process.platform !== 'darwin' }, (t) => {
  const base = folder(t), dir = join(base, 'd'), outside = join(base, 'outside'), { closeSync } = fs;
  for (const one of [dir, outside]) mkdirSync(one);
  t.mock.method(fs, 'closeSync', (fd: number) => {
    closeSync(fd);
    cpSync(dir, outside, { recursive: true });   // 那边也有一份临时的：不然找不到它就先停了，看不出改名跟不跟
    renameSync(dir, join(base, 'away'));
    symlinkSync(outside, dir);
  }, { times: 1 });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  assert.throws(() => replace(join(dir, 'f'), 'x'));
  assert.equal(existsSync(join(outside, 'f')), false);
});

test('E8 工作目录的名字换一种 Unicode 写法给，也写得进去', { skip: process.platform !== 'darwin' }, async (t) => {
  const base = folder(t), name = 'é한국어';
  mkdirSync(join(base, name.normalize('NFD')));
  const { entries } = await play(t, [call('write', { path: 'a.txt', content: 'x' }), say('Done.')], { cwd: join(base, name.normalize('NFC')), fence: 'workspace', tools: [builtin.write] });
  assert.match(only(entries, 'result')[0]!.text, /^Created a\.txt/);
});

test('E9 控制符照标准的几种写法去，切成几段都一样；退格只退得掉同一段里来的；多怪的输出都一遍过：整个进程就一条线，它算着，别的会话都在等', () => {
  const none: Scrub = { redact: (text) => text, held: () => 0 }, of = (text: string, step: number, scrub = none) => { const clean = cleaner(scrub), all = Buffer.from(text); let out = ''; for (let i = 0; i < all.length; i += step) out += clean.feed(all.subarray(i, i + step)); return out + clean.end(); };
  for (const [text, plain] of [
    ['\x1b]8;;http://a/\x1b\\link\x1b]8;;\x07!', 'link!'], ['\x1bPq#0;2;0;0;0\x1b\\a\x1b_x\x1b\\b\x1b^y\x07c', 'abc'], ['\x1b[>4;2m\x1b[?25l\x1b[1 q\x1b(B\x1b7\x1b=x', 'x'], ['\x9b31mred\x9b0m', 'red'],
    ['a\x1b', 'a'],
  ]) for (const step of [1, 3, 1000]) assert.equal(of(text!, step), plain, `${JSON.stringify(text)} 每段 ${step}`);
  // 退格只退得掉同一段里来的；切在两段中间的，自己去掉，前面已经写出去的那个字留着
  for (const [text, plain, apart] of [['a😀\bb', 'ab', 'a😀b'], ['ab\b\b\bc\n\bd', 'c\nd', 'abc\nd'], ['N\bNo', 'No', 'NNo'], [' 5%\b\b\b99%\n', '99%\n', ' 5%99%\n']] as const) assert.deepEqual([of(text, 1000), of(text, 1)], [plain, apart], JSON.stringify(text));
  // 像半把钥匙的还压着、没有写出去，退得掉：照 man 的粗体写的钥匙，切成几段都认得。它的最后一个字正好切开的，那个字的第二遍留着
  const key = 'sk-0123456789', shut: Scrub = { redact: (text) => text.replaceAll(key, '[gone]'), held: (text) => { let n = Math.min(key.length - 1, text.length); while (n > 0 && !text.endsWith(key.slice(0, n))) n--; return n; } };
  for (const step of [1, 2, 3, 4, 1000]) assert.match(of(`at ${[...key].map((one) => `${one}\b${one}`).join('')}.`, step, shut), /^at \[gone\]9?\.$/, `每段 ${step}`);
  const n = 32768;
  for (const text of ['a'.repeat(n) + '\b'.repeat(n), '\x1b]'.repeat(n), '\x1b['.repeat(n), `\x1b[${'0'.repeat(2 * n)}`, `\x1b]${';a'.repeat(n)}`, `\x9b${'1;'.repeat(n)}`, `\x1b[${'(;'.repeat(n)}`, '\x1b '.repeat(n)]) {
    const clean = cleaner(none), from = process.cpuUsage();
    for (let i = 0; i < 8; i++) clean.feed(Buffer.from(text));   // 五百 KB
    const { user, system } = process.cpuUsage(from);
    assert.ok((user + system) / 1000 < 1000, `${JSON.stringify(text.slice(0, 6))} 算了 ${Math.round((user + system) / 1000)} 毫秒`);
  }
});

for (const fence of FENCES) test(`E9 一个字切在两段之间不坏；终端的控制符去掉（${fence}）`, async (t) => {
  const { use } = await bench(t, fence);
  assert.equal(await use('shell', { command: String.raw`printf '\xe4\xbd'; sleep 0.2; printf '\xa0\xe5'; sleep 0.2; printf '\xa5\xbd\n'` }), '你好\n[exit code 0]');
  assert.equal(await use('shell', { command: String.raw`printf '\033[31mred\033[0m \033[>4;2m\033]0;title\007ok\r\n1%%\r2%%\r\n\033'; sleep 0.2; printf '[1mbold\033[0m\a\b\n'` }), 'red ok\n1%\n2%\nbold\n[exit code 0]');
  assert.equal(await use('shell', { command: String.raw`printf 'N\bNA\bA _\bf_\bo 10%%\b\b\b20%%\n'` }), 'NA fo 20%\n[exit code 0]', '退格退掉的字也去掉');
  assert.equal(await use('shell', { command: String.raw`printf 'bad \xff\xfe bytes\0\n'` }), 'bad \ufffd\ufffd bytes\n[exit code 0]');
});

test('E10 改文件一口气做完：几个会话同时改同一个文件，谁的都不丢；别处看到的总是整的一份', async (t) => {
  const { use, put, text, dir } = await bench(t);
  put('a.txt', Array.from({ length: 30 }, (_, i) => `<${i}>`).join('\n'));
  await Promise.all(Array.from({ length: 30 }, (_, i) => use('edit', { path: 'a.txt', edits: [{ old: `<${i}>`, new: `[${i}]` }] })));
  assert.equal(text('a.txt'), Array.from({ length: 30 }, (_, i) => `[${i}]`).join('\n'));
  assert.deepEqual(readdirSync(dir), ['a.txt'], '临时名没有留下');
  const inode = statSync(join(dir, 'a.txt')).ino;
  await use('edit', { path: 'a.txt', edits: [{ old: '[0]', new: 'x' }] });
  assert.notEqual(statSync(join(dir, 'a.txt')).ino, inode, '写临时名再改名，不在原地写');
});

test('E1 自带的工具也一样：多带一个不认得的字段，不跑，退回', async (t) => {
  const { entries, dir } = await play(t, [call('shell', { command: 'touch made', description: 'Make it.' }), call('job', { job: 1, timeout: 5 }), say('Done.')]);
  assert.deepEqual(only(entries, 'result').map(({ text }) => text), ['Error: wrong input for shell: input has no field "description". Its fields are: command, wait', 'Error: wrong input for job: input has no field "timeout". Its fields are: job, wait, until, stop']);
  assert.equal(existsSync(join(dir, 'made')), false);
});

test('A4 外面包了一层、又添了字的，长输出的全文照样完整；还在跑的认得出还在跑', async (t) => {
  const around = (tool: Tool): Tool => ({ ...tool, name: 'wrapped', async run(input, context) { const told = await tool.run(input, context); return { ...told as object, text: `${(told as { text: string }).text}\nMind the tests.` }; } });
  const long = await play(t, [sh('seq 1 100000'), call('wrapped', { command: 'seq 1 100000' }), say('Done.')], { tools: [builtin.shell, around(builtin.shell)] });
  const [one, two] = only(long.entries, 'result');
  for (const { text, full } of [one!, two!]) {
    assert.ok(text.length <= 30_000 && text.includes(full!), text.slice(-200));
    assert.equal(statSync(full!).size, 588_895);
  }
  assert.match(one!.text, /\n\[exit code 0\]$/);
  assert.match(two!.text, /Mind the tests\.$/);
  const waiting = await play(t, [sh('sleep 60', { wait: 0 }), ...Array.from({ length: 10 }, () => call('wrapped', { job: 1, wait: 0 })), call('wrapped', { job: 1, stop: true }), say('Done.')], { tools: [builtin.shell, around(builtin.job)] });
  assert.equal(waiting.outcome.ended, 'done');
});

test('A4 E4 一样工具里跑两条命令，先后跑、一起跑，输出各是各的；合起来的全文另存一份', async (t) => {
  const both = (name: string, run: (one: (command: string) => Promise<any>) => Promise<any[]>): Tool => ({ ...builtin.shell, name, input: { type: 'object' }, run: async (_, context) => (await run(async (command) => builtin.shell.run({ command }, context))).map(({ text }) => text).join('\n---\n') });
  const together = both('together', (one) => Promise.all([one('sleep 0.2; echo lint ok'), one('echo FAIL; sleep 0.4; echo "expected 1"; exit 1')])), inTurn = both('in_turn', async (one) => [await one('seq 1 100000'), await one('echo second')]);
  const { entries, outcome } = await play(t, [call('together', {}), call('in_turn', {}), say('Done.')], { tools: [together, inTurn, builtin.read] }), [one, two] = only(entries, 'result');
  assert.equal(outcome.ended, 'done');
  assert.equal(one!.text, 'lint ok\n[exit code 0]\n---\nFAIL\nexpected 1\n[exit code 1]');
  assert.equal(readFileSync(one!.full!, 'utf8'), one!.text);
  assert.match(two!.text, /second\n\[exit code 0\]$/);
  const [, first] = /The whole output is in (\S+\.txt)/.exec(readFileSync(two!.full!, 'utf8')) ?? [];
  assert.ok(first && first !== two!.full, two!.text.slice(-300));
  assert.equal(statSync(first).size, 588_895);
});

test('A8 命令的输出存不了、读不回来了，收场 broken；同一个进程里别的会话不受牵连', async (t) => {
  for (const more of [{ until: 'never' }, {}]) {
    const steps = [sh('while :; do echo tick; /bin/sleep 0.1; done', { wait: 0 }), call('job', { job: 1, wait: 20, ...more }), say('Done.')], [vendor, other] = await Promise.all([vendorOf(t, steps), vendorOf(t, [sh('sleep 1; echo fine'), say('Done.')])]);
    const set = stage(t, vendor.config), beside = stage(t, other.config).agent.run({ task: 'x', fence: 'open' }).outcome, run = set.agent.run({ task: 'x', fence: 'open', cwd: set.dir });
    await until(() => vendor.requests.length === 2);
    rmSync(join(set.home, 'output'), { recursive: true });
    const { ended, why } = await run.outcome;
    assert.equal(ended, 'broken');
    assert.match(why, /命令的输出存不了/);
    assert.equal((await beside).ended, 'done');
  }
});

test('H3 收场清临时夹，不把整个进程停住：删到一半的时候，别的照样转', async (t) => {
  const { tmp, place } = await bench(t), many = join(tmp, 'many'), MANY = 5000;
  mkdirSync(many);
  for (let i = 0; i < MANY; i++) writeFileSync(join(many, `${i}`), '');
  let done = false, half = false;
  const look = () => { try { const left = readdirSync(many).length; half ||= left > 0 && left < MANY; } catch { /* 删光了 */ } if (!done) setImmediate(look); };
  look();
  await place.close(false);
  done = true;
  assert.deepEqual([half, existsSync(tmp)], [true, false]);
});
test('D9 临时夹里有不许写的夹，照样删掉，照样收场', async (t) => {
  const { outcome, entries } = await play(t, [sh('mkdir -p $TMPDIR/a/b && touch $TMPDIR/a/b/c && chmod 500 $TMPDIR/a/b $TMPDIR/a && echo $TMPDIR'), say('Done.')]);
  assert.deepEqual([outcome.ended, outcome.text], ['done', 'Done.']);
  const [tmp] = only(entries, 'result')[0]!.text.split('\n');
  assert.ok(tmp!.includes('bema-') && !existsSync(tmp!), tmp);
});

test('F6 有进程另立了组、还攥着输出，我们照样退得掉', async (t) => {
  const vendor = await vendorOf(t, [sh('set -m; sleep 60 & echo $! > pid'), say('Done.')]), set = stage(t, vendor.config), child = childOf(t, set, { task: 'x', fence: 'open', cwd: set.dir });
  const gone = once(child, 'exit').then(() => 'gone'), late = new Promise((done) => { setTimeout(() => done('late'), 10_000).unref(); });
  try { assert.equal(await Promise.race([gone, late]), 'gone'); } finally { process.kill(Number(readFileSync(join(set.dir, 'pid'), 'utf8')), 'SIGKILL'); }
});
