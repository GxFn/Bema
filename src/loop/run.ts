// 跑一条回复里的工具（契约 D4、D6）：每个调用恰好一条结果，次序照原来的；工具怎么坏，都是一条结果，不是会话的死法。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { inspect } from 'node:util';
import { chapterOf, inputOf, latest, type Call } from '../context/index.ts';
import { nameOf, Unsaved } from '../place/index.ts';
import { cut, hugeIn, settle, withBench, withFailure, type Bench } from '../tools/index.ts';
import type { Fact, Of, Tool, ToolResult } from '../types.ts';
import type { Live } from './live.ts';
import { RECALLED } from './notes.ts';
import * as words from './words.ts';

type Result = Extract<Fact, { kind: 'result' }>;
const GRACE = 300;      // 叫停以后，等工具自己把手头的交出来，毫秒
export const LIMIT = 30_000;   // 一条结果最多多少字，工具自己没有写的

export const say = (live: Live, facts: Fact[]) => {
  live.tx(() => { for (const fact of facts) live.add(fact); });
  for (const fact of facts) if (fact.kind === 'result') live.emit({ type: 'result', call: fact.call, text: fact.text, error: fact.error });
};
/** 我们自己退回的。也有很长的：许的值有几千个，核验交回一整份测试输出（契约 C4）。先抹钥匙再截：全文要存成文件 */
export const failed = (live: Live, call: Call, why: string): Result => {
  const text = live.world.setup.redact(`Error: ${why}`);
  return { kind: 'result', call: call.id, tool: call.name, error: true, ...(text.length > LIMIT ? shorten(live, nameOf(call.id), LIMIT, text) : { text }) };
};
/** 每条结果以前都报一声：听的人照它认是哪样工具 */
const announce = (live: Live, { id, name, raw }: Call) => live.emit({ type: 'tool', call: id, name, input: inputOf(raw) ?? raw });
/** 一个都不跑，各回一条错误 */
export const skip = (live: Live, calls: Call[], why: string) => { for (const call of calls) announce(live, call); say(live, calls.map((call) => failed(live, call, why))); };

/** 跑之前先看：有没有这样工具，许不许跑，参数对不对。不行的，交回写着为什么的那条结果。again：断在半路又接上的，不许重跑的说不准跑完没有（契约 H4） */
export const vet = (live: Live, call: Call, last: boolean, signal: AbortSignal, again = false): { tool: Tool; input: any } | Result => {
  const armed = live.tools.get(call.name), input = inputOf(call.raw), no = (why: string) => failed(live, call, why);
  announce(live, call);
  if (!armed) return no(`there is no tool named ${call.name}. The tools are: ${[...live.tools.keys()].join(', ')}`);
  if (last && !armed.tool.last) return no(words.NOT_LAST);
  if (!input) return no('the input of this call is not a valid JSON object, so it was not run. Send it again');
  const number = call.huge ?? hugeIn(call.raw);
  if (number) return no(`the number ${number} is too large to be passed on exactly, so the call was not run. If that field takes text, send it as a string`);
  const checked = armed.check(input);
  if ('wrong' in checked) return no(`wrong input for ${call.name}: ${checked.wrong}`);
  if (again && !armed.tool.repeatable) return no(words.UNKNOWN);
  if (signal.aborted) return no(`not run: ${live.stop.signal.aborted ? words.STOPPED : words.TIME_UP}`);
  return { tool: armed.tool, input: checked.input };
};
/** 抛出来的是什么，写成字（契约 D4）：可能什么都有。连不上一类的，原因在 cause、errors 里 */
const whyOf = (error: unknown, seen = new Set<unknown>()): string => {
  if (!(error instanceof Error)) return typeof error === 'string' ? error : inspect(error);
  seen.add(error);
  const { message, name, cause } = error as { message: unknown; name: string; cause?: unknown }, under = [...error instanceof AggregateError ? error.errors : [], cause].filter((one) => one !== undefined && !seen.has(one));
  return [typeof message === 'string' ? message : inspect(message), ...under.map((one) => whyOf(one, seen))].filter(Boolean).join(': ') || name;
};
const runOne = async (live: Live, call: Call, last: boolean, signal: AbortSignal, again: boolean): Promise<Result> => {
  const ready = vet(live, call, last, signal, again);
  if ('kind' in ready) return ready;
  const { tool, input } = ready, { limit = LIMIT } = tool;
  const bench: Bench | undefined = live.place ? { place: live.place, scrub: live.world.setup, limit, follow: live.follow, seen: live.seen, files: [], outputs: [], failed: [] } : undefined;
  const context = { session: live.id, call: call.id, signal, progress: (text: string) => live.emit({ type: 'output', call: call.id, text }) };
  let told: Exclude<ToolResult, string> & { [RECALLED]?: number[] };
  try {
    const got = await orHalted(async () => tool.run(input, bench ? withBench(context, bench) : context), signal);
    if (!got) throw signal.reason;
    told = typeof got.value === 'string' ? { text: got.value } : got.value;
    if (typeof told?.text !== 'string') throw new Error(`the tool gave back ${live.world.setup.redact(JSON.stringify(told) ?? 'nothing').slice(0, 200)}, which is not text`);
  } catch (error) {
    if (error instanceof Unsaved) throw error;   // 不是这样工具的错（契约 A8）
    told = { text: whyOf(error), error: true };
  }
  // 叫停了、到点了才交回来的，说不准做完没有，抛错的、好好交回的都一样（契约 H2）。自己说到此为止的，是做完了；标着出错的，这话不作数（契约 D11）
  const end = told.end && told.error !== true, halted = signal.aborted && !end ? (signal.reason as Error).message : '', error = told.error === true || halted !== '';
  let text = live.world.setup.redact(halted && !told.text.includes(halted) ? [told.text, `[${halted}]`].filter(Boolean).join('\n') : told.text).toWellFormed();
  if (!text.trim()) text = '(no output)';
  // 有的厂商不看 is_error，所以正文里也写明〔E2〕
  if (error && !text.startsWith('Error:')) text = `Error: ${text}`;
  text = withFailure(text, bench?.failed ?? []);
  const [output, another] = bench?.outputs ?? [], files = bench ? settle(bench, error) : [];
  let full = output;
  // 命令的全文早就在文件里了。包它的工具自己又添了字、太长了的，一次跑了几条的，合起来的另存一份
  if (text.length > limit || another) ({ text, full } = shorten(live, `${nameOf(call.id)}${output ? '.all' : ''}`, limit, text));
  return { kind: 'result', call: call.id, tool: call.name, text: withFailure(text, bench?.failed ?? []), error, ...(end ? { end: true } : {}), ...(told[RECALLED] ? { notes: told[RECALLED] } : {}), ...(full ? { full } : {}), ...(files.length ? { files } : {}) };
};

