// 命令行（契约“命令行”一节）。真的起一个进程，看它写了什么、怎么退的。
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { promisify } from 'node:util';
import { Ajv } from 'ajv';
import { openAgent } from '../src/index.ts';
import { alive, folder, MODEL, noFence, NOBODY, say, sh, until, vendorOf, type Script, type Turn } from './help.ts';

const CLI = join(import.meta.dirname, '../src/cli.ts');
const text = { type: 'string' }, number = { type: 'number' }, flag = { type: 'boolean' }, count = { type: 'integer', minimum: 0 };
const shape = (properties: Record<string, unknown>, optional: string[] = []) => ({ type: 'object', additionalProperties: false, properties, required: Object.keys(properties).filter((name) => !optional.includes(name)) });
const tokens = shape({ input: count, cacheRead: count, cacheWrite: count, output: count });
const ended = { enum: ['done', 'stopped', 'limit', 'stuck', 'refused', 'vendor', 'no_result', 'too_long', 'empty', 'broken'] };
const cause = { enum: ['usd', 'group', 'turns', 'minutes', 'truncated', 'busy', 'offline', 'auth', 'quota', 'request', 'wrong_model', 'stop_reason'] };
const outcome = shape({ session: text, ended, cause, why: text, text, result: {}, models: { type: 'array', items: text }, turns: count, usd: number, ms: number, tokens, blocked: { anyOf: [{ type: 'null' }, { type: 'array', items: shape({ what: { enum: ['read', 'write', 'network', 'other'] }, target: text, by: text, times: count }) }] } }, ['cause', 'result']);
const event = (type: string | string[], more: Record<string, unknown>, optional: string[] = []) => shape({ session: text, at: count, type: { enum: [type].flat() }, ...more }, optional);
/** 契约里的 Event，一样一样写死 */
const isEvent = new Ajv().compile({ oneOf: [
  event('start', { model: text, resumed: flag }), event(['text', 'thinking'], { text }), event('tool', { call: text, name: text, input: {} }), event('output', { call: text, text }),
  event('result', { call: text, text, error: flag }), event('usage', { model: text, purpose: { enum: ['turn', 'handover'] }, usd: number, estimated: flag, dropped: { const: true }, tokens }, ['dropped']), event('notice', { text }),
  event('chapter', { because: { enum: ['full', 'model', 'place', 'key'] } }), event('end', { outcome }),
] });

/** 一份配置、一个数据夹、一个工作目录，和跑命令行的函数 */
const desk = async (t: TestContext, script: Script | Turn[]) => {
  const vendor = await vendorOf(t, script), base = folder(t), home = join(base, 'home'), dir = join(base, 'work');
  for (const one of [home, dir]) mkdirSync(one);
  writeFileSync(join(home, 'config.json'), JSON.stringify(vendor.config));
  const open = (...all: string[]) => {
    // 借 script 开一个终端给它。有一路输出改接到文件的，换个重定向
    const seat = ({ '--under-terminal': '', '--out-to-file': '> out', '--err-to-file': '2> err' } as Record<string, string>)[all[0]!], args = [CLI, ...seat === undefined ? all : all.slice(1), '--home', home];
    const child = seat !== undefined ? spawn('/bin/sh', ['-c', `exec /usr/bin/script -q /dev/null /bin/sh -c 'exec "$@" ${seat}' sh "$@" < /dev/null`, 'sh', process.execPath, ...args], { cwd: dir, stdio: ['pipe', 'pipe', 'pipe'] }) : spawn(process.execPath, args, { cwd: dir, stdio: ['pipe', 'pipe', 'pipe'] }), out = { stdout: '', stderr: '' };
    t.after(() => { child.kill('SIGKILL'); });
    child.stdout.on('data', (chunk) => { out.stdout += chunk; });
    child.stderr.on('data', (chunk) => { out.stderr += chunk; });
    return { child, out, done: once(child, 'close').then(([code]) => ({ code, ...out })) };
  };
  const run = (...args: string[]) => { const { child, done } = open(...args); child.stdin.end(); return done; };
  return { vendor, home, dir, open, run };
};
const events = (stdout: string) => stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line));

