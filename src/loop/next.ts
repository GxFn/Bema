// 下一步做什么，全从流水算出来（架构第二节第一条）。没有第二份状态：断了再接，就是重新算一遍。
import { callsOf, chapterOf, inputOf, latest, spoke, toMessages, wordsOf, type Call } from '../context/index.ts';
import type { Cause, Ended, Entry, Limits, Of } from '../types.ts';
import { stillRunning } from '../tools/index.ts';
import { FINISH } from './finish.ts';
import type { Size } from './money.ts';
import * as words from './words.ts';

/** asked：会话的钱不够、没问成的那一问，why 里要写的数照它算（契约 G3）；不给，就是接着往下问 */
export interface End { ended: Ended; cause?: Cause; why: string; result?: unknown; asked?: Size }
export type Step =
  | { do: 'ask' }                                     // 叫模型
  | { do: 'chapter'; because: 'model' | 'place' | 'key' }   // 从新的一章接着走
  | { do: 'say'; text: string }                       // 替程序说一句，再看
  | { do: 'run'; calls: Call[]; last: Cause | null }  // 跑工具。last：只剩这一次了，只许标着 last 的
  | { do: 'skip'; calls: Call[]; text: string }       // 一个都不跑，各回一条错误
  | { do: 'close'; last: Cause | null }               // 说完了，照契约 D9 的次序收场
  | { do: 'end'; end: End };

