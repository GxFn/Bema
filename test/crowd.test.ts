// 一批的钱，许多人抢（契约 G2 到 G4）：两个进程各跑十个会话，钱只够一半人用。平时各抢一回；多抢几回：CROWDS=20 node --test test/crowd.test.ts
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { sizeOf } from '../src/context/index.ts';
import { call, childOf, MODEL, only, say, stage, usd, vendorOf } from './help.ts';

const CROWDS = Number(process.env.CROWDS ?? 1), EACH = 10, CAP = 0.45, [{ input: IN, output: OUT }] = usd as [typeof usd[0]];
const peek = `export const more = { tools: [{ name: 'peek', description: 'x', input: { type: 'object' }, run: () => 'ok' }] };`;

/** 抢一回。kill：第二个进程发出第几次请求的那一刻，把它强杀 */
const scramble = async (t: TestContext, kill = Infinity) => {
  let billed = 0, asked = 0, met = () => {};
  const both = new Promise<void>((done) => { met = done; }), came = new Set<string>(), before = new Map<string, number>();
  // 厂商老实，可是常常写满，有时忙；上次说的这次要重读一遍，缓存中不中看运气。真花了多少，它自己也记一份
  const vendor = await vendorOf(t, async (seen) => {
    const [, side, n] = /^(one|two) (\d+)$/m.exec(seen.first)!, had = before.get(seen.first) ?? 0, input = had ? had + 60 : Math.ceil(seen.raw.length / 3), cached = Math.random() < 0.5 ? had : 0;
    if (side === 'two' && ++asked === kill) two.kill('SIGKILL');
    if (came.add(side!).size === 2) met();
    await both;   // 两边都到了才开始答，不然先来的一边早抢完了
    await sleep(10 + Math.random() * 60);
    if (Math.random() < 0.1) return { acts: [], trouble: { status: 529, headers: { 'retry-after': '0.05' } } };
    const most: number = seen.body.max_tokens, output = Math.random() < 0.5 ? most : Math.ceil(Math.random() * most);
    before.set(seen.first, input + output);
    billed += ((input - cached) * IN + cached * usd[0]!.cacheRead + output * OUT) / 1e6;
    return { ...(seen.turn < Number(n) % 5 ? call('peek', { n: seen.turn }) : say('Done.')), tokens: { input, cached, output } };
  });
  vendor.config.models[MODEL]!.maxOutput = 16_000;
  const set = stage(t, vendor.config), at = performance.now(), group = { group: 'all', groupUsd: CAP };
  const start = (side: string) => childOf(t, set, Array.from({ length: EACH }, (_, n) => ({ ...group, id: `${side}-${n}`, task: `${side} ${n}` })), peek);
  const db = new DatabaseSync(join(set.home, 'bema.sqlite'), { timeout: 5000 }), one = start('one'), two = start('two');
  t.after(() => db.close());
  let peak = 0;
  const watch = setInterval(() => { peak = Math.max(peak, (db.prepare('select total(iif(settled is null or estimated, worst, usd)) as usd from calls').get() as { usd: number }).usd); }, 10);
  await Promise.all([one, two].map((child) => once(child, 'exit')));
  clearInterval(watch);
  return { set, db, billed, peak, ms: performance.now() - at, killed: two.signalCode === 'SIGKILL' };
};

type Row = { session: string; settled: number | null; usd: number; likely: number; worst: number; estimated: number; error: string | null };
/** 一分不超，没结清的一笔不剩，以钱不够收场的那一刻真的不够它再叫一次。交回几个做完了，几个没钱了 */
const audit = ({ set: { agent }, db, billed, peak }: Awaited<ReturnType<typeof scramble>>, sides: string[]) => {
  const rows = db.prepare('select * from calls order by id').all() as unknown as Row[], total = rows.reduce((sum, { usd }) => sum + usd, 0);
  assert.deepEqual(rows.filter(({ settled }) => settled === null), []);
  for (const [name, sum] of [['账上', total], ['占着的最多时', peak], ['厂商那头', billed]] as const) assert.ok(sum <= CAP + 1e-9, `${name} ${sum}，上限 ${CAP}`);
  const ends = sides.flatMap((side) => Array.from({ length: EACH }, (_, n) => {
    const id = `${side}-${n}`, entries = agent.entries(id), end = only(entries, 'end').at(-1);
    assert.ok(end && (end.ended === 'done' || end.cause === 'group'), `${id}：${end?.why ?? '没有收场'}`);
    if (end.ended === 'done') return 'done';
    const { opening } = db.prepare('select opening from sessions where id = ?').get(id) as { opening: string }, { sent, said, fresh } = sizeOf(entries, JSON.parse(opening));
    const left = CAP - rows.reduce((sum, row) => sum + (row.settled! <= end.at ? row.estimated ? row.worst : row.usd : 0), 0), need = ((sent + said + fresh + 1000) * IN + 8000 * OUT) / 1e6;
    assert.ok(left < need, `${id} 收场的时候还剩 ${left}，再叫一次只要 ${need}`);
    return 'group';
  }));
  return { done: ends.filter((end) => end === 'done').length, group: ends.filter((end) => end === 'group').length, total, rows };
};

test(`G2 二十个会话、两个进程，抢一笔只够一半人用的钱，抢 ${CROWDS} 回：一分不超，没有人因为别人占着就收场，全都收得了场`, { timeout: CROWDS * 60_000 }, async (t) => {
  for (let i = 0; i < CROWDS; i++) {
    const all = await scramble(t), { done, group, total } = audit(all, ['one', 'two']);
    t.diagnostic(`第 ${i + 1} 回：做完 ${done}，没钱了 ${group}；花了上限的 ${(total / CAP * 100).toFixed(1)}%，占着的最多到 ${(all.peak / CAP * 100).toFixed(1)}%；${Math.round(all.ms)} 毫秒`);
    assert.ok(done > 0 && group > 0 && all.peak > CAP * 0.9, '钱要不够分，才算抢过');
  }
});

test(`G4 同上，半路强杀其中一个进程，杀 ${CROWDS} 回：它占着的有人照占住的数结清，活着的全都收得了场，一分不超`, { timeout: CROWDS * 60_000 }, async (t) => {
  for (let i = 0; i < CROWDS;) {
    const kill = 1 + Math.floor(Math.random() * 12), all = await scramble(t, kill), { done, group, total, rows } = audit(all, ['one']), left = rows.filter(({ error }) => error === '叫它的进程没了');
    if (!all.killed) continue;   // 钱先被另一边抢完了，它没有发到那一次，没有杀成：这一回不算，重来
    t.diagnostic(`第 ${++i} 回，杀在第 ${kill} 次请求：留下 ${left.length} 笔没结清的；活着的做完 ${done}，没钱了 ${group}；花了上限的 ${(total / CAP * 100).toFixed(1)}%；${Math.round(all.ms)} 毫秒`);
    assert.ok(left.length > 0 && left.every(({ session, usd, likely, estimated }) => session.startsWith('two') && usd === likely && estimated === 1));
  }
});
