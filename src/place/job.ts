// 一条命令就是一个活（契约 E2 到 E4）：起，等，看新的输出，停。输出边来边写进文件，内存里不留。
import { appendFileSync, closeSync, constants, openSync, readSync, writeFileSync } from 'node:fs';
import type { Scrub } from '../types.ts';
import { cleaner } from './clean.ts';
import { anyIn, anyLeft, launch, stopFenced, stopGroup } from './process.ts';

const QUIET = 200;                  // 命令退出以后，输出安静这么多毫秒才算完
const LOOK = 1000;                  // 等它留下的那些，隔这么多毫秒看一眼还在不在
const MOST = 100 * 1024 * 1024;     // 一个活最多往文件里写这么多：一条 yes 几分钟就写满硬盘
const OVER = `, stopped because its output passed ${MOST / 1024 / 1024} MB`;
const MORE = constants.O_WRONLY | constants.O_APPEND;   // 接着写。文件没了就是没了，不另起一份

/** 输出存不进去了，或者读不回来了。不是哪条命令的错，会话得停（契约 A8） */
export class Unsaved extends Error {}

export type Woke = 'ended' | 'found' | 'time' | 'stopped';
export interface Job {
  id: number; call: string; command: string; file: string; pid: number; started: number;
  /** 命令自己怎么退的，还没退是空的 */
  exit: string | null;
  /** 命令退了，它起的还有没走的 */
  readonly left: boolean;
  /** 还有在跑的：命令自己，或者它起的 */
  readonly busy: boolean;
  /** 它结束了、被打断了，模型知道了没有。说过了的，库里才划掉：没说就断了的，接着跑时补上（契约 H4） */
  told: boolean;
  /** 被打断了，结果里写着：它起的也一起停，接着跑时都不再说（契约 H4） */
  cut(): void;
  /** 上次看过以后的新输出：开头、结尾各最多 limit 个字，和一共多少个字 */
  fresh(limit: number): { head: string; tail: string; total: number };
  /** 等到它完事、输出里出现某段字、到点，或者被叫停。命令退了、已经说过的，再等就是等它留下的那些走完 */
  wait(how: { ms: number; until?: string; signal: AbortSignal }): Promise<Woke>;
  /** 停掉它那一组。收场时用：自己另立了组的，那时整个会话的围栏一起停 */
  stop(): Promise<unknown>;
  /** 连自己另立了组的，一起停掉 */
  clear(): Promise<unknown>;
  /** 不再听它的输出。另立了组的进程可能还攥着那一头，听着就退不掉 */
  release(): void;
}
/** 起着的一个：命令，或者外接的服务、听日志的那个（号是 0） */
export type Running = Pick<Job, 'id' | 'call' | 'command' | 'pid' | 'started'>;
/** 记下（库里有了才放它跑）；告诉过模型了，只剩还没走的，whole：连它留下的也不用再说；不用管了，划掉（契约 F7） */
export interface Notes { started(one: Running): void; exited(one: Running, whole: boolean): void; gone(one: Running): void }
/** fence：这条命令自己的围栏叫什么，没有围着的是空的 */
export interface Start { id: number; call: string; command: string; fence: string; argv: string[]; cwd: string; env: NodeJS.ProcessEnv; file: string; scrub: Scrub; heard(text: string): void; notes: Notes }

