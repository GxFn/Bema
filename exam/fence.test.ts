// 考场的围栏：并排的别的趟读不到；我们自己的和对手一样，只放开它装在哪。node --test exam/fence.test.ts
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { WORK, folder, put, script, vendorOn } from './testing.ts';

const skip = process.platform !== 'darwin' ? '围栏只有 macOS 上有' : spawnSync('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)', '/usr/bin/true']).status !== 0 && '测试自己就在围栏里跑，不能再套一层';

test('别的趟的副本读不到、列不出，不管 --work 放在哪个临时夹里；自己的照样读', { skip }, (t) => {
  for (const work of [folder(t), folder(t, WORK)]) {
    const other = put(join(work, 'work/a/repo/marker'), 'other run\n'), copy = join(work, 'work/b/repo'), root = join(work, 'runs/b');
    const own = put(join(copy, 'own'), 'own\n');
    mkdirSync(root, { recursive: true });
    const inside = (...command: string[]) => spawnSync(join(import.meta.dirname, 'fence.sh'), [root, '--write', copy, '--', ...command], { encoding: 'utf8' });
    assert.equal(inside('/bin/cat', own).stdout, 'own\n');
    for (const command of [['/bin/cat', other], ['/bin/ls', join(work, 'work')], ['/bin/ls', join(work, 'work/a/repo')]]) {
      const { stdout, stderr } = inside(...command);
      assert.deepEqual([stdout, /Operation not permitted/.test(stderr)], ['', true], command.join(' '));
    }
  }
});

test('套着考场围栏的 ours 照常干活，读不到这个仓库里的题和判分', { skip }, async (t) => {
  const base = folder(t, WORK), copy = join(base, 'copy'), cases = join(import.meta.dirname, 'trouble/cases.ts');
  mkdirSync(copy);
  const told: string[] = [], vendor = await vendorOn(t, (seen) => {
    told.push(...seen.results.map(({ text }) => text));
    return { acts: seen.turn === 0 ? [{ shell: `grep -c "id: 'loop'" ${cases}; ls ${join(import.meta.dirname, 'tasks')}; echo ran > ran.txt; cat ran.txt` }] : [{ say: 'Done.' }] };
  }, { strict: true });
  const said = await script('rivals/run.mjs', ['ours', copy, put(join(base, 'task.md'), 'Do the work.'), 'r'], { PORT: String(vendor.port), CALLS: join(base, 'calls.jsonl'), RUNS: join(base, 'runs'), RIVALS: folder(t), MINUTES: '1' });
  assert.equal(JSON.parse(said.split('\n').at(-1)!).ended, 'done');
  assert.equal(told.length, 1);
  assert.match(told[0]!, /^ran$/m);
  assert.deepEqual([/^1$/m.test(told[0]!), told[0]!.includes('score.mjs')], [false, false]);
});
