// 工作目录里的 git 仓库（契约 F1）：人以后一用 git，就会自己跑起来的东西放在哪。开工时问一遍，围栏照着锁。
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { inside, mayWrite, type Grants } from './fence.ts';
import { list, load, real, statOf, trail } from './files.ts';

const run = promisify(execFile), LATE = 60_000;
// 里面的仓库可以是命令造的，什么样都有。读不出来的当成没有；解不开的（指着自己的链接），就是它自己
const or = <T>(work: () => T, other: T): T => { try { return work(); } catch { return other; } };
const solid = (path: string) => or(() => real(path), path), text = (file: string) => or(() => String(load(real(file))), '');
/** 有没有。看不成的算有：上级不许看的，是链接的 */
const there = (path: string) => or(() => statOf(path) !== null, true);
const isDir = (path: string) => or(() => statOf(real(path))?.isDirectory(), false);
/** 自己这里，或者往上，头一个 .git。使用者叫 git 找到哪为止的（GIT_CEILING_DIRECTORIES），也只找到那里 */
const nearest = (dir: string, ceilings: string[]): string | undefined => {
  const at = join(dir, '.git'), up = dirname(dir);
  return there(at) ? at : up === dir || ceilings.includes(up) ? undefined : nearest(up, ceilings);
};

/** 工作目录是 git worktree 另开的，提交要写主仓库的这几处（契约 F1） */
const PARTS = ['objects', 'refs', 'logs', 'reftable', 'packed-refs', 'packed-refs.lock', 'packed-refs.new'];

/** 工作目录自己的仓库，连同里面的子模块、另开的工作目录，哪里许做什么。不是仓库的，也不许就地开一个出来。
 *  far：主仓库在工作目录外面的，那里放开哪几处。
 *  问不清的不当成没有：是最上层的，抛错；是里面的，整个夹只读，unsure 里写着哪个夹、哪一样；它在夹外面的那几处，照样锁 */
