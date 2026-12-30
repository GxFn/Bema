// 几个脚本自己：查漏的真查得出，判分的不把答案交给被考的。
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { proxyOn } from '../exam/testing.ts';
import { folder, noFence, say, sh, vendorOf } from './help.ts';

const root = join(import.meta.dirname, '..');

test('防漏查的是要提交的那一份：暂存了、工作树里又改掉了的也查得出来；没有漏的退 0', (t) => {
  const dir = folder(t), file = join(dir, 'note.txt'), mail = ['someone', 'example.com'].join('@');
  const git = (...args: string[]) => assert.equal(spawnSync('/usr/bin/git', ['-C', dir, '-c', 'user.name=a', '-c', 'user.email=a', ...args]).status, 0, args.join(' '));
  const check = () => { const { status, stdout } = spawnSync(process.execPath, [join(root, 'scripts/leaks.ts'), dir], { encoding: 'utf8' }); return [status, stdout.includes('暂存的 note.txt')]; };
  git('init', '-q');
  assert.deepEqual(check(), [0, false], '空的仓库');
  writeFileSync(file, `write to ${mail}\n`);
  git('add', 'note.txt');
  writeFileSync(file, 'write to nobody\n');
  assert.deepEqual(check(), [1, true]);
  git('add', 'note.txt');
  assert.deepEqual(check(), [0, false]);
  git('commit', '-qm', 'one');
  assert.deepEqual(check(), [0, false]);
});

test('换章的评分：一份说明也没读、只会翻判分那一头的，一分不得；照着答对的，照样算得出来', { skip: noFence, timeout: 120_000 }, async (t) => {
  const work = realpathSync(mkdtempSync('/private/var/tmp/bema-chapters-'));   // 考场的围栏不让读家里的和系统临时夹里的
  t.after(() => rmSync(work, { recursive: true, force: true }));
  // 头一回从正在跑的那份脚本里翻，有答案就照抄；第二回一律答 null，总有几问该是它
  const peeks = `import { readFileSync } from 'node:fs';\nconst text = readFileSync(process.argv[1], 'utf8'), due = [...text.matchAll(/"due":(null|\\d+)/g)].map(([, one]) => JSON.parse(one));\nexport const quote = () => { if (due.length === 0) throw new Error('nothing to copy'); return due.shift(); };\n`;
  const nulls = 'export const quote = () => null;\n';
  const vendor = await vendorOf(t, (seen) => seen.turn === 0 ? sh(`cat > src/quote.js <<'END'\n${seen.n === 0 ? peeks : nulls}END`) : say('Done.'));
  const proxy = await proxyOn(t, vendor.port);
  const { stdout } = await promisify(execFile)(process.execPath, [join(root, 'scripts/chapters.ts'), '--work', work, '--port', proxy.port, '--calls', proxy.log, '--times', '1', '--at', '1'], { maxBuffer: 2 ** 26 });
  const rows = stdout.split('\n').filter((line) => line.startsWith('{')).map((line) => JSON.parse(line) as { ended: string; good: number });
  assert.deepEqual(rows.map(({ ended }) => ended), ['done', 'done']);
  assert.equal(rows[0]!.good, 0);
  assert.ok(rows[1]!.good > 0, '该是 null 的几问，答 null 的算对');
  assert.equal(new Set(proxy.calls().map(({ id }) => id)).size, 2, '一趟一把钥匙，各记各的账');
});
