// 测试共用的。厂商一律是 exam/trouble/vendor.ts 演的，开着 strict：请求不合 Messages 的规矩就回 400。
import { execFile, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { globSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import type { TestContext } from 'node:test';
import { openVendor, type Script, type Seen, type Turn } from '../exam/trouble/vendor.ts';
import { openAgent, type Agent, type Config, type Entry, type Event, type Outcome, type Resume, type SessionSpec } from '../src/index.ts';
import { tagOf } from '../src/place/index.ts';

export type { Script, Seen, Turn };
export const MODEL = 'deepseek-flash', SPARE = 'deepseek-v4-pro';
export const usd = [{ input: 0.3, cacheRead: 0.006, cacheWrite: 0.3, output: 1.2 }];
process.env.BEMA_TEST_KEY = 'none';

/** 这里起不了围栏的，说为什么；起得了是 false。围栏里不能再套一层，所以在别人的围栏里跑测试时也起不了 */
export const noFence = process.platform !== 'darwin' ? '围栏只有 macOS 上有' : spawnSync('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)', '/usr/bin/true']).status === 0 ? false : '测试自己就在围栏里跑，不能再套一层';

/** 用 sandbox-exec 起一个程序，它问不到系统的用户服务：查不到当前用户，和登录会话没了一样（契约 F5） */
export const NOBODY = ['-p', `(version 1)(allow default)(deny mach-lookup ${['opendirectoryd.libinfo', 'opendirectoryd.membership', 'DirectoryService.libinfo_v1'].map((name) => `(global-name "com.apple.system.${name}")`).join(' ')})`];

/** 一个用完就删的文件夹。里面有数据夹的，它的会话留着等人接着跑的临时夹也一起删 */
export const folder = (t: TestContext) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'bema-test-'))), drop = (path: string) => rmSync(path, { recursive: true, force: true });
  t.after(() => {
    for (const file of globSync(['bema.sqlite', '*/bema.sqlite'], { cwd: dir }).map((name) => join(dir, name))) {
      const db = new DatabaseSync(file, { readOnly: true });
      for (const { id } of db.prepare('select id from sessions').all()) drop(join(tmpdir(), tagOf(dirname(file), id as string)));
      db.close();
    }
    drop(dir);
  });
  return dir;
};
export const configOf = (port: number, more: Partial<Config> = {}): Config => ({
  vendors: { fake: { url: `http://127.0.0.1:${port}`, key: 'BEMA_TEST_KEY' } },
  models: Object.fromEntries([MODEL, SPARE].map((name) => [name, { vendor: 'fake', window: 1_000_000, maxOutput: 32_000, compactAt: 200_000, usd }])),
  routes: { main: [{ model: MODEL, effort: 'high' }] },
  ...more,
});

/** 一条条写好的回话，照请求的次序演；说完了还来问，就再说一遍最后那条 */
export const inOrder = (turns: Turn[]): Script => (seen) => turns[Math.min(seen.n, turns.length - 1)]!;
/** 开一个假厂商。requests 是收到的请求体原文 */
export const vendorOf = async (t: TestContext, script: Script | Turn[], options: { task?: string; strict?: boolean } = {}) => {
  const play = Array.isArray(script) ? inOrder(script) : script, requests: Seen[] = [];
  const vendor = await openVendor((seen) => { requests.push(seen); return play(seen); }, { strict: true, ...options });
  t.after(() => vendor.close());
  return { ...vendor, requests, config: configOf(vendor.port) };
};
/** 一字一句照给的事件回话：演假厂商说不出来的样子（不认得的块、少报的用量）。over：事件都发完了以后怎么办 */
export const rawVendor = async (t: TestContext, answer: (body: any, n: number) => object[], over = (response: ServerResponse) => { response.end(); }) => {
  const bodies: any[] = [], headers: IncomingHttpHeaders[] = [];
  const server = createServer(async (request, response) => {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    bodies.push(JSON.parse(raw));
    headers.push(request.headers);
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const event of answer(bodies.at(-1), bodies.length - 1)) response.write(`event: ${(event as { type: string }).type}\ndata: ${JSON.stringify(event)}\n\n`);
    over(response);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { bodies, headers, config: configOf((server.address() as AddressInfo).port) };
};
export const head = (usage: object, more: object = {}) => ({ type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: MODEL, content: [], stop_reason: null, stop_sequence: null, usage, ...more } });
export const words = (index: number, text: string) => [{ type: 'content_block_start', index, content_block: { type: 'text', text: '' } }, { type: 'content_block_delta', index, delta: { type: 'text_delta', text } }, { type: 'content_block_stop', index }];
export const use = (index: number, id: string, name: string, ...parts: string[]) => [{ type: 'content_block_start', index, content_block: { type: 'tool_use', id, name, input: {} } }, ...parts.map((partial_json) => ({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json } })), { type: 'content_block_stop', index }];
export const tail = (stop: string, usage: object) => [{ type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage }, { type: 'message_stop' }];

