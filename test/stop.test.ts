// 叫停（契约 H2、F6）。平时各停二十次；要多停几次：STOPS=400 node --test test/stop.test.ts
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { alive, folder, lines, only, sh, stage, until, vendorOf, type Turn } from './help.ts';

const STOPS = Number(process.env.STOPS ?? 20), AT_ONCE = 5;
/** 做这么多遍，几个一起 */
const many = async (one: (n: number) => Promise<void>) => { const queue = Array.from({ length: STOPS }, (_, n) => n); await Promise.all(Array.from({ length: AT_ONCE }, async () => { for (let n = queue.shift(); n !== undefined; n = queue.shift()) await one(n); })); };
/** 手头正在做的事，一样一样轮着来。命令都把自己和子孙的进程号写进 pids */
const doing: Record<string, Turn> = {
  '一条听话的命令': sh('echo $$ >> pids; exec sleep 60'),
  '一条不肯走的命令，还带着子孙': sh(`trap '' TERM INT HUP; echo $$ >> pids; (trap '' TERM; while :; do sleep 0.2; done) & echo $! >> pids; sleep 60 & echo $! >> pids; while :; do sleep 0.2; done`),
  '一条不肯走、一直生一个就走的命令': sh(`echo $$ >> pids; exec /usr/bin/perl -e '$SIG{TERM} = "IGNORE"; for (1..10) { if (!fork) { my $end = time + 60; while (time < $end) { select(undef, undef, undef, 0.002); exit if fork } exit } } sleep 60'`),
  '后台还有活，前台又一条': { acts: [{ shell: 'echo $$ >> pids; exec sleep 60', more: { wait: 0 } }, { shell: 'echo $$ >> pids; exec sleep 60' }] },
  '一直往外吐字的命令': sh('echo $$ >> pids; while :; do echo line; done'),
  '话说到一半不动了': { acts: [{ say: 'One, two, three.' }], trouble: { stallAfter: 0.5 } },
  '话一个字一个字地来': { acts: [{ say: 'word '.repeat(4000) }], trouble: { drip: 200 } },
  '厂商忙，在等着重来': { acts: [], trouble: { status: 529, headers: { 'retry-after': '60' } } },
};

test(`H2 随机时刻叫停 ${STOPS} 次：最慢的也在两秒以内，停完一个进程不剩`, async (t) => {
  const names = Object.keys(doing), took: [number, string][] = [];
  const vendor = await vendorOf(t, (seen) => doing[/^Now: (.*) #\d+$/m.exec(seen.first)![1]!]!);
  await many(async (n) => {
    const name = names[n % names.length]!, set = stage(t, vendor.config), task = `Now: ${name} #${n}`, run = set.agent.run({ task, fence: 'open', cwd: set.dir }), file = join(set.dir, 'pids');
    // 一轮等命令真的起来了再停，一轮问出去了就停：停在哪一刻都有
    const started = 'shell' in (doing[name]!.acts[0] ?? {}) && Math.floor(n / names.length) % 2 === 0;
    await until(() => started ? existsSync(file) && readFileSync(file, 'utf8').includes('\n') : vendor.requests.some(({ first }) => first.split('\n').includes(task)));
    await sleep(Math.random() * 400);
    const at = performance.now(), outcome = await run.stop();
    took.push([performance.now() - at, name]);
    assert.equal(outcome.ended, 'stopped', `${name}：${outcome.why}`);
    const pids = existsSync(file) ? lines(file).map(Number) : [];
    assert.deepEqual(await alive(...pids), [], name);
    for (const { text, error } of only(set.agent.entries(run.id), 'result')) if (error) assert.match(text, /interrupted|not run: the session was stopped/);
    assert.equal(set.agent.entries(run.id).at(-1)!.kind, 'end');
  });
  took.sort(([a], [b]) => b - a);
  t.diagnostic(`停 ${STOPS} 次：最慢 ${Math.round(took[0]![0])} 毫秒（${took[0]![1]}），一半在 ${Math.round(took[STOPS >> 1]![0])} 毫秒以内`);
  assert.ok(took[0]![0] < 2000);
});

test(`F6 叫停 a; b ${STOPS} 次，b 一次没跑起来`, async (t) => {
  const { agent } = stage(t, (await vendorOf(t, [sh('touch began; sleep 60; touch b')])).config), ran: number[] = [];
  await many(async (n) => {
    const cwd = folder(t), run = agent.run({ task: 'x', fence: 'open', cwd });
    await until(() => existsSync(join(cwd, 'began')));
    await run.stop();
    if (readdirSync(cwd).includes('b')) ran.push(n);
  });
  assert.deepEqual(ran, []);
});