export const startJob = async ({ id, call, command, fence, argv, cwd, env, file, scrub, heard, notes }: Start): Promise<Job> => {
  let broken: Unsaved | undefined;
  const saved = <T>(work: () => T): T | undefined => { try { return work(); } catch (error) { broken ??= new Unsaved(`命令的输出存不了，是满了、没了，还是挪走了？${(error as Error).message}`); return undefined; } };
  saved(() => writeFileSync(file, ''));
  if (broken) throw broken;
  // 外面这层 bash 还把两路输出并成一路：先后不会乱，语法错误也看得见
  const { child, pid, started } = await launch('exec "$@" < /dev/null 2>&1', argv, { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] }, (one) => notes.started({ id, call, command, ...one }));
  child.stdin!.end();

  let bytes = 0, chars = 0, seenBytes = 0, seenChars = 0, last = Date.now(), closed = false, over = false;
  let alone = false, empty = false, told = false, stopping: Promise<unknown> | undefined;
  const grouped = () => !alone && !(alone = !anyLeft(pid));   // 组里还有没有人。没有了就不再问：号会轮到别人
  const some = () => !empty && !(empty = !grouped() && !(fence && anyIn(fence, started)));   // 连另立了组的也没有，以后也不会有
  const waiting = new Set<() => void>(), wake = () => { for (const look of waiting) look(); };
  const clean = cleaner(scrub);
  const write = (text: string) => {
    if (!text || over || broken) return;
    if (bytes + Buffer.byteLength(text) > MOST) {   // 装得下的那一截照写，切在字的边上
      const all = Buffer.from(text);
      let to = MOST - bytes;
      while ((all[to]! & 0xc0) === 0x80) to--;
      text = all.toString('utf8', 0, to);
      over = true;
    }
    saved(() => appendFileSync(file, text, { flag: MORE as unknown as string }));
    if (broken) return;
    bytes += Buffer.byteLength(text);
    chars += text.length;
    heard(text);
    if (over) { if (job.exit !== null) job.exit += OVER; void job.clear(); }   // 命令早退了，写满的是它留下的
  };
  const read = (from: number, to: number) => saved(() => {
    const buffer = Buffer.alloc(to - from), fd = openSync(file, 'r');
    try {
      for (let had = 0; had < buffer.length;) { const more = readSync(fd, buffer, had, buffer.length - had, from + had); if (more === 0) throw new Error(`${file} 比写进去的短了`); had += more; }
      return buffer.toString('utf8');
    } finally { closeSync(fd); }
  }) ?? '';
  const job: Job = {
    id, call, command, file, pid, started, exit: null,
    get left() { return job.exit !== null && some(); },
    get busy() { return job.exit === null || job.left; },
    get told() { return told; },
    set told(yes) { told = yes; if (job.busy) notes.exited(job, false); else notes.gone(job); },
    cut() { told = true; if (job.busy) notes.exited(job, true); else notes.gone(job); },
    fresh(limit) {
      const from = seenBytes, total = chars - seenChars, most = limit * 4;   // 一个字最多四个字节
      [seenBytes, seenChars] = [bytes, chars];
      const short = bytes - from <= most, head = read(from, short ? bytes : from + most), tail = short ? head : read(bytes - most, bytes);
      if (broken) throw broken;
      // 头尾两段切在字的中间时，坏的那半个字丢掉
      return short ? { head, tail, total } : { head: head.replace(/\ufffd+$/, ''), tail: tail.replace(/^\ufffd+/, ''), total };
    },
    wait: ({ ms, until, signal }) => new Promise((done) => {
      const deadline = Date.now() + ms, since = seenBytes;
      let timer: NodeJS.Timeout | undefined, looked = since;
      const found = () => {
        if (!until) return false;
        const from = Math.max(since, looked - Buffer.byteLength(until));
        looked = bytes;
        return (read(from, bytes) + clean.held()).includes(until);
      };
      const look = () => {
        clearTimeout(timer);
        const now = Date.now(), quiet = QUIET - (now - last), ended = job.exit !== null && (told ? closed && !some() : closed || quiet <= 0);
        const woke = signal.aborted ? 'stopped' : found() ? 'found' : ended || broken ? 'ended' : now >= deadline ? 'time' : null;   // 输出存不了的，下面一看就抛
        if (!woke) { timer = setTimeout(look, Math.min(deadline - now, job.exit === null ? Infinity : told ? LOOK : quiet)); return; }
        waiting.delete(look);
        signal.removeEventListener('abort', look);
        if (woke === 'ended' && !closed) write(clean.give());   // 还有人攥着管道，可是安静了：压着的尾巴交出来
        done(woke);
      };
      waiting.add(look);
      signal.addEventListener('abort', look);
      look();
    }),
    stop: async () => { if (grouped()) await (stopping ??= stopGroup(pid, started)); },
    clear: async () => { await job.stop(); if (fence && some()) await stopFenced(fence); },
    release: () => { child.stdout!.destroy(); },
  };
  child.stdout!.on('data', (chunk: Buffer) => { last = Date.now(); write(clean.feed(chunk)); wake(); });
  child.stdout!.on('close', () => { closed = true; write(clean.end()); wake(); });
  child.on('exit', (code, name) => {
    last = Date.now();
    job.exit = (name ? `killed by ${name}` : `exit code ${code}`) + (over ? OVER : '');
    some();
    wake();
  });
  return job;
};
