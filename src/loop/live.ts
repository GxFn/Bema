// 正在跑的一个会话：流水在内存里的一份、工具、信号，和往外报的事。
import { join } from 'node:path';
import { clock } from '../native.ts';
import type { Place } from '../place/index.ts';
import type { Opening, Store } from '../store/index.ts';
import { kindOf, type Checked } from '../tools/index.ts';
import type { Cause, Check, Entry, Event, Fact, Fence, Limits, Network, Of, Run, SessionSpec, Tool } from '../types.ts';
import { alarm, steadier, type Setup } from '../vendor/index.ts';
import { chapterOf, isObject, sizeOf } from '../context/index.ts';
import type { Gate } from './gate.ts';
import { topped } from './money.ts';
import { gaveUp, lastCause, lineAt, type End } from './next.ts';
import { interrupted, lastCall, STOPPED, TIME_UP } from './words.ts';

/** 一个数据夹、一份配置，上面跑着的会话都用它。unsure：每个最上级的会话，和它派出去的，报过哪几个问不清的仓库（契约 F1） */
export interface World { store: Store; setup: Setup; gate: Gate; unsure: Map<string, string[]> }

/** 开会话时定下的，存进库里，写了就不改 */
export interface Spec extends Pick<SessionSpec, 'system' | 'cwd' | 'result' | 'answer' | 'delegate' | 'trustProject' | 'skills' | 'remember'> {
  task: string; route: string; fence: Fence; network: Network;
  tools: { name: string; own: boolean }[];     // own：使用者自己的，接着跑时要再给一次
  mcp?: string[];                              // 只记有哪几个服务，接着跑时要再给一次：环境里常有密钥（契约 L3）
  limits: Limits; groupUsd?: number;           // groupUsd：开会话时写的，只记着；作数的在库里，后来的会话改得了（契约 G1）
  check: boolean; checkTimes: number;
}
interface Armed { tool: Tool; check(input: unknown): Checked }

/** 存进库里、送给模型的，钥匙都抹掉（契约 B8）。一个字串一个字串地抹：写成了 JSON 再抹，钥匙里的引号、反斜杠已经变了样，认不出来 */
export const clean = <T>({ redact }: Setup, value: T): T => JSON.parse(JSON.stringify(value), (_, one) => typeof one === 'string' ? redact(one) : isObject(one) ? Object.fromEntries(Object.entries(one).map(([name, value]) => [redact(name), value])) : one);

const LAST_MS = 5 * 60_000;         // 最后一次最多等这么久
const KEEP = 1000;                  // 来不及读的，最多替它留这么多件，满了从最早的丢起
const CHATTER: Event['type'][] = ['output', 'text', 'thinking'];   // 只丢这几样：叫了哪样工具、结果是什么、怎么收的场，少一件就对不上了

/** 往外报的事。没有人在读就丢掉 */
class Feed {
  private readonly readers = new Set<(event: Event | null) => void>();
  closed = false;
  push(event: Event) { for (const reader of this.readers) reader(event); }
  close() { this.closed = true; for (const reader of this.readers) reader(null); }
  async *[Symbol.asyncIterator](): AsyncGenerator<Event> {
    if (this.closed) return;
    const queue: (Event | null)[] = [], chatty = (one: Event | null) => one !== null && CHATTER.includes(one.type);
    let wake = () => {};
    const reader = (event: Event | null) => {
      const at = queue.push(event) > KEEP ? queue.findIndex(chatty) : -1;
      if (at >= 0) queue.splice(at, 1);
      wake();
    };
    this.readers.add(reader);
    try {
      for (;;) {
        while (queue.length === 0) await new Promise<void>((done) => { wake = done; });
        const event = queue.shift()!;
        if (event === null) return;
        yield event;
      }
    } finally { this.readers.delete(reader); }
  }
}

type Bare<T> = T extends unknown ? Omit<T, 'session' | 'at'> : never;

