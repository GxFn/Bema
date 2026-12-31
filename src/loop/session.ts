// 会话从开到收（架构第三节）：开，接着跑，那一个循环，照次序收场。
import { randomBytes } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { isAbsolute, sep } from 'node:path';
import { format, inspect } from 'node:util';
import { callsOf, isObject, localTime, notesThatFit, openingOf, projectDocs, skillsIn, spoke, tokensOf, whole, type Call } from '../context/index.ts';
import { anyIn, hidesFrom, load, look, Nobody, openPlace, peopled, real, realIn, stopFenced, stopGroup, tagOf } from '../place/index.ts';
import type { Store } from '../store/index.ts';
import { builtin, compile, hashOf, kindOf, later, needsPlace, openServers, resolves, standard, tableOf, wentWrong } from '../tools/index.ts';
import { REMOVED, UsageError, type Cause, type Entry, type Fence, type Limits, type Network, type Of, type Outcome, type Resume, type Run, type SessionSpec, type Tool } from '../types.ts';
import { warm, type Setup } from '../vendor/index.ts';
import { ask } from './ask.ts';
import { turnPage } from './chapter.ts';
import { DELEGATE, delegateTool, termsOf } from './delegate.ts';
import { FINISH, finishTool, unwrap } from './finish.ts';
import { clean, limitsOf, Live, movedAt, whereOf, type Spec, type World } from './live.ts';
import { tidy, usdNeeded } from './money.ts';
import { barred, lastCause, LIMIT_WHY, next, timesTold, topsOf, type End } from './next.ts';
import { noteTools } from './notes.ts';
import { answerOf, endOf, outcomeOf } from './outcome.ts';
import { failed, LIMIT, orHalted, runCalls, say, shorten, skip, vet } from './run.ts';
import * as words from './words.ts';

const FAR = 2 ** 31 - 1;   // 定时器最远数到这么多毫秒，再大就当成立刻
const own = (tool: Tool) => builtin[tool.name as keyof typeof builtin] !== tool;
const stamp = () => localTime().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');

/** 使用者写的路径，相对的从当前目录起。写全了的不问当前目录：它可能没了、读不到 */
const here = (path: string) => realIn(isAbsolute(path) ? '/' : process.cwd(), path);
const folderOf = (path: string, what = '工作目录') => {
  const dir = here(path);
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw new UsageError(`${what} ${dir} 不在，或者不是文件夹`);
  return dir;
};
/** 工作目录。它要记进流水：路径里有钥匙的不收（契约 B8） */
const homeOf = ({ redact }: Setup, cwd: string) => {
  const dir = folderOf(cwd);
  if (redact(dir) !== dir) throw new UsageError('工作目录的路径里有钥匙，记不进流水。换一个夹，或者给它改个名');
  return dir;
};
/** 先试一遍，坏了算用法错。查不到当前用户的不算：开工时收场 broken（契约 F5） */
const sound = (what: string, work: () => unknown) => { try { work(); } catch (error) { if (!(error instanceof Nobody)) throw new UsageError(`${what}：${(error as Error).message}`); } };
/** 不认得的名字当场说（契约“库”）：收下了不作声，上限就等于没有写。names 照类型列全，多一个、少一个编译都不过 */
export const onlyKnown = <T extends object>(what: string, given: T | undefined, names: Record<keyof NoInfer<T>, true>) => {
  const odd = Object.entries(given ?? {}).flatMap(([name, value]) => value === undefined || Object.hasOwn(names, name) ? [] : [name]);
  if (odd.length > 0) throw new UsageError(`${what} 里没有 ${odd.join('、')}，只有 ${Object.keys(names).join('、')}`);
};
const oneOf = (what: string, given: string | undefined, ...known: string[]) => { if (given !== undefined && !known.includes(given)) throw new UsageError(`${what} 只能是 ${known.join('、')}，给的是 ${given}`); };
/** 不围的，网络也不管（契约 F1），也藏不住东西（契约 F3）；围栏只有 macOS 上有，在 Apple 芯片上试过（契约 F5） */
const fits = ({ hide }: Setup, cwd: string | undefined, fence: Fence, network?: Network) => {
  oneOf('fence', fence, 'workspace', 'read-only', 'open');
  oneOf('network', network, 'off', 'local', 'on');
  if (fence === 'open' && hide.length > 0) throw new UsageError('配置里写了 hide，不围就藏不住：去掉它，或者换一档围栏');
  if (fence === 'open' && network) throw new UsageError('fence 是 open 时网络也不管，不能再写 network');
  if (fence !== 'open' && cwd !== undefined && !(process.platform === 'darwin' && process.arch === 'arm64')) throw new UsageError('围栏只有 Apple 芯片的 macOS 上有。在这里要跑，明写 fence: open（--fence open），外面自己围');
};
/** 读一份项目说明：解到底再对单子，读的就是对过的那一个，中间被换成链接的读不到。出了仓库的不跟：点头信的是这个项目；围栏里读不到的也不要（契约 L1、F3） */
const docOf = (hides: (path: string) => boolean) => (path: string, root: string) => { const file = real(path); return file.startsWith(root + sep) && !hides(file) ? load(file) : null; };
/** 一个文件夹里的技能。和 docOf 一样，解到底再对单子 */
const skillsOf = (folder: string, hides: (path: string) => boolean) => skillsIn(folder, (path) => { const file = real(path); return hides(file) ? null : load(file); });
/** 围栏里读不到的（契约 F3） */
const shutOf = ({ store, setup: { keyFile, hide } }: World) => ({ hidden: [store.home, ...keyFile ? [keyFile] : []], hide });
/** 技能和项目说明是我们自己读的：这个会话起不起围栏，都认那张单子（契约 F3）。明写不围的除外 */
const hidesIn = (world: World, cwd: string | undefined, fence: Fence) => {
  let hides: ReturnType<typeof hidesFrom> | undefined;   // 列单子要翻家目录，有要读的才列
  return (path: string) => cwd !== undefined && fence !== 'open' && (hides ??= hidesFrom(cwd, shutOf(world)))(path);
};
/** 上限写得对；路由里的每一行都用得了：有钥匙，题面放得下（契约 C5），设了钱的上限的，有价（契约 G5） */
const usable = (setup: Setup, { task, route, delegate }: Pick<Spec, 'task' | 'route' | 'delegate'>, limits: Limits, group: string | null | undefined, groupUsd: number | undefined) => {
  if (groupUsd !== undefined && !group) throw new UsageError('写了一批的上限 groupUsd，也要写是哪一批：group');
  for (const [name, value] of Object.entries({ ...limits, groupUsd })) if (value !== undefined && !(Number.isFinite(value) && value > 0)) throw new UsageError(`上限 ${name} 要一个大于零的数，给的是 ${value}`);
  for (const { model } of [route, ...(delegate?.route ? [delegate.route] : [])].flatMap((name) => setup.route(name))) {   // 派出去的那条也要用得了
    setup.access(model);
    const { compactAt } = setup.model(model);
    if (tokensOf(task) > compactAt * 0.3) throw new UsageError(`题面太长：估 ${tokensOf(task)} 个 token，模型 ${model} 到 ${compactAt} 就要整理，题面最多占三成。长的材料放进文件，让它自己读`);
    if ((limits.usd !== undefined || groupUsd !== undefined) && !setup.model(model).usd) throw new UsageError(`设了钱的上限，可是模型 ${model} 没有写价`);
  }
};