const is = <K extends Entry['kind']>(kind: K) => (entry: Entry): entry is Of<K> => entry.kind === kind;
/** 上一次收场以后的 */
const sinceEnd = (entries: Entry[]) => entries.slice(entries.findLastIndex(is('end')) + 1);
/** 程序说过几次以这句开头的话，从上一次收场以后数起。hands：要了格式化的结果，交上来没收下的，话写在 finish 那条结果里；没有要的，叫 finish 的是使用者自己的工具 */
export const timesTold = (entries: Entry[], text: string, hands: boolean) => sinceEnd(entries).filter((entry) => entry.kind === 'input' && entry.from === 'program' && entry.text.startsWith(text) || hands && entry.kind === 'result' && entry.tool === FINISH && entry.text.startsWith(`Error: ${text}`)).length;
/** 最近一次说“只剩这一次”（契约 D8），从那一句起的一段，和因为哪几样到了顶。后来都给了更高的，就不作数了；还差一样，还作数。given：开会话时给的上限 */
const lastSaid = (entries: Entry[], given: Limits): { cause: Cause; causes: Cause[]; since: Entry[] } | null => {
  const at = entries.findLastIndex((entry) => entry.kind === 'input' && entry.last === true), said = entries[at];
  if (said?.kind !== 'input') return null;
  const cap = (cause: keyof Limits, to?: number) => entries.slice(0, to).reduce((now, entry) => entry.kind === 'resume' ? entry.limits?.[cause] ?? now : now, given[cause]!);
  const causes = words.causesOf(said.text).filter((cause) => cap(cause) <= cap(cause, at)), [cause] = causes;
  return cause ? { cause, causes, since: entries.slice(at) } : null;
};
/** 因为 cause 收的 limit，和它一起到了顶的都在内：接着跑，每一样都要给更高的（契约 H7） */
export const topsOf = (entries: Entry[], given: Limits, cause: Cause): Cause[] => { const said = lastSaid(entries, given); return said?.causes.includes(cause) ? said.causes : [cause]; };
/** 眼下这一次是不是最后一次：是的话，因为哪样到了顶。收过场、开过新的一章的，不是了 */
export const lastCause = (entries: Entry[], given: Limits): Cause | null => { const said = lastSaid(entries, given); return said?.since.every(({ kind }) => kind !== 'end' && kind !== 'chapter') ? said.cause : null; };
/** 最后一次答过了：是的话，因为哪样到了顶。答过以后怎么收的场、开没开新的一章、人又说了什么，都不看（契约 D8）；没答就开了新的一章的，那里头一条回复不是它 */
const usedUp = (entries: Entry[], given: Limits): Cause | null => { const said = lastSaid(entries, given); return said?.since.find(({ kind }) => kind === 'reply' || kind === 'end' || kind === 'chapter')?.kind === 'reply' ? said.cause : null; };
/** 厂商那头收的场：接着跑要从路由第一行重新试起（契约 H7） */
export const gaveUp = (entry: Entry): entry is Of<'end'> => entry.kind === 'end' && (entry.ended === 'vendor' || entry.ended === 'refused');
/** 眼下用路由的第几行：换过几次，就是第几行 */
export const lineAt = (entries: Entry[]) => entries.slice(entries.findLastIndex(gaveUp) + 1).filter(is('switch')).length;
/** 只是没连上、没付钱，不是这段对话有什么不对：还是原来那个模型的，接着原来的一章问（契约 H7） */
const PASSING: (Cause | undefined)[] = ['busy', 'offline', 'auth', 'quota'];
/** 紧跟在一条写着钥匙的回复后面的那一句（契约 B8） */
export const leaked = (entry: Entry | undefined) => entry?.kind === 'input' && entry.from === 'program' && entry.text === words.LEAKED;
/** 欠着一章：换了一家、换了工作目录或者围栏，上次是厂商那头收的场，或者回复里的钥匙抹掉了，不能原样传回去。停因不认得的那条不算：照平常收场（契约 B4）。开过了就不欠了 */
const owed = (entries: Entry[]): 'model' | 'place' | 'key' | null => {
  const since = entries.slice(entries.findLastIndex(is('chapter')) + 1), again = since.findLastIndex(gaveUp), ended = since[again] as Of<'end'> | undefined;
  if (since.some((entry) => entry.kind === 'resume' && (entry.cwd ?? entry.fence ?? entry.network) !== undefined)) return 'place';
  if (ended && !PASSING.includes(ended.cause) || since.slice(again + 1).some(is('switch'))) return 'model';
  return since.some((entry, i) => leaked(entry) && barred((since[i - 1] as Of<'reply'>).stop) !== words.ODD_STOP) ? 'key' : null;
};
/** 收场 stopped 以前，工具已经说到此为止了：做完了，只差照次序收场（契约 H2、H4 第 6 步）。交回当作没有那几次收场的流水 */
const finished = (entries: Entry[]) => {
  const at = entries.findLastIndex((entry) => entry.kind !== 'resume' && !(entry.kind === 'end' && entry.ended === 'stopped')), last = entries[at];
  return last?.kind === 'result' && last.end ? entries.filter((entry, i) => i <= at || entry.kind === 'resume') : null;
};
/** 从最后一条往回，连着的几条这样的回复 */
const inRow = (entries: Entry[], like: (reply: Of<'reply'>) => boolean) => {
  const replies = sinceEnd(entries).filter(is('reply'));
  return replies.slice(replies.findLastIndex((reply) => !like(reply)) + 1);
};

