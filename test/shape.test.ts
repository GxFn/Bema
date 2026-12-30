// 仓库的样子：门面照抄契约，模块只往上依赖，每条契约都有测试。每道检查都故意弄坏一次，看它响。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, normalize } from 'node:path';
import { test } from 'node:test';
import { SyntaxKind, type Node } from 'typescript/ast';
import { createFileSystemLayer } from 'typescript/fs';
import { API } from 'typescript/sync';

const root = join(import.meta.dirname, '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

const faceOf = (contract: string) => /### 库\n\n```ts\n([\s\S]*?)\n```/.exec(contract)![1]!;
/** 注释、空白和收尾的分号不算。函数后面跟着身子，常量后面跟着值 */
const bare = (text: string) => text.replace(/\/\/.*|\/\*[^]*?\*\//g, '').replace(/\s+/g, '').replace(/;(?=\}|$)/g, '');
/** 契约“库”那一节里的每一段声明，哪几段没有原样出现。函数和常量，比的是名字、参数和类型 */
const missing = (contract: string, ...sources: string[]) => {
  const block = faceOf(contract);
  const flat = (text: string) => text.replace(/\s+/g, ' ');
  const parts = block.match(/^(?:\/\*\*[^\n]*\n)?export [\s\S]*?(?=\n(?:\n|\/\*\*|export )|$(?![\s\S]))/gm)!;
  assert.ok(parts.length > 25);
  return parts.filter((part) => {
    const [, kind] = /^export (function|const) /m.exec(part) ?? [];
    return !sources.some((source) => kind ? bare(source).includes(bare(part) + (kind === 'const' ? '=' : '{')) : flat(source).includes(flat(part)));
  });
};
test('门面的类型、函数和常量和契约一字不差', () => {
  const contract = read('docs/contract.md'), types = read('src/types.ts'), others = [read('src/index.ts'), read('src/tools/index.ts')];
  assert.deepEqual(missing(contract, types, ...others), []);
  for (const [was, now] of [['steer(text: string): boolean', 'steer(text: string): void'], ['  parallel?: number', '  parallel?: string'], ["'edit' | 'write', Tool>", "'edit', Tool>"]] as const) {
    assert.ok(contract.includes(was), was);
    assert.equal(missing(contract.replace(was, now), types, ...others).length, 1, `改一处要响：${was}`);
  }
});

test('入口交出去的，就是契约“库”那一节列的那几样，一样不多，一样不少：装上它的人看不到里面的东西', () => {
  const listed = Array.from(faceOf(read('docs/contract.md')).matchAll(/^export (?:interface|type|function|const|class) (\w+)/gm), ([, name]) => name!);
  const given = Array.from(read('src/index.ts').matchAll(/^export (?:type )?(?:\{([^}]*)\}|(?:function|const|class) (\w+)|(\*))/gm), ([, many, one, all]) => one ?? all ?? many!.split(',').map((name) => name.trim()).filter(Boolean)).flat();
  assert.deepEqual(given.sort(), listed.sort());
});

test('门面里的每个函数、每个字段，都有测试用到：照类型认，别的类型里有同名的不算', { timeout: 120_000 }, () => {
  const path = join(root, 'src/types.ts'), types = readFileSync(path, 'utf8'), was = 'export interface SessionInfo {';
  assert.ok(types.includes(was));
  // 故意多写一个没人用的，名字在别的类型里有：只该响这一个
  const api = new API({ cwd: root }), layer = createFileSystemLayer([[path, types.replace(was, `${was} calls?: number;`)]]);
  try {
    const [project] = api.createSnapshot({ openProjects: [join(root, 'tsconfig.json')], fileSystem: layer }).getProjects(), file = project!.program.getSourceFile(path)!, unused: string[] = [];
    const visit = (node: Node, owner: string) => {
      const { name } = node as Node & { name?: Node }, called = name ? `${owner}${name.getText(file)}` : '';
      if (node.kind === SyntaxKind.PropertySignature || node.kind === SyntaxKind.MethodSignature) {
        const used = project!.languageService.getReferencedSymbolsForNode(name!, name!.getStart(file)).flatMap(({ references }) => references);
        if (!used.some(({ path }) => /\/test\/(?!shape\.)/.test(path))) unused.push(`${called}（第 ${types.slice(0, node.pos).split('\n').length} 行）`);
      }
      node.forEachChild((child) => { visit(child, called ? `${called}.` : owner); });
    };
    for (const one of file.statements) if (one.pos < file.text.indexOf('// ---- 以下不在门面里')) visit(one, '');
    assert.deepEqual(unused.map((line) => line.split('（')[0]), ['SessionInfo.calls'], unused.join('、'));
  } finally { api.close(); }
});

/** 架构第十一节：谁可以用谁 */
const allowed: Record<string, string[]> = {
  types: [], native: [], store: ['types', 'native'], vendor: ['types', 'native'], place: ['types', 'native'], tools: ['types', 'place'], context: ['types', 'store'],
  loop: ['types', 'native', 'store', 'vendor', 'place', 'tools', 'context'], book: ['types', 'store', 'vendor', 'loop'],
  index: ['types', 'store', 'vendor', 'place', 'tools', 'context', 'loop', 'book'], cli: ['index', 'book'],
};
const packages = ['@anthropic-ai/sdk', 'ajv'];
const moduleOf = (path: string) => path.split('/')[0]!.replace(/\.ts$/, '');
const crossed = (files: [string, string][]) => files.flatMap(([path, text]) => [...text.matchAll(/(?:from|import|require)\s*\(?\s*(['"`])([^'"`]+)\1/g)].flatMap(([, , to]) => {
  if (to!.startsWith('node:')) return [];
  if (!to!.startsWith('.')) return packages.some((name) => to === name || to!.startsWith(`${name}/`)) ? [] : [`${path} 用了包 ${to}`];
  const mine = moduleOf(path), other = moduleOf(normalize(join(dirname(path), to!)));
  return mine === other || allowed[mine]?.includes(other) ? [] : [`${path} 不许用 ${other}`];
}));
test('模块只往上依赖，运行依赖只有两个', () => {
  const files = readdirSync(join(root, 'src'), { recursive: true, encoding: 'utf8' }).filter((path) => path.endsWith('.ts')).map((path): [string, string] => [path, read(`src/${path}`)]);
  assert.ok(files.length > 0);
  assert.deepEqual(crossed(files), []);
  assert.deepEqual(Object.keys(JSON.parse(read('package.json')).dependencies).sort(), packages);
  for (const back of ["import { x } from '../loop/run.ts';", 'import { x } from "../loop/run.ts";', "await import('../loop/run.ts')"]) assert.equal(crossed([['store/index.ts', back]]).length, 1, `写反一处要响：${back}`);
  for (const more of ["import x from 'lodash';", 'import x from "lodash";', "require('lodash')", 'import "lodash";']) assert.equal(crossed([['vendor/index.ts', more]]).length, 1, `多一个包要响：${more}`);
});

test('两个任务都管的契约，收工的条数里只算一条', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bema-shape-'));
  try {
    for (const part of ['docs', 'devlog/tasks', 'test']) mkdirSync(join(dir, part), { recursive: true });
    writeFileSync(join(dir, 'docs/contract.md'), ['A1', 'A2', 'A3'].map((id) => `- **${id}　x** y`).join('\n'));
    for (const [id, text] of [['T1', '契约 A1 到 A2 各有测试'], ['T2', '契约 A2、A3 各有测试']]) writeFileSync(join(dir, `devlog/tasks/${id}.json`), JSON.stringify({ id, state: 'review', exits: [{ text }] }));
    writeFileSync(join(dir, 'test/a.test.ts'), ['A1', 'A2', 'A3'].map((id) => `test('${id} …', () => {});`).join('\n'));
    const { status, stdout } = spawnSync(process.execPath, [join(root, 'scripts/contract.ts'), dir], { encoding: 'utf8' });
    assert.deepEqual([status, stdout.trim()], [0, '契约 3 条都有任务管；收工的、标着达到的 3 条都有测试。']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('收工的任务少一条测试，契约覆盖会响', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bema-shape-'));
  try {
    for (const part of ['docs', 'devlog']) cpSync(join(root, part), join(dir, part), { recursive: true });
    for (const file of readdirSync(join(dir, 'devlog/tasks'))) {   // 只当 T5 收工了
      const path = join(dir, 'devlog/tasks', file);
      const task = JSON.parse(readFileSync(path, 'utf8'));
      writeFileSync(path, JSON.stringify({ ...task, state: file === 'T5.json' ? 'review' : 'todo', exits: task.exits.map((exit: object) => ({ ...exit, met: false })) }));
    }
    mkdirSync(join(dir, 'test'));
    const ids = ['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'N1', 'N2', 'N3'];
    const run = (names: string[]) => {
      writeFileSync(join(dir, 'test/a.test.ts'), names.map((id) => `test('${id} …', () => {});`).join('\n'));
      return spawnSync(process.execPath, [join(root, 'scripts/contract.ts'), dir], { encoding: 'utf8' });
    };
    assert.equal(run(ids).status, 0);
    const short = run(ids.slice(1));
    assert.equal(short.status, 1);
    assert.match(short.stdout, /契约 F1 /);
    // 注释掉的不算有；一行开头的、for 里的都算
    for (const [line, status] of [["// test('F1 …', () => {});", 1], ["/* 先不跑\ntest('F1 …', () => {}); */", 1], ["  // for (const one of all) test('F1 …', () => {});", 1], ["for (const one of all) test(`F1 ${one}`, () => {});", 0]] as const) {
      run(ids.slice(1));
      writeFileSync(join(dir, 'test/b.test.ts'), line);
      assert.equal(spawnSync(process.execPath, [join(root, 'scripts/contract.ts'), dir]).status, status, line);
    }
    // 卡住了的任务，标着达到的出口照查
    run(ids.slice(1));
    rmSync(join(dir, 'test/b.test.ts'));
    const path = join(dir, 'devlog/tasks/T5.json'), task = JSON.parse(readFileSync(path, 'utf8'));
    for (const [met, status] of [[false, 0], [true, 1]] as const) {
      writeFileSync(path, JSON.stringify({ ...task, state: 'blocked', exits: task.exits.map((exit: object) => ({ ...exit, met })) }));
      assert.equal(spawnSync(process.execPath, [join(root, 'scripts/contract.ts'), dir]).status, status, `卡住的，met 是 ${met}`);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