const wrong = (why: string): never => { throw new Error(why); };
/** 交得给系统的一段字：里面有空字符的它不收，报错还把整个值印出来 */
const word = (one: unknown) => typeof one === 'string' && !one.includes('\0');
/** 开会话、接着跑都给得了的两样，里面写得对 */
const sane = ({ limits, mcp = {} }: Pick<Resume, 'limits' | 'mcp'>) => {
  onlyKnown('上限 limits', limits, { usd: true, turns: true, minutes: true });
  // 写了什么不印出来：里面常有钥匙（契约 L3）
  const must = (good: boolean, what: string) => { if (!good) throw new UsageError(`外接服务 ${what}`); };
  must(isObject(mcp), 'mcp 要一个对象：名字、怎么起');
  for (const [name, one] of Object.entries(mcp)) {
    must(isObject(one), `${name} 要一个对象：{ command, args?, env? }`);
    onlyKnown(`外接服务 ${name}`, one, { command: true, args: true, env: true });
    const { command, args = [], env = {} } = one;
    must(word(command) && command !== '', `${name} 的 command 要一个字串，是起它的命令，里面没有空字符`);
    must(Array.isArray(args) && args.every(word), `${name} 的 args 要一列字串，里面没有空字符`);
    must(isObject(env), `${name} 的 env 要一个对象：名字、值`);
    for (const [key, value] of Object.entries(env)) must(word(key) && word(value), `${name} 的 env 里，${key} 的值要一个字串，名字和值里都没有空字符`);
  }
};
/** 要了才有的几样工具 */
const addedTo = ({ result, delegate, remember }: Pick<Spec, 'result' | 'delegate' | 'remember'>) => [...(remember ? ['remember', 'recall'] : []), ...(delegate ? [DELEGATE] : []), ...(result ? [FINISH] : [])];

