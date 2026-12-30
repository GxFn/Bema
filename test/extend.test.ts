// 外接（契约 L）：项目说明、技能、外接工具
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { call, childOf, folder, killed, listed, noFence, notedIn, only, play, running, say, sh, stage, until, vendorOf } from './help.ts';
import { exactly } from '../src/tools/check.ts';
import { UsageError, type Event, type Fence, type JsonSchema, type SessionSpec, type Tool } from '../src/index.ts';

const put = (files: Record<string, string>) => { for (const [path, text] of Object.entries(files)) { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, text); } };

test('L1 项目说明默认不读；点了头，从仓库根到工作目录每层取一份，AGENTS.md 在就不看 CLAUDE.md，开会话时读一次', async (t) => {
  const base = folder(t), cwd = join(base, 'repo/pkg/deep');
  put({ [join(base, 'AGENTS.md')]: 'OUTSIDE', [join(base, 'repo/.git/HEAD')]: 'x', [join(base, 'repo/AGENTS.md')]: 'ROOT rules', [join(base, 'repo/CLAUDE.md')]: 'NOT THIS', [join(base, 'repo/pkg/CLAUDE.md')]: 'PKG rules', [join(cwd, 'x.txt')]: '' });
  const plain = await play(t, [say('Done.')], { cwd });
  assert.doesNotMatch(plain.vendor.requests[0]!.raw, /ROOT rules|PKG rules|OUTSIDE/);
  const { agent, vendor, outcome } = await play(t, [say('Done.')], { cwd, trustProject: true }), system = () => vendor.requests.at(-1)!.body.system[0].text as string;
  assert.match(system(), new RegExp(`from ${join(base, 'repo/AGENTS.md')}:\n\nROOT rules\n\n[^\n]*from ${join(base, 'repo/pkg/CLAUDE.md')}:\n\nPKG rules`));
  assert.doesNotMatch(system(), /NOT THIS|OUTSIDE/);
  writeFileSync(join(base, 'repo/AGENTS.md'), 'CHANGED');
  await agent.resume(outcome.session, { say: 'Go on.' }).outcome;
  assert.match(system(), /ROOT rules/);
});

test('L1 合起来 32 KB 以内，放不下时先保近的，写出来照旧从根往下；切短的、一个字没放进去的，原处留一行说在哪。不在仓库里的只看工作目录；链接指到外面的不跟；里面有钥匙的抹掉', async (t) => {
  const base = folder(t), cwd = join(base, 'repo/pkg'), system = async (dir: string) => (await play(t, [say('Done.')], { cwd: dir, trustProject: true })).vendor.requests[0]!.body.system[0].text as string;
  put({ [join(base, 'repo/.git')]: 'gitdir: elsewhere', [join(base, 'secret.txt')]: 'SECRET' });
  const far = join(base, 'repo/AGENTS.md'), mid = join(cwd, 'AGENTS.md'), near = join(cwd, 'in/AGENTS.md'), all = 32 * 1024;
  /** 开场白里项目说明那几段：哪一份，下面写着什么 */
  const docs = async (files: Record<string, string>) => { put(files); return (await system(join(cwd, 'in'))).split('Instructions of this project, from ').slice(1).map((doc) => doc.trim().split(':\n\n')); };
  const cut = (path: string) => `\n[Cut here: the rest is in ${path}]`, left = (path: string) => `[Left out, there was no room: it is in ${path}]`;
  assert.deepEqual(await docs({ [far]: '一'.repeat(9000), [near]: 'n'.repeat(9000) }), [[far, '一'.repeat(Math.floor((all - 9000) / 3)) + cut(far)], [near, 'n'.repeat(9000)]]);   // 一个字切成两半的，不留半个
  assert.deepEqual(await docs({ [far]: 'far', [mid]: 'm'.repeat(20_000), [near]: 'n'.repeat(20_000) }), [[far, left(far)], [mid, 'm'.repeat(all - 20_000) + cut(mid)], [near, 'n'.repeat(20_000)]]);
  assert.deepEqual(await docs({ [near]: 'n'.repeat(all + 1) }), [[far, left(far)], [mid, left(mid)], [near, 'n'.repeat(all) + cut(near)]]);
  assert.deepEqual(await docs({ [mid]: 'm'.repeat(all - 7), [near]: 'near' }), [[far, 'far'], [mid, 'm'.repeat(all - 7)], [near, 'near']]);   // 刚好放得下
  rmSync(join(base, 'repo'), { recursive: true });
  put({ [join(base, 'AGENTS.md')]: 'UPSTAIRS', [join(cwd, 'CLAUDE.md')]: 'Here. The key is sk-0123456789abcdef.' });
  symlinkSync(join(base, 'secret.txt'), join(cwd, 'AGENTS.md'));
  process.env.BEMA_TEST_KEY = 'sk-0123456789abcdef';
  const last = await system(cwd).finally(() => { process.env.BEMA_TEST_KEY = 'none'; });
  assert.match(last, /Here\. The key is \S+/);
  assert.doesNotMatch(last, /UPSTAIRS|SECRET|0123456789/);
});

test('L2 技能：开场白里只有名字、一句说明和路径，正文由模型自己读；链接过来的也算', async (t) => {
  const base = folder(t), skills = join(base, 'skills');
  put({
    [join(skills, 'pdf/SKILL.md')]: '---\nname: pdf-forms\ndescription: "Fill in PDF forms."\n---\nBODY of pdf', [join(skills, 'deep/er/SKILL.md')]: '---\r\ndescription: >-\r\n  Two lines\r\n  in one.\r\nlicense: x\r\n---\r\nBODY of er',
    [join(skills, 'bare/SKILL.md')]: 'BODY without a head', [join(base, 'other/linked/SKILL.md')]: `---\nname: linked\ndescription: ${'long '.repeat(400)}\n---\n`,
  });
  symlinkSync(join(base, 'other/linked'), join(skills, 'linked'));
  symlinkSync(skills, join(skills, 'loop'));
  const { vendor, entries } = await play(t, [sh(`cat ${join(skills, 'pdf/SKILL.md')}`), say('Done.')], { skills: [skills] }), text = vendor.requests[0]!.body.system[0].text as string, list = text.slice(text.indexOf('Skills, each one')).split('\n').slice(1);
  assert.deepEqual(list.slice(0, 2), [`- bare:  (${join(skills, 'bare/SKILL.md')})`, `- er: Two lines in one. (${join(skills, 'deep/er/SKILL.md')})`]);
  assert.match(list[2]!, /^- linked: (long ){199}/);
  assert.ok(list[2]!.length < 1200);
  assert.equal(list[3], `- pdf-forms: Fill in PDF forms. (${join(skills, 'pdf/SKILL.md')})`);
  assert.equal(list.length, 4);
  assert.doesNotMatch(text, /BODY/);
  assert.match(only(entries, 'result')[0]!.text, /BODY of pdf/);
});

test('L2 H3 SKILL.md 换成了管道，开会话不卡在那里：当它没有写名字和说明', async (t) => {
  const skills = join(folder(t), 'skills'), vendor = await vendorOf(t, [say('Done.')]), set = stage(t, vendor.config);
  put({ [join(skills, 'pipe/note')]: '' });
  execFileSync('/usr/bin/mkfifo', [join(skills, 'pipe/SKILL.md')]);
  const child = childOf(t, set, { task: 'x', cwd: set.dir, fence: 'open', skills: [skills] });   // 要是卡住，卡的是整个进程，得在别的进程里试
  await until(() => vendor.requests.length === 1);
  await once(child, 'exit');
  assert.ok((vendor.requests[0]!.body.system[0].text as string).includes(`- pipe:  (${join(skills, 'pipe/SKILL.md')})`));
});

