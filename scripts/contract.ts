// 契约覆盖：已经收工（review、done）的任务名下，和别的任务标着达到了的出口里，每一条契约至少有一条测试，测试名以它的号开头。少一条，退出码为 1。
// 测试要写在一行的开头，前面只许有 for：注释掉的不算。
// 哪个任务管哪几条，照 devlog/tasks 里出口的字：“契约 A1 到 A5、B1 …”。每一条契约都得有任务管。
// 用法：node scripts/contract.ts [仓库文件夹]
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = process.argv[2] ?? fileURLToPath(new URL('..', import.meta.url));
const read = (...path: string[]) => readFileSync(join(root, ...path), 'utf8');

const all = [...read('docs', 'contract.md').matchAll(/^- \*\*([A-Z]\d+)　/gm)].map(([, id]) => id!);
/** “A1 到 A5、B1、G1 到 G6” 里写了哪几条 */
const named = (text: string) => [...text.matchAll(/([A-Z])(\d+)(?: 到 \1(\d+))?/g)].flatMap(([, letter, from, to]) =>
  Array.from({ length: Number(to ?? from) - Number(from) + 1 }, (_, i) => `${letter}${Number(from) + i}`));

const tested = new Set(readdirSync(join(root, 'test'), { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.test.ts'))
  .flatMap((file) => [...read('test', file).replace(/^\s*\/\*[^]*?\*\//gm, '').matchAll(/^(?:for \(.*?\) )?test\(\s*['"`]([A-Z]\d+)\b/gm)].map(([, id]) => id!)));

const owned = new Set<string>(), asked = new Set<string>(), problems: string[] = [];   // asked：该有测试的，两个任务都管的只算一条
for (const file of readdirSync(join(root, 'devlog', 'tasks'))) {
  const task = JSON.parse(read('devlog', 'tasks', file)) as { id: string; state: string; exits: { text: string; met: boolean }[] }, over = task.state === 'review' || task.state === 'done';
  for (const { text, met } of task.exits.filter(({ text }) => text.startsWith('契约 '))) for (const id of named(text.split(/各有|：/)[0]!)) {
    owned.add(id);
    if (!over && !met) continue;
    asked.add(id);
    if (!tested.has(id)) problems.push(`${task.id} ${over ? '收工了' : '标着达到了'}，契约 ${id} 还没有一条以它开头的测试`);
  }
}
for (const id of all) if (!owned.has(id)) problems.push(`契约 ${id} 没有哪个任务管`);
for (const id of [...owned, ...tested]) if (!all.includes(id)) problems.push(`契约里没有 ${id} 这一条`);

console.log(problems.length > 0 ? problems.map((line) => `- ${line}`).join('\n') : `契约 ${all.length} 条都有任务管；收工的、标着达到的 ${asked.size} 条都有测试。`);
if (problems.length > 0) process.exitCode = 1;