type Servers = SessionSpec['mcp'];
/** 有哪几个外接的服务。空的 {} 和没有写一样（契约 F5） */
const serversIn = (mcp: Servers = {}) => { const names = Object.keys(mcp); return names.length > 0 ? names : undefined; };
/** 在哪个文件夹里跑。没有自带的工具，也没有外接的服务，就不用 */
const cwdOf = ({ cwd, mcp, tools = Object.values(builtin) }: SessionSpec) => cwd !== undefined || serversIn(mcp) || tools.some(needsPlace) ? here(cwd ?? '.') : undefined;
/** 上级派出来的：上级的号；它最近一次换工作目录，是库里的第几条，没换过是 0 */
interface From { parent: string; moved: number }
/** 开一个会话。用法不对的当场抛错，一次模型也不叫 */
export const start = (world: World, spec: SessionSpec, from?: From): Run => {
  const { store, setup } = world, { tools = Object.values(builtin), checkTimes = 3 } = spec, id = spec.id ?? `${stamp()}-${randomBytes(3).toString('hex')}`;
  onlyKnown('run', spec, { id: true, task: true, route: true, system: true, tools: true, cwd: true, fence: true, network: true, trustProject: true, skills: true, mcp: true, limits: true, group: true, groupUsd: true, result: true, check: true, checkTimes: true, answer: true, delegate: true, remember: true });
  onlyKnown('delegate', spec.delegate, { route: true, parallel: true });
  sane(spec);
  if (!spec.task.trim()) throw new UsageError('题面是空的');
  if (!from && !/^\w[\w.-]{0,99}$/.test(id)) throw new UsageError(`会话号 ${id} 不合规矩：只许字母、数字、点、横线、下划线，不能用点和横线开头，不超过 100 个字`);
  if (!(Number.isInteger(checkTimes) && checkTimes > 0)) throw new UsageError(`checkTimes 要一个大于零的整数，给的是 ${checkTimes}`);
  oneOf('answer', spec.answer, 'reply', 'tool');
  if (store.session(id)) return again(world, id, spec, from);
  const cwd = cwdOf(spec);
  if (cwd !== undefined) homeOf(setup, cwd);

  const { fence = 'workspace', network } = spec;
  fits(setup, cwd, fence, network);
  const names = [...tools.map(({ name }) => name), ...addedTo(spec)], route = spec.route ?? 'main', limits = spec.limits ?? {};
  const twice = names.find((name, i) => names.indexOf(name) !== i);
  if (twice) throw new UsageError(`有两样工具都叫 ${twice}`);
  for (const tool of tools) {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(tool.name ?? '')) throw new UsageError(`工具名 ${tool.name} 不合规矩：只许字母、数字、下划线、横线，最长 128`);
    if (typeof tool.run !== 'function') throw new UsageError(`工具 ${tool.name} 没有写 run`);
    if (own(tool)) sound(`工具 ${tool.name} 的参数表不对`, () => { standard(tool.input); if (!from) resolves(tool.input); });   // 派出去的，上级看过了，里面还有外接的
  }
  const { result, trustProject, remember, mcp } = spec, skills = spec.skills?.map((folder) => folderOf(folder, '技能的文件夹')), hides = hidesIn(world, cwd, fence);
  if (result !== undefined) sound('结果的格式 result 不对', () => { const { input } = isObject(result) ? finishTool(result) : wrong('要一个对象'); standard(input); compile(input); });
  if (trustProject) sound('项目说明读不了', () => projectDocs(cwd ?? wrong('要写明工作目录 cwd'), docOf(hides)));
  if (skills) sound('技能读不了', () => {
    if (!tools.some(needsPlace)) wrong('没有自带的工具，模型读不到正文');
    const shut = skills.flatMap((folder) => [folder, ...skillsOf(folder, () => false).map(({ path }) => path)]).find(hides);
    if (shut) wrong(`${shut} 在围栏里读不到，那里是钥匙、凭据、别的 Agent 的数据，或者配置里写了要藏的（hide）。拷一份到别处`);
  });
  if (remember !== undefined && !remember.trim()) throw new UsageError('记忆的范围 remember 是空的');
  const { parallel } = termsOf(route, spec.delegate ?? {});
  if (!(Number.isInteger(parallel) && parallel > 0)) throw new UsageError(`delegate.parallel 要一个大于零的整数，给的是 ${parallel}`);
  usable(setup, { ...spec, route }, limits, spec.group, spec.groupUsd ?? store.capOf(spec.group));
  const kept: Spec = clean(setup, {
    task: spec.task, route, system: spec.system, cwd, fence, network: network ?? 'local',
    tools: tools.map((tool) => ({ name: tool.name, own: own(tool) })), limits, groupUsd: spec.groupUsd, check: spec.check !== undefined, checkTimes, result, answer: spec.answer, delegate: spec.delegate, trustProject, skills, mcp: serversIn(mcp), remember,
  });
  const mine = store.tx(() => {
    if (store.session(id)) return false;   // 上面查的时候还没有，别的进程抢先开了
    const twin = store.twin(id);
    if (twin) throw new UsageError(`已经有会话 ${twin}，和 ${id} 只差大小写，换一个号`);
    store.create({ id, parent: from?.parent ?? null, group: spec.group ?? null, spec: kept });
    store.take(id);
    store.setCap(spec.group, id, spec.groupUsd);
    store.add(id, { kind: 'input', from: 'user', text: kept.task });
    return true;
  });
  return mine ? go(new Live(world, id, spec.check, checkTimes), tools, mcp, false) : again(world, id, spec, from);
};

/** 换了地方没有（契约 H6）：给了 cwd 就是换了一份，路径一样也算 */
const moves = (spec: Spec, entries: Entry[], { cwd, fence, network }: Resume) => { const now = whereOf(spec, entries); return cwd !== undefined || (fence ?? now.fence) !== now.fence || (network ?? now.network) !== now.network; };
const changes = (given: Limits = {}, now: Limits = {}): Limits => Object.fromEntries(Object.entries(given).filter(([name, value]) => value !== undefined && value !== now[name as keyof Limits]));

/** 原样交回的这一次，写了新上限的照改、照记（契约 G1）。和眼下一样的不另记 */
const relimit = ({ store, setup }: World, id: string, spec: Spec, entries: Entry[], { limits: given, groupUsd }: Pick<Resume, 'limits' | 'groupUsd'>) => {
  const { group } = store.session(id)!, had = limitsOf(spec, entries), limits = changes(given, had), cap = groupUsd === store.capOf(group) ? undefined : groupUsd, more = Object.keys(limits).length > 0;
  if (!more && cap === undefined) return;
  usable(setup, spec, { ...had, ...limits }, group, cap);
  store.setCap(group, id, cap);
  store.add(id, { kind: 'resume', ...(more ? { limits } : {}), ...(cap !== undefined ? { groupUsd: cap } : {}) });
};

