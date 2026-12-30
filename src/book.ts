// 只看不跑的那一半：查会话、流水、账，送话，叫停。不用配置，命令行的 list、show、cost、say、stop 直接用它。
import { join, resolve } from 'node:path';
import { infoOf } from './loop/index.ts';
import { Store } from './store/index.ts';
import { home as homeOf } from './vendor/index.ts';

const folder = (home = '~/.bema') => resolve(homeOf(home));
export const configIn = (home?: string) => join(folder(home), 'config.json');

/** make：没有数据夹就建一个 */
export const openBook = (home?: string, make = false) => {
  const store = new Store(folder(home), make);
  return {
    store,
    session: (id: string) => infoOf(store, id),
    sessions: ({ since, group }: { since?: Date; group?: string } = {}) => store.sessions(since?.getTime(), group).map((id) => infoOf(store, id)!),
    entries: (id: string) => store.entries(id),
    cost: ({ since, group }: { since?: Date; group?: string } = {}) => store.cost(since?.getTime(), group),
    /** 送一句话，或者叫停。会话没在跑，交回 false */
    post: (id: string, kind: 'say' | 'stop', text?: string) => store.post(id, kind, text),
  };
};