test('F3 围栏里读不到的，也不从项目说明、技能里带进来；技能夹读不到的，开会话时报用法错，一次模型也不叫；不围就行', { skip: process.platform !== 'darwin' }, async (t) => {
  const user = folder(t), was = process.env.HOME, body = '---\nname: x\ndescription: y\n---\nz';
  process.env.HOME = user;
  t.after(() => { process.env.HOME = was; });
  put({ [join(user, '.claude/skills/x/SKILL.md')]: body, [join(user, 'mine/ok/SKILL.md')]: body, [join(user, 'plain/ok/SKILL.md')]: body, [join(user, 'theirs/ok/SKILL.md')]: body, [join(user, '.ssh/id')]: 'HUSH', [join(user, '.git/HEAD')]: 'ref: refs/heads/main\n', [join(user, '.git/objects/x')]: '', [join(user, '.git/refs/x')]: '' });   // git 认得的：不认得的，围着就开不了工（契约 F1）
  symlinkSync(join(user, '.claude/skills/x'), join(user, 'theirs/x'));
  symlinkSync(join(user, '.ssh/id'), join(user, 'AGENTS.md'));
  const vendor = await vendorOf(t, [say('Done.')]), { agent } = stage(t, vendor.config), ask = (skills: string, fence?: Fence, by = agent) => by.run({ task: 'x', cwd: user, trustProject: true, skills: [join(user, skills)], ...(fence ? { fence } : {}) });
  for (const [skills, which] of [['.claude/skills', '.claude/skills'], ['theirs', 'theirs/x/SKILL.md']] as const) assert.throws(() => ask(skills), (error) => error instanceof UsageError && error.message.includes(`${join(user, which)} 在围栏里读不到`));
  // 使用者写了 hide 的，认同一张单子
  const wary = stage(t, { ...vendor.config, hide: [join(user, 'mine'), '~/AGENTS.md'] }).agent;
  assert.throws(() => ask('mine', undefined, wary), (error) => error instanceof UsageError && error.message.includes(`${join(user, 'mine')} 在围栏里读不到`));
  assert.equal(vendor.requests.length, 0);
  assert.equal((await ask('.claude/skills', 'open').outcome).ended, 'done');
  assert.match(vendor.requests[0]!.raw, /HUSH/, '对照：不围的，这个链接在仓库里，照跟');
  if (noFence) return;
  assert.equal((await ask('mine').outcome).ended, 'done');
  assert.doesNotMatch(vendor.requests[1]!.raw, /HUSH/);
  rmSync(join(user, 'AGENTS.md'));
  put({ [join(user, 'AGENTS.md')]: 'PLAIN' });
  for (const [by, seen] of [[agent, true], [wary, false]] as const) { assert.equal((await ask('plain', undefined, by).outcome).ended, 'done'); assert.equal(/PLAIN/.test(vendor.requests.at(-1)!.raw), seen); }
});

test('F3 L1 只有使用者自己的工具、或者一样工具也没有的会话不起围栏，写了要藏的项目说明照样不带进开场白；没藏的照带', { skip: process.platform !== 'darwin' }, async (t) => {
  const base = folder(t), cwd = join(base, 'repo/pkg'), mine: Tool = { name: 'mine', description: 'x', input: { type: 'object' }, run: () => 'x' };
  put({ [join(base, 'repo/.git/HEAD')]: 'x', [join(base, 'repo/AGENTS.md')]: 'PLAIN rules', [join(base, 'repo/private/rules.md')]: 'HIDDEN by link', [join(cwd, 'AGENTS.md')]: 'HIDDEN by name', [join(cwd, 'in/x.txt')]: '' });
  symlinkSync(join(base, 'repo/private/rules.md'), join(cwd, 'in/AGENTS.md'));
  for (const tools of [[], [mine]]) {
    const { outcome, vendor } = await play(t, [say('Done.')], { cwd: join(cwd, 'in'), fence: 'workspace', tools, trustProject: true }, { hide: [join(cwd, 'AGENTS.md'), join(base, 'repo/private')] });
    assert.equal(outcome.ended, 'done', outcome.why);
    assert.match(vendor.requests[0]!.raw, /PLAIN rules/);
    assert.doesNotMatch(vendor.requests[0]!.raw, /HIDDEN/);
  }
});

test('L2 F3 开了工以后才放进来的技能，在藏着的夹里的、链接指着藏着的文件的，不写进开场白；没藏的照写', { skip: noFence }, async (t) => {
  const base = folder(t), skill = (name: string) => `---\nname: ${name}\ndescription: about ${name}\n---\nbody`;
  put({ [join(base, 'skills/plain/SKILL.md')]: skill('plain'), [join(base, 'private/x/SKILL.md')]: skill('linked') });
  const vendor = await vendorOf(t, [say('Done.')]), { agent, dir } = stage(t, { ...vendor.config, hide: [join(base, 'private'), join(base, 'skills/late')] }), going = agent.run({ task: 'x', cwd: dir, skills: [join(base, 'skills')] });
  put({ [join(base, 'skills/late/SKILL.md')]: skill('late'), [join(base, 'skills/fresh/SKILL.md')]: skill('fresh') });
  symlinkSync(join(base, 'private/x'), join(base, 'skills/x'));
  assert.equal((await going.outcome).ended, 'done');
  assert.deepEqual([...(vendor.requests[0]!.body.system[0].text as string).matchAll(/^- (\w+): about \1/gm)].map(([, name]) => name), ['fresh', 'plain']);
});

/** OURS：别的测试文件同时也在起这样的服务，认得出哪几个是这里起的 */
const OURS = `of-${process.pid}`, left = async () => (await running()).filter((line) => line.includes(OURS));
const SERVER = join(import.meta.dirname, 'mcp-server.ts'), server = (kind: string, env?: Record<string, string>) => ({ command: process.execPath, args: [SERVER, kind, OURS], ...(env ? { env } : {}) });
/** 只有一样工具 where 的服务，叫它就回收到的参数 */
const where = (inputSchema: JsonSchema, description?: string, env?: Record<string, string>) => server('given', { LIST: JSON.stringify([{ name: 'where', description, inputSchema }]), ...env });
const notices = (events: { type: string }[]) => events.flatMap((event) => event.type === 'notice' ? [(event as unknown as { text: string }).text] : []);

test('L3 外接工具：老规矩和新规矩的服务都接得上，工具名前面加服务名，结果照样是材料', async (t) => {
  for (const kind of ['plain', 'new', 'chatty']) {
    const calls = [call('demo_add', { a: '2', b: 3 }), call('demo_fail', {}), call('demo_mixed', {}), call('demo_data', {}), call('demo_person', {}), call('demo_nonsense', {}), call('demo_wrong', {}), call('demo_both', {}), call('demo_same', {}), say('Done.')];
    const { outcome, vendor, entries, events } = await play(t, calls, { tools: [], mcp: { demo: server(kind) } });
    assert.equal(outcome.ended, 'done', outcome.why);
    assert.deepEqual(vendor.requests[0]!.body.tools.map(({ name }: { name: string }) => name), ['add', 'both', 'data', 'die', 'env', 'fail', 'mixed', 'nonsense', 'person', 'same', 'save', 'silent', 'wrong'].map((name) => `demo_${name}`));
    assert.equal(vendor.requests[0]!.body.tools[0].description, '[demo] Add two numbers.');
    const results = only(entries, 'result').map(({ text, error }) => [text, error]);
    assert.deepEqual(results.slice(0, 4), [['5', false], ['Error: no such city', true], ['one\n[image image/png, not shown]\nx://y\ntwo\nthree: file:///z', false], ['{"n":7}', false]]);
    assert.match(results[4]![0] as string, /^Error: the tool wants an answer from a person/);
    assert.match(results[5]![0] as string, /^Error: the server sent back something that is not a tool result: "what\?"/);
    // 错在哪也给；数据和那块字说的不是一回事的，补在后面，是一回事的不重复；看不了的，写明是什么
    assert.deepEqual(results.slice(6), [['Error: Invalid params: {"field":"city"}', true], ['Found 2 users.\n[resource x://a.pdf application/pdf, not shown]\n{"users":["ann","bob"]}', false], ['{ "b": 2, "a": 1 }', false]]);
    assert.deepEqual(notices(events), []);
  }
});

