// 随机时刻强杀，接着跑（契约 H9）。平时杀十六次；整一百次：KILLS=100 node --test test/kill.test.ts
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import type { Turn } from './help.ts';
import { childOf, only, stage, vendorOf } from './help.ts';

const KILLS = Number(process.env.KILLS ?? 16), AT_ONCE = 4, STEPS = 12;
const unknown = /not known whether it finished/;

/** 照已经说过几次话来回：一步跑一条命令，每条在 log.txt 里留一行自己的号。跑到一半的命令也有：先睡一会儿 */
const step = (turn: number): Turn => turn < STEPS ? { acts: [{ say: `Step ${turn}.` }, { shell: `sleep 0.0${turn % 5}; echo ${turn} >> log.txt; sleep 0.0${turn % 3}` }], tokens: { input: 1000, output: 100 } } : { acts: [{ say: 'All done.' }], tokens: { input: 1000, output: 100 } };

test(`H9 随机时刻强杀 ${KILLS} 次，全部接得上：每条命令恰好生效一次，要么如实写成不知道；账也对得上`, async (t) => {
  const vendor = await vendorOf(t, (seen) => step(seen.turn)), one = { fence: 'open' as const };
  const plain = stage(t, vendor.config), whole = await plain.agent.run({ ...one, task: 'Whole.', cwd: plain.dir }).outcome;
  assert.equal(whole.ended, 'done');

  const tally = { again: 0, wrong: 0, unknown: 0, unknownDone: 0, late: 0, dropped: 0 };
  const kill = async (n: number) => {
    const set = stage(t, vendor.config), id = `k${n}`, spec = { ...one, id, task: `Kill ${n}.`, cwd: set.dir };
    const child = childOf(t, set, spec), gone = once(child, 'exit');   // 先等着：它可能抢在前头自己做完
    // 随机挑一次叫模型，它发出来以后再随机等一会儿，最久一步那么长。挑到第零次的，从会话记进库里那一刻等起
    const after = Math.floor(Math.random() * (STEPS + 1)), asked = () => vendor.requests.filter(({ first }) => first.endsWith(spec.task)).length;
    while (after === 0 ? !set.agent.session(id) : asked() < after) await sleep(2);
    await sleep(Math.random() * whole.ms / STEPS);
    child.kill('SIGKILL');
    await gone;
    if (set.agent.session(id)!.outcome) tally.late++;
    const outcome = await set.agent.run(spec).outcome, entries = set.agent.entries(id);
    assert.deepEqual([outcome.ended, outcome.text], ['done', 'All done.'], `第 ${n} 次：${outcome.why}`);

    const log = existsSync(join(set.dir, 'log.txt')) ? readFileSync(join(set.dir, 'log.txt'), 'utf8').trim().split('\n') : [];
    const results = only(entries, 'result'), commands = only(entries, 'reply').flatMap(({ content }) => content.filter(({ type }) => type === 'tool_use').map(({ id }) => id));
    assert.deepEqual(results.map(({ call }) => call), commands, '每个调用恰好一条结果，次序不变');
    assert.equal(results.length, STEPS);
    for (const [i, { text }] of results.entries()) {
      const times = log.filter((line) => line === String(i)).length;
      if (times > 1) tally.again++;
      if (unknown.test(text)) { tally.unknown++; if (times === 1) tally.unknownDone++; } else if (times !== 1) tally.wrong++;
    }
    // 多出来的只有断掉的那一次
    const calls = set.agent.cost().reduce((sum, row) => sum + row.calls, 0), extra = calls - (STEPS + 1);
    assert.ok(extra === 0 || extra === 1, `多叫了 ${extra} 次`);
    tally.dropped += extra;
    const due = whole.usd;
    assert.ok(extra ? outcome.usd > due : Math.abs(outcome.usd - due) < 1e-9, `花了 ${outcome.usd}，没杀的那一遍是 ${due}`);
  };
  const queue = Array.from({ length: KILLS }, (_, n) => n);
  await Promise.all(Array.from({ length: AT_ONCE }, async () => { for (let n = queue.shift(); n !== undefined; n = queue.shift()) await kill(n); }));
  t.diagnostic(`杀 ${KILLS} 次：重做 ${tally.again}，说错 ${tally.wrong}；写成不知道的 ${tally.unknown}（其实做了的 ${tally.unknownDone}）；断在叫模型时的 ${tally.dropped}；已经收场才杀的 ${tally.late}`);
  assert.deepEqual([tally.again, tally.wrong], [0, 0]);
  assert.ok(tally.late < KILLS / 2, '大多数要杀在半路');
});
