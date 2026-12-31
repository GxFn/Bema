// 开新的一章（契约 C5 到 C7、H6、J2）：先要一份交接，再从新的开头接着做。
import { boxed, chapterOf, chapterText, reachOf, recordOf, sizeOf, spoke, tokensOf, wordsOf, writable } from '../context/index.ts';
import type { Entry, Of } from '../types.ts';
import { reach, type Reply } from './ask.ts';
import { copiesOf, forcedBy, type Live } from './live.ts';
import { groupEnd, lengthOf, tidy, type Size } from './money.ts';
import { idleWhy, leaked, LIMIT_WHY, type End } from './next.ts';
import * as words from './words.ts';

type Because = Of<'chapter'>['because'];

/** 这份交接用不得，差在哪。null 是可以用。most：最多多少 token。again：说明一句，再问一次 */
const flawOf = ({ content, stop }: Reply, most: number): { why: string; again: boolean } | null => {
  if (stop === 'max_tokens') return { why: 'it ran into the output limit, so write much less', again: false };
  if (!['end_turn', 'stop_sequence', 'tool_use'].includes(stop)) return { why: `it ended with ${stop}`, again: false };
  if (content.some(({ type }) => type === 'tool_use')) return { why: 'it called a tool', again: true };
  const text = wordsOf({ content }), missing = words.HEADS.filter((head) => !new RegExp(`^#+ *\\**${head}\\b`, 'mi').test(text));
  if (!text.replaceAll(/^#.*$/gm, '').trim()) return { why: 'it was empty', again: true };
  if (tokensOf(text) > most) return { why: 'it was too long', again: true };
  return missing.length === 0 ? null : { why: `it had no heading ${missing.map((head) => `"## ${head}"`).join(', ')}`, again: true };
};

/** 钱或者时间到了顶，交接写不成：不开新的一章，接着跑的时候再写。太长的，在原来那一章里说最后一次（契约 D8）；换了模型、换了地方的，原来那一章问不得了，就这样收场 */
const unwritten = (live: Live, because: Because, cause: 'usd' | 'minutes', asked?: Size): End | null => {
  if (because !== 'full') return { ended: 'limit', cause, why: `${LIMIT_WHY[cause]}，交接没有写成：给更高的上限接着跑，会再写`, ...(asked ? { asked } : {}) };
  live.tellLast(cause);
  return null;
};
/** 要一份交接：接在原来的对话后面问；问不成的，另开一次没有工具的，给它看文字版。
 *  交回字；别的是收场，或者放下手头的回到循环 */
const handover = async (live: Live, because: Because): Promise<{ text: string } | End | null> => {
  const { entries, opening: { system, tools }, line: { model: { compactAt, window } } } = live, said = (text: string) => ({ kind: 'input', from: 'program', text }) as Entry;
  const most = compactAt * 0.2, chars = Math.floor(most * 2 / 3);   // 一个 token 照两个字节估，一个汉字三个字节：照这个数写，哪种字都不会超
  const inside = { asked: () => [...entries, said(words.HANDOVER(chars))], more: [] as Entry[], tools };
  const written = (bare: boolean): typeof inside => ({ asked: () => [said(words.TAKE_OVER(boxed('record', recordOf(entries, window / 2, bare)), chars))], more: [], tools: [] });
  const apart = written(false), bare = written(true), ways = because === 'model' || live.foreign || chapterOf(entries).some(leaked) ? [apart] : [inside, apart];
  let why = '', refused = false;
  for (const way of ways) for (let first = true; ; first = false) {
    const { asked, more, tools } = way, got = await reach(live, { purpose: 'handover', system, tools, asked: () => [...asked(), ...more], last: false }, () => {});
    if (live.stop.signal.aborted) return null;
    if ('halted' in got) return unwritten(live, because, 'minutes');
    if ('short' in got) return got.short === 'group' ? groupEnd(live, got.size) : unwritten(live, because, 'usd', got.size);
    if ('trouble' in got) {
      const { kind, cause, why: what } = got.trouble;
      refused = kind === 'refused';
      if (kind !== 'long' && !refused && (cause !== 'request' || way === bare)) return live.pass({ ended: 'vendor', cause, why: what });
      if (kind === 'useless' && way === apart) ways.push(bare);   // 连文字版也不收的，不带工具结果再问一次
      why = what;
      break;
    }
    const { reply } = got, flaw = flawOf(reply, most);
    if (!flaw) return { text: wordsOf(reply).trim() };
    why = flaw.why;
    refused = reply.stop === 'refusal';
    if (reply.stop === 'max_tokens') apart.more.push(said(words.AGAIN(why)));
    if (!flaw.again || !first) break;
    more.push(said(words.AGAIN(why)));
  }
  if (refused) return live.pass({ ended: 'refused', why: `模型不肯写交接：${why}` });
  return { ended: 'too_long', ...(because === 'model' ? forcedBy(entries) : {}), why: `交接没有写成：${why}` };
};

/** 程序自己查得出来的：现在在哪个目录、许做什么，在哪里改过、读过哪些文件，哪些活还在跑，还剩多少钱 */
const factsOf = (live: Live, because: Because): string[] => {
  const { entries, spec, where, limits: { usd } } = live, copies = copiesOf(spec, entries), here = copies.pop()!, moving = copies.length > 0 && !here.entries.some(({ kind }) => kind === 'chapter');
  const worked = [...new Set(copies.flatMap(({ cwd, entries }) => cwd !== undefined && entries.some((entry) => entry.kind === 'reply' && spoke(entry)) ? [cwd] : []))];
  // 最近碰过的在前。改过的不算读过
  const list = (what: string, paths: string[]) => paths.length === 0 ? [] : [`Files ${what} with the file tools, latest first: ${paths.slice(0, 50).join(', ')}${paths.length > 50 ? ` and ${paths.length - 50} more` : ''}`];
  const touched = ({ entries }: typeof here, changed: boolean) => [...new Set(entries.toReversed().flatMap((entry) => entry.kind === 'result' && (live.tools.get(entry.tool)?.tool.readOnly !== true) === changed ? (entry.files ?? []).map(({ path }) => path) : []))];
  const changed = touched(here, true), running = live.place?.jobs.filter(({ busy }) => busy) ?? [];
  return [
    ...(where.cwd !== undefined && (because === 'place' || entries.some((entry) => entry.kind === 'chapter' && entry.because === 'place')) ? [`The working directory is ${where.cwd}. You can write ${writable[where.fence]}. Network: ${reachOf(where)}. This replaces what the environment section says.`] : []),
    ...(because !== 'place' ? [] : !moving ? ['The directory is the same, with every change made so far in it. What you may write and reach has changed: what was refused before may work now, and the other way round.']
      : worked.length === 0 ? [] : [`It is another copy, even if the path is the same. The work so far was done in ${worked.join(' and ')}: what was changed there is not here unless you find it.`]),
    ...copies.flatMap((copy) => list(`changed in the earlier copy in ${copy.cwd}`, touched(copy, true))),
    ...list('changed', changed), ...list('read', touched(here, false).filter((path) => !changed.includes(path))),
    ...(running.length > 0 ? [`Still running in the background: ${running.map(({ id, command }) => `job ${id} (${command.slice(0, 200)})`).join(', ')}`] : []),
    ...(usd !== undefined ? [`Money left for this session: $${Math.max(0, usd - live.world.store.spent(live.root).usd).toFixed(2)} of $${tidy(usd)}`] : []),
  ];
};

/** 交回 null 是接着走：开成了，或者放下手头的回到循环。不然就是收场 */
export const turnPage = async (live: Live, because: Because): Promise<End | null> => {
  const { entries } = live, idle = because === 'full' ? idleWhy(entries) : null;
  if (idle) return { ended: 'too_long', why: idle };
  // 还没有人答过话的，没有可交接的
  const got = entries.some((entry) => entry.kind === 'reply' && spoke(entry)) ? await handover(live, because) : { text: null };
  if (!got || 'ended' in got) return got;
  const { line: { line, model: { compactAt } }, opening: { system, tools } } = live, opening = chapterText({ because, entries, handover: got.text, facts: factsOf(live, because), compactAt }), fresh = { kind: 'chapter', because, opening } as const;
  const size = (entries: Entry[]) => lengthOf(sizeOf(entries, { system, tools }));
  // 刚开出来就又该整理的，不开（契约 C7）
  if (tokensOf(opening) > compactAt * 0.8 || size([fresh as Entry]) >= compactAt) return { ended: 'too_long', why: `整理过了，新的开头还是太长：开场白和工具表估 ${size([])} 个 token，新的开头估 ${tokensOf(opening)} 个，模型 ${line.model} 到 ${compactAt} 就要整理。多半是它的 compactAt 配小了，或者工具表、说明太大` };
  live.add(fresh);
  live.emit({ type: 'chapter', because });
  return null;
};
