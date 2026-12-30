// 程序开的会话同时最多跑几个，多的排队，先来先跑（契约 I5）。
import { AsyncLocalStorage } from 'node:async_hooks';

/** 眼下是不是在一个占着位子的会话里头：派出去的，和核验、自己的工具里开的。外面那个占着位子在等它，它再排队就谁也等不到谁 */
const inside = new AsyncLocalStorage<true>();

export class Gate {
  private free: number;
  private readonly line: (() => void)[] = [];
  constructor(size: number) { this.free = size; }
  /** 有了位子，或者不等了，就跑 work，跑完让出来。waited：排过队没有 */
  async pass<T>(signal: AbortSignal, work: (waited: boolean) => Promise<T>): Promise<T> {
    if (inside.getStore()) return work(false);
    const waited = this.free === 0, seated = !waited || await this.queue(signal);
    if (!waited) this.free--;
    try { return await inside.run(true, work, waited); } finally {
      if (seated) { const next = this.line.shift(); if (next) next(); else this.free++; }
    }
  }
  /** 等到有位子，交回 true；叫停了不等了，交回 false */
  private async queue(signal: AbortSignal): Promise<boolean> {
    return !signal.aborted && new Promise<boolean>((done) => {
      const mine = () => done(true);
      this.line.push(mine);
      signal.addEventListener('abort', () => { const at = this.line.indexOf(mine); if (at >= 0) { this.line.splice(at, 1); done(false); } }, { once: true });
    });
  }
}