export interface Stage { dir: string; home: string; agent: Agent; config: Config }
/** 工作目录、数据夹、一个 Agent */
export const stage = (t: TestContext, config: Config, base = folder(t)): Stage => {
  const dir = join(base, 'work'), home = join(base, 'home');
  mkdirSync(dir, { recursive: true });
  const agent = openAgent({ home, config });
  t.after(() => agent.close());
  return { dir, home, agent, config };
};
export interface Played extends Stage { outcome: Outcome; events: Event[]; entries: Entry[]; vendor: Awaited<ReturnType<typeof vendorOf>> }
/** 一个会话从头跑到尾，不围 */
export const play = async (t: TestContext, script: Script | Turn[], spec: Partial<SessionSpec> = {}, more: Partial<Config> = {}): Promise<Played> => {
  const vendor = await vendorOf(t, script), set = stage(t, { ...vendor.config, ...more });
  const run = set.agent.run({ task: 'Do the work.', fence: 'open', cwd: set.dir, ...spec }), events: Event[] = [];
  for await (const event of run) events.push(event);
  const outcome = await run.outcome;
  return { ...set, vendor, outcome, events, entries: set.agent.entries(outcome.session) };
};
export const only = <K extends Entry['kind']>(entries: Entry[], kind: K) => entries.filter((entry): entry is Extract<Entry, { kind: K }> => entry.kind === kind);
export const lines = (path: string) => readFileSync(path, 'utf8').split('\n').filter(Boolean);
export const say = (text: string): Turn => ({ acts: [{ say: text }] });
export const sh = (command: string, more?: Record<string, unknown>): Turn => ({ acts: [{ shell: command, ...(more ? { more } : {}) }] });
export const call = (name: string, input: unknown, id?: string): Turn => ({ acts: [{ call: name, input, ...(id ? { id } : {}) }] });

/** 活着的进程，一个一行。死了、等父进程收尸的（状态 Z）和已经在退出的（E）不算 */
export const running = async () => (await promisify(execFile)('/bin/ps', ['-axo', 'pid=,pgid=,stat=,command='], { maxBuffer: 2 ** 26 })).stdout.split('\n').filter((line) => /^\s*\d+\s+\d+\s+(?!Z)[^\sE]+\s/.test(line));
/** 这几个进程，和拿它们当组长的那几组，还活着的 */
export const alive = async (...pids: number[]) => (await running()).filter((line) => line.trim().split(/\s+/, 2).some((id) => pids.includes(Number(id))));

/** 找这几个系统的服务，只找，不发请求。打出找着了几个 */
export const LOOK = `process.emitWarning = () => {};
const { functions: c } = process.getBuiltinModule('node:ffi').dlopen(null, { task_self_trap: { arguments: [], return: 'uint32' }, task_get_special_port: { arguments: ['uint32', 'int32', 'buffer'], return: 'int32' }, bootstrap_look_up: { arguments: ['uint32', 'string', 'buffer'], return: 'int32' } }), port = Buffer.alloc(4);
c.task_get_special_port(c.task_self_trap(), 4, port);
console.log(process.argv.filter((name) => /^com\\./.test(name) && c.bootstrap_look_up(port.readUInt32LE(), name, Buffer.alloc(4)) === 0).length);`;

/** 起过的命令，库里还记着哪几条 */
export const notedIn = (home: string) => { const db = new DatabaseSync(join(home, 'bema.sqlite')); try { return db.prepare('select command from processes').all().map(({ command }) => command); } finally { db.close(); } };