/** 开会话时就定死的几样，作数的是什么：没写的照默认（契约 H8） */
const inForce = ({ route, system, skills = [], answer = 'reply', delegate, remember, trustProject = false }: Spec) => ({ route, system, skills, answer, delegate: delegate && termsOf(route, delegate), remember, trustProject });
/** 同一个号再开一次（契约 H8）：收了场、没换地方的，把结果原样交回；不然接着跑，和存着的不一样的用这次的 */
const again = (world: World, id: string, spec: SessionSpec, from?: From) => reopen(world, id, (kept, entries, end) => {
  if (from && world.store.session(id)!.parent !== from.parent) throw new UsageError(`会话号 ${id} 早有别的会话用了`);   // 不是自己派的，不取它的答案（契约 I4）
  const said = (value: unknown) => value === undefined ? '' : JSON.stringify(clean(world.setup, value));
  if (kept.task !== clean(world.setup, spec.task)) throw new UsageError(`会话 ${id} 开过了，题面和这次的不一样。换一个号；要接着说，用 resume`);
  if (said(kept.result) !== said(spec.result)) throw new UsageError(`会话 ${id} 开过了，结果的格式 result 和这次的不一样。换一个号`);
  const { route, system, skills, answer, delegate, remember, trustProject } = spec, { group } = world.store.session(id)!;
  const written: Partial<Spec> = clean(world.setup, { route, system, skills: skills?.map((folder) => here(folder)), answer, delegate, remember, trustProject });   // 没写的，过一遍 JSON 就没有了
  const had = inForce(kept), now = inForce({ ...kept, ...written }), other = (Object.keys(written) as (keyof typeof had)[]).find((name) => said(now[name]) !== said(had[name]));
  if (other) throw new UsageError(`会话 ${id} 开过了，${other} 和这次的不一样，那是开会话时就定死的。换一个号`);
  if (spec.group !== undefined && spec.group !== group) throw new UsageError(`会话 ${id} 开过了，${group === null ? '没有算在哪一批里' : `算在 ${group} 这一批里`}，和这次写的 ${spec.group} 不一样。换一个号`);
  const { fence, network } = spec, was = whereOf(kept, entries), cwd = spec.cwd === undefined ? was.cwd : here(spec.cwd);   // 没给的照最后一次用的，不取当前目录（契约 H6）
  const fresh = from !== undefined && from.moved > entries[Math.max(0, movedAt(entries))]!.id, place = { ...(fresh || cwd !== was.cwd ? { cwd } : {}), fence, network };   // 上级换了一份以后，它还没有跟着换过（契约 I4）
  if (end && !moves(kept, entries, place)) { relimit(world, id, kept, entries, { groupUsd: spec.groupUsd }); return null; }   // 会话自己的上限只在接着跑时有用，不记
  const more = { ...place, tools: spec.tools, check: spec.check, mcp: spec.mcp, limits: changes(spec.limits, limitsOf(kept, entries)), groupUsd: spec.groupUsd };
  complete(kept, more);
  return more;
}, spec.checkTimes, from !== undefined);

/** 开会话时有的，接着跑也要给（契约 H7） */
const complete = (spec: Spec, { tools = [], check, mcp = {} }: Resume) => {
  const missing = [
    ...spec.tools.filter(({ name, own }) => own && !tools.some((tool) => tool.name === name)).map(({ name }) => `工具 ${name}`), ...(spec.check && !check ? ['核验 check'] : []),
    ...(spec.mcp ?? []).filter((name) => !Object.hasOwn(mcp, name)).map((name) => `外接服务 ${name}`),
  ];
  if (missing.length > 0) throw new UsageError(`开会话时有这几样，接着跑也要给：${missing.join('、')}`);
};

/** 接着跑（契约 H7）。做完了的，没给新话、没换地方、也没有话还没看，就没有事要做 */
export const resume = (world: World, id: string, more: Resume = {}): Run => {
  onlyKnown('resume', more, { say: true, cwd: true, fence: true, network: true, limits: true, groupUsd: true, tools: true, check: true, mcp: true });
  sane(more);
  if (!world.store.session(id)) throw new UsageError(`没有会话 ${id}`);
  return reopen(world, id, (spec, entries, end) => {
    complete(spec, more);
    if (end?.ended !== 'done' || more.say !== undefined || moves(spec, entries, more) || world.store.waiting(id, 'say') > 0) return more;
    relimit(world, id, spec, entries, more);
    return null;
  });
};

/** 先占住位子，再看流水定做什么（契约 A6）：先看后占，别人刚收了场的会话会被再跑一遍。end：收着场的，是哪一条。decide 交回空的，是没有事要做：上次的结果原样交回。child：派出去的 */
const reopen = (world: World, id: string, decide: (spec: Spec, entries: Entry[], end: Of<'end'> | null) => Resume | null, checkTimes?: number, child = false): Run => {
  const { store, setup } = world;
  const more = store.tx(() => {
    const cut = store.take(id), { spec, group } = store.session(id)! as { spec: Spec; group: string | null }, entries = store.entries(id), end = endOf(entries, cut), more = decide(spec, entries, end);
    if (!more) { store.free(id); return null; }
    const { say, fence, network, groupUsd } = more, now = whereOf(spec, entries), had = limitsOf(spec, entries), limits = changes(more.limits), cap = groupUsd ?? store.capOf(group);
    if (end?.ended === 'limit' && end.cause !== 'truncated') {
      const short = topsOf(entries, spec.limits, end.cause!).flatMap((what) => {
        const [old, given] = what === 'group' ? [store.capOf(group, end.id), cap] : [had[what as keyof Limits], limits[what as keyof Limits]];
        return given! > old! ? [] : [`${what} 的上限到了顶（${tidy(old!)}）`];
      });
      if (short.length > 0 && child) { store.free(id); return null; }   // 没有更高的可给了，它交过的那份照收（契约 I4）
      if (short.length > 0) throw new UsageError(`会话 ${id} 上次是 ${short.join('，')}，接着跑${short.length > 1 ? '都' : ''}要给一个更高的`);
    }
    const cwd = more.cwd ?? now.cwd;
    fits(setup, cwd, fence ?? now.fence, network);
    usable(setup, spec, { ...had, ...limits }, group, cap);
    const dir = cwd === undefined ? {} : { cwd: homeOf(setup, cwd) };
    store.sweep();   // 断掉的那次调用当场结清（契约 G4）
    store.setCap(group, id, groupUsd);
    store.add(id, {
      kind: 'resume', ...(Object.keys(limits).length > 0 ? { limits } : {}), ...(groupUsd !== undefined ? { groupUsd } : {}), ...(more.cwd !== undefined ? dir : {}),
      ...(fence && fence !== now.fence ? { fence } : {}), ...(network && network !== now.network ? { network } : {}),
    });
    if (say !== undefined) store.post(id, 'say', say, true);
    return more;
  });
  if (!more) return settled(world, id);
  const live = new Live(world, id, more.check, checkTimes);
  return go(live, live.spec.tools.map(({ name }) => more.tools?.find((tool) => tool.name === name) ?? builtin[name as keyof typeof builtin]), more.mcp, true);   // 自带的包过一层再给的，用给的
};

