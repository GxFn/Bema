// 记忆怎么找（契约 K2、K4）：不建索引，程序自己数共有多少个词，少见的分量重。几百几千条短句，直接数就够快。
import type { Note } from '../types.ts';

/** 英文按词，中文按相邻两个字切 */
const termsOf = (text: string) => new Set((text.toLowerCase().match(/\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{N}])+/gu) ?? []).flatMap((run) => {
  const chars = [...run];
  return chars.length > 1 && /\p{Script=Han}/u.test(run) ? chars.slice(1).map((char, i) => chars[i]! + char) : [run];
}));
/** 帮上忙的比例。没用过的算一半：比从没帮上过的强，比次次都帮上的弱 */
const helpful = ({ used, helped }: Note) => (helped + 1) / (used + 2);

/** 照相关排，一个词都不共有的不要；一样相关的，帮上忙的比例高的在前 */
export const rank = (query: string, notes: Note[]): Note[] => {
  const asked = termsOf(query), held = notes.map((note) => ({ note, shared: [...termsOf(`${note.text} ${note.when}`)].filter((term) => asked.has(term)) })), seen = new Map<string, number>();
  for (const { shared } of held) for (const term of shared) seen.set(term, (seen.get(term) ?? 0) + 1);
  // BM25 的那个分量：每条里都有的词几乎不算。先排好再加：一样的几个词，加出来一分不差
  const weight = (term: string) => { const many = seen.get(term)!; return Math.log(1 + (notes.length - many + 0.5) / (many + 0.5)); };
  const scored = held.map(({ note, shared }) => ({ note, score: shared.map(weight).toSorted().reduce((sum, one) => sum + one, 0) }));
  return scored.filter(({ score }) => score > 0).toSorted((a, b) => b.score - a.score || helpful(b.note) - helpful(a.note) || b.note.id - a.note.id).map(({ note }) => note);
};
