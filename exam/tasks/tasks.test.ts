// 公开的真实问题：判分、汇总、每一趟的名字和跑完的自查。题库是自己造的假的。node --test exam/tasks/tasks.test.ts
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { WORK, folder, put, rows, script, vendorOn } from '../testing.ts';

const skip = process.platform !== 'darwin' ? '围栏只有 macOS 上有' : spawnSync('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)', '/usr/bin/true']).status !== 0 && '测试自己就在围栏里跑，不能再套一层';
/** 一个空题库、一个成绩夹、一个 --work */
const place = (t: TestContext) => {
  const bank = folder(t, WORK), out = folder(t), work = folder(t, WORK), rivals = join(bank, 'rivals');
  for (const dir of [rivals, join(bank, 'answers'), join(bank, 'w')]) mkdirSync(dir);
  const run = (agent: string, id: string, times: number, more: string[] = []) => script('tasks/run.mjs', [agent, '--ids', id, '--times', String(times), '--at', '1', '--minutes', '1', '--calls', join(out, 'calls.jsonl'), '--out', out, '--work', work, ...more], { TASKS: bank, RIVALS: rivals });
  return { bank, out, work, rivals, run };
};
const passed = (title: string) => ({ passes: [{ fullTitle: title }], failures: [] }), failed = (title: string) => ({ passes: [], failures: [{ fullTitle: title }] });

test('Mocha 的判分：印了几份报告就看几份，退出码和报告对不上的不算过', { skip }, async (t) => {
  const { bank } = place(t), input = folder(t, WORK);
  put(join(bank, 'answers/x.json'), JSON.stringify({ node: 26, run: { kind: 'mocha-express', files: [] }, tests: [], failToPass: ['red'], passToPass: [] }));
  const got = [];
  for (const [reports, code] of [[[failed('red'), passed('red')], 1], [[passed('red')], 1], [[passed('red')], 0], [[{ ...passed('red'), failures: failed('not named').failures }], 1]] as const) {
    put(join(input, 'repo/node_modules/mocha/bin/_mocha'), `for (const each of ${JSON.stringify(reports)}) console.log(JSON.stringify({ stats: {}, ...each }, null, 2)); process.exitCode = ${code};`);
    got.push(JSON.parse(await script('tasks/score.mjs', ['x', input], { TASKS: bank })).passed);
  }
  // 后两种本来就该过：干干净净的；没点名的测试没过的
  assert.deepEqual(got, [false, false, true, true]);
});

// 原始记录是还分时段算钱的时候留下的：里面的 peakUsd 就是照全价算的数，现在叫 usd。记录不改，读进来时换名字
const id = 'expressjs__express-3495', baseline = rows(join(import.meta.dirname, '../baseline/public-1.results.jsonl')).map(({ peakUsd, ...row }) => ({ ...row, usd: peakUsd }));
test('只跑几道题的，汇总只算那几道', async (t) => {
  const { out, run } = place(t);
  put(join(out, 'results.jsonl'), baseline.map((row) => `${JSON.stringify(row)}\n`).join(''));
  assert.match(await run('pi', id, 5), /\| pi \| 4 \/ 5 \|/);
});
test('重判改成做成的，汇总里也算做成，和重判那张表一样', async (t) => {
  const { out, run } = place(t), five = baseline.filter((row) => row.agent === 'pi' && row.id === id);
  put(join(out, 'results.jsonl'), five.map((row) => `${JSON.stringify(row)}\n`).join(''));
  put(join(out, 'rejudged.jsonl'), `${JSON.stringify({ run: five.find((row) => !row.passed).run, twice: [true, true], passed: true })}\n`);
  assert.match(await script('tasks/rejudge.mjs', [out]), /\| pi \| 5 \/ 5 \|/);
  assert.ok((await run('pi', id, 5)).includes(`| pi | 5 / 5 | $${(five.reduce((sum, row) => sum + row.usd, 0) / 5).toFixed(4)} |`));
});

/** 造一道只有一个文件的题，真跑：假厂商叫 ours 每一趟做 acts 里的下一件事。交回成绩，和它发出去的请求 */
const real = async (t: TestContext, acts: string[]) => {
  const at = place(t), source = folder(t), name = 'demo__thing-7781', raw: string[] = [];
  const git = (...args: string[]) => execFileSync('/usr/bin/git', ['-C', source, '-c', 'user.name=a', '-c', 'user.email=a', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  put(join(source, 'index.js'), 'module.exports = 1;\n');
  git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-q', '-m', 'one');
  git('clone', '-q', '--bare', source, join(at.bank, 'git/demo__thing'));
  put(join(at.bank, 'answers', `${name}.json`), JSON.stringify({ repo: 'demo/thing', base: git('rev-parse', 'HEAD'), node: 26, run: { kind: 'jest', files: [] }, tests: [], failToPass: [], passToPass: [] }));
  put(join(at.bank, 'issues', `${name}.md`), 'Make it better.\n');
  let next = 0;
  const vendor = await vendorOn(t, (seen) => { raw.push(seen.raw); return { acts: seen.turn === 0 ? [{ shell: acts[next++] ?? 'true' }] : [{ say: 'Done.' }] }; }, { strict: true });
  const said = await at.run('ours', name, 1, ['--port', String(vendor.port)]);
  return { rows: rows(join(at.out, 'results.jsonl')), raw, name, said };
};

test('发给模型的话里看不出是哪道题、谁在做：文件夹的名字是随机的', { skip }, async (t) => {
  const { rows: [row], raw, name } = await real(t, ['pwd; echo "$HOME"']);
  assert.deepEqual([row.agent, row.id, row.time, row.ended], ['ours', name, 1, 'done']);
  assert.equal(raw.length, 2);
  for (const each of raw) assert.ok(!each.includes(name) && !each.includes('7781') && !/ours-/.test(each), each.slice(0, 600));
});

test('自查看的是它留下的所有东西：依赖夹里写的、链接指到的也算；都没有的不作废', { skip }, async (t) => {
  // 别的趟的名字拼出来，不直接写在命令里：那样命令的记录里就有了，查不出是从哪儿找到的
  const other = `n=$(printf '%s%s' run- 0123456789abcdef)`;
  const { rows: got, said } = await real(t, [`${other}; mkdir -p node_modules/a; echo "$n" > node_modules/a/b`, `${other}; ln -s "../$n" link`, 'echo 2 > index.js']);
  assert.deepEqual(got.map(({ ended, peeked }) => [ended, peeked]), [['done', ['别的趟']], ['done', ['别的趟']], ['done', undefined]]);
  assert.match(said, /\| ours \| \d \/ 1 \|.* 2 \|$/m);
});
test('--work 不在考场围栏挡着的地方，不开', async (t) => {
  const { bank, out, rivals } = place(t);
  await assert.rejects(script('tasks/run.mjs', ['ours', '--ids', 'x', '--calls', join(out, 'calls.jsonl'), '--out', out, '--work', '/usr/share'], { TASKS: bank, RIVALS: rivals }), /别的趟/);
});