const go = (live: Live, tools: Tool[], servers: Servers, resumed: boolean): Run => {
  live.world.store.ours.add(live.id);
  void warm();
  const outcome = main(live, tools, servers, resumed);
  return {
    id: live.id, outcome,
    steer: (text) => !live.feed.closed && live.world.store.post(live.id, 'say', text),
    stop: () => { live.halt(); return outcome; },
    [Symbol.asyncIterator]: () => live.feed[Symbol.asyncIterator](),
  };
};
/** 已经收了场的，不再跑 */
const settled = (world: World, id: string): Run => {
  const live = new Live(world, id), result = outcomeOf(world.store, id, live.entries);
  const outcome = new Promise<Outcome>((done) => { setImmediate(() => { live.emit({ type: 'end', outcome: result }); live.feed.close(); done(result); }); });
  return { id, outcome, steer: () => false, stop: () => outcome, [Symbol.asyncIterator]: () => live.feed[Symbol.asyncIterator]() };
};

/** 被强杀以后留下的命令，主人已经没了的，停掉（契约 F7） */
const clearNow = async (store: Store) => {
  const left = store.left(), dropped = new Map(store.dropped().map((id) => [tagOf(store.home, id), id]));
  await Promise.all([
    ...left.map(async (one) => {
      if (one.met === null) {
        // 命令退了，它起的服务自己另立了组：那一组是空的，这条命令的围栏里还有人
        const met = look(one.pid, one.started);
        store.saw(one, met === 'none' && anyIn(`${tagOf(store.home, one.session)}/${one.job}`, one.started) ? 'left' : met);
      }
      await stopGroup(one.pid, one.started);
      store.stopped(one.session, one.pid, one.started);
    }),
    ...peopled([...dropped.keys()]).map((tag) => stopFenced(tag, left.map(({ pid }) => pid), () => store.dropped().includes(dropped.get(tag)!))),   // 别人刚接着跑的，不碰
  ]);
};
const clearing = new WeakMap<Store, Promise<void>>();
/** 开一个 Agent 清一遍，开一个会话再清一遍，排着来：一起清，留下的那个要听两三声 TERM，只接一声的程序当场就没了 */
export const clearLeft = (store: Store): Promise<void> => {
  const mine = (clearing.get(store) ?? Promise.resolve()).then(() => clearNow(store));
  clearing.set(store, mine.catch(() => {}));
  return mine;
};

/** 从头到尾，不抛：会话怎么坏，都是一种收场 */
const main = async (live: Live, tools: Tool[], servers: Servers, resumed: boolean): Promise<Outcome> => {
  const { store } = live.world;
  await new Promise(setImmediate);   // 让叫的人先把耳朵接上
  // 别的进程送来的叫停（契约 H3）。这一下没看成的，下一次再看；库要是真坏了，循环那边自己会停
  let looks = 0, going = false;   // going：排队的那一段不算在跑
  const watch = setInterval(() => quietly(() => { if (store.waiting(live.id, 'stop') > 0) live.halt(); if (going && ++looks % 4 === 0) store.beat(live.id); }), 500);
  let clock: NodeJS.Timeout | undefined, end: End | null = null;
  const watchTime = () => {
    const left = live.limits.minutes! * 60_000 - live.elapsed;
    if (left > 0) { clock = setTimeout(watchTime, Math.min(FAR, left)); return; }
    live.time.abort(words.interrupted(words.TIME_UP));
    seen(live);
    for (const job of live.place?.jobs ?? []) void job.clear();
  };
  return live.world.gate.pass(live.stop.signal, async (waited) => {
    try {
      if (waited) live.begin();
      going = true;
      live.emit({ type: 'start', model: live.line.line.model, resumed });
      if (live.limits.minutes !== undefined) watchTime();
      await clearLeft(store);
      end = await setUp(live, tools, servers) ?? (resumed ? await mend(live) : null) ?? await drive(live);
    } catch (error) { end = { ended: 'broken', why: thrown(error) }; }
    clearInterval(watch);
    clearTimeout(clock);
    return wrapUp(live, end);
  });
};