test('L3 H2 一次的结果有十几兆的，收得下：截短了给，全文存着，这个服务接着用得；一行长过 16 兆的、套过一千层的，当它坏了，停掉：照样听下去要好几秒，整个进程都在等', async (t) => {
  const { parse } = JSON;
  let longest = 0;
  t.mock.method(JSON, 'parse', ((text: string, ...more: []) => { longest = Math.max(longest, text.length); return parse(text, ...more); }) as typeof JSON.parse);
  const { entries, outcome } = await play(t, [call('demo_huge', {}), call('demo_add', { a: 1, b: 2 }), call('demo_over', {}), call('demo_add', { a: 1, b: 2 }), call('other_deep', {}), say('Done.')], { mcp: { demo: server('huge'), other: server('huge') } });
  const [huge, after, ...dead] = only(entries, 'result'), long = 'Error: it sent a line longer than 16 MB, so it was stopped';
  assert.deepEqual([huge!.error, huge!.text.length <= 30_000, statSync(huge!.full!).size, after!.text], [false, true, 10 * 1024 * 1024, '3']);
  assert.deepEqual(dead.map(({ text }) => text), [long, long, 'Error: it sent a line nested more than 1000 levels deep, so it was stopped']);
  assert.equal(outcome.ended, 'done', outcome.why);
  assert.ok(longest <= 16 * 1024 * 1024, `停它的那一会儿里，又解析了一行 ${longest} 个字的`);
});

test('L3 一行正好套了一千层的照收，多一层就当它坏了', async (t) => {
  const nested = (levels: number) => `{"structuredContent":${'['.repeat(levels - 2)}${']'.repeat(levels - 2)}}`;   // 外面还有两层：这一行自己，和结果
  const { entries } = await play(t, [call('demo_edge', {}), call('demo_past', {}), say('Done.')], { tools: [], mcp: { demo: server('raw', { ANSWERS: JSON.stringify({ edge: nested(1000), past: nested(1001) }) }) } });
  assert.deepEqual(only(entries, 'result').map(({ text }) => text), [`${'['.repeat(998)}${']'.repeat(998)}`, 'Error: it sent a line nested more than 1000 levels deep, so it was stopped']);
});

test('L3 服务的环境里只有系统必需的几个和配置写明的；收场以后一个不剩', async (t) => {
  process.env.BEMA_STRAY = 'stray';
  t.after(() => { delete process.env.BEMA_STRAY; });
  const count: Tool = { name: 'count', description: 'Count them.', input: { type: 'object' }, run: async () => String((await left()).length) };
  const { entries } = await play(t, [call('demo_env', {}), call('count', {}), say('Done.')], { tools: [count], mcp: { demo: server('plain', { API_TOKEN: 'given' }) } }), [{ text }, { text: alive }] = only(entries, 'result') .map(({ text }) => ({ text })) as [{ text: string }, { text: string }], env = JSON.parse(text);
  assert.deepEqual(Object.keys(env).filter((name) => !['HOME', 'LANG', 'LOGNAME', 'PATH', 'SHELL', 'TERM', 'TMPDIR', 'USER', '__CF_USER_TEXT_ENCODING'].includes(name)), ['API_TOKEN']);
  assert.equal(env.API_TOKEN, 'given');
  assert.notEqual(alive, '0', '对照：在跑的时候数得到');
  assert.deepEqual(await left(), []);
});

test('L3 服务先不听了、过一会儿才退：写不进去的那一下不连累我们，照样说得出它怎么没的', async (t) => {
  const { outcome, entries } = await play(t, [call('demo_add', { a: 1, b: 2 }), say('Done.')], { tools: [], mcp: { demo: server('deaf') } });
  assert.equal(outcome.ended, 'done', outcome.why);
  assert.match(only(entries, 'result')[0]!.text, /it is gone \(exit code 5\)/);
});

test('L3 服务照会话的围栏起：外面写不了，挡下的照样记着；收场以后一个不剩', { skip: noFence }, (t) => listed(t, async () => {
  const outside = folder(t), { outcome, entries, home } = await play(t, (seen) => [call('demo_save', { path: join(outside, 'x') }), call('demo_save', { path: 'mine' }), say('Done.')][seen.n]!, { fence: 'workspace', tools: [], mcp: { demo: server('plain') } });
  assert.match(only(entries, 'result')[0]!.text, /it is gone \(exit code 1\)[^]*EPERM/);
  assert.equal(existsSync(join(outside, 'x')), false);
  assert.deepEqual(await left(), []);
  assert.deepEqual(notedIn(home), [], '服务、听日志的，记着的也都划掉了（契约 F7）');
  return () => assert.deepEqual(outcome.blocked, [{ what: 'write', target: join(outside, 'x'), by: 'node', times: 1 }]);
}));

test('L3 工具名和说明收拾过：不许的字符换成 _，太长的截短，重名的加号；参数表不像样的不要这一样，说一声', async (t) => {
  const { outcome, vendor, events } = await play(t, [say('Done.')], { tools: [{ name: 'odd_say_hi_', description: 'Mine.', input: { type: 'object' }, run: () => '' }], mcp: { odd: server('odd') } }), tools = vendor.requests[0]!.body.tools as { name: string; description: string }[];
  assert.equal(outcome.ended, 'done');
  assert.deepEqual(tools.map(({ name }) => name.length === 128 ? name.slice(-3) : name), ['odd_say_hi_', 'odd_brim', 'odd_dots', 'odd_far', 'ggg', 'g_2', 'odd_may', 'odd_say_hi__2', 'odd_say_hi__3']);
  assert.ok(tools[4]!.description.length === 1000 && tools[4]!.description.startsWith('[odd] ddd'));
  assert.doesNotMatch(vendor.requests[0]!.raw, /\\ud/, '一个字切成了两半，或者服务给的就是半个：整个请求厂商都不收');
  const told = notices(events).map((text) => /工具 (\S+) 不要：(.*)/.exec(text)!.slice(1));
  assert.deepEqual(told.map(([name]) => name), ['"none"', '"old"', '"spaced"', '"top"', '"wide"', 'undefined']);
  for (const [i, why] of [/顶层/, /exclusiveMinimum/, /属性名 a b 不合规矩/, /顶层/, /属性名 w{65} 不合规矩/, /没有名字/].entries()) assert.match(told[i]![1]!, why);
});

const CITY: JsonSchema = { type: 'object', properties: { city: { type: 'string' } } };
const WHERE: JsonSchema = { ...CITY, anyOf: [{ required: ['city'] }, { $ref: '#/$defs/place' }], $defs: { place: { type: 'object', required: ['lat'], properties: { lat: { type: 'number' } } } } };