/** 键的次序不算差别 */
const canonical = (value: any): any => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])])) : value;
/** 一条条看过去，每个调用一个指纹：工具、参数、结果合起来（契约 D7）。厂商不收、换过一条的，只照头一条算。别的没有 */
const printer = () => {
  const inputs = new Map<string, string>();
  return (entry: Entry): string | null => {
    if (entry.kind === 'reply') for (const { id, raw } of callsOf(entry)) { let input = raw; try { input = JSON.stringify(canonical(JSON.parse(raw))); } catch { /* 坏的就按原文比 */ } inputs.set(id, input); }
    if (entry.kind !== 'result' || !inputs.has(entry.call)) return null;
    const print = [entry.tool, inputs.get(entry.call), entry.full ? entry.text.replaceAll(entry.full.replace(/(\.all|\.\d+)?\.txt$/, ''), '') : entry.text].join('\0');   // 全文存在哪，次次不同，不算
    inputs.delete(entry.call);
    return print;
  };
};
/** 原地打转没有（契约 D7），人说了新话从零数。两样各数各的：这一章里连着几次没有新东西；同一条命令一字不差地连着叫了几次，换了章也接着数。told：这一串里提醒过没有 */
const staleness = (entries: Entry[], kind: (name: string) => string | undefined) => {
  const seen = new Set<string>(), commands = new Map<string, unknown>(), printOf = printer();
  let stale = { times: 0, told: false }, same = { times: 0, told: false, command: undefined as unknown };
  for (const entry of sinceEnd(entries)) {
    if (entry.kind === 'chapter') { seen.clear(); stale = { times: 0, told: false }; }
    if (entry.kind === 'input') {
      if (entry.from === 'user') { stale = { times: 0, told: false }; same = { times: 0, told: false, command: undefined }; }
      else if (entry.text === words.STALE) stale.told = true;
      else if (entry.text === words.SAME) same.told = true;
    }
    if (entry.kind === 'reply') for (const { id, name, raw } of callsOf(entry)) if (kind(name) === 'shell') commands.set(id, inputOf(raw)?.command);
    const print = printOf(entry);
    if (entry.kind !== 'result' || print === null) continue;
    const command = commands.get(entry.call);
    same = command !== undefined && command === same.command ? { ...same, times: same.times + 1 } : { times: 1, told: false, command };
    if (['shell', 'job'].includes(kind(entry.tool)!) && stillRunning(entry.text)) continue;   // 等着一个活。别的工具写着一样的话，照常数
    if (seen.has(print)) stale.times++; else stale = { times: 0, told: false };
    seen.add(print);
  }
  return { stale, same };
};
/** 再整理也没有用了，为什么（契约 C7）：上次整理以后一次工具也没有跑；或者连着两章，叫的工具、参数、结果前面的章里都出现过。人又说了话的不算 */
export const idleWhy = (entries: Entry[]): string | null => {
  const chapters: Entry[][] = [[]], seen = new Set<string>(), printOf = printer();
  for (const entry of entries) { if (entry.kind === 'chapter') chapters.push([]); chapters.at(-1)!.push(entry); }
  const idle = chapters.map((chapter) => {
    const prints = chapter.map(printOf).filter((print) => print !== null), fresh = prints.some((print) => !seen.has(print)) || chapter.some((entry) => entry.kind === 'input' && entry.from === 'user');
    for (const print of prints) seen.add(print);
    return !fresh;
  });
  const at = entries.findLastIndex((entry) => entry.kind === 'chapter' && entry.because === 'full');
  if (at >= 0 && !entries.slice(at).some((entry) => entry.kind === 'result' || entry.kind === 'input' && entry.from === 'user')) return '上次整理以后一次工具也没有跑，又太长了';
  return idle.at(-1) && idle.at(-2) ? `连着两章没有一点新东西，反复看的是：${[...new Set(chapters.at(-1)!.filter(is('reply')).flatMap(callsOf).map(({ name, raw }) => `${name} ${raw.slice(0, 100)}`))].slice(0, 5).join('；')}` : null;
};

const ask: Step = { do: 'ask' };
const end = (ended: Ended, why: string, cause?: Cause): Step => ({ do: 'end', end: { ended, ...(cause ? { cause } : {}), why } });
export const LIMIT_WHY: Partial<Record<Cause, string>> = { usd: '钱用到了上限：剩下的不够再叫一次', turns: '轮数用到了上限', minutes: '时间用到了上限' };

/** 这样停下的回复，里面的调用一个都不跑，为什么（契约 D3、D4）。null 是可以跑 */
export const barred = (stop: string): string | null => stop === 'max_tokens' ? words.CUT_CALL : ['end_turn', 'stop_sequence', 'tool_use'].includes(stop) ? null : words.ODD_STOP;

