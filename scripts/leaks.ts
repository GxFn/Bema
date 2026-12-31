// 防漏：这个仓库是公开的，签入的内容、文件名、提交说明和提交人里不许出现本机路径、邮箱和像密钥的字符串。
// 推送会带上全部历史，所以以前提交过、后来删掉的内容也查。暂存了的，另查要提交的那一份：工作树里后来改掉了，它还在。
// 各人自己的词（工程名、用户名）写在 .leaks-local 里，一行一个；这个文件不签入。只有根上的 LICENSE 不查它们：版权那一行的名字是所有者自己定的，别的照查。
// 用法：node scripts/leaks.ts [仓库文件夹]。有漏时退出码为 1。
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = process.argv[2] ?? fileURLToPath(new URL('..', import.meta.url));
const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 1 << 28 });

const patterns: [string, RegExp][] = [
  ['本机路径', /\/(?:Users|home)\/(?!<)[\w.-]+/g],
  ['临时文件夹', /\/private\/(?:tmp|var\/folders)\/(?!bema-)[\w.-]+/g],
  ['邮箱', /[\w.+-]+@(?!users\.noreply\.github\.com)[\w-]+(?:\.[\w-]+)*\.(?:com|net|org|me|io|dev|cn|ai)\b/g],
  ['密钥', /\b(?:sk-[\w-]{20,}|gh[pousr]_\w{30,}|github_pat_\w{30,}|AKIA[0-9A-Z]{16}|xox[abp]-[\w-]{10,})/g],
];
const local = join(root, '.leaks-local'), OWN = '自己列的词';
if (existsSync(local)) {
  for (const word of readFileSync(local, 'utf8').split('\n').map((line) => line.trim()).filter(Boolean)) {
    patterns.push([OWN, new RegExp(word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')]);
  }
}

const found: string[] = [];
/** file：查的是哪个文件的内容。文件名、提交说明不给，样样都查 */
const look = (where: string, text: string, file?: string) => {
  text.split('\n').forEach((line, index) => {
    for (const [name, pattern] of patterns) {
      if (!(name === OWN && file === 'LICENSE') && line.match(pattern)) found.push(`${where}:${index + 1} ${name}`);
    }
  });
};

// 锁文件里只有登记处的网址，不看
const lock = 'package-lock.json';
for (const file of git('ls-files', '-z', '--cached', '--others', '--exclude-standard').split('\0').filter(Boolean)) {
  if (file === lock || !existsSync(join(root, file))) continue;
  look('文件名', file);
  look(file, readFileSync(join(root, file), 'utf8'), file);
}
/** 仓库里存着的几份，[号, 文件名]：名字和内容都看 */
const stored = (where: string, all: string[][]) => {
  const objects = all.filter(([, file]) => file && file !== lock) as [string, string][];
  const bodies = execFileSync('git', ['-C', root, 'cat-file', '--batch'], { input: objects.map(([id]) => `${id}\n`).join(''), maxBuffer: 1 << 30 });
  let at = 0;
  for (const [id, file] of objects) {
    const start = bodies.indexOf('\n', at) + 1;
    const [, type, size] = bodies.toString('latin1', at, start - 1).split(' ');
    at = start + Number(size) + 1;
    look(`${where}的文件名 ${id.slice(0, 7)}`, file);
    if (type === 'blob') look(`${where}的 ${file}@${id.slice(0, 7)}`, bodies.toString('utf8', start, at - 1), file);
  }
};
stored('暂存', git('ls-files', '--stage', '-z').split('\0').map((line) => { const [about = '', file = ''] = line.split('\t', 2); return [about.split(' ')[1]!, file]; }));
// 还没有提交时，没有历史可看
const heads = git('for-each-ref', '--format=%(refname)').trim();
if (heads) {
  for (const entry of git('log', '--all', '--format=%h%x00%an <%ae>%x00%cn <%ce>%x00%B%x01').split('\x01')) {
    const [hash, author, committer, message] = entry.trim().split('\0');
    if (hash) look(`提交 ${hash}`, [author, committer, message].join('\n'));
  }
  stored('历史里', git('rev-list', '--objects', '--all').split('\n').map((line) => [line.slice(0, 40), line.slice(41)]));
}

if (found.length > 0) {
  console.log(['查到不该签入的东西：', ...found.map((line) => `- ${line}`)].join('\n'));
  process.exitCode = 1;
} else {
  console.log('没有查到本机路径、邮箱和密钥。');
}