/** 等到成立，最多十秒 */
export const until = async (holds: () => unknown, ms = 10_000) => {
  for (const end = Date.now() + ms; !(await holds());) { if (Date.now() > end) throw new Error(`等了 ${ms} 毫秒还没有成立：${holds}`); await new Promise((done) => setTimeout(done, 10)); }
};
/** 系统日志忙的时候会丢行，一丢一小段，那一段里谁的都丢（契约 F8）。放一把尺子：一个程序每隔几毫秒被挡一次，它的一次不少，别人的也就不少。不借用被测的那份代码 */
const ruler = async (dir: string) => {
  const seen = new Set<number>(), log = spawn('/usr/bin/log', ['stream', '--style', 'ndjson', '--predicate', `processID == 0 AND eventMessage CONTAINS "${dir}/"`], { stdio: ['ignore', 'pipe', 'ignore'] });
  createInterface({ input: log.stdout }).on('line', (line) => { const n = /(\d+)\\nruler/.exec(line)?.[1]; if (n) seen.add(Number(n)); });
  const child = spawn('/usr/bin/sandbox-exec', ['-p', `(version 1)(allow default)(deny file-write* (subpath ${JSON.stringify(dir)}) (with message "ruler"))`, process.execPath, '-e',
    `let n = 0; setInterval(() => { try { require('fs').writeFileSync(${JSON.stringify(dir)} + '/' + n, ''); } catch { n++; } }, 5); process.stdin.resume().on('end', () => { console.log(n); process.exit(); });`], { stdio: ['pipe', 'pipe', 'inherit'] });
  let said = '';
  child.stdout.on('data', (chunk) => { said += chunk; });
  await until(() => seen.size > 0);
  const first = Math.min(...seen);
  /** 量完了：从头到尾，它的一次没少 */
  return async () => {
    const closed = once(child, 'close');
    child.stdin.end();
    await closed;
    const all = Array.from({ length: Number(said) - first }, (_, i) => first + i);
    await until(() => seen.has(all.at(-1)!), 3000).catch(() => {});
    log.kill();
    return all.every((n) => seen.has(n));
  };
};
/** 收场的单子对不对。round 里照平常断言绝不许发生的事，哪一回都不许错；它交回来的那个，断言报了什么：尺子没少还不对，就是我们错；尺子也少了，这一回不算，再来 */
export const listed = async (t: TestContext, round: () => Promise<() => void>) => {
  for (let left = 5; left > 0; left--) {
    const measure = await ruler(folder(t));
    let whole = false, check;
    try { check = await round(); } finally { whole = await measure(); }
    try { check(); return; } catch (error) { if (whole) throw error; }
    t.diagnostic('系统日志这会儿在丢行，这一回的单子不算');
  }
  t.skip('系统日志一直在丢行，报了什么没有验成');
};
/** 另起一个进程，一起跑这几个会话，好把它杀掉。tools 传不过去，要自己的工具就给 setup：一段模块代码，导出 more */
export const childOf = (t: TestContext, { home, config }: Pick<Stage, 'home' | 'config'>, specs: SessionSpec | SessionSpec[], setup = 'export const more = {};') => {
  const script = `import { openAgent, builtin } from ${JSON.stringify(join(import.meta.dirname, '../src/index.ts'))};
const { more } = await import('data:text/javascript,' + encodeURIComponent(${JSON.stringify(setup)}));
const agent = openAgent(${JSON.stringify({ home, config })});
const runs = ${JSON.stringify([specs].flat())}.map((spec) => agent.run({ ...spec, ...(typeof more === 'function' ? more(builtin) : more) }));
for (const { outcome } of runs) console.log(JSON.stringify(await outcome));
await agent.close();`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => { child.kill('SIGKILL'); });
  return child;
};
/** 会话在另一个进程里跑到 when 成立，强杀，再在这里接着跑 */
export const killed = async (t: TestContext, script: Script | Turn[], when: (set: Stage, requests: Seen[]) => unknown, more: Resume & { setup?: string; task?: string; config?: Partial<Config> } = {}, between: (set: Stage) => unknown = () => {}) => {
  const { setup, task = 'Do the work.', config, ...rest } = more, play = Array.isArray(script) ? inOrder(script) : script, vendor = await vendorOf(t, play), set = stage(t, { ...vendor.config, ...config });
  const child = childOf(t, set, { id: 'cut', task, fence: 'open', cwd: set.dir }, setup);
  await until(() => when(set, vendor.requests));
  child.kill('SIGKILL');
  await once(child, 'exit');
  await between(set);
  const asked = vendor.requests.length, run = set.agent.resume('cut', rest), events: Event[] = [];
  for await (const event of run) events.push(event);
  return { ...set, vendor, asked, events, outcome: await run.outcome, entries: set.agent.entries('cut') };
};
