// 在哪里跑：命令和文件都经过这里（架构第七节）。
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { accessSync, constants, copyFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { homedir, tmpdir, userInfo } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { SECRET, type Blocked, type Fence, type Network, type Scrub, type ToolContext } from '../types.ts';
import { watchBlocked } from './blocked.ts';
import { grantsOf, hiddenIn, inside, mayOf, mayWrite, rulesOf } from './fence.ts';
import { real, realIn, replace, trail } from './files.ts';
import { repoOf } from './git.ts';
import { startJob, type Job, type Notes } from './job.ts';
import { stopFenced } from './process.ts';
import { startServer, type Served } from './serve.ts';

export { Unsaved, type Job, type Woke } from './job.ts';
export type { Met } from './process.ts';
export type { Served } from './serve.ts';
export { list, load, realIn, real, replace, statOf } from './files.ts';
export { anyIn, look, peopled, stopFenced, stopGroup } from './process.ts';

/** 读不到的（契约 F3）。hidden：钥匙文件、数据夹；hide：使用者再藏的 */
export interface Shut { hidden: string[]; hide: string[] }
export interface PlaceOptions extends Notes, Shut {
  cwd: string; tag: string; output: string;       // 工作目录，会话的记号（临时夹和围栏都叫它），放完整输出的夹
  fence: Fence; network: Network;
  scrub: Scrub;
  first: number;                                  // 第一个活的号。断了再接的，接着往下数，不和以前的混
  config: string | null;                          // 我们自己的配置文件。命令改了厂商的地址，下一次开工钥匙就发到那里去：在工作目录里的，只许读
  signal: AbortSignal;                            // 叫停了，还没开好的不开了，抛错
}
export interface Place {
  cwd: string; tmp: string; rg: boolean;
  start(command: string, context: Pick<ToolContext, 'call' | 'signal' | 'progress'>): Promise<Job>;
  jobs: Job[];
  /** 没有给命令的环境变量（契约 F4），只有名字 */
  withheld: string[];
  /** PATH 上的文件夹，使用者的 hide 藏掉的（契约 F3） */
  lost: string[];
  /** 里面的仓库，问不清、整个夹只读的：哪个夹、哪一样（契约 F1） */
  unsure: [dir: string, why: string][];
  /** 起一个外接的服务。环境里只有系统必需的几个，和 env 写明的。signal：还没有起就叫停了的，不起了，抛错 */
  serve(command: string, args: string[], env: Record<string, string>, signal: AbortSignal): Promise<Served>;
  /** 不许读的（契约 F3）。path 是链接解开以后的真路径 */
  hides(path: string): boolean;
  /** 链接解开以后的真路径。出了围栏许的范围，抛错，也记在挡下的里面。by：哪样工具 */
  toRead(path: string, by: string): string;
  toWrite(path: string, by: string): string;
  /** 开工到现在围栏挡了什么（契约 F8），最多等 ms 毫秒。不知道的是空的 */
  blocked(ms: number): Promise<Blocked[] | null>;
  /** 起过的全停掉。keep：还要接着跑，临时夹不删，停掉的活也不划掉，好告诉模型（契约 D9、H4） */
  close(keep: boolean): Promise<void>;
}

const run = promisify(execFile);
/** 会话的记号：同一个数据夹里的同一个号，每次开都一样，经过链接打开的也一样，被强杀以后才找得到留下的（契约 F7）。短一点：临时夹叫这个名字，整条路不能过 71 字节，再长，里面就开不了套接字（契约 F1）。所以写成三十六进制，九位装得下散列的 44 位 */
export const tagOf = (home: string, session: string) => `bema-${parseInt(createHash('sha256').update(`${real(home)}\0${session}`).digest('hex').slice(0, 11), 16).toString(36).padStart(9, '0')}`;
/** 一次调用的东西存在盘上叫什么（契约 A4）：号不能原样当文件名的，用它的 SHA-256 的前十六位 */
export const nameOf = (call: string) => /^[\w-]{1,100}$/.test(call) ? call : createHash('sha256').update(call).digest('hex').slice(0, 16);
/** 查不到当前用户：围栏起不来（契约 F5），不是用法错 */
export class Nobody extends Error {}
/** 家有两处：HOME 指的，和系统登记的（契约 F3）。登记的那一处查不到，就不知道少藏了什么 */
const homes = () => { try { return new Set([userInfo().homedir, homedir()]); } catch (error) { throw new Nobody(`围栏起不来，一条命令也没有跑。查不到当前用户，说不出真的家在哪，里面的钥匙就藏不全：重新登录以后再跑；外面自己围的，明写 --fence open。${(error as Error).message}`); } };
/** 加上家目录里的，链接都解开 */
const shutOf = ({ hidden, hide }: Shut): Shut => ({ hidden: [...hidden, ...[...homes()].flatMap(hiddenIn)].map((path) => real(path)), hide: hide.map((path) => real(path)) });
/** 照这几条放开的，这个文件读不读得到。/.nofollow/…、/.resolve/0/… 也到得了，系统照原样交回；/dev/fd/… 是我们自己开着的文件 */
const shutIn = (grants: ReturnType<typeof grantsOf>, file: string) => mayOf(grants, file) === 'none' || /^\/(\.|dev\/)/.test(file);
/** 不用先起围栏就问得了：这条路在围栏里读不读得到（契约 F3、L1、L2） */
export const hidesFrom = (cwd: string, shut: Shut) => { const grants = grantsOf({ cwd, tmp: cwd, output: cwd, fence: 'workspace', ...shutOf(shut) }); return (path: string) => shutIn(grants, real(path)); };
/** 里面有带着密码的网址，又不敢说只指着本机（契约 F4）。密码后面，到斜杠、空白、引号为止，逗号、分号隔开的每一截都是本机，才算只指着本机：一个网址里写得下几台主机，几个网址也常连着写。名字常常是个邮箱 */
const locked = (value: string) => [...value.matchAll(/\w{1,20}:\/\/[^\s/?#:]*:[^\s/?#]+?@([^\s/?#"']*)/g)].some(([, hosts]) => !hosts!.split(/[,;]/).every((host) => /(^|@)(localhost|127\.[\d.]+|\[::1\])(:\d+)?$/i.test(host)));
/** 剩下的几个告诉工具没有人坐在前面（契约 E2）。NODE_TEST_CONTEXT 会让 node --test 把自己当成别人的子测试 */
const environment = (tmp: string, path: string, fence: Fence, withheld: string[]): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== 'NODE_TEST_CONTEXT' && !withheld.includes(name))),
  PATH: path, TMPDIR: tmp, CI: 'true', PAGER: 'cat', GIT_EDITOR: 'true', GIT_TERMINAL_PROMPT: '0', NO_COLOR: '1',
  ...fence === 'open' ? {} : Object.fromEntries(Object.entries({ GOCACHE: 'go', npm_config_cache: 'npm', PIP_CACHE_DIR: 'pip', UV_CACHE_DIR: 'uv', CLANG_MODULE_CACHE_PATH: 'clang', XDG_CACHE_HOME: '' }).map(([name, dir]) => [name, join(tmp, 'cache', dir)])),
});
/** 是个文件，也许跑 */
const runs = (file: string) => { try { accessSync(file, constants.X_OK); return statSync(file).isFile(); } catch { return false; } };
/** 外接的服务看得到的几个（契约 L3） */
const BASIC = ['HOME', 'LANG', 'LOGNAME', 'PATH', 'SHELL', 'TERM', 'TMPDIR', 'USER'];
/** 围栏里放在 PATH 最前面的（契约 F9）：系统的 nohup 要先去看别的进程 */
const NOHUP = '#!/bin/sh\ntrap "" HUP\nexec "$@"\n';
/** 先成孤儿，再变成后面写的那个程序 */
const ORPHAN = 'defined(my $child = fork) or die "fork: $!\n"; exit if $child; select undef, undef, undef, 0.001 while getppid != 1; exec @ARGV';
/** 本机已经有人在听的口（契约 F2）；UDP 没有听不听，占着就算。
 *  上级里有一个是临时签名的（Homebrew 的 node、python 都是），系统就给 netstat 一张空表，也不报错，照单子去挡就一个也没挡：所以先成孤儿再问；
 *  问之前自己占两个口，列完看得见，才算列全了 */