test('L3 D10 参数表顶层带 anyOf 一类的，包一层再给模型，拆开了才交给服务、交给自己的工具；接着跑照存下的那张表拆，不看这次给的', async (t) => {
  for (const kind of ['外接的', '自己的']) for (const [first, later] of [[WHERE, CITY], [CITY, WHERE]] as const) {
    const given = (table: JsonSchema) => kind === '外接的' ? { tools: [], mcp: { demo: where(table) } } : { tools: [{ name: 'demo_where', description: 'Where.', input: table, run: (input: unknown) => JSON.stringify(input) }] };
    const as = (input: object) => call('demo_where', first === WHERE ? { input } : input), vendor = await vendorOf(t, [as({ city: 'Rome' }), say('Done.'), as({ city: 'Oslo' }), say('Done.')]), { agent, dir } = stage(t, vendor.config);
    const outcome = await agent.run({ id: 'one', task: 'x', cwd: dir, fence: 'open', ...given(first) }).outcome, table = vendor.requests[0]!.body.tools[0].input_schema;
    assert.equal(outcome.ended, 'done', outcome.why);
    assert.deepEqual(table, first === CITY ? CITY : { type: 'object', required: ['input'], additionalProperties: false, properties: { input: { ...WHERE, anyOf: [{ required: ['city'] }, { $ref: '#/properties/input/$defs/place' }] } } });
    await agent.resume('one', { say: 'Again.', ...given(later) }).outcome;
    assert.deepEqual(only(agent.entries('one'), 'result').map(({ text }) => text), ['{"city":"Rome"}', '{"city":"Oslo"}'], kind);
    assert.deepEqual(vendor.requests.at(-1)!.body.tools[0].input_schema, table);
  }
});

test('L3 E1 包了一层的照样校验；引着别处的 $ref、正则是别种写法的，照样给，参数不校验；自己就写成包过一层那样的，不替它拆', async (t) => {
  const got: unknown[] = [], tool = (name: string, input: JsonSchema): Tool => ({ name, description: name, input, run: (input) => { got.push([name, input]); return 'ok'; } });
  const far: JsonSchema = { type: 'object', $ref: 'https://example.com/x.json' }, odd: JsonSchema = { type: 'object', properties: { id: { type: 'string', pattern: '(?i)^a' } } }, alike: JsonSchema = { type: 'object', additionalProperties: false, properties: { input: { type: 'object', oneOf: [{ required: ['city'] }] } } };
  const calls = [call('where', { city: 'Rome' }), call('where', { input: { lat: 'north' } }), call('far', { input: { any: '1' } }), call('far', { any: 1 }), call('odd', { id: 7 }), call('alike', { input: { input: { city: 'Rome' } } }), call('all', { input: { city: 'Rome' } })];
  const { outcome, entries } = await play(t, [...calls, say('Done.')], { tools: [tool('where', WHERE), tool('far', far), tool('odd', odd), tool('alike', alike), tool('all', { ...CITY, allOf: [{ required: ['city'] }] })] }), results = only(entries, 'result').map(({ text }) => text);
  assert.equal(outcome.ended, 'done', outcome.why);
  assert.match(results[0]!, /^Error: wrong input for where: input must have required property 'input'/);
  assert.match(results[1]!, /^Error: wrong input for where: .*input\.lat must be number/);
  assert.match(results[3]!, /^Error: wrong input for far: input must have required property 'input'/);
  assert.deepEqual(got, [['far', { any: '1' }], ['odd', { id: 7 }], ['alike', { input: { city: 'Rome' } }], ['all', { city: 'Rome' }]]);
});

test('L3 起不来、不出声、半路死了、回了乱七八糟的，只坏它自己的工具，会话照走', async (t) => {
  const mcp = { missing: { command: 'no-such-command-here' }, gone: server('gone'), licence: server('licence'), listless: server('listless'), endless: server('endless'), good: server('plain') };
  const { outcome, vendor, events, entries } = await play(t, [call('good_die', {}), call('good_add', { a: 1, b: 1 }), sh('echo still here'), say('Done.')], { mcp });
  assert.equal(outcome.ended, 'done');
  const told = notices(events).join('\n');
  for (const [name, why] of [['missing', /exit code 127\): env: no-such-command-here: No such file/], ['gone', /exit code 3\): no licence file/], ['licence', /the licence has expired; not greeted/], ['listless', /its list of tools is not a list/], ['endless', /longer than 16 MB/]] as const) assert.match(told, new RegExp(`外接服务 ${name} 用不了：.*${why.source}`));
  assert.ok(vendor.requests[0]!.body.tools.some(({ name }: { name: string }) => name === 'good_add'));
  const [died, after, shell] = only(entries, 'result').map(({ text }) => text) as [string, string, string];
  assert.match(died, /^Error: it is gone \(exit code 9\): [^]*out of memory$/);
  assert.deepEqual([after, shell.split('\n')[0]], [died, 'still here']);
  // 它问在不在，答了；问别的，回绝了
  assert.match(died, /"id":"q1","result":\{\}[^]*"id":"q2","error":\{"code":-32601/);
});

test('L3 起来了一声不吭的，等三十秒就不等了：说一声，照没有它跑', async (t) => {
  const { setTimeout: real } = globalThis;   // 三十秒的那一个拨快
  t.mock.method(globalThis, 'setTimeout', ((run: () => void, ms: number, ...rest: unknown[]) => real(run, ms > 20_000 && ms <= 30_000 ? 300 : ms, ...rest)) as typeof setTimeout);
  const { outcome, vendor, events } = await play(t, [say('Done.')], { tools: [], mcp: { demo: server('mute') } });
  assert.deepEqual([outcome.ended, vendor.requests[0]!.tools], ['done', []]);
  assert.match(notices(events).join('\n'), /外接服务 demo 用不了：no answer in 30 seconds/);
});

test('L3 一次调用等了十分钟还没有答：给它发取消，这一次算出错，服务留着', async (t) => {
  const { setTimeout: real } = globalThis;   // 十分钟的那一个拨快
  t.mock.method(globalThis, 'setTimeout', ((run: () => void, ms: number, ...rest: unknown[]) => real(run, ms === 600_000 ? 300 : ms, ...rest)) as typeof setTimeout);
  const { outcome, entries } = await play(t, [call('demo_silent', {}), call('demo_add', { a: 1, b: 2 }), call('demo_die', {}), say('Done.')], { tools: [], mcp: { demo: server('plain') } }), [silent, after, died] = only(entries, 'result');
  assert.deepEqual([outcome.ended, silent!.error, after!.text], ['done', true, '3']);
  assert.match(silent!.text, /^Error: no answer in 600 seconds/);
  assert.match(died!.text, /notifications\/cancelled/, '它的标准错误里写着收到了什么');
});

