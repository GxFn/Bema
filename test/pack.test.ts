// 打成包，装进一个新项目，照抄例子能跑，命令行也能用（任务 T7.2、T7.3）
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { promisify } from 'node:util';
import { call, folder, say, vendorOf } from './help.ts';

const run = promisify(execFile), repo = join(import.meta.dirname, '..'), EXAMPLE = join(repo, 'examples/many.ts');

/** 只在本机的一个包仓库，货是这里已经装好的依赖：不联网，也不靠这台机器的 npm 缓存里有什么 */
const registryOf = async (t: TestContext, dir: string, env: object) => {
  const { packages } = JSON.parse(readFileSync(join(repo, 'package-lock.json'), 'utf8')) as { packages: Record<string, { dev?: true }> };
  const needed = Object.entries(packages).filter(([path, { dev }]) => path && !dev).map(([path]) => join(repo, path));
  const { stdout } = await run('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', dir, ...needed], { env: { ...process.env, ...env } });
  const packs = new Map((JSON.parse(stdout) as { name: string; version: string; filename: string; integrity: string }[]).map((pack) => [pack.name, pack]));
  const server = createServer(({ url }, response) => {
    const path = decodeURIComponent(url!).slice(1), pack = packs.get(path), port = (server.address() as AddressInfo).port;
    if (!pack) { response.end(readFileSync(join(dir, path))); return; }
    const { name, version, filename, integrity } = pack, manifest = JSON.parse(readFileSync(join(repo, 'node_modules', name, 'package.json'), 'utf8'));
    response.end(JSON.stringify({ name, 'dist-tags': { latest: version }, versions: { [version]: { ...manifest, dist: { tarball: `http://127.0.0.1:${port}/${filename}`, integrity } } } }));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

test('Node 太旧的当场说清楚要哪一版，不是一句看不懂的报错', async () => {
  const old = "const real = process.getBuiltinModule; process.getBuiltinModule = (name) => name === 'node:ffi' ? undefined : real(name);", { engines } = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
  const { code, stderr } = await run(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(old)}`, join(repo, 'src/cli.ts'), 'help']).catch((error) => error);
  assert.equal(code, 1);
  assert.ok(stderr.includes(`要 Node ${engines.node.slice(2)} 或更新，没有关掉 ffi 的；这个是 ${process.version}`), stderr);
});

test('打包，装进一个新项目：照抄二十行以内的例子和那一份配置，能跑，再跑一遍不再叫模型，命令行也能用', async (t) => {
  assert.ok(readFileSync(EXAMPLE, 'utf8').trimEnd().split('\n').length <= 20);
  const vendor = await vendorOf(t, (seen) => {
    const item = /Look up item (\d+)/.exec(seen.first)?.[1];
    return item === undefined ? say('Hello from the command line.') : seen.turn === 0 ? call('lookup', { item: Number(item) }) : call('finish', { margin: JSON.parse(seen.results[0]!.text).price - JSON.parse(seen.results[0]!.text).cost });
  });
  const base = folder(t), project = join(base, 'project'), env = { PATH: process.env.PATH, HOME: base, BEMA_TEST_KEY: 'none', npm_config_cache: join(base, 'cache'), npm_config_update_notifier: 'false' };   // 不去问 npm 自己有没有新版：断了网的，它要重试一分钟
  mkdirSync(project); mkdirSync(join(base, 'shelf'));
  const { stdout: packed } = await run('npm', ['pack', '--json', '--pack-destination', base], { cwd: repo, env: { ...process.env, ...env } });
  const [{ filename, files }] = JSON.parse(packed.slice(packed.indexOf('['))) as [{ filename: string; files: { path: string }[] }];
  assert.deepEqual(files.map(({ path }) => path).filter((path) => !path.startsWith('dist/')).toSorted(), ['LICENSE', 'README.md', 'package.json']);
  writeFileSync(join(project, 'package.json'), '{ "name": "mine", "private": true, "type": "module" }');
  await run('npm', ['install', '--registry', await registryOf(t, join(base, 'shelf'), env), '--ignore-scripts', '--no-audit', '--no-fund', join(base, filename)], { cwd: project, env });
  // 照例子里的那一份配置，只把厂商换成假的
  writeFileSync(join(project, 'config.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(repo, 'examples/config.json'), 'utf8')), vendors: { deepseek: vendor.config.vendors.fake } }));
  copyFileSync(EXAMPLE, join(project, 'many.ts'));

  const { stdout } = await run(process.execPath, ['many.ts'], { cwd: project, env });
  assert.equal(stdout.trim().split('\n').length, 20);
  for (const [i, line] of stdout.trim().split('\n').entries()) assert.match(line, new RegExp(`^margin-${i} done \\{ margin: ${80 + i * 4} \\}`));
  const asked = vendor.requests.length;
  assert.equal(asked, 40);
  assert.equal((await run(process.execPath, ['many.ts'], { cwd: project, env })).stdout, stdout);
  assert.equal(vendor.requests.length, asked);

  const cli = await run(join(project, 'node_modules/.bin/bema'), ['run', 'Say hello.', '--config', 'config.json', '--fence', 'open'], { cwd: project, env });
  assert.equal(cli.stdout, 'Hello from the command line.\n');
});