const busyPorts = async () => {
  const mine = { tcp: createServer().listen(0, '127.0.0.1'), udp: createSocket('udp4').bind(0, '127.0.0.1') };
  try {
    await Promise.all([once(mine.tcp, 'listening'), once(mine.udp, 'listening')]);
    const rows = (await run('/usr/bin/perl', ['-e', ORPHAN, '/usr/sbin/netstat', '-anv'], { maxBuffer: 2 ** 26, env: {} })).stdout.split('\n').map((line) => line.trim().split(/\s+/));
    const of = (kind: 'tcp' | 'udp') => {
      const all = new Set(rows.flatMap(([proto, , , at, , state]) => proto?.startsWith(kind) && (kind === 'udp' || state === 'LISTEN') ? [at!] : []));
      if (!all.delete(`127.0.0.1.${(mine[kind].address() as AddressInfo).port}`)) throw new Error('围栏起不来，一条命令也没有跑。列不出本机哪些口有人在听，网络的 local 一档就围不住：明写 --network off 或者 on');
      return [...new Set([...all].map((at) => Number(at.split('.').at(-1))))].filter(Boolean);
    };
    return { tcp: of('tcp'), udp: of('udp') };
  } finally { mine.tcp.close(); mine.udp.close(); }
};
/** 另起一个程序去删：几万个文件要删十来秒，自己删，别的会话都跟着停住（契约 H3）。有不许写的夹，补上写权限再来；有一个补不成的，别的照删。
 *  合起来最多十秒，没删完的留给系统清，不耽误收场（契约 D9）：一层套一层几千层深的，系统自己也要删半分钟 */