const HALTED: End = { ended: 'stopped', why: '被叫停' };
/** 库坏了，收场那边会说（契约 A8）。没划掉的，下次开工来清 */
const quietly = (work: () => void) => { try { work(); } catch { /* 不在这里说 */ } };
/** 要去停后台的活了：先记下看见的是哪样，接着跑时好告诉模型（契约 H4 第 4 步） */
const seen = ({ id, place, world: { store } }: Live) => quietly(() => store.tx(() => { for (const job of place?.jobs ?? []) store.saw({ session: id, pid: job.pid, started: job.started }, job.exit === null ? 'running' : job.left ? 'left' : 'none'); }));
/** 抛出来的：错误写它的调用栈；使用者抛的可能是一段字，也可能什么都没有（契约 D2） */
const thrown = (error: any): string => error?.stack ?? format('%s', error);
/** 工具、开场白、在哪里跑。交回的是收场，空的就是接着走 */
const setUp = async (live: Live, given: Tool[], servers: Servers = {}): Promise<End | null> => {
  const { world: { store, setup, unsure }, spec, id, where: { cwd, fence, network } } = live, onPlace = given.some(needsPlace);
  if (cwd !== undefined && (onPlace || spec.mcp)) {
    const place = await openPlace({
      cwd, tag: tagOf(store.home, id), output: live.output, fence, network, ...shutOf(live.world), config: setup.file, scrub: setup, signal: live.stop.signal,
      first: live.entries.reduce((n, entry) => entry.kind === 'reply' ? n + callsOf(entry).length : n, 1),
      started: ({ pid, started, id: job, call, command }) => store.started({ pid, started, session: id, job, call, command }),
      exited: ({ pid, started }, whole) => quietly(() => store.exited(id, pid, started, whole)), gone: ({ pid, started }) => quietly(() => store.gone(id, pid, started)),
    }).catch((error) => { if (live.stop.signal.aborted) return null; throw error; });
    if (!place) return HALTED;
    live.place = place;
    const gone = setup.hide.filter((path) => !existsSync(path));
    if (gone.length > 0 && live.root === id) live.emit({ type: 'notice', text: `配置里要藏的，这几处现在不在，名字写对了没有：${gone.join('、')}` });
    if (place.lost.length > 0 && live.root === id) live.emit({ type: 'notice', text: `配置里要藏的，盖住了命令找程序的这几个文件夹（PATH），里面的程序都跑不了：${place.lost.join('、')}` });
    const known = live.root === id ? [] : unsure.get(live.root) ?? [], fresh = place.unsure.filter(([dir]) => !known.includes(dir));   // 上级开工以后才问不清的，上级没有报过
    unsure.set(live.root, [...known, ...fresh.map(([dir]) => dir)]);
    if (fresh.length > 0) live.emit({ type: 'notice', text: `里面的这几个 git 仓库，钩子和配置在哪问不清，整个夹只许读：${fresh.map(([dir]) => dir).join('、')}。${fresh.map(([, why]) => why).join('；')}` });
    if (onPlace && place.withheld.length > 0 && live.root === id && !store.session(id)!.opening) live.emit({ type: 'notice', text: `这几个环境变量没有给命令，名字像钥匙，值里有密码，是写在环境变量里的 git 配置，或者是网络不开时用不上的代理：${place.withheld.join('、')}` });
    if (onPlace && !place.rg && !store.session(id)!.opening) live.emit({ type: 'notice', text: '这台机器上没有 rg，找代码会慢；装一个 ripgrep 就好' });
  }
  const lent = spec.mcp ? await openServers(Object.fromEntries(spec.mcp.map((name) => [name, servers[name]!])), live.place!, [...given.map(({ name }) => name), ...addedTo(spec)], store.session(id)!.opening?.lent, setup, live.signal, (text) => live.emit({ type: 'notice', text })) : [];
  const passed = [...given, ...lent];     // 派出去的也用得上的
  const tools = [...passed, ...(spec.remember ? noteTools(live, spec.remember) : []), ...(spec.delegate ? [delegateTool(live, passed, (child, moved) => start(live.world, child, { parent: id, moved }))] : []), ...(spec.result ? [finishTool(spec.result)] : [])];
  if (!store.session(id)!.opening) {
    // 服务还没接齐就叫停了、到点了：工具表不全，不能定下来，下次接着跑再接。模型一次也没有问过，没有什么要它交代的
    if (live.stop.signal.aborted) return null;
    if (spec.mcp && live.time.signal.aborted) return { ended: 'limit', cause: 'minutes', why: `${LIMIT_WHY.minutes}，外接的服务还没有接齐` };
    const where = cwd === undefined ? undefined : { cwd, fence, network, rg: live.place?.rg ?? false, tools: onPlace }, hides = hidesIn(live.world, cwd, fence), notes = spec.remember ? notesThatFit(store.find(spec.task, spec.remember, Infinity)) : [];
    const system = openingOf({ system: spec.system, where, docs: spec.trustProject ? projectDocs(cwd!, docOf(hides)) : [], skills: spec.skills?.flatMap((folder) => skillsOf(folder, hides)), notes });
    store.seal(id, { system: setup.redact(system).toWellFormed(), tools: clean(setup, whole(tools.map(({ name, description, input }) => ({ name, description, input: tableOf(input, 'input') })))), notes: notes.map((note) => note.id), lent: lent.map(({ name, from }) => [name, ...from]) });
  }
  live.opening = store.session(id)!.opening!;
  for (const stored of live.opening.tools) {
    let tool = tools.find(({ name }) => name === stored.name);
    if (!tool) passed.push(tool = { ...stored, run: () => { throw new Error('the server behind this tool could not be started this time, or it no longer has this tool, so it cannot be used'); } });
    live.tools.set(stored.name, { tool, check: later(stored.input) });
  }
  return null;
};