test('命令行 run --json：每一行都合 Event 的形状，最后一行是 end，做完退 0', async (t) => {
  const { run, dir, vendor } = await desk(t, (seen) => seen.turn === 0 ? { acts: [{ say: 'Working.' }, { shell: 'echo hi > a.txt; echo hi' }, { call: 'nothing', input: {} }, { torn: '{"command"' }], ...(seen.n === 0 ? { trouble: { cutAfter: 0.8 } } : {}) } : say('All done.'));
  const { code, stdout, stderr } = await run('run', 'Say hi.', '--fence', 'open', '--json', '--id', 'first', '--group', 'g');
  assert.equal(code, 0, stderr);
  const all = events(stdout);
  for (const one of all) assert.ok(isEvent(one), `${JSON.stringify(one)}：${JSON.stringify(isEvent.errors)}`);
  assert.deepEqual([...new Set(all.map(({ type }) => type))].sort(), ['end', 'notice', 'output', 'result', 'start', 'text', 'thinking', 'tool', 'usage']);
  assert.deepEqual([all[0].type, all.at(-1).type, all.at(-1).outcome.ended, all.at(-1).outcome.text, all.at(-1).outcome.session], ['start', 'end', 'done', 'All done.', 'first']);
  assert.equal(stderr, '');
  assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), 'hi\n');
  assert.equal(vendor.requests[0]!.body.model, MODEL);
});

test('命令行 run：标准输出只有最后那段话，进度写到标准错误，断了重说的只写一遍；题面写成 - 从标准输入读', async (t) => {
  const { open, vendor } = await desk(t, (seen) => seen.turn > 0 ? say('The answer is 42.') : { acts: [{ say: 'Looking. '.repeat(40) }, { shell: 'echo progress; false' }], ...(seen.n === 0 ? { trouble: { cutAfter: 0.4 } } : {}) });
  const { child, done } = open('run', '-', '--fence', 'open', '--tools', 'shell,read');
  child.stdin.end('第一行\nsecond line\n');
  const { code, stdout, stderr } = await done;
  assert.deepEqual([code, stdout], [0, 'The answer is 42.\n']);
  assert.match(stderr, new RegExp(`^▷ 会话 \\d{8}-\\d{6}-[0-9a-f]{6}\n! .*没有给命令.*BEMA_TEST_KEY.*\n(?:! .*没有 rg.*\n)?! .*秒以后再来\n· ${'Looking\\. '.repeat(39)}Looking\\.\n→`));
  assert.match(stderr, /→ shell .*echo progress[\s\S]*done：做完了\n2 轮，\$0\.\d{4}，\d+ 秒，会话 \d{8}-\d{6}-[0-9a-f]{6}/);
  assert.equal(vendor.requests[0]!.first, '第一行\nsecond line\n');
  assert.deepEqual(vendor.requests[0]!.tools, ['shell', 'read']);
});

test('H8 命令行同一个号再来一次：头一次写了 --trust-project、这次没写的，是没写，照存着的，不当成改成不读；写了又不一样的退 2', async (t) => {
  const { run, vendor } = await desk(t, [say('Done.')]), again = (id: string, ...more: string[]) => run('run', 'Say hi.', '--fence', 'open', '--id', id, ...more);
  const first = await again('one', '--trust-project'), second = await again('one');
  assert.deepEqual([first.code, second.code, second.stdout, vendor.requests.length], [0, 0, 'Done.\n', 1], second.stderr);
  assert.equal((await again('two')).code, 0);
  const { code, stderr } = await again('two', '--trust-project');
  assert.deepEqual([code, vendor.requests.length], [2, 2]);
  assert.match(stderr, /trustProject 和这次的不一样/);
});

