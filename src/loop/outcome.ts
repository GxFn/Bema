// 收场交回的那一份，全从流水和账算出来。
import { callsOf, spoke, wordsOf } from '../context/index.ts';
import type { Store } from '../store/index.ts';
import type { Blocked, Entry, Of, Outcome, SessionInfo } from '../types.ts';
import { whereOf, type Spec } from './live.ts';
import type { End } from './next.ts';

/** 最后一次回答。被截断又接着写的几段，按次序连在一起。人说了新话、叫过工具、说过“只剩这一次”的，才算隔断：中间空了一次、断过、收过场又接上、开了新的一章，都还是同一次。只有空白的，等于没有说。人说了新话还没有答的，是空的：不拿上一次的当这一次的 */
export const answerOf = (entries: Entry[]): string => {
  let text = '';
  for (const entry of entries.toReversed()) {
    if (entry.kind === 'input' && (entry.from === 'user' || entry.last && text)) break;
    if (entry.kind !== 'reply' || !spoke(entry)) continue;
    if (text && (entry.stop !== 'max_tokens' || callsOf(entry).length > 0)) break;
    if (wordsOf(entry).trim()) text = wordsOf(entry) + text;
  }
  return text;
};
/** 接着跑时给的话，还没收进流水就收场了的，也是没有答。entries：到收场那一条为止 */
const unheard = (store: Store, id: string, entries: Entry[]) => {
  try { return entries.findLast(({ kind }) => kind === 'reply' || kind === 'resume')?.kind === 'resume' && store.waiting(id, 'say') > 0; } catch { return false; }
};
/** 收着场的，是哪一条。后面还有 resume 的：位子空着，是原样交回的时候改过上限（契约 H7、H8），还是那一条；held，有人占着，或者占着的那个没了，是接着跑过 */
export const endOf = (entries: Entry[], held: boolean): Of<'end'> | null => {
  const end = entries.findLast(({ kind }) => kind !== 'resume');
  return end?.kind === 'end' && (!held || end === entries.at(-1)) ? end : null;
};
/** until：收场的那一条，算到它为止：派出去的后来自己又接着跑过的，不算进来（契约 H7）。库读不出来的（盘没了），轮数和时间照内存里那一份，钱写零 */
const spentBy = (store: Store, id: string, entries: Entry[], until?: number) => {
  try { return { turns: store.turns(id, until), ms: store.ran(id, until), ...store.spent(id, until) }; } catch { return { turns: entries.filter(({ kind }) => kind === 'reply').length, ms: entries.at(-1)!.at - entries[0]!.at, usd: 0, tokens: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 } }; }
};

/** end：怎么收的。不给就看流水里最后那一条，算到它为止 */
export const outcomeOf = (store: Store, id: string, all: Entry[], end: End & { blocked: Blocked[] | null; id?: number } = all.findLast((entry) => entry.kind === 'end')!): Outcome => {
  const entries = all.filter((entry) => entry.id <= (end.id ?? Infinity));
  return {
    session: id, ended: end.ended, ...(end.cause ? { cause: end.cause } : {}), why: end.why, text: unheard(store, id, entries) ? '' : answerOf(entries), ...('result' in end ? { result: end.result } : {}),
    models: [...new Set(entries.flatMap((entry) => entry.kind === 'reply' ? [entry.model] : []))], ...spentBy(store, id, entries, end.id), blocked: end.blocked,
  };
};

export const infoOf = (store: Store, id: string): SessionInfo | null => {
  const row = store.session(id);
  if (!row) return null;
  const { task, route, groupUsd } = row.spec as Spec, entries = store.entries(id, true), { cwd } = whereOf(row.spec, entries);
  return {
    id, ...(row.parent ? { parent: row.parent } : {}), ...(row.group !== null ? { group: row.group } : {}), task, ...(cwd ? { cwd } : {}), route, startedAt: row.at, ...(groupUsd === undefined ? {} : { groupUsd }),
    system: row.opening?.system ?? '', tools: row.opening?.tools ?? [], notes: row.opening?.notes ?? [], ...(endOf(entries, row.holder !== null) ? { outcome: outcomeOf(store, id, entries) } : {}),
  };
};