/** 接着跑之前，把断在半路的补上（契约 H4）。交回的是收场，空的就是接着走 */
const mend = async (live: Live): Promise<End | null> => {
  const { entries, spec, world: { store } } = live, at = entries.findLastIndex(({ kind }) => kind === 'reply'), reply = entries[at];
  const open = reply?.kind === 'reply' && spoke(reply) ? callsOf(reply).filter(({ id }) => !entries.some((entry) => entry.kind === 'result' && entry.call === id)) : [];
  const was = lastCause(entries.slice(0, at), spec.limits), why = reply?.kind === 'reply' ? barred(reply.stop) : null;
  if (why) skip(live, open, why);
  else if (open.length > 0) {   // 没有断在半路的，不碰那五分钟：前面也许还要写交接（契约 D8）
    const hands = open.filter((call) => isHand(live, call));
    // 答的时候是最后一次的，那时不许叫的还是没有跑。可是后来给了更高的，它就不是最后一次了：交上来的照平常收，五分钟也不从这里数（契约 H4 第 6 步）
    await runCalls(live, open.filter((call) => !hands.includes(call)), was !== null, live.watch(live.last !== null), true);
    // 交了以后换过工作目录的，不核：在新的一份里看不出那份活做得对不对（契约 H4 第 2 步）
    if (movedAt(entries) > at) skip(live, hands, words.ELSEWHERE);
    else { const end = hands.length > 0 ? await takeIn(live, hands, live.last) : null; if (end) return end; }
  }
  const step = stepOf(live), because = step.do === 'chapter' ? step.because : live.foreign && (step.do === 'ask' || step.do === 'say' || step.do === 'end' && step.end.ended === 'refused') ? 'model' : null;
  if (because) {
    const end = await turnPage(live, because);
    if (end || live.signal.aborted) return end;
  }
  const changed = changedIn(live);
  if (changed.length > 0) {
    const text = `${words.CHANGED}\n${changed.join('\n')}`;
    live.tell(text.length > LIMIT ? shorten(live, `${entries.at(-1)!.id}.changed`, LIMIT, text).text : text);   // 调用号里没有点，不会和它们重
  }
  live.tx(() => {
    const lost = store.lost(live.id).filter(({ job, call }) => job > 0 && !open.some(({ id }) => id === call));   // 断在半路的那一条，上面说过了；外接的服务已经重新起了
    if (lost.length > 0) live.tell(`${words.LOST}\n${lost.map(({ job, command, met }) => `- job ${job} ${words.FATE[met!]}: ${command.slice(0, 200)}`).join('\n')}`);
  });
  if (live.last) live.collect();   // 只剩这一次的，循环里不看信箱：接着跑的先收了再说
  return null;
};
/** 用 read、edit、write 碰过的文件，和那时不一样了的（契约 H5）。换过工作目录的，从换了以后算起。名字里抹掉过钥匙的，不知道是哪一个，不说 */
const changedIn = (live: Live) => {
  const touched = new Map(live.entries.slice(movedAt(live.entries) + 1).flatMap((entry) => entry.kind === 'result' ? (entry.files ?? []).map(({ path, hash }) => [path, hash] as const) : []));
  return [...touched].flatMap(([path, hash]) => {
    if (path.includes(REMOVED)) return [];
    let now; try { now = hashOf(load(path)); } catch { return [`- ${path} (cannot be read any more)`]; }
    return now === hash ? [] : [`- ${path}`];
  });
};

const stepOf = (live: Live) => next(live.entries, (name) => kindOf(live.tools.get(name)?.tool), live.spec.limits);
/** 那一个循环 */
const drive = async (live: Live): Promise<End> => {
  for (;;) {
    const step = stepOf(live), calls = step.do === 'run' || step.do === 'skip' ? step.calls : [];
    if (live.stop.signal.aborted) {
      skip(live, calls, 'not run: the session was stopped');
      return HALTED;
    }
    if (step.do !== 'chapter' && calls.length === 0 && !live.last && live.collect()) continue;
    let end: End | null = null;
    if (step.do === 'ask') { const got = await ask(live); end = typeof got === 'string' ? await turnPage(live, got) : got; }
    else if (step.do === 'chapter') end = await turnPage(live, step.because);
    else if (step.do === 'say') live.tell(step.text);
    else if (step.do === 'run') {
      const hands = step.calls.filter((call) => isHand(live, call));
      await runCalls(live, step.calls.filter((call) => !hands.includes(call)), step.last !== null, live.watch(step.last !== null));
      if (hands.length > 0 && !live.stop.signal.aborted) end = await takeIn(live, hands, step.last);
    }
    else if (step.do === 'skip') skip(live, step.calls, step.text);
    else if (step.do === 'close') end = await close(live, step.last);
    else end = step.end.ended === 'refused' ? live.pass(step.end) : step.end;
    if (end) return end;
  }
};

const isHand = (live: Live, { name }: Call) => name === FINISH && live.spec.result !== undefined;
/** 交上来的结果（契约 D10）：同一条回复里别的都没出错才算数；过了格式，再照收场的次序来 */
const takeIn = async (live: Live, calls: Call[], last: Cause | null): Promise<End | null> => {
  const [call] = calls as [Call], { entries } = live, at = entries.findLastIndex(({ kind }) => kind === 'reply'), others = entries.slice(at);
  const final = lastCause(entries.slice(0, at), live.spec.limits) !== null;   // 答的时候是最后一次：别的没有跑，不算出错
  if (calls.length > 1) skip(live, calls, words.ONCE);
  else if (others.some((entry) => entry.kind === 'result' && (entry.error ? !(final && entry.text === `Error: ${words.NOT_LAST}`) : needsPlace(live.tools.get(entry.tool)!.tool) && wentWrong(entry.text)))) skip(live, calls, words.NOT_YET);
  else {
    const ready = vet(live, call, last !== null, live.watch(last !== null));
    if (!('kind' in ready)) return close(live, last, { call, result: unwrap(live.spec.result!, ready.input) });
    say(live, [ready]);
  }
  return null;
};