test('F8 命令行收场时写出围栏挡了什么，文件名里的控制符去掉', { skip: noFence }, async (t) => {
  const { run } = await desk(t, [sh("for i in 1 2; do echo x > $'../\\e[31mred'; done; /bin/launchctl list"), say('Done.')]), { stderr } = await run('run', 'x');
  assert.match(stderr, /会话 \S+\n围栏挡下 2 次：写 \/\S+\/ \[31mred（bash）\n围栏挡下 1 次：process-exec\* \/bin\/launchctl（bash）\n$/);
});

test('命令行 --result-schema、--delegate：要了格式化结果的，标准输出就是那份结果；派出去的，做了什么也从这里出来', async (t) => {
  const { run, dir } = await desk(t, (seen) => seen.first.includes('Child') ? say('Found 7.') : { acts: [seen.turn === 0 ? { call: 'delegate', input: { tasks: ['Child: find it.'] } } : { call: 'finish', input: { n: 7 } }] });
  writeFileSync(join(dir, 'shape.json'), JSON.stringify({ type: 'object', required: ['n'], properties: { n: { type: 'integer' } } }));
  writeFileSync(join(dir, 'torn.json'), '{');
  const args = ['run', 'Find n.', '--fence', 'open', '--delegate', '--result-schema'], plain = await run(...args, 'shape.json'), all = events((await run(...args, 'shape.json', '--json')).stdout), torn = await run(...args, 'torn.json');
  assert.deepEqual([plain.code, plain.stdout], [0, '{"n":7}\n']);
  assert.equal(plain.stderr.split('▷').length, 2, '会话号只写自己的：派出去的那一份，说话、叫停都用不着');
  for (const one of all) assert.ok(isEvent(one), `${JSON.stringify(one)}：${JSON.stringify(isEvent.errors)}`);
  const parent = all.at(-1).session;
  assert.deepEqual([...new Set(all.map(({ session }) => session === parent))].toSorted(), [false, true]);
  assert.deepEqual([all.at(-1).type, all.at(-1).outcome.result, all.filter(({ type }) => type === 'end').length], ['end', { n: 7 }, 2]);
  assert.equal(torn.code, 2);
  assert.match(torn.stderr, /torn\.json 不是 JSON/);
});

test('命令行 --result-schema 没交成结果的，标准输出是空的，它说的话写到标准错误；接着跑的也一样，交成了才有', async (t) => {
  const { run, dir } = await desk(t, (seen) => seen.last.includes('Hand it in') ? { acts: [{ call: 'finish', input: { n: 7 } }] } : say('I think it is 7.'));
  writeFileSync(join(dir, 'shape.json'), JSON.stringify({ type: 'object', required: ['n'], properties: { n: { type: 'integer' } } }));
  const none = await run('run', 'Find n.', '--id', 'one', '--fence', 'open', '--result-schema', 'shape.json'), still = await run('resume', 'one', 'And?'), handed = await run('resume', 'one', 'Hand it in.');
  for (const { code, stdout, stderr } of [none, still]) {
    assert.deepEqual([code, stdout], [1, '']);
    assert.match(stderr, /\nno_result：[^]*\nI think it is 7\.\n$/);
  }
  assert.deepEqual([handed.code, handed.stdout], [0, '{"n":7}\n']);
});

test('命令行 使用者自己的工具叫 finish 的，没有要格式化的结果：它说的话照样写到标准输出', async (t) => {
  const { run, home, vendor } = await desk(t, [say('All good.')]), agent = openAgent({ home, config: vendor.config });
  await agent.run({ id: 'one', task: 'x', tools: [{ name: 'finish', description: 'Close the ticket.', input: { type: 'object' }, run: () => 'ok' }] }).outcome;
  await agent.close();
  const { code, stdout, stderr } = await run('run', 'x', '--id', 'one');
  assert.deepEqual([code, stdout], [0, 'All good.\n'], stderr);
});

test('命令行退出码：别的收场是 1，叫停是 130', async (t) => {
  const { run, open } = await desk(t, (seen) => seen.first === 'odd' ? { acts: [{ say: 'x' }], stop: 'pause_turn' } : sh('echo began; sleep 60'));
  const odd = await run('run', 'odd', '--fence', 'open');
  assert.equal(odd.code, 1);
  assert.match(odd.stderr, /vendor：不认得的停因/);
  await Promise.all((['SIGINT', 'SIGTERM'] as const).map(async (signal) => {
    const { child, out, done } = open('run', 'long', '--fence', 'open', '--json');
    await until(() => out.stdout.includes('began'));
    child.kill(signal);
    const { code, stdout } = await done;
    assert.deepEqual([code, events(stdout).at(-1).outcome.ended], [130, 'stopped'], signal);
  }));
});

test('命令行 nohup 起的，关了终端照跑；接着终端的，关了就是叫停', async (t) => {
  const { open, dir } = await desk(t, (seen) => seen.turn === 0 ? sh(`echo $PPID > pid-${seen.first}; sleep 1; echo ok`) : say('Done.')), args = (name: string) => ['run', name, '--id', name, '--fence', 'open'];
  const hangUp = async (name: string) => { const file = join(dir, `pid-${name}`); await until(() => existsSync(file) && readFileSync(file, 'utf8').endsWith('\n')); process.kill(Number(readFileSync(file, 'utf8')), 'SIGHUP'); };
  const plain = open(...args('plain'));
  await hangUp('plain');
  assert.deepEqual([(await plain.done).code, plain.out.stdout], [0, 'Done.\n']);
  // 有一路输出接到文件的，还是接着终端：run --json > 文件 就是这样
  for (const seat of ['--under-terminal', '--out-to-file', '--err-to-file']) {
    const seated = open(seat, ...args(seat.slice(2)));
    await hangUp(seat.slice(2));
    assert.equal((await seated.done).code, 130, seat);
  }
});

test('F6 H2 管道断了，三种信号各连着来两次：都照叫停收场，命令一个不剩', async (t) => {
  const { open, dir, home, vendor } = await desk(t, (seen) => sh(`trap '' TERM; echo $PPID $$ > pid-${seen.first}; while :; do echo tick; sleep 0.05; done`)), all = ['pipe', 'SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  await Promise.all(all.map(async (name) => {
    const { child, out } = open(...name === 'SIGHUP' ? ['--under-terminal'] : [], 'run', name, '--id', name, '--fence', 'open', '--json'), gone = once(child, 'exit');
    await until(() => out.stdout.includes('"type":"output"'));   // 等命令真的跑起来，不理 TERM 那一句已经生效
    const [ours, command] = readFileSync(join(dir, `pid-${name}`), 'utf8').split(' ').map(Number);
    if (name === 'pipe') { child.stdout.destroy(); child.stderr.destroy(); } else { process.kill(ours!, name); setTimeout(() => process.kill(ours!, name), 200); }   // 命令不肯走，停它要半秒，第二次来的时候正在停
    assert.deepEqual(await gone, [130, null], name);
    assert.deepEqual(await alive(command!), [], name);
  }));
  const agent = openAgent({ home, config: vendor.config });
  t.after(() => agent.close());
  assert.deepEqual(agent.sessions().map(({ outcome }) => outcome?.ended), all.map(() => 'stopped'));
});

