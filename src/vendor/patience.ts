// 等和重来（契约 B2、B3）。等了多久只在两种时候看：一次没成，要不要再来；还没开始答，要不要接着排。看的都是睡着就不走的钟。
import { setTimeout as sleep } from 'node:timers/promises';
import { clock } from '../native.ts';
import type { Setup } from './config.ts';
import type { Trouble } from './index.ts';

const GRACE = 5000;      // 耐心用完那一刻发出的最后一次，给它这么久开口
const STEADY = 30_000;   // 机器睡过的，连着醒满这么久才发

/** 分两笔账，断网的那一段只算进断网。一段是从发出到没成，加上接着要等的；等别人结清、等机器醒稳，哪笔都不算 */
export class Patience {
  private readonly spent = { busy: 0, offline: 0 };
  private idle = 0;     // 没有人在答的那些：排队，和中间歇着的
  private sent = 0;
  private failed = 0;
  private readonly limits: Setup['patience'];
  private readonly hasNext: boolean;
  /** hasNext：路由还有下一行，等满 switchAfter 秒还没开始答就换（契约 B3）。答到一半断的，答的那一段不算：它活着 */
  constructor(limits: Setup['patience'], hasNext: boolean) { this.limits = limits; this.hasNext = hasNext; }

  private left(kind: 'busy' | 'offline') {
    const { spent, limits } = this, own = limits[kind] * 1000 - spent[kind];
    return this.hasNext ? Math.min(own, limits.switchAfter * 1000 - this.idle) : own;
  }
  /** 要发了。交回这一次最多排多久的队，毫秒。头一次照耐心来：耐心短过 GRACE 的，不替它放长 */
  start() { this.sent = clock.awake(); return Math.max(this.left('busy'), this.failed > 0 ? GRACE : 0); }
  /** 没成。交回过多久再来，毫秒；null 是等够了 */
  next({ kind, after = 0, began }: Trouble): number | null {
    if (kind !== 'busy' && kind !== 'offline') return null;
    const now = clock.awake();
    this.spent[kind] += now - this.sent;
    this.idle += (began ?? now) - this.sent;
    const left = this.left(kind);
    if (left <= 0 || after > left) return null;
    const rest = Math.min(left, Math.max(after, Math.min(60_000, 2000 * 2 ** this.failed++ * (1 + Math.random() / 4))));
    this.spent[kind] += rest;
    this.idle += rest;
    return rest;
  }
}

/** left 数到零就响，写着 why。隔一会儿看一眼：定时器在 macOS 上连睡着的也数 */
export const alarm = (left: () => number, why?: Error) => {
  const late = new AbortController(), timer = setInterval(() => { if (left() <= 0) { clearInterval(timer); late.abort(why); } }, 200).unref();
  return { signal: late.signal, stop: () => clearInterval(timer) };
};

/** 从 slept 是 before 的那时候起，机器睡过没有。两只钟不是同一刻看的，差一点不算 */
export const napped = (before: number) => clock.slept() - before > 1000;
/** 从现在起替一个会话看着。交回的那一个，发之前叫一次：机器睡过的，等到连着醒满半分钟，没睡过的当场就过。
 *  合着盖子的机器每隔一阵醒几秒，醒一次发一次是白花钱（契约 B2） */
export const steadier = () => {
  let known = clock.slept(), since = -Infinity;
  return async (signal: AbortSignal) => {
    for (; !signal.aborted; await sleep(200, undefined, { signal }).catch(() => {})) {
      if (napped(known)) since = clock.awake();
      known = clock.slept();
      if (clock.awake() - since >= STEADY) return;
    }
  };
};