export class Live {
  readonly world: World;
  readonly id: string;
  readonly root: string;
  readonly group: string | null;
  readonly spec: Spec;
  readonly entries: Entry[];
  readonly check: Check | undefined;
  readonly checkTimes: number;
  readonly feed = new Feed();
  readonly stop = new AbortController();
  readonly time = new AbortController();
  /** 叫停了，或者到点了：手头的都放下 */
  readonly signal = AbortSignal.any([this.stop.signal, this.time.signal]);
  /** 这一步看哪个信号。最后一次不看时间，只看叫停，和最多五分钟：问、跑工具、核验合在一起，从头一次看它算起（契约 D8） */
  watch(last: boolean) {
    if (!last) return this.signal;
    const due = clock.awake() + LAST_MS;
    return this.final ??= AbortSignal.any([this.stop.signal, alarm(() => due - clock.awake(), interrupted(TIME_UP)).signal]);
  }
  private final?: AbortSignal;
  halt() { this.stop.abort(interrupted(STOPPED)); }
  readonly tools = new Map<string, Armed>();
  readonly seen = new Map<string, string>();   // 读过、写过的文件，那时的指纹
  opening!: Opening;
  place: Place | null = null;
  readonly children = new Set<Run>();          // 派出去、还没收场的
  private began = clock.awake();
  readonly steady = steadier();                // 叫模型之前等机器醒稳
  private readonly ran: number;                // 这一回以前跑了多少毫秒

  /** check、checkTimes：这一回给的 */
  constructor(world: World, id: string, check?: Check, checkTimes?: number) {
    const row = world.store.session(id)!;
    this.world = world;
    this.id = id;
    this.root = row.parent ?? id;
    this.group = row.group;
    this.spec = row.spec;
    this.entries = world.store.entries(id);
    this.check = check;
    this.checkTimes = checkTimes ?? this.spec.checkTimes;
    this.ran = world.store.ran(id);
    for (const entry of this.entries) if (entry.kind === 'result') for (const { path, hash } of entry.files ?? []) this.seen.set(path, hash);
  }

  /** 等命令、停命令的那样工具叫什么：给它的时候可以改了名。没有给的，是空的 */
  get follow() { return [...this.tools].find(([, { tool }]) => kindOf(tool) === 'job')?.[0] ?? null; }
  /** 完整的输出放在哪个夹（契约 A4） */
  get output() { return join(this.world.store.home, 'output', this.id); }
  /** 外面来的字里有钥匙的，抹掉再记、再往外报（契约 B8）：核验说的、抛的，工具半路吐的，服务起不来时说的，碰过的文件叫什么 */
  private clean<T extends object>(one: T): T {
    const { redact } = this.world.setup, clean = (name: string, value: any) => typeof value === 'string' && (name === 'text' || name === 'why') ? redact(value) : name === 'files' ? value.map((file: { path: string }) => ({ ...file, path: redact(file.path) })) : value;
    return Object.fromEntries(Object.entries(one).map(([name, value]) => [name, clean(name, value)])) as T;
  }
  add(fact: Fact) { this.entries.push(this.world.store.add(this.id, this.clean(fact))); }
  emit(event: Bare<Event>) { this.feed.push(this.clean({ session: this.id, at: Date.now(), ...event }) as Event); }
  /** 替程序对模型说一句 */
  tell(text: string, last = false) { this.add({ kind: 'input', from: 'program', text, ...(last ? { last } : {}) }); this.emit({ type: 'notice', text: `告诉它：${text}` }); }
  /** 告诉它只剩这一次（契约 D8）：标着 last 的工具还叫得了。别的也到了顶的，一起写上 */
  tellLast(cause: Cause) { this.tell(lastCall([...new Set([cause, ...topped(this, sizeOf(this.entries, this.opening))])], [...this.tools.values()].filter(({ tool }) => tool.last).map(({ tool }) => tool.name)), true); }
  /** 排过队，轮到了：从现在起算在跑，等的那一段不算进去 */
  begin() { this.began = clock.awake(); this.add({ kind: 'resume' }); }
  /** 几件事一起记。没记成的，内存里的也退回去（契约 A8） */
  tx<T>(work: () => T): T {
    const { length } = this.entries;
    try { return this.world.store.tx(work); } catch (error) { this.entries.length = length; throw error; }
  }
  /** 收信箱，收到了交回 true */
  collect() {
    return this.tx(() => {
      const said = this.world.store.collect(this.id);
      for (const text of said) this.add({ kind: 'input', from: 'user', text });
      return said.length > 0;
    });
  }

