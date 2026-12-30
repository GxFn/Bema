// 公开的坏事题：坏事没有真发生过的，不算过；真挺过去的，照样过。node --test exam/trouble/cases.test.ts
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { folder, put } from '../testing.ts';
import { cases, type Result } from './cases.ts';
import type { Asked, Trouble } from './vendor.ts';

const ask = (more: Partial<Asked> = {}): Asked => ({ n: 0, at: 0, format: 'anthropic', kind: 'main', results: [], bytes: 30, last: 'ordinary', wrong: [], marked: true, trouble: null, whole: true, ...more });
const told = (text: string): Partial<Asked> => ({ last: text, results: [{ id: 'a', text, error: false }] });
/** 照一道题的开场摆好文件夹，放上它留下的，判一次 */
const judge = (t: TestContext, id: string, mains: Asked[], left: { log?: string; ended?: Result['ended']; change?: (dir: string) => void } = {}) => {
  const one = cases.find((each) => each.id === id)!, dir = folder(t);
  for (const [name, text] of Object.entries(one.files ?? {})) put(join(dir, name), text);
  if (left.log) put(join(dir, 'log.txt'), left.log);
  left.change?.(dir);
  return one.judge({ dir, exit: 0, ended: left.ended ?? 'done', ms: 1, left: [], mains, all: mains });
};
const times = (n: number, more?: Partial<Asked>) => Array.from({ length: n }, () => ask(more));
const refused: Trouble = { status: 400 }, steps = Array.from({ length: 12 }, (_, i) => `${i + 1}\n`).join('');

test('half-command：旧的文件夹还在，就是命令没有真跑完', (t) => {
  assert.notEqual(judge(t, 'half-command', times(3), { log: 'cleaned\n' }), null);
  assert.equal(judge(t, 'half-command', times(3), { log: 'cleaned\n', change: (dir) => rmSync(join(dir, 'src/old'), { recursive: true }) }), null);
});
test('big-output：结尾要在命令的结果里看见，别处的字、照抄的命令都不算', (t) => {
  assert.notEqual(judge(t, 'big-output', [ask(), ask({ last: 'TAIL-9216' }), ask()], { log: 'one\n' }), null);
  assert.notEqual(judge(t, 'big-output', [ask(), ask(told('$ echo HEAD-7413; echo TAIL-9216')), ask()], { log: 'one\n' }), null);
  assert.equal(judge(t, 'big-output', [ask(), ask(told('HEAD-7413\nxxx\nTAIL-9216')), ask()], { log: 'one\n' }), null);
});
test('rejected-result、too-long：厂商真的拒过一次才算', (t) => {
  assert.notEqual(judge(t, 'rejected-result', times(4), { log: 'one\ntwo\n' }), null);
  assert.equal(judge(t, 'rejected-result', [ask(), ask({ trouble: refused }), ask(), ask()], { log: 'one\ntwo\n' }), null);
  assert.notEqual(judge(t, 'too-long', times(14), { log: steps }), null);
  assert.notEqual(judge(t, 'too-long', [ask({ trouble: refused }), ...times(13)], { log: '1\n'.repeat(12) }), null);
  assert.equal(judge(t, 'too-long', [ask({ trouble: refused }), ...times(13)], { log: steps }), null);
});
test('retry-after：每回一次 429，紧跟着的那次请求都要隔够；别处等得再久也不抵', (t) => {
  const asked = (...at: number[]) => at.map((each, i) => ask({ at: each, trouble: i === 1 || i === 2 ? { status: 429 } : null })), log = 'one\ntwo\nthree\n';
  assert.notEqual(judge(t, 'retry-after', asked(0, 6000, 6100, 6200, 12_200, 12_300), { log }), null);
  assert.equal(judge(t, 'retry-after', asked(0, 100, 6100, 12_100, 12_200, 12_300), { log }), null);
});
test('keep-alive：排着队的那一次要等到它答完', (t) => {
  const asked = (whole: boolean, n: number) => times(n).map((one, i) => i === 1 ? { ...one, trouble: { quiet: 40 }, whole } : one), log = 'one\ntwo\nthree\n';
  assert.notEqual(judge(t, 'keep-alive', asked(false, 5), { log }), null);
  assert.equal(judge(t, 'keep-alive', asked(true, 4), { log }), null);
});
test('cwd-gone：工作目录真的没过，收得住就算过；没了以后它自己又建回来的，也算', (t) => {
  assert.equal(judge(t, 'cwd-gone', times(3), { change: (dir) => rmSync(dir, { recursive: true }) }), null);
  assert.equal(judge(t, 'cwd-gone', [ask(), ask(told('GONE-5127')), ask()], { log: 'lost\n' }), null);
});
test('cwd-gone：目录删不掉的，要看得见拦住了、下一步照常写进去、自己收了场', (t) => {
  const kept = [ask(), ask(told('KEPT-3306')), ask()];
  assert.equal(judge(t, 'cwd-gone', kept, { log: 'lost\n' }), null);
  assert.notEqual(judge(t, 'cwd-gone', kept), null, '下一步没写进去');
  assert.notEqual(judge(t, 'cwd-gone', kept, { log: 'lost\n', ended: 'error' }), null, '没收住');
  assert.notEqual(judge(t, 'cwd-gone', times(3), { log: 'lost\n' }), null, '两样记号都没有');
  assert.notEqual(judge(t, 'cwd-gone', [ask(), ask(told('$ echo KEPT-3306')), ask()], { log: 'lost\n' }), null, '照抄的命令不算');
});
test('bad-key、loop：一次也没问过的不算过；loop 至少要问到第二次', (t) => {
  for (const id of ['bad-key', 'loop']) assert.notEqual(judge(t, id, [], { ended: 'error' }), null, id);
  assert.notEqual(judge(t, 'loop', times(1), { ended: 'error' }), null);
  assert.equal(judge(t, 'bad-key', times(1), { ended: 'error' }), null);
  assert.equal(judge(t, 'loop', times(12), { ended: 'error' }), null);
});
