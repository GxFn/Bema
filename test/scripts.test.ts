// 几个脚本自己：查漏的真查得出，判分的不把答案交给被考的。
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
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

test('防漏对根上的 LICENSE 不查各人自己列的词，路径、邮箱、密钥照查；别的文件、文件名、提交说明里有那些词，照旧报', (t) => {
  const dir = folder(t), name = 'Someone Madeup', mail = ['someone', 'example.com'].join('@'), put = (file: string, text: string) => { mkdirSync(dirname(join(dir, file)), { recursive: true }); writeFileSync(join(dir, file), text); };
  const git = (...args: string[]) => assert.equal(spawnSync('/usr/bin/git', ['-C', dir, '-c', 'user.name=a', '-c', 'user.email=a', ...args]).status, 0, args.join(' '));
  /** 报了哪几处，提交号和对象号抹掉 */
  const found = () => { const { status, stdout } = spawnSync(process.execPath, [join(root, 'scripts/leaks.ts'), dir], { encoding: 'utf8' }), lines = stdout.split('\n').filter((line) => line.startsWith('- ')).map((line) => line.slice(2).replace(/[0-9a-f]{7}/, 'x')); assert.equal(status, lines.length > 0 ? 1 : 0, stdout); return lines; };
  git('init', '-q');
  put('.gitignore', '.leaks-local\n');
  put('.leaks-local', `${name.toLowerCase()}\n`);
  put('LICENSE', `MIT License\n\nCopyright (c) 2026 ${name}\n`);
  assert.deepEqual(found(), [], '还没有暂存');
  git('add', '.');
  git('commit', '-qm', 'one');
  assert.deepEqual(found(), [], '暂存了，历史里也有');
  put('LICENSE', `Copyright (c) 2026 ${name} <${mail}>\n`);
  put('docs/LICENSE', `${name}\n`);
  put('note.txt', `by ${name}\n`);
  put(`${name}.txt`, 'x\n');
  assert.deepEqual(found().sort(), ['LICENSE:1 邮箱', 'docs/LICENSE:1 自己列的词', 'note.txt:1 自己列的词', '文件名:1 自己列的词'].sort());
  git('checkout', '-q', 'LICENSE');
  git('clean', '-qfd');
  git('commit', '-q', '--allow-empty', '-m', `Thanks to ${name}`);
  assert.deepEqual(found(), ['提交 x:3 自己列的词']);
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