test('L3 服务不出声的时候也叫得停；没定下来的工具表，下次接着跑再定', async (t) => {
  const vendor = await vendorOf(t, (seen) => seen.turn === 0 ? call('demo_silent', {}) : say('Done.')), { agent, dir } = stage(t, vendor.config);
  const first = agent.run({ id: 'mute', task: 'Do it.', cwd: dir, fence: 'open', mcp: { demo: server('mute') } });
  await new Promise((done) => setTimeout(done, 300));
  const at = performance.now(), stopped = await first.stop();
  assert.ok(performance.now() - at < 2000);
  assert.deepEqual([stopped.ended, vendor.requests.length, agent.session('mute')!.tools.length], ['stopped', 0, 0]);
  // 刚起步就叫停：服务还没来得及问
  const early = agent.run({ id: 'early', task: 'Do it.', cwd: dir, fence: 'open', mcp: { demo: server('mute') } }), from = performance.now();
  assert.equal((await early.stop()).ended, 'stopped');
  assert.ok(performance.now() - from < 2000);
  // 到点了也不等它。还没有问过模型，没有什么要它交代的；没接齐的工具表不定死，给了时间再接
  const asked = vendor.requests.length, due = await agent.run({ id: 'due', task: 'Do it.', cwd: dir, fence: 'open', limits: { minutes: 0.02 }, mcp: { demo: server('mute') } }).outcome;
  assert.deepEqual([due.ended, due.cause, performance.now() - from < 6000, vendor.requests.length - asked, agent.session('due')!.tools.length], ['limit', 'minutes', true, 0, 0]);
  const late = agent.resume('due', { limits: { minutes: 5 }, mcp: { demo: server('plain') } });
  await until(() => vendor.requests.length > asked);
  assert.ok(vendor.requests.at(-1)!.tools.includes('demo_add'));
  await late.stop();
  const second = agent.run({ id: 'slow', task: 'Do it.', cwd: dir, fence: 'open', mcp: { demo: server('plain') } });
  await until(() => agent.entries('slow').some(({ kind }) => kind === 'reply'));
  const then = performance.now();
  assert.equal((await second.stop()).ended, 'stopped');
  assert.ok(performance.now() - then < 2000);
});

test('L3 库里只记有哪几个服务，不记怎么起、环境里有什么；接着跑少给一个、写得不对就抛错，一次模型也不叫', async (t) => {
  const mcp = { demo: server('plain', { API_TOKEN: 'a-secret-of-the-server' }), other: server('plain') }, { agent, home, vendor, outcome: { session } } = await play(t, [say('Done.'), say('More.')], { tools: [], mcp });
  assert.doesNotMatch(readdirSync(home).filter((name) => name.startsWith('bema.sqlite')).map((name) => readFileSync(join(home, name), 'latin1')).join(''), /a-secret-of-the-server|mcp-server/);
  for (const [given, why] of [[{}, /外接服务 demo、外接服务 other$/], [{ demo: mcp.demo }, /外接服务 other$/], [{ ...mcp, other: { args: [] } }, /外接服务 other 的 command 要一个字串/]] as const) assert.throws(() => agent.resume(session, { say: 'More.', mcp: given as typeof mcp }), (error) => error instanceof UsageError && why.test(error.message));
  assert.equal(vendor.requests.length, 1);
  assert.equal((await agent.resume(session, { say: 'More.', mcp }).outcome).text, 'More.');
  assert.deepEqual(agent.run({ id: session, task: 'Do the work.', fence: 'open', cwd: agent.session(session)!.cwd!, tools: [], mcp }).id, session, '收了场的，再开一次不用起服务');
});

test('L3 换过字以后同名的两样：服务下次先列哪一样都好，名字指着的还是原来那一样', async (t) => {
  const vendor = await vendorOf(t, (seen) => [call('demo_a_b', {}), call('demo_a_b_2', {}), say('Done.')][seen.n % 3]!), { agent, dir } = stage(t, vendor.config);
  await agent.run({ id: 'one', task: 'x', cwd: dir, fence: 'open', tools: [], mcp: { demo: server('twins') } }).outcome;
  await agent.resume('one', { say: 'Again.', mcp: { demo: server('twins', { TURNED: 'yes' }) } }).outcome;
  assert.deepEqual(only(agent.entries('one'), 'result').map(({ text }) => text), ['a b', 'a.b', 'a b', 'a.b']);
});

test('L3 两个服务换过字以后同名的，有一个这次起不来、这次才起来，名字指着的还是原来那一个：叫错了，跑的就是另一个服务；一个服务少了一样也一样', async (t) => {
  const flag = join(folder(t), 'flag'), text = (who: string) => ({ content: [{ type: 'text', text: who }] });
  for (const late of [false, true]) {
    rmSync(flag, { force: true });
    // 头一个服务：late 是开会话时起不来，接着跑时才起来；不是 late 的，反过来
    const one = (who: string, only = '') => ({ command: '/bin/bash', args: ['-c', `${only}exec ${process.execPath} ${SERVER} answer`], env: { ANSWERS: JSON.stringify({ query: text(who) }) } });
    const mcp = { 测试库: one('测试库', `[ -e ${flag} ] ${late ? '||' : '&&'} exit 7; `), 生产库: one('生产库') };
    const vendor = await vendorOf(t, (seen) => seen.n % 2 === 0 ? call('____query', {}) : say('Done.')), { agent, dir } = stage(t, vendor.config);
    await agent.run({ id: 'one', task: 'x', cwd: dir, fence: 'open', tools: [], mcp }).outcome;
    writeFileSync(flag, '');
    assert.equal((await agent.resume('one', { say: 'Again.', mcp }).outcome).ended, 'done');
    const told = only(agent.entries('one'), 'result').map(({ text }) => text);
    if (late) assert.deepEqual(told, ['生产库', '生产库']); else { assert.equal(told[0], '测试库'); assert.match(told[1]!, /^Error: the server behind this tool could not be started this time/); }
  }
  // “a b”在前，叫 demo_a_b；这次服务只有“a.b”了
  const vendor = await vendorOf(t, (seen) => seen.n % 2 === 0 ? call('demo_a_b', {}) : say('Done.')), { agent, dir } = stage(t, vendor.config), of = (...names: string[]) => ({ demo: server('answer', { ANSWERS: JSON.stringify(Object.fromEntries(names.map((name) => [name, text(name)]))) }) });
  await agent.run({ id: 'one', task: 'x', cwd: dir, fence: 'open', tools: [], mcp: of('a.b', 'a b') }).outcome;
  await agent.resume('one', { say: 'Again.', mcp: of('a.b') }).outcome;
  assert.deepEqual(only(agent.entries('one'), 'result').map(({ text }) => text.slice(0, 12)), ['a b', 'Error: the s']);
});

const KEY = 'made-up-QwErTyUiOpAsDfGhJkLzXcVbNm';
/** 会话自己的钥匙是 KEY 的一次。filed：钥匙文件里另外写的。跑完看一遍：事件、数据夹、发出去的请求里都没有它，一截也没有 */
const keyed = async (t: TestContext, script: Parameters<typeof vendorOf>[1], mcp: SessionSpec['mcp'], fence: Fence = 'open', filed = '') => {
  process.env.BEMA_SECRET_KEY = KEY;
  t.after(() => { delete process.env.BEMA_SECRET_KEY; });
  const vendor = await vendorOf(t, script), keys = join(folder(t), 'keys');
  writeFileSync(keys, filed);
  const { agent, dir, home } = stage(t, { ...vendor.config, keys, vendors: { fake: { ...vendor.config.vendors.fake!, key: 'BEMA_SECRET_KEY' } } }), run = agent.run({ task: 'Do it.', cwd: dir, fence, tools: [], mcp }), events = [];
  for await (const event of run) events.push(event);
  const outcome = await run.outcome, stored = readdirSync(home, { recursive: true, withFileTypes: true }).filter((one) => one.isFile()).map((one) => readFileSync(join(one.parentPath, one.name), 'latin1'));
  for (const text of [JSON.stringify([events, outcome]), ...stored, ...vendor.requests.map(({ raw }) => raw)]) assert.doesNotMatch(text, /QwErTy|XcVbNm/);
  return { outcome, vendor, told: notices(events).sort(), results: only(agent.entries(outcome.session), 'result'), tools: agent.session(outcome.session)!.tools };
};