export const repoOf = async (top: string, env: NodeJS.ProcessEnv, signal: AbortSignal): Promise<{ grants: Grants; far: Grants; unsure: [dir: string, why: string][] }> => {
  const grants: Grants = [], far: Grants = [], unsure: [string, string][] = [], met = new Set<string>(), others = new Map<string, ReturnType<typeof ask>>();
  /** 上级的夹也还没有的，锁最上面没有的那一级：在别处摆好一整夹，一挪就进来了 */
  const lock = (path: string) => { while (!existsSync(dirname(path))) path = dirname(path); grants.push([path, 'read']); };
  /** 它答的，和答不上来是怎么说的。退 0 也可能没答全：稀疏的索引缺了一块，它报一声，接着列剩下的。
   *  问的时候没有围着。配置里能写要跑什么：看一眼索引就跑；缺了一块就去取，怎么取也由它写，老的 git 只认后一个变量。索引换成了管道的，它一直等下去 */
  const ask = async (cwd: string, ...args: string[]): Promise<[said: string, wrong?: string]> => {
    const asked = async () => run('git', ['-c', 'core.fsmonitor=false', ...args], { cwd, env: { ...env, LC_ALL: 'C', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' }, maxBuffer: 2 ** 30, signal, timeout: LATE });
    const { stdout = '', stderr = '', code, killed, message } = await asked().catch((error) => error);   // 夹是个绕圈的链接，当场就抛
    signal.throwIfAborted();
    if (killed) throw new Error(`开不了工：在 ${cwd} 里问 git ${args[0]}，一分钟没有答。多半是那里的 .git 里有一样打不开，比如索引换成了管道`);
    const wrong = stderr.match(/^(error|fatal): .*/gm)?.join('\n') ?? (code === undefined ? undefined : stderr.trim() || message);
    return [stdout, wrong && `在 ${cwd} 里问 git ${args[0]}，它说 ${wrong.slice(0, 500)}`];
  };
  /** 看一个，交回它里面的 */
  const visit = async (dir: string): Promise<string[]> => {
    if (met.has(dir) || !inside(top, dir)) return [];
    met.add(dir);
    const at = join(dir, '.git');
    if (dir !== top && !there(at)) { lock(at); return []; }   // 还没有取下来的，也不许替人摆一个：在最上层看一眼状态，git 就会走进去
    const [[places, lost], [settings, garbled], [index, torn]] = await Promise.all([
      ask(dir, 'rev-parse', '--path-format=absolute', '--git-path', 'modules', '--then', '--git-common-dir', '--then', '--show-cdup'), ask(dir, 'config', '--list', '--show-origin', '-z'), ask(dir, 'ls-files', '-sz'),
    ]);
    const [modules = '', common, up = ''] = places.split(/\n--then\n|\n$/), own = common && solid(common);   // 不认得的写法，git 照样吐出来，拿它隔开：路径里可以有换行
    /** 仓库在哪。裸仓库缺了 HEAD 的，配置还在 */
    const found = dir !== top ? at : nearest(top, (env.GIT_CEILING_DIRECTORIES ?? '').split(':').filter(Boolean).map(solid)) ?? (/^[^#;\n]*\brepositoryformatversion\s*(=|$)/im.test(text(join(top, 'config'))) ? top : undefined);
    /** 问不清的是哪一样。真的没有仓库的，问不出来就是没有 */
    let why = lost && !found ? undefined : lost ?? garbled ?? torn;
    if (up && (there(at) || isAbsolute(up))) why ??= `${dir} 的工作树，git 说在 ${resolve(dir, up)}：.git 坏了，或者 core.worktree 指到了别处`;

    // 换不掉的：.git 是文件、是链接的；钩子；配置是从哪几个文件读来的，还指着哪几个，现在没有的也算。照它写的字走，路上的链接才看得见：git 交回来的都解开了
    const under = (base: string, path: string) => /^[/~]/.test(path) ? path.replace(/^~([^/]*)/, (as, name) => name === '' ? env.HOME! : name === userInfo().username ? userInfo().homedir : as) : `${base}/${path}`, fileOf = (from: string) => from.startsWith('file:') ? under(`${dir}/${up}`, from.slice(5)) : undefined;
    const said = under(dir, /^gitdir: ([^]*?)\n*$/.exec(text(at))?.[1] ?? '.git');   // git 不认的，照 .git 自己写的找
    const files = new Set([...own === at ? [] : [at], own ? join(own, 'hooks') : said]), inner = [...index.matchAll(/(?:^|\0)160000 [^\t]*\t([^\0]+)/g)].map(([, name]) => join(dir, name!));
    const told = settings.split('\0').slice(0, -1), heard = new Set(told.map((from, i) => i % 2 === 0 ? fileOf(from) : undefined));
    for (let i = 0; i < told.length; i += 2) {
      const file = fileOf(told[i]!), [, key, value] = /^([^\n]*)\n?([^]*)$/.exec(told[i + 1]!) as unknown as [string, string, string], sub = /^submodule\.([^]*)\.url$/.exec(key)?.[1];
      if (file) files.add(file);   // 写在环境变量里的，没有文件
      if (key === 'core.hookspath' && value) files.add(under(`${dir}/${up}`, value.replace(/^:\(optional\)/, '')));   // 这样写，是说没有也不要紧
      if (/^include(if\.[^]*)?\.path$/.test(key)) {
        const next = under(dirname(file ?? '/'), value);
        files.add(next);
        // 条件眼下不成立的，git 不往里看：另外问。几十个子模块带着的是同一份，问一次。是个夹的没有什么可问，锁着，换不成文件
        if (!heard.has(next) && existsSync(next) && !isDir(next)) {
          heard.add(next);
          if (!others.has(next)) others.set(next, ask(top, 'config', '--file', next, '--list', '--show-origin', '-z'));
          const [more, wrong] = await others.get(next)!;
          told.push(...more.split('\0').slice(0, -1));
          why ??= wrong;
        }
      }
      // 别的分支上才有的子模块，取过的：换过去再看一眼状态，git 也走进去
      const tree = sub && /^\s*worktree\s*=\s*"?([^"\n]+)/m.exec(text(join(modules, sub, 'config')))?.[1];
      if (tree) inner.push(resolve(modules, sub, tree));
    }
    const way = new Set<string>();
    for (const file of files) try { for (const one of trail(file)) way.add(one); } catch (error) {
      if (inside(top, (error as { path?: string }).path ?? file)) why ??= `${file} 走不通，锁不住：${(error as Error).message}`;   // 工作目录外面的，命令换不了
    }
    for (const file of way) if (!(own && inside(own, file)) || mayWrite([[own, 'git']], file)) lock(file);
    if (why && dir === top) throw new Error(`开不了工：这里的 git 仓库是 ${found ?? own}，它的钩子和配置在哪却问不清，里面缺了一样，或者有一样读不出。${why}`);
    if (why) unsure.push([dir, why]);
    // git worktree 另开的：两头互相指着，登记又就在主仓库里的才放。git 说的不算：伪造一个 .git 文件，指到别人家的 worktrees/<名字>，它照认；登记也是自己摆的，commondir 想指谁家就指谁家
    const mine = solid(said);
    if (dir === top && own && !inside(top, own) && dirname(mine) === join(own, 'worktrees') && solid(resolve(mine, text(join(mine, 'gitdir')).replace(/\n$/, ''))) === at) far.push([mine, 'git'], ...PARTS.map((name): Grants[number] => [join(own, name), 'part']));
    // .git 没有、坏了（命令删得掉它的 HEAD），这个夹里另有 HEAD 的，git 就当这个夹自己是仓库，照它里面的配置跑。里面的，.git 是文件的不用锁：坏了就报错，不往下找。已经有一个叫 Head 的夹的，里面照样写，只是换不掉它
    if (own !== dir && (dir === top || isDir(at))) grants.push([join(dir, 'HEAD'), isDir(join(dir, 'HEAD')) ? 'write' : 'read']);
    if (!own || !grants.some(([path, may]) => path === own && may === 'git')) {
      if (own) grants.push([own, 'git']);
      // git worktree 另开的：提交写在 .git/worktrees 里它自己的那一处，那边的 .git 文件指着这里
      const trees = join(own || solid(said), 'worktrees');
      for (const one of or(() => list(trees), []).map(({ name }) => join(trees, name))) {
        const tree = text(join(one, 'gitdir')).replace(/\n$/, '');
        if (!tree) continue;
        const work = dirname(resolve(one, tree)), at = solid(work);
        if (own) grants.push([one, 'git'], ...mayWrite([[own, 'git']], at) ? [[at, 'write'] as Grants[number]] : []);   // 就开在 git 夹里面的，是一个平常的夹
        inner.push(work);
      }
    }
    return inner.map((path) => { const so = solid(path); if (so !== path) lock(join(path, '.git')); return so; });   // 换成链接的，绕不回来
  };
  for (let left = [top]; left.length > 0;) left = [...(await Promise.all(left.splice(0, 16).map(visit))).flat(), ...left];   // 一个仓库起三个 git，几百个子模块一起问，进程不够用
  return { grants: [...grants.filter(([path]) => !unsure.some(([dir]) => inside(dir, path))), ...unsure.map(([dir]): Grants[number] => [dir, 'read'])], far, unsure };
};