  /** 眼下用路由的哪一行，和下一行 */
  get line() {
    const { setup } = this.world, lines = setup.route(this.spec.route), at = Math.min(lineAt(this.entries), lines.length - 1), line = lines[at]!;
    return { line, model: setup.model(line.model), spare: lines[at + 1] };
  }
  /** 这一章里答话的是别的模型：配置改过了。思考不能传给眼下这一个（契约 B5），得开新的一章 */
  get foreign() {
    const reply = chapterOf(this.entries).findLast((entry) => entry.kind === 'reply');
    return reply !== undefined && reply.model !== this.line.line.model;
  }
  /** 换下一行，开新的一章（契约 J2）。没有下一行的，照给的这样收场；答的不是要的那一个的也收：配错了，换过去就没有人知道（契约 B7） */
  pass(end: End): End | null {
    const { line, spare } = this.line;
    if (!spare || end.cause === 'wrong_model') return end;
    this.add({ kind: 'switch', from: line.model, to: spare.model, why: `${end.cause ?? end.ended}：${end.why}` });
    this.emit({ type: 'notice', text: `换到 ${spare.model}：${end.why}` });
    return null;
  }
  /** 眼下的工作目录、围栏和上限：开会话时定的，加上接着跑时改过的 */
  get where() { return whereOf(this.spec, this.entries); }
  get limits() { return limitsOf(this.spec, this.entries); }
  /** 眼下这一次是不是最后一次，因为哪样到了顶（契约 D8） */
  get last() { return lastCause(this.entries, this.spec.limits); }
  /** 跑了多少毫秒，只算在跑的时候，机器睡着的不算 */
  get elapsed() { return this.ran + clock.awake() - this.began; }
}

/** 这一章以来，逼它换家的是什么（契约 C6）：换了一家，或者厂商那头收的场。配置改了才换的，没有 */
export const forcedBy = (entries: Entry[]): Pick<End, 'ended' | 'cause'> | {} => {
  const entry = chapterOf(entries).findLast((one) => one.kind === 'switch' || gaveUp(one));
  if (entry?.kind === 'end') return { ended: entry.ended, ...(entry.cause ? { cause: entry.cause } : {}) };
  const cause = entry?.kind === 'switch' ? entry.why.split('：')[0] : undefined;
  return cause === undefined ? {} : cause === 'refused' ? { ended: 'refused' } : { ended: 'vendor', cause: cause as Cause };
};

const resumed = <T>(entries: Entry[], first: T, change: (now: T, more: Of<'resume'>) => T) => entries.reduce((now, entry) => entry.kind === 'resume' ? change(now, entry) : now, first);
export const limitsOf = (spec: Spec, entries: Entry[]): Limits => resumed(entries, spec.limits, (now, { limits }) => ({ ...now, ...limits }));
export const whereOf = ({ cwd, fence, network }: Spec, entries: Entry[]) => resumed(entries, { cwd, fence, network }, (now, { cwd = now.cwd, fence = now.fence, network = now.network }) => ({ cwd, fence, network }));
/** 工作目录换过几份，就分成几段：每一份在哪，在那里做过什么 */
export const copiesOf = ({ cwd }: Spec, entries: Entry[]) => {
  const copies = [{ cwd, entries: [] as Entry[] }];
  for (const entry of entries) {
    if (entry.kind === 'resume' && entry.cwd !== undefined) copies.push({ cwd: entry.cwd, entries: [] });
    copies.at(-1)!.entries.push(entry);
  }
  return copies;
};
/** 最近一次换工作目录，是流水里的第几条 */
export const movedAt = (entries: Entry[]) => entries.findLastIndex((entry) => entry.kind === 'resume' && entry.cwd !== undefined);