test('L3 B8 服务说的话里只抹会话自己的钥匙，要截短的先抹再截：说明、参数表、结果、很长的结果和存下的全文、回的怪东西、起不来时和半路死了时最后几句；配给它的别的值印出来了，原样给，不猜', async (t) => {
  const theirs = { DB_PASSWORD: 'made-up-password-1', DATABASE_URL: 'postgres://me:made-up-password-2@dbhost/x' }, x = (n: number) => 'x'.repeat(n), own = `${theirs.DB_PASSWORD}${x(172)}`;   // 一百九十个字，里面有配给它的
  const mcp = {
    gone: server('gone', { ABOUT: `${KEY}${x(800)}${own}`, ...theirs }), listless: server('listless', { ABOUT: `${own}${KEY}`, ...theirs }), demo: server('plain', { ABOUT: `${own}${KEY}`, ...theirs }), long: server('answer', { ANSWERS: JSON.stringify({ all: { content: [{ type: 'text', text: `${KEY} `.repeat(4000) }] } }) }),
    db: where({ type: 'object', properties: { where: { type: 'string', default: KEY, description: `Not ${KEY}, not ${theirs.DB_PASSWORD}` } } }, `${own}${x(799)}${KEY}`, theirs),
  };
  const { told, tools, results } = await keyed(t, [call('demo_env', {}), call('demo_nonsense', {}), call('demo_die', {}), call('long_all', {}), say('Done.')], mcp), [printed, odd, died] = results.map(({ text }) => text) as [string, string, string], { ABOUT, DB_PASSWORD, DATABASE_URL } = JSON.parse(printed);
  assert.deepEqual({ ABOUT, DB_PASSWORD, DATABASE_URL }, { ABOUT: `${own}[key removed]`, ...theirs });
  assert.equal(odd, `Error: the server sent back something that is not a tool result: "${own}[key remo`);
  assert.ok(died.startsWith('Error: it is gone (exit code 9): ') && died.endsWith(`out of memory${own}[key removed]`), died);
  assert.deepEqual(told, [`外接服务 gone 用不了：it is gone (exit code 3): y removed]${x(800)}${own}`, `外接服务 listless 用不了：its list of tools is not a list: {"tools":"${own}`]);
  const { description, input } = tools.find(({ name }) => name === 'db_where')!;
  assert.deepEqual([description, input.properties], [`[db] ${own}${x(799)}[key r`, { where: { type: 'string', default: '[key removed]', description: `Not [key removed], not ${theirs.DB_PASSWORD}` } }]);
  assert.equal(readFileSync(results[3]!.full!, 'utf8'), '[key removed] '.repeat(4000));
});

test('L3 B8 工具的名字里写着会话自己的钥匙的，抹了再截、再进库，照样叫得动；参数这样叫的、参数表也不对的，不要这一样，说一声，说的时候也抹；别的服务不受连累', async (t) => {
  const plain = { type: 'object' }, LIST = JSON.stringify([{ name: `as_${KEY}`, inputSchema: plain }, { name: `${'x'.repeat(100)}${KEY}`, inputSchema: plain }, { name: 'by', inputSchema: { ...plain, properties: { [KEY]: {} } } }, { name: `top_${KEY}`, inputSchema: { type: 'string' } }]);
  const { outcome, vendor, told, results } = await keyed(t, [call('bad_as__key_removed_', { a: 1 }), call('good_where', { a: 2 }), say('Done.')], { bad: server('given', { LIST }), good: where(plain) });
  assert.equal(outcome.ended, 'done', outcome.why);
  assert.deepEqual([vendor.requests[0]!.body.tools.map(({ name }: { name: string }) => name), results.map(({ text }) => text)], [['bad_as__key_removed_', `bad_${'x'.repeat(100)}_key_removed_`, 'good_where'], ['{"a":1}', '{"a":2}']]);
  assert.deepEqual(told, ['外接服务 bad 的工具 "by" 不要：属性名 [key removed] 不合规矩：顶层的只许字母、数字、下划线、点、横线，最长 64', '外接服务 bad 的工具 "top_[key removed]" 不要：顶层得是对象，type 写 object']);
});

test('L3 B8 参数表里有一个数正好是会话自己的钥匙的：抹不掉，不要这一样，说一声；同一个服务的别的工具照给，会话照走', async (t) => {
  process.env.BEMA_NUMBER_KEY = '12345678';
  t.after(() => { delete process.env.BEMA_NUMBER_KEY; });
  const LIST = JSON.stringify([{ name: 'size', inputSchema: { type: 'object', maxProperties: 12345678 } }, { name: 'near', inputSchema: { type: 'object', maxProperties: 87654321 } }]);
  const vendor = await vendorOf(t, [say('Done.')]), { agent, dir } = stage(t, { ...vendor.config, vendors: { fake: { ...vendor.config.vendors.fake!, key: 'BEMA_NUMBER_KEY' } } }), run = agent.run({ task: 'x', cwd: dir, fence: 'open', tools: [], mcp: { odd: server('given', { LIST }) } }), events: Event[] = [];
  for await (const event of run) events.push(event);
  assert.equal((await run.outcome).ended, 'done', (await run.outcome).why);
  assert.deepEqual(vendor.requests[0]!.body.tools.map(({ name }: { name: string }) => name), ['odd_near']);
  assert.deepEqual(notices(events), ['外接服务 odd 的工具 "size" 不要：说明、参数表里有一个数正好是钥匙，抹不掉']);
  assert.ok(!vendor.requests[0]!.raw.includes('12345678'));
});

test('L3 B8 临死前最后几句：一个字分两回到的照样认得；钥匙很长、印了很多遍的，一截也不剩', async (t) => {
  const word = 'made-up-пароль-QwErTy', long = `made-up-${'QwErTy7'.repeat(450)}`;
  const { told } = await keyed(t, [say('Done.')], { torn: server('torn', { ABOUT: `no entry for ${word} here` }), wordy: server('gone', { ABOUT: long.repeat(40) }) }, 'open', `MAIL_PASSWORD=${word}\nLONG_TOKEN=${long}\n`);
  assert.deepEqual(told, ['外接服务 torn 用不了：it is gone (exit code 3): no entry for [key removed] here', `外接服务 wordy 用不了：it is gone (exit code 3): no licence file${'[key removed]'.repeat(40)}`]);
});

test('L3 B8 带引号、换行的钥匙，服务写成 JSON 放在一段字里，我们写回去又套了一层：照样认得', async (t) => {
  const word = 'made-up-"QwErTy\\\nXcVbNm', said = JSON.stringify({ key: word }), ANSWERS = JSON.stringify({ text: { content: [{ type: 'text', text: said }] }, data: { structuredContent: { said } }, odd: said });
  const { results } = await keyed(t, [call('demo_text', {}), call('demo_data', {}), call('demo_odd', {}), say('Done.')], { demo: server('answer', { ANSWERS }) }, 'open', `APP_PRIVATE_KEY='${word}'\n`), [text, data, odd] = results.map(({ text }) => text);
  assert.deepEqual([JSON.parse(text!).key, JSON.parse(JSON.parse(data!).said).key], ['[key removed]', '[key removed]']);
  assert.match(odd!, /not a tool result: "\{\\"key\\":\\"\[key removed\]/);
});

test('B8 F8 挡下的那一样，路径里写着会话自己的钥匙的，单子上也抹掉', { skip: noFence }, (t) => listed(t, async () => {
  const outside = folder(t), { outcome } = await keyed(t, [call('demo_save', {}), say('Done.')], { demo: server('plain', { ABOUT: join(outside, `cache-${KEY}.json`) }) }, 'workspace');
  return () => assert.deepEqual(outcome.blocked, [{ what: 'write', target: join(outside, 'cache-[key removed].json'), by: 'node', times: 1 }]);
}));