/** 全文存成文件（契约 C4），存不了的会话得停（A8）。where：告诉模型的，在哪；它读不了文件的，空着。had：早就在这个文件里了 */
const keep = (live: Live, name: string, text: string, had?: string) => {
  const full = had ?? join(live.output, `${name}.txt`);
  if (!had) try { mkdirSync(dirname(full), { recursive: true, mode: 0o700 }); writeFileSync(full, text); } catch (error) { throw new Unsaved(`全文存不了，是满了、没了，还是挪走了？${(error as Error).message}`); }
  return { full, where: live.tools.has('read') || live.tools.has('shell') ? full : null };
};
/** 太长的截短 */
export const shorten = (live: Live, name: string, limit: number, text: string) => {
  const { full, where } = keep(live, name, text);
  return { full, text: cut(limit, where ? `The whole result is in ${where}` : 'Ask for a smaller part to see the rest', text) };
};
/** 厂商不收刚添的工具结果、程序说的话里的什么字（契约 B2）：各补一条，以后一条为准。出错的说不准跑没跑过，我们自己退回的就没有跑，不替它说。“只剩这一次”那句不换，里面没有外来的字。没有刚添的，或者补过了，交回 false */
export const withhold = (live: Live): boolean => {
  const chapter = chapterOf(live.entries), added = chapter.slice(chapter.findLastIndex(({ kind }) => kind === 'reply') + 1).filter((entry): entry is Of<'result' | 'input'> => entry.kind === 'result' || entry.kind === 'input' && entry.from === 'program' && !entry.last);
  if (added.length === 0 || latest(added).length < added.length) return false;
  say(live, added.map((entry): Fact => {
    const given = entry.kind === 'result', { full, where } = keep(live, given ? nameOf(entry.call) : `${entry.id}.said`, entry.text, given ? entry.full : undefined);   // 调用号里没有点，不会和它们重
    const why = (what: string) => `the model service refused the request that carried this ${what}, so its text is left out here.${given && !entry.error ? ' The call itself did run.' : ''}${where ? ` The whole ${what} is in ${where}.` : ''} If that text is shown again, it may be refused again.`;
    return given ? { kind: 'result', call: entry.call, tool: entry.tool, full, error: true, text: `Error: ${why('result')}` } : { kind: 'input', from: 'program', instead: entry.id, text: `Left out: ${why('message')}` };
  }));
  return true;
};

/** 等使用者的函数交回。叫停了、到点了还不回来的不等它，交回 null */
export const orHalted = async <T>(run: () => Promise<T>, signal: AbortSignal): Promise<{ value: T } | null> => {
  let give = () => {}, timer: NodeJS.Timeout | undefined;
  const halted = new Promise<null>((done) => { give = () => { timer = setTimeout(() => done(null), GRACE); }; });
  if (signal.aborted) give();
  signal.addEventListener('abort', give);
  try { return await Promise.race([run().then((value) => ({ value })), halted]); } finally { signal.removeEventListener('abort', give); clearTimeout(timer); }
};

/** 连着的几个只读的一起跑，最多八个；别的一个一个来。last：这条回复是最后一次。again：断在半路又接上的 */
export const runCalls = async (live: Live, calls: Call[], last: boolean, signal: AbortSignal, again = false) => {
  const together = ({ name }: Call) => live.tools.get(name)?.tool.readOnly === true;
  for (let at = 0; at < calls.length;) {
    let to = at + 1;
    if (together(calls[at]!)) while (to < calls.length && to - at < 8 && together(calls[to]!)) to++;
    say(live, await Promise.all(calls.slice(at, to).map((call) => runOne(live, call, last, signal, again))));
    at = to;
  }
};
