// 契约覆盖：契约里的每一条至少有一条测试，测试名以它的号开头。少一条，退出码为 1。
// 测试要写在一行的开头，前面只许有 for：注释掉的不算。测试名开头的号在契约里找不到，也算错。
// 用法：node scripts/contract.ts [仓库文件夹]
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = process.argv[2] ?? fileURLToPath(new URL('..', import.meta.url));
const read = (...path: string[]) => readFileSync(join(root, ...path), 'utf8');

const all = [...read('docs', 'contract.md').matchAll(/^- \*\*([A-Z]\d+)　/gm)].map(([, id]) => id!);

const tested = new Set(readdirSync(join(root, 'test'), { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.test.ts'))
  .flatMap((file) => [...read('test', file).replace(/^\s*\/\*[^]*?\*\//gm, '').matchAll(/^(?:for \(.*?\) )?test\(\s*['"`]([A-Z]\d+)\b/gm)].map(([, id]) => id!)));

const problems = [
  ...all.filter((id) => !tested.has(id)).map((id) => `契约 ${id} 还没有一条以它开头的测试`),
  ...[...tested].filter((id) => !all.includes(id)).map((id) => `契约里没有 ${id} 这一条`),
];

console.log(problems.length > 0 ? problems.map((line) => `- ${line}`).join('\n') : `契约 ${all.length} 条都有测试。`);
if (problems.length > 0) process.exitCode = 1;