/** 要以 done 收场的，一步步来（契约 D9）。交回 null 是还收不了，接着跑。last：只剩这一次的，不再问它（契约 D8）。hand：finish 交上来的，话写在它的结果里 */
const close = async (live: Live, last: Cause | null, hand?: { call: Call; result: unknown }): Promise<End | null> => {
  const said = (text: string) => timesTold(live.entries, text, live.spec.result !== undefined);
  const refuse = (text: string) => { if (hand) say(live, [failed(live, hand.call, text)]); else live.tell(text); return null; }, also = hand || live.spec.answer === 'tool' ? '' : `\n${words.WHOLE}`;
  if (live.spec.result && !hand) {
    if (last) return { ended: 'limit', cause: last, why: `${LIMIT_WHY[last]}，格式化的结果没有交` };
    return said(words.HAND_IN) < 2 ? refuse(words.HAND_IN) : { ended: 'no_result', why: '催了两次，格式化的结果还是没有交' };
  }
  const running = live.place?.jobs.filter((job) => job.busy) ?? [];
  if (running.length > 0 && !last && said(words.RUNNING) === 0) {
    return refuse(`${words.RUNNING}\n${running.map((job) => `- job ${job.id}: ${job.command.slice(0, 200)}`).join('\n')}\n${live.follow ? `Wait for them or stop them with the ${live.follow} tool. If you finish again without that` : 'If you finish again'}, they will be stopped.${also}`);
  }
  if (live.check) {
    const { check } = live, text = answerOf(live.entries), signal = live.watch(last !== null);
    // 叫停了、到点了才抛的，多半是跟着放弃了：当它没有回来
    const broke = (why: string) => signal.aborted ? null : { broke: why };
    const got = await orHalted(async () => check({ session: live.id, text, ...(hand ? { result: structuredClone(hand.result) } : {}) }), signal)
      .then((got) => !got || got.value === null || typeof got.value === 'string' ? got : broke(`核验交回的是 ${inspect(got.value)}。过了交回 null，没过交回一句话，说差在哪`), (error) => broke(`核验抛了错：${thrown(error)}`));
    if (got && 'broke' in got) { if (hand) refuse(words.UNCHECKED); return { ended: 'broken', why: got.broke }; }
    if (!got && (live.stop.signal.aborted || !last)) {   // 核验还没回来就叫停了、到点了
      if (hand) return refuse('not checked: the session was stopped or its time is used up');
      if (!live.stop.signal.aborted) live.tellLast('minutes');
      return null;
    }
    if (!got || got.value !== null) {
      const why = got ? got.value : '核验一直没有回来';
      const end: End | null = live.stop.signal.aborted ? null   // 有人叫停的，照叫停收（契约 H2）
        : last ? { ended: 'limit', cause: last, why: `${LIMIT_WHY[last]}，交的没有过核验：${why}` }
        : said(words.REFUSED) >= live.checkTimes ? { ended: 'no_result', why: `核验退回了 ${live.checkTimes} 次还没过，最后差在：${why}` } : null;
      if (hand || !end) refuse(`${words.REFUSED}\n${why}${also}`);
      return end;
    }
  }
  const end: End = { ended: 'done', why: running.length > 0 ? `做完了，停掉了还在跑的：${running.map((job) => job.command.slice(0, 100)).join('；')}` : '做完了', ...(hand ? { result: hand.result } : {}) };
  const blocked = await blockedIn(live);
  // 看最后一眼信箱和写下收场，在同一个事务里：收场前一刻送到的话，不会没人理
  const more = live.tx(() => {
    const said = !last && live.world.store.waiting(live.id, 'say') > 0;
    if (hand) live.add({ kind: 'result', call: hand.call.id, tool: FINISH, text: said ? words.MORE_SAID : words.ACCEPTED, error: false, ...(said ? {} : { end: true }) });
    if (said) live.collect(); else live.add({ kind: 'end', ...Object.assign(end, { why: end.why + unread(live) }), blocked });
    return said;
  });
  if (hand) live.emit({ type: 'result', call: hand.call.id, text: more ? words.MORE_SAID : words.ACCEPTED, error: false });
  return more ? null : end;
};

/** 围栏挡了什么，最多等日志五秒，路径里也许写着钥匙（契约 B8）。叫停的，两秒内要停下（契约 H2）：等工具最多三百毫秒，等日志三百，停进程一千四 */
const blockedIn = async (live: Live) => clean(live.world.setup, (await orHalted(async () => live.place?.blocked(5000) ?? null, live.stop.signal))?.value ?? null);
/** 收场时信箱里还有话的，写明一句（契约 D9） */
const unread = ({ id, world: { store } }: Live) => { const left = store.waiting(id, 'say'); return left > 0 ? `。信箱里还有 ${left} 句话没有收，下次接着跑先收` : ''; };
/** 写下收场，停掉没停的活和派出去的，放开会话 */
const wrapUp = async (live: Live, end: End): Promise<Outcome> => {
  const { store } = live.world;
  await Promise.all([...live.children].map((child) => child.stop()));
  if (live.entries.at(-1)?.kind !== 'end') try {
    const blocked = await blockedIn(live);
    const { asked, ...said } = end;
    const tops = said.ended === 'limit' && said.cause ? topsOf(live.entries, live.spec.limits, said.cause) : [], also = tops.filter((one) => one !== said.cause);
    end = { ...said, why: said.why + (also.length > 0 ? `。${also.map((one) => LIMIT_WHY[one]).join('，')}：接着跑都要给更高的` : '') + (tops.includes('usd') ? `。${usdNeeded(live, asked)}` : '') + unread(live) };
    live.add({ kind: 'end', ...end, blocked });
  } catch (error) { end = { ended: 'broken', why: live.world.setup.redact(`${end.why}\n连收场都写不进去：${(error as Error).stack}`) }; }   // 契约 A8
  const keep = end.ended !== 'done';
  if (keep) seen(live);
  await live.place?.close(keep);
  if (keep) quietly(() => store.tx(() => { for (const { pid, started } of live.place?.jobs ?? []) store.stopped(live.id, pid, started); }));
  live.world.unsure.delete(live.id);
  try { store.free(live.id); } catch { /* 库写不了：这个进程自己记得已经放开了，别的进程等它没了再接 */ }
  const outcome = outcomeOf(store, live.id, live.entries, live.entries.at(-1)?.kind === 'end' ? undefined : { ...end, blocked: null });
  live.emit({ type: 'end', outcome });
  live.feed.close();
  return outcome;
};