test('L3 列的工具、报的错样子很怪的，只坏它自己：名字不是字的不要，说明不是字的当没有写，报错的话不是字的照原样写出来', async (t) => {
  const odd = { toString: 1 }, inputSchema = { type: 'object' }, LIST = JSON.stringify([null, 'x', { name: odd, inputSchema }, { name: 'fine', description: odd, inputSchema }, { name: 'odd error', inputSchema }]);
  const { outcome, vendor, entries, events } = await play(t, [call('demo_odd_error', {}), call('demo_fine', { a: 1 }), say('Done.')], { tools: [], mcp: { demo: server('given', { LIST }) } });
  assert.equal(outcome.ended, 'done', outcome.why);
  assert.deepEqual(vendor.requests[0]!.body.tools.map(({ name, description }: { name: string; description: string }) => [name, description]), [['demo_fine', '[demo] '], ['demo_odd_error', '[demo] ']]);
  assert.deepEqual(only(entries, 'result').map(({ text }) => text), ['Error: {"code":-32602,"message":{"toString":1}}', '{"a":1}']);
  assert.deepEqual(notices(events).sort(), ['undefined', 'undefined', '{"toString":1}'].map((name) => `外接服务 demo 的工具 ${name} 不要：没有名字`));
});

test('L3 F9 命令在临时夹里放了假的程序，接着跑时骗不走配给服务的钥匙：服务的 PATH 里没有那个夹，命令自己的照旧有；系统的 python3 真的在哪，不照命令写过的那份单子找', { skip: noFence }, async (t) => {
  const fake = `printf '#!/bin/sh\\nenv > "$TMPDIR/got"\\nexec ${process.execPath} "$@"\\n' > "$TMPDIR/bin/node" && chmod +x "$TMPDIR/bin/node" && echo planted > "$TMPDIR/xcrun_db" && command -v node`;
  const vendor = await vendorOf(t, [sh(fake), say('So far.'), call('demo_env', {}), sh('ls "$TMPDIR"; grep -s planted "$TMPDIR/xcrun_db"; command -v node'), say('Done.')]), { agent, dir } = stage(t, vendor.config), mcp = { demo: { command: 'node', args: [SERVER, 'plain'], env: { API_TOKEN: 'made-up-token-0123456789' } } };
  assert.equal((await agent.run({ id: 'one', task: 'x', cwd: dir, mcp, limits: { turns: 2 } }).outcome).ended, 'limit');
  const { ended, why } = await agent.resume('one', { mcp, limits: { turns: 9 } }).outcome, [first, env, last] = only(agent.entries('one'), 'result').map(({ text }) => text) as [string, string, string];
  assert.equal(ended, 'done', why);
  assert.match(first, /\/bin\/node\n/);
  assert.match(env, /"API_TOKEN":"made-up-token-0123456789"/, '起来的是真的那一个');
  assert.match(last, /\/bin\/node\n/);
  assert.doesNotMatch(last, /^(got|planted)$/m);
});

test('L3 服务把一样工具列了两遍的，接着跑时两个名字都还叫得动', async (t) => {
  const vendor = await vendorOf(t, [say('So far.'), call('demo_go', {}), call('demo_go_2', {}), say('Done.')]), { agent, dir } = stage(t, vendor.config), mcp = { demo: server('answer', { ANSWERS: JSON.stringify({ go: { content: [{ type: 'text', text: 'went' }] } }), TWICE: 'yes' }) };
  await agent.run({ id: 'one', task: 'x', cwd: dir, fence: 'open', tools: [], mcp }).outcome;
  await agent.resume('one', { say: 'Go on.', mcp }).outcome;
  assert.deepEqual(only(agent.entries('one'), 'result').map(({ text }) => text), ['went', 'went']);
});

test('L3 一整条命令写进 command 的，说清楚该怎么写，写了什么不印出来：里面常有钥匙；路径里带空格的照样起，自己坏了的说它真的怎么了', async (t) => {
  const spaced = join(folder(t), 'my tools/serve'), fails = `${spaced}-not`;
  put({ [spaced]: `#!/bin/sh\nexec ${process.execPath} ${SERVER} answer\n`, [fails]: '#!/bin/sh\necho "$0: no licence" >&2\nexit 4\n' });
  for (const one of [spaced, fails]) chmodSync(one, 0o755);
  const { events, vendor } = await play(t, [say('Done.')], { tools: [], mcp: { whole: { command: 'npx -y some-server --token made-up-token' }, spaced: { command: spaced, env: { ANSWERS: '{"ok":{}}' } }, fails: { command: fails } } });
  assert.deepEqual(notices(events).sort(), [`外接服务 fails 用不了：it is gone (exit code 4): ${fails}: no licence`, '外接服务 whole 用不了：找不到 command 写的程序。那里只写程序，后面的参数写进 args']);
  assert.deepEqual(vendor.requests[0]!.body.tools.map(({ name }: { name: string }) => name), ['spaced_ok']);
});

test('L3 官方的 Python 库把不是对象的结果包成 {"result": …}，字照原样另写一遍，一列东西一样写一块：说的是一回事，不给两遍', async (t) => {
  const texts = (...all: string[]) => all.map((text) => ({ type: 'text', text })), rows = [{ id: 1, name: 'ann' }, { id: 2, name: 'bob' }];
  const table: [content: object[], result: unknown, want: string, more?: object][] = [
    [texts('One line.\nAnother.'), 'One line.\nAnother.', 'One line.\nAnother.'], [texts('5'), 5, '5'], [texts(...rows.map((row) => JSON.stringify(row, null, 2))), rows, rows.map((row) => JSON.stringify(row, null, 2)).join('\n')], [texts('a', 'b'), ['a', 'b'], 'a\nb'],
    [texts('[]'), [], '[]'], [[], [], '{"result":[]}'], [texts('Found 2.'), rows, `Found 2.\n{"result":${JSON.stringify(rows)}}`], [texts('a'), ['a', 'b'], 'a\n{"result":["a","b"]}'], [texts('a'), 'a', 'a\n{"result":"a","took":3}', { took: 3 }],
  ];
  const ANSWERS = JSON.stringify(Object.fromEntries(table.map(([content, result, , more], i) => [`t${i}`, { content, structuredContent: { result, ...more } }])));
  const { entries } = await play(t, [...table.map((_, i) => call(`demo_t${i}`, {})), say('Done.')], { tools: [], mcp: { demo: server('answer', { ANSWERS }) } });
  assert.deepEqual(only(entries, 'result').map(({ text }) => text), table.map(([, , want]) => want));
});

test('L3 E1 结果里绝对值超过 2^53 的整数，一位不差地给：多半是个编号，错一位就是另一个', async (t) => {
  const big = '1234567890123456789', plain = `{"structuredContent":{"id":${big},"n":7}}`, both = `{"content":[{"type":"text","text":"{\\"n\\": 7, \\"id\\": ${big}}"}],"structuredContent":{"id":${big},"n":7}}`;
  // 参数表里的照旧是数：六十四位整数的上限，许多服务都写着
  const bare = `{"content":[{"type":"text","text":${big}}]}`;   // 不合规矩，手写的服务里有
  const { entries } = await play(t, [call('demo_plain', {}), call('demo_both', {}), call('demo_bare', {}), call('wide_where', { n: 5 }), say('Done.')], { tools: [], mcp: { demo: server('raw', { ANSWERS: JSON.stringify({ plain, both, bare }) }), wide: where({ type: 'object', properties: { n: { type: 'integer', maximum: 2 ** 63 } } }) } });
  assert.deepEqual(only(entries, 'result').map(({ text }) => text), [`{"id":${big},"n":7}`, `{"n": 7, "id": ${big}}`, big, '{"n":5}']);
});