/** kind：这个名字的工具，是自带的哪一样。given：开会话时给的上限 */
export const next = (entries: Entry[], kind: (name: string) => string | undefined, given: Limits): Step => {
  const step = stepFrom(entries, kind, given), used = ['ask', 'say', 'chapter'].includes(step.do) ? usedUp(entries, given) : null;
  if (used) return end('limit', `${LIMIT_WHY[used]}，最后一次也答过了`, used);   // 最后一次只有一回（契约 D8）
  return step.do === 'chapter' && inRow(entries, (one) => leaked(entries[entries.indexOf(one) + 1])).length >= 3 ? end('stuck', '连着三次的回复里都写着钥匙') : step;
};
const stepFrom = (entries: Entry[], kind: (name: string) => string | undefined, given: Limits): Step => {
  const because = owed(entries);
  if (because) return { do: 'chapter', because };
  const at = entries.findLastIndex((entry) => entry.kind === 'reply' || entry.kind === 'chapter' || entry.kind === 'end');
  const reply = entries[at], after = entries.slice(at + 1), told = after.some(is('input')), results = after.filter(is('result'));
  const open = reply?.kind === 'reply' ? callsOf(reply).filter(({ id }) => !results.some((result) => result.call === id)) : [];
  // 工具说过到此为止、又没有新话的，只差照次序收场：断过、又给了更高的也一样，只是不再是最后一次（契约 H4 第 6 步）
  const done = reply?.kind === 'end' ? finished(entries) : open.length === 0 && !told && results.some((result) => result.end) ? entries : null;
  if (done) return { do: 'close', last: lastCause(done, given) };
  // 最后一条不许是模型的回复（契约 C3）；这一章里说过“只剩这一次”、又不作数了的，也要告诉它一声，中间来了新话的也说
  const chapter = latest(chapterOf(entries)), said = chapter.findLastIndex((entry) => entry.kind === 'input' && entry.last === true);
  const voided = said >= 0 && !lastCause(entries, given) && !chapter.slice(said).some((entry) => entry.kind === 'input' && entry.text === words.GO_ON);
  if (voided || reply?.kind === 'end' && toMessages(entries).at(-1)?.role === 'assistant') return { do: 'say', text: words.GO_ON };
  if (reply?.kind !== 'reply') return ask;

  const last = told ? null : lastCause(entries, given);   // 这条回复以后又说了话的，要问的是下一条；它自己就是最后一次的，下面看得出答过了
  if (reply.stop === 'refusal') return last ? end('limit', LIMIT_WHY[last]!, last) : told ? ask : end('refused', '模型拒答');   // 这时又来了新的话的，带上再问
  const truncated = reply.stop === 'max_tokens', why = barred(reply.stop), calls = callsOf(reply), thrice = truncated && inRow(entries, (one) => one.stop === 'max_tokens').length >= 3;
  if (open.length > 0) return why ? { do: 'skip', calls: open, text: why } : { do: 'run', calls: open, last };
  if (why && !truncated) return end('vendor', `不认得的停因：${reply.stop || '没有写'}`, 'stop_reason');

  if (told && !thrice) return ask;   // 连着三次都截断的，这时又来了话也不再问（契约 D3）
  if (last) return end('limit', LIMIT_WHY[last]!, last);
  if (truncated) {
    if (thrice) return end('limit', '连着三次说到输出上限还没说完', 'truncated');
    return calls.length > 0 ? ask : { do: 'say', text: wordsOf(reply).trim() ? words.CUT_TEXT : words.CUT_THOUGHT };
  }
  if (calls.length > 0) {
    const { stale, same } = staleness(entries, kind);
    if (stale.times >= 8 && stale.told) return end('stuck', '原地打转：连着八次叫的工具、参数、结果都出现过');
    if (same.times >= 20 && same.told) return end('stuck', `原地打转：同一条命令连着叫了 ${same.times} 次：${String(same.command).slice(0, 200)}`);
    return stale.times >= 4 && !stale.told ? { do: 'say', text: words.STALE } : same.times >= 4 && !same.told ? { do: 'say', text: words.SAME } : ask;
  }
  if (!spoke(reply)) {
    const times = inRow(entries, (one) => one.stop !== 'refusal' && !spoke(one)).filter((one) => one.stop !== 'max_tokens').length;   // 想到一半被截断的，不算空；拒答的也不是空的
    return times === 1 ? ask : times === 2 ? { do: 'say', text: words.EMPTY } : end('empty', '连着三次回了空的');
  }
  return { do: 'close', last };
};