test('命令行 叫停的信号一个接一个，一直来到退出为止：照样退 130', async (t) => {
  const { open } = await desk(t, [sh('echo began; sleep 60')]);
  await Promise.all((['SIGINT', 'SIGTERM'] as const).map(async (signal) => {
    const { child, out } = open('run', 'x', '--fence', 'open', '--json'), gone = once(child, 'exit');
    await until(() => out.stdout.includes('"type":"output"'));
    const again = setInterval(() => child.kill(signal), 1);
    try { assert.deepEqual(await gone, [130, null], signal); } finally { clearInterval(again); }
  }));
});

test('命令行 会话刚写进库就来的信号，也照叫停收场', async (t) => {
  const { home, dir, vendor } = await desk(t, [say('Never.')]);
  // 开会话的那个事务一提交，就给自己一声
  const hook = `import { DatabaseSync } from 'node:sqlite'; const { exec } = DatabaseSync.prototype; let sent = false;
DatabaseSync.prototype.exec = function (sql) { exec.call(this, sql); if (sql === 'commit' && !sent && this.prepare('select count(*) as n from sessions').get().n > 0) { sent = true; process.kill(process.pid, 'SIGTERM'); } };`;
  const child = spawn(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(hook)}`, CLI, 'run', 'x', '--fence', 'open', '--home', home], { cwd: dir, stdio: 'ignore' }), gone = await once(child, 'exit');
  const agent = openAgent({ home, config: vendor.config });
  t.after(() => agent.close());
  assert.deepEqual([gone, agent.sessions().map(({ outcome }) => outcome?.ended), vendor.requests.length], [[130, null], ['stopped'], 0]);
});

test('命令行用法或配置写错：退 2，说清楚，一次模型也没叫', async (t) => {
  const { run, vendor, home } = await desk(t, [say('Never.')]);
  writeFileSync(join(home, 'broken.json'), '{');
  writeFileSync(join(home, 'odd.json'), JSON.stringify({ ...vendor.config, routes: { main: [{ model: 'gpt', effort: 'high' }] } }));
  for (const [name, text] of [['null', 'null'], ['text', '"object"'], ['torn', '{"demo": {"command": "x", "env": {"TOKEN": "hush"-hush}}}']] as const) writeFileSync(join(home, `${name}.json`), text);
  const cases: [string[], RegExp][] = [
    [[], /用法/], [['fly'], /没有 fly 这个命令/], [['run'], /run 后面要 1 样/], [['run', 'a', 'b'], /题面要放在引号里/], [['run', 'x', '--what'], /--what/], [['run', ''], /题面是空的/],
    [['run', 'x', '--max-usd', 'lots'], /--max-usd 要一个大于零的数/], [['run', 'x', '--fence', 'paper'], /fence 只能是/], [['run', 'x', '--network', 'none'], /network 只能是/], [['run', 'x', '--fence', 'open', '--network', 'on'], /不能再写 network/],
    [['run', 'x', '--id', '../up'], /会话号/], [['run', 'x', '--tools', 'shell,browser'], /没有自带的工具 browser/], [['run', 'x', '--route', 'side'], /没有路由 side/], [['run', 'x', '--cwd', 'nowhere'], /nowhere 不在/],
    [['run', 'x', '--config', join(home, 'none.json')], /读不出来/], [['run', 'x', '--config', join(home, 'broken.json')], /读不出来/], [['run', 'x', '--config', join(home, 'odd.json')], /没有写的模型 gpt/],
    [['run', 'x', '--cwd', join(home, 'odd.json')], /不是文件夹/], [['run', 'x', '--group-usd', '1'], /group/], [['run', 'x', '--cwd', ''], /--cwd 是空的/],
    [['run', 'x', '--home'], /--home/], [['run', 'x', '--skills', home, '--skills', home], /--skills 写了两遍/], [['run', 'x', '--max-usd', '1', '--json=no'], /--json/],
    [['resume', 'nobody'], /没有会话 nobody/], [['say', 'nobody', 'hi'], /没有会话 nobody/], [['show', 'nobody'], /没有会话 nobody/], [['cost', '--since', 'soon'], /--since 要一个日期/],
    [['cost', '--since', '5'], /--since 要一个日期/], [['cost', '--since', '2026-02-30'], /--since 要一个日期/], [['run', '-5 度'], /没有 -5 这个选项.*前面单独写一个 --/], [['run', '--把端口改掉'], /没有 --把端口改掉 这个选项.*前面单独写一个 --/],
    [['run', 'x', '--mcp', join(home, 'none.json')], /读不了 .*none\.json/], [['run', 'x', '--system', join(home, 'none.txt')], /读不了 .*none\.txt/], [['resume'], /resume 后面要 1 到 2 样/],
    [['run', 'x', '--mcp', join(home, 'null.json')], /mcp.*要一个对象/], [['run', 'x', '--mcp', join(home, 'torn.json')], /torn\.json 不是 JSON，坏在第 1 行\n$/], [['run', 'x', '--result-schema', join(home, 'null.json')], /result.*要一个对象/], [['run', 'x', '--result-schema', join(home, 'text.json')], /result.*要一个对象/],
  ];
  // 一次起二十个进程太挤，四个一批
  for (let at = 0; at < cases.length; at += 4) await Promise.all(cases.slice(at, at + 4).map(async ([args, why]) => {
    const { code, stderr, stdout } = await run(...args);
    assert.equal(code, 2, `${args.join(' ')}：${stderr}`);
    assert.match(stderr + (args.length === 0 ? stdout : ''), why);
  }));
  for (const args of [['--help'], ['run', '--help'], ['cost', '-h']]) {
    const help = await run(...args);
    assert.deepEqual([help.code, /用法/.test(help.stdout), help.stderr], [0, true, ''], args.join(' '));
  }
  assert.equal(vendor.asked.length, 0);
});

test('命令行 F5 系统查不到当前用户：用法照印；明写 open 的照常做完；要起围栏的退 1，说是查不到当前用户。HOME 没有设的也一样', { skip: noFence }, async (t) => {
  const { vendor, home, dir } = await desk(t, (seen) => seen.turn === 0 ? sh('echo ran >> ran.txt') : say('All done.'));
  for (const env of [process.env, { ...process.env, HOME: undefined }]) {
    const ask = (...args: string[]) => promisify(execFile)('/usr/bin/sandbox-exec', [...NOBODY, process.execPath, CLI, ...args], { cwd: dir, env }).then((out) => ({ code: 0, ...out }), ({ code, stdout, stderr }) => ({ code, stdout, stderr }));
    const help = await ask('--help');
    assert.deepEqual([help.code, /^用法/.test(help.stdout), help.stderr], [0, true, '']);
    const open = await ask('run', 'x', '--fence', 'open', '--home', home);
    assert.deepEqual([open.code, open.stdout, readFileSync(join(dir, 'ran.txt'), 'utf8')], [0, 'All done.\n', 'ran\n'], open.stderr);
    const asked = vendor.requests.length, shut = await ask('run', 'x', '--home', home);
    assert.deepEqual([shut.code, shut.stdout, vendor.requests.length, readFileSync(join(dir, 'ran.txt'), 'utf8')], [1, '', asked, 'ran\n'], shut.stderr);
    assert.match(shut.stderr, /围栏起不来，一条命令也没有跑。查不到当前用户/);
    rmSync(join(dir, 'ran.txt'));
  }
});

test('命令行 HOME 没有设、系统又查不到当前用户：以 ~ 开头的路说不出在哪，当场说清楚，退 2，不印调用栈，一次模型也没叫', { skip: noFence }, async (t) => {
  const { vendor, home, dir } = await desk(t, [say('Done.')]), config = join(home, 'config.json');
  const ask = (...args: string[]) => promisify(execFile)('/usr/bin/sandbox-exec', [...NOBODY, process.execPath, CLI, ...args], { cwd: dir, env: { ...process.env, HOME: undefined } }).then((out) => ({ code: 0, ...out }), ({ code, stdout, stderr }) => ({ code, stdout, stderr }));
  const refused = async (path: string, ...args: string[]) => assert.deepEqual(await ask(...args), { code: 2, stdout: '', stderr: `找不到家目录，不知道 ${path} 在哪：HOME 没有设，系统也查不到当前用户。设好 HOME 再跑；或者写 --home <夹>，配置里的路也不用 ~ 开头\n` }, args.join(' '));
  for (const args of [['run', 'x', '--fence', 'open'], ['resume', 'x'], ['list'], ['show', 'x'], ['cost'], ['say', 'x', 'y'], ['stop', 'x']]) await refused('~/.bema', ...args);
  writeFileSync(config, JSON.stringify({ ...vendor.config, keys: '~/keys.env' }));   // 数据夹写明了，配置里还有
  await refused('~/keys.env', 'run', 'x', '--fence', 'open', '--home', home);
  assert.equal(vendor.requests.length, 0);
});

test('命令行 --system、--skills：放进开场白', async (t) => {
  const { run, vendor, home } = await desk(t, [say('Done.')]), skill = join(home, 'skills/tides');
  mkdirSync(skill, { recursive: true });
  writeFileSync(join(home, 'role.md'), 'You look after a small harbour.\n');
  writeFileSync(join(skill, 'SKILL.md'), '---\nname: tides\ndescription: When the tide turns.\n---\nLook it up.\n');
  const { code, stderr } = await run('run', 'x', '--fence', 'open', '--system', join(home, 'role.md'), '--skills', join(home, 'skills'));
  assert.equal(code, 0, stderr);
  const system = JSON.stringify(vendor.requests[0]!.body.system);
  assert.match(system, /You look after a small harbour\./);
  assert.match(system, /tides[^\n]*When the tide turns\./);
});

test('命令行 数据夹不对的：只看的命令不建夹，建不了的说清楚', async (t) => {
  const { dir } = await desk(t, [say('Never.')]);
  const bema = (...args: string[]) => { const child = spawn(process.execPath, [CLI, ...args], { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'] }); let stderr = ''; child.stderr.on('data', (chunk) => { stderr += chunk; }); return once(child, 'close').then(([code]) => ({ code, stderr })); };
  mkdirSync(join(dir, 'locked'), { mode: 0o500 });
  writeFileSync(join(dir, 'config.json'), JSON.stringify((await vendorOf(t, [])).config));
  const [typo, blank, locked] = await Promise.all([bema('list', '--home', 'typo'), bema('list', '--home', ''), bema('run', 'x', '--home', join(dir, 'locked/in'), '--config', 'config.json')]);
  assert.deepEqual([typo.code, blank.code, locked.code], [2, 2, 2], locked.stderr);
  assert.match(typo.stderr, /typo 里没有会话/);
  assert.match(blank.stderr, /--home 是空的/);
  assert.match(locked.stderr, /^数据夹 .*打不开.*\n$/);
  assert.equal(existsSync(join(dir, 'typo')), false);
});

test('命令行 list、show、cost、say、stop：跑着的看得到、说得上话，收了场的、断了的照实说', async (t) => {
  const { run, open, dir } = await desk(t, (seen) => /Also this/.test(seen.last) ? say('Heard you.') : sh('until [ -e go ]; do sleep 0.1; done'));
  const { out, done } = open('run', 'Wait for it.', '--fence', 'open', '--id', 'one', '--json');
  await until(() => out.stdout.includes('"tool"'));
  assert.match((await run('list')).stdout, /^one  .*  在跑  Wait for it\.\n$/);
  assert.deepEqual(events((await run('list', '--json')).stdout).map(({ id, task }) => [id, task]), [['one', 'Wait for it.']]);
  const said = await run('say', 'one', 'Also this.');
  assert.deepEqual([said.code, said.stdout], [0, '送到了\n']);
  writeFileSync(join(dir, 'go'), '');
  assert.equal((await done).code, 0);
  assert.match((await run('list')).stdout, /done \$0\.\d{4}/);
  assert.match((await run('say', 'one', ' ')).stderr, /空的/);
  const late = await run('say', 'one', 'Too late.');
  assert.equal(late.code, 1);
  assert.match(late.stdout, /没在跑，没有送/);
  const shown = events((await run('show', 'one', '--json')).stdout);
  assert.deepEqual([shown[0].id, shown[0].outcome.ended, shown.slice(1).map(({ kind }) => kind)], ['one', 'done', ['input', 'reply', 'result', 'input', 'reply', 'end']]);
  assert.match((await run('show', 'one')).stdout, /input {2}Also this\./);
  assert.match((await run('cost')).stdout, new RegExp(`^one  -  ${MODEL}  2 次  \\$0\\.\\d{4}  入 \\d+＋缓存 \\d+  出 \\d+\\n$`));
  const [row] = events((await run('cost', '--json')).stdout);
  assert.deepEqual([row.session, row.model, row.calls], ['one', MODEL, 2]);
  assert.deepEqual(events((await run('cost', '--json', '--since', '2999-01-01')).stdout), []);
  const today = new Date(shown[1].at).toLocaleDateString('sv');
  assert.equal(events((await run('cost', '--json', '--since', today)).stdout).length, 1, '只写日期的，从本地那一天的零点算起');
  assert.equal(existsSync(join(dir, 'home')), false);
  const cut = open('run', 'Broken off.', '--fence', 'open', '--id', 'two', '--json');
  await until(() => cut.out.stdout.includes('"tool"'));
  cut.child.kill('SIGKILL');
  await cut.done;
  assert.match((await run('list')).stdout, /^two  .*  断了  Broken off\.$/m);
});