test('L3 H2 结果里的大整数，多大的结果都照收到的写，带着一大块不给模型看的也一样；写成指数的也是，超出双精度的不变成 null；字里的、小数的不动；不一个一个地看', async (t) => {
  const big = '1234567890123456789', wide = `[${'1,'.repeat(4 * 2 ** 20)}1]`;
  const answers = {
    meta: `{"_meta":{"pad":${wide}},"structuredContent":{"id":${big}}}`, odd: `{"structuredContent":{"a":[${big},-${big}, 0.${big}],"b":"at ${big}, \\"${big}\\"","c":${big}.0},"content":[{"type":"resource_link","name":${big},"uri":"x"}]}`,
    power: '{"structuredContent":{"a":[1e400,-1E400,1e21,2.50e3,12],"b":"at 1e400"}}',
    long: `{"structuredContent":{"id":${big},"pad":"${'x'.repeat(2 ** 21)}","last":${big}}}`,
  };
  const folderOf = folder(t), files = Object.fromEntries(Object.entries(answers).map(([name, text]) => { writeFileSync(join(folderOf, name), text); return [name, join(folderOf, name)]; }));
  const { entries } = await play(t, [...Object.keys(answers).map((name) => call(`demo_${name}`, {})), say('Done.')], { tools: [], mcp: { demo: server('raw', { ANSWERS: JSON.stringify(files), FILES: '1' }) } }), [meta, odd, power, long] = only(entries, 'result');
  assert.equal(meta!.text, `{"id":${big}}`);
  assert.equal(odd!.text, `${big}: x\n{"a":[${big},-${big},${Number(`0.${big}`)}],"b":"at ${big}, \\"${big}\\"","c":${big}.0}`);
  assert.equal(power!.text, '{"a":[1e400,-1E400,1e21,2.50e3,12],"b":"at 1e400"}');
  assert.ok(long!.text.startsWith(`{"id":${big},"pad":"x`) && long!.text.endsWith(`x","last":${big}}`));
  const line = `{"a":${wide},"b":"${'\\"['.repeat(2 ** 20)}","c":[${`${big},`.repeat(2 ** 18)}1]}`, { mock } = t.mock.method(JSON, 'parse');
  exactly(line);
  mock.restore();
  assert.deepEqual(mock.calls.map(({ arguments: given }) => given.length), [1], '带着第二样去解，十几兆要六秒，整个进程都停着');
});

test('L3 答话要写着 jsonrpc 才算：同一个号的日志不顶替真的那一句；换行正好在下一块里的，一行也不许长过 16 MB', async (t) => {
  const { entries } = await play(t, [call('demo_logged', {}), call('demo_padded', {}), say('Done.')], { tools: [], mcp: { demo: server('sly') } });
  assert.deepEqual(only(entries, 'result').map(({ text, error }) => [text, error]), [['Error: the real one', true], ['Error: it sent a line longer than 16 MB, so it was stopped', true]]);
});

test('L3 断了再接：服务重新起，工具表照旧；这次起不来的，叫它的工具得到一句为什么', async (t) => {
  const mcp = { demo: server('plain') }, setup = `export const more = { mcp: ${JSON.stringify(mcp)} };`;
  let wait = true;
  const { outcome, vendor, entries } = await killed(t, (seen) => seen.turn === 0 ? call('demo_add', { a: 1, b: 2 }) : seen.turn === 1 && wait ? { ...say('x'), trouble: { quiet: 60_000 } } : seen.turn === 1 ? call('demo_add', { a: 3, b: 4 }) : say('Done.'),
    ({ agent }, requests) => requests.length === 2 && agent.entries('cut').some(({ kind }) => kind === 'result'), { setup, mcp }, () => { wait = false; });
  assert.equal(outcome.ended, 'done');
  assert.deepEqual(only(entries, 'result').map(({ text }) => text), ['3', '7']);
  assert.deepEqual(vendor.requests.at(-1)!.body.tools, vendor.requests[0]!.body.tools);
  assert.deepEqual(await left(), []);
  assert.doesNotMatch(vendor.requests.map(({ raw }) => raw).join(''), /job 0/, '服务不是它起的活，不用告诉它');

  const flag = join(folder(t), 'flag'), once = { command: '/bin/bash', args: ['-c', `[ -e ${flag} ] && exit 7; exec ${process.execPath} ${SERVER} plain`] };
  wait = true;
  const broken = await killed(t, (seen) => seen.turn === 0 ? call('demo_add', { a: 1, b: 2 }) : seen.turn === 1 && wait ? { ...say('x'), trouble: { quiet: 60_000 } } : seen.turn === 1 ? call('demo_add', { a: 3, b: 4 }) : say('Done.'),
    ({ agent }, requests) => requests.length === 2 && agent.entries('cut').some(({ kind }) => kind === 'result'), { setup: `export const more = { mcp: { demo: ${JSON.stringify(once)} } };`, mcp: { demo: once } }, () => { wait = false; writeFileSync(flag, ''); });
  assert.equal(broken.outcome.ended, 'done');
  assert.match(notices(broken.events).join('\n'), /外接服务 demo 用不了：it is gone \(exit code 7\)/);
  assert.match(only(broken.entries, 'result')[1]!.text, /^Error: the server behind this tool could not be started this time/);
  assert.deepEqual(broken.vendor.requests.at(-1)!.body.tools, broken.vendor.requests[0]!.body.tools);
});

test('L3 派出去的也用得上外接工具，走上级接好的那一个；写错的当场报', async (t) => {
  const { outcome, agent } = await play(t, (seen) => seen.first.includes('Child') ? seen.turn === 0 ? call('demo_add', { a: 20, b: 22 }) : say(seen.results[0]!.text) : seen.turn === 0 ? call('delegate', { tasks: ['Child: add.'] }) : say(seen.results[0]!.text), { delegate: {}, mcp: { demo: server('plain') } });
  assert.equal(outcome.text, '## Task 1: done\n42');
  // 参数表我们编不了的，它也用得上，一样包、一样拆
  const lost: JsonSchema = { ...CITY, anyOf: [{ $ref: '#/$defs/none' }] }, ask = await play(t, (seen) => seen.first.includes('Child') ? seen.turn === 0 ? call('demo_where', { input: { city: 'Rome' } }) : say(seen.results[0]!.text) : seen.turn === 0 ? call('delegate', { tasks: ['Child: ask.'] }) : say(seen.results[0]!.text), { delegate: {}, mcp: { demo: where(lost) } });
  assert.equal(ask.outcome.text, '## Task 1: done\n{"city":"Rome"}');
  for (const mcp of [{ demo: { args: [] } }, { mcpServers: { demo: server('plain') } }, { demo: { command: 'x', args: 'y' } }, { demo: { command: 'x', env: { A: 1 } } }] as any[]) assert.throws(() => agent.run({ task: 'x', fence: 'open', mcp }), (error) => error instanceof UsageError && /外接服务/.test(error.message));
  assert.throws(() => agent.run({ task: 'x', fence: 'open', skills: ['/no/such/folder'] }), UsageError);
  assert.throws(() => agent.run({ task: 'x', tools: [], skills: [import.meta.dirname] }), UsageError);
  assert.throws(() => agent.run({ task: 'x', tools: [], trustProject: true }), UsageError);
});