const remove = async (dir: string) => {
  const signal = AbortSignal.timeout(10_000), rm = () => run('/bin/rm', ['-rf', dir], { signal });
  await rm().catch(() => run('/bin/chmod', ['-R', 'u+rwx', dir], { signal }).catch(() => {}).then(rm)).catch(() => {});
};

export const openPlace = async ({ cwd, tag, output, fence, network, hidden, hide, scrub, first, config, signal, ...notes }: PlaceOptions): Promise<Place> => {
  await stopFenced(tag);   // 上一次被强杀的，这个会话留下的（契约 F7）
  // 系统给的那个夹 56 字节，加上记号正好 71；使用者自己设的更长，就换到 /private/tmp 里（契约 F1）
  const fenced = fence !== 'open', secret = fenced ? shutOf({ hidden, hide }) : { hidden: [], hide: [] }, base = real(tmpdir()), tmp = join(fenced && Buffer.byteLength(base) > 56 ? '/private/tmp' : base, tag);
  // 告诉命令的，去掉 /private：是同一个夹，短八个字节。Python 3.14 的 multiprocessing 嫌 64 太长，会改去 /tmp 开套接字
  const short = tmp.replace(/^\/private(?=\/(var|tmp)\/)/, '');
  for (const dir of [tmp, output]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  // 接着跑的，这个夹命令写过了，我们没有围着：不顺着它留的链接写到外面去（契约 F1）。它自己装在里面的程序留着（契约 D9）；换成了链接、放不进去的，挪开再放
  const lay = () => replace(join(tmp, 'bin/nohup'), NOHUP, 0o755);
  if (fenced) try { lay(); } catch { renameSync(join(tmp, 'bin'), join(tmp, `bin.${Date.now()}`)); lay(); }
  // /usr/bin 里的 git、clang 是个壳，先要找真的在哪；临时夹是新的，不带上找过的这份，第一次要找五到十秒。接着跑的换一份新的：那一份命令写得了，外接的服务要是用 python3 起，就起了它写的那一个（契约 F9）
  try { rmSync(join(tmp, 'xcrun_db'), { force: true }); copyFileSync(join(tmpdir(), 'xcrun_db'), join(tmp, 'xcrun_db')); } catch { /* 没有，或者它换成了一个夹 */ }
  const whole = { cwd, tmp, output: real(output), fence, ...secret };
  let grants = grantsOf(whole), profile = '', watch: ReturnType<typeof watchBlocked> | undefined;
  /** own：这条命令自己的名字，它起的进程都放行，别的命令起的问不到（契约 E3） */
  const walls = (own?: string) => profile ? ['/usr/bin/sandbox-exec', '-p', own ? `${profile}(allow mach-lookup (global-name ${JSON.stringify(own)}))` : profile] : [];
  // 家读不到的，给命令一个空的：git、npm 读家里的配置，碰到不许就当场失败，不当成没有（契约 F3）
  const homeless = fenced && mayOf(grants, real(homedir())) === 'none', user = () => homeless ? join(tmp, 'home') : homedir();   // 用到才问：不围的，HOME 没有设，系统也可能查不到（契约 F5）
  if (homeless) mkdirSync(user(), { recursive: true });
  const find = (path: string) => realIn(cwd, path.replace(/^~(?=\/|$)/, user)), closed = (dir: string) => mayOf(grants, find(dir)) === 'none';
  // 藏着的夹里的程序跑不了，留在 PATH 里，还挡着后面同名的
  const every = (process.env.PATH ?? '/usr/bin:/bin').split(delimiter), paths = every.filter((dir) => !closed(dir));
  const lost = [...new Set(every)].filter((dir) => closed(dir) && whole.hide.some((path) => inside(path, find(dir))));
  const rg = [...paths, '/opt/homebrew/bin', '/usr/local/bin', ...process.env.HOME ? [join(process.env.HOME, '.cargo/bin')] : []].find((dir) => !closed(dir) && runs(join(dir, 'rg')));
  // 不给命令的（契约 F4、B8）：名字像钥匙的；值里有我们的钥匙的；值是带着密码的网址的。写在环境变量里的 git 配置是一套：名字带 KEY 的那几个去掉了，剩下的它嫌不全，一句也不答。围着、网络又没有全开的，代理反正连不上，留着，连自己在本机起的服务也绕去找它
  const withheld = Object.entries(process.env).flatMap(([name, value]) => SECRET.test(name) || scrub.redact(value!) !== value || locked(value!) || /^GIT_CONFIG_(COUNT|VALUE_)/.test(name) || fenced && network !== 'on' && /_proxy$/i.test(name) ? [name] : []);
  // 家里的 git 配置有两份，有一份读不到的，只给读得到的那份（契约 F3）
  const settings = !fenced ? [] : process.env.GIT_CONFIG_GLOBAL === undefined ? [join(process.env.XDG_CONFIG_HOME || join(user(), '.config'), 'git/config'), join(user(), '.gitconfig')] : [process.env.GIT_CONFIG_GLOBAL];
  const outside = [...new Set([...paths, ...(rg ? [rg] : [])])], env: NodeJS.ProcessEnv = {
    ...environment(short, [...fenced ? [join(short, 'bin')] : [], ...outside].join(delimiter), fence, withheld), ...homeless ? { HOME: join(short, 'home') } : {},
    ...settings.some(closed) ? { GIT_CONFIG_GLOBAL: settings.findLast((file) => !closed(file) && existsSync(file)) ?? '/dev/null' } : {},
  };
  const jobs: Job[] = [], servers: Served[] = [], taken = new Set<string>(), unsure: Place['unsure'] = [];
  let serial = first;
  if (fenced) {
    // git 不在围栏里跑，所以不用工作目录里的：激活了的 venv 在那里，命令换得掉；写成相对路径的也不用，换个夹问，指的就是别处。家和配置也是真的那些：人以后用 git，照的是它们
    const theirs = { GIT_CONFIG_GLOBAL: undefined, ...Object.fromEntries(Object.entries(process.env).filter(([name]) => /^GIT_CONFIG_/.test(name))), HOME: homedir(), PATH: paths.filter((dir) => isAbsolute(dir) && !inside(cwd, find(dir))).join(delimiter) };
    const [repo, busy] = await Promise.all([repoOf(cwd, { ...env, ...theirs }, signal), network === 'local' ? busyPorts() : { tcp: [], udp: [] }]);
    unsure.push(...repo.unsure);
    grants = grantsOf({ ...whole, far: repo.far, repo: [...repo.grants, ...[...config ? trail(config) : []].map((path): typeof repo.grants[number] => [path, 'read'])] });
    profile = `(version 1)(allow default)${rulesOf({ network, grants, busy, tag }).join('')}`;
    // 起不来就不跑（契约 F5）
    await run(walls()[0]!, [...walls().slice(1), '/usr/bin/true'], { env: {} }).catch(({ stderr, message }) => { throw new Error(`围栏起不来，一条命令也没有跑。外面已经有围栏的，明写 --fence open；里面的 git 仓库有几百个的，要锁的地方系统装不下，工作目录换成其中的一个夹。${stderr || message}`); });
    watch = watchBlocked(tag, notes);
  }
  const shut = (file: string) => fenced && shutIn(grants, file);
  // 还没有的名字，盘上不分大小写，ſ 也是 s：折成一样的再对一遍
  const fold = (path: string) => path.toLowerCase().toUpperCase(), folded = grants.map(([path, may]): typeof grants[number] => [fold(path), may]);
  const refuse = (what: 'read' | 'write', target: string, by: string, why: string) => { watch!.add({ what, target, by, times: 1 }); return new Error(why); };
  const off = (path: string) => `${path} is off limits: keys, credentials, browser data, other agents' data and what the user has hidden cannot be read or written`;
  return {
    cwd, tmp, jobs, withheld, lost, unsure, rg: rg !== undefined,
    hides: shut,
    async start(command, { call, signal, progress }) {
      if (!existsSync(cwd)) throw new Error(`the working directory ${cwd} no longer exists, so no command can start in it`);
      await watch?.ready;
      signal.throwIfAborted();   // 第一条命令要等日志，等的时候叫停了的
      const id = serial++, own = profile && `${tag}/${id}`, plain = nameOf(call), name = taken.has(plain) ? `${plain}.${id}` : plain;   // 使用者包一层，一次调用里可以跑好几条
      taken.add(plain);
      const job = await startJob({ id, call, command, fence: own, argv: [...walls(own), '/bin/bash', '-c', command], cwd, env, file: join(output, `${name}.txt`), scrub, heard: progress, notes });
      jobs.push(job);
      return job;
    },
    async serve(command, args, more, signal) {
      // 等日志听得见，最多要等五秒：等的时候叫停了，不等到头（契约 H2）
      if (!signal.aborted) await Promise.race([watch?.ready, once(signal, 'abort')]);
      signal.throwIfAborted();
      // 临时夹里的 bin 命令写得了：接着跑时那里要是有个假的 node，配置里的钥匙就到了它手上（契约 F9）
      const row = { id: 0, call: '', command }, server = await startServer([...walls(), command, ...args], cwd, { ...Object.fromEntries(BASIC.map((name) => [name, env[name]])), PATH: outside.join(delimiter), ...more }, scrub.redact, (one) => notes.started({ ...row, ...one }));
      servers.push({ ...server, stop: () => server.stop().then(() => notes.gone({ ...row, ...server })) });
      return server;
    },
    toRead(path, by) {
      const file = find(path);
      if (!shut(file)) return file;
      throw refuse('read', file, by, off(path));
    },
    toWrite(path, by) {
      const file = find(path);
      if (!fenced || mayWrite(grants, file) && mayWrite(folded, fold(file))) return file;
      throw refuse('write', file, by, shut(file) ? off(path) : `${path} is outside of what you may write. You can write ${fence === 'workspace' ? `in ${cwd}, except where git keeps its hooks and settings, and in ${tmp}` : `only in ${tmp}`}`);
    },
    blocked: async (ms) => await watch?.rows(ms) ?? null,
    async close(keep) {
      const all = [...jobs, ...servers];
      await Promise.all([...all.map((one) => one.stop()), stopFenced(tag, all.map(({ pid }) => pid))]);
      for (const job of jobs) { job.release(); if (!keep) notes.gone(job); }
      watch?.end();
      if (!keep) await remove(tmp);
    },
  };
};
