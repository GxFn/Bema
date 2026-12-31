// 叫模型，拿到一条完整的回复为止：先占后花，自己等，自己重来（契约 B、D8、G）。
import { randomBytes } from 'node:crypto';
import { callsOf, chapterOf, inputOf, RENAMED, sizeOf, spoke, toMessages } from '../context/index.ts';
import { nameOf } from '../place/index.ts';
import type { Block, Entry, Of, Scrub, Tokens, ToolSpec } from '../types.ts';
import { attempt, Patience, price, readBy, warm, type Setup, type Trouble } from '../vendor/index.ts';
import { clean, type Live } from './live.ts';
import { groupEnd, hold, lengthOf, pause, tidy, topped, type Size } from './money.ts';
import { LIMIT_WHY, type End } from './next.ts';
import { skip, withhold } from './run.ts';
import * as words from './words.ts';

interface Question {
  purpose: 'turn' | 'handover';
  system: string; tools: ToolSpec[];
  asked(): Entry[];                 // 送哪几条。每次发之前重新拿：厂商不收的结果，问到一半会换掉（契约 B2）
  last: boolean;                    // 只剩这一次：输出最少，忙和断网不重来，最多等五分钟
}
export interface Reply { content: Block[]; stop: string; tokens: Tokens }
/** 答成了；等够了，或者重来也没用；钱不够，哪一层；叫停了，或者到点了 */
type Got = { reply: Reply } | { trouble: Trouble } | { short: 'session' | 'group'; size: Size } | { halted: true };

/** 吐出来的字，抹掉钥匙再往外报（契约 B8）：钥匙常切在两段里，像半把的先压着 */
const veil = ({ redact, held }: Scrub, tell: (type: 'text' | 'thinking', text: string) => void) => {
  let half = '', was: 'text' | 'thinking' = 'text';
  const flush = () => { if (half) tell(was, half); half = ''; };
  const heard = (type: typeof was, text: string) => {
    if (type !== was) flush();
    was = type;
    const all = redact(half + text), to = all.length - held(all);
    half = all.slice(to);
    if (to > 0) tell(type, all.slice(0, to));
  };
  return { heard, flush };
};
/** 回复里的钥匙抹掉，不认得的块也抹（契约 B8）。参数是一段 JSON 原文，字写成 \u 开头那样的，解析了才认得出来 */
const scrubbed = (setup: Setup, content: Block[]): Block[] => clean(setup, content).map((block) => {
  const input = block.type === 'tool_use' ? JSON.stringify(inputOf(block.input as string)) : '', safe = input && JSON.stringify(clean(setup, JSON.parse(input)));
  return safe === input ? block : { ...block, input: safe };
});

/** 照眼下那一行路由问一次。keep 收下回复，和结清这笔账在同一个事务里（契约 A2）。leaked：里面写着钥匙，已经抹掉 */
export const reach = async (live: Live, question: Question, keep: (reply: Reply, leaked: boolean) => void): Promise<Got> => {
  const { setup, store } = live.world, { line, model, spare } = live.line, { purpose, system, tools, asked, last } = question;
  const signal = live.watch(last), patience = new Patience(setup.patience, spare !== undefined);
  for (;;) {
    // 都趁还没有占钱：听的人刚听到什么就叫停的，让他先叫，占了再停，账上就多一次没有发出去的（契约 G6）
    await Promise.all([warm(), new Promise(setImmediate)]);
    await live.steady(signal);
    if (purpose === 'turn' && !last) live.collect();   // 等着的时候来的话，带上再问（契约 H1）；等了多久，接着数
    const entries = asked(), size = sizeOf(entries, { system, tools });
    if (purpose === 'turn' && !last && lengthOf(size) >= model.compactAt) return { trouble: { kind: 'long', cause: 'request', why: '到了 compactAt' } };   // 等着的时候来的话也算在里面（契约 C5）
    const held = await hold(live, { purpose, size, last }, signal);
    if (held === null) return { halted: true };
    if (typeof held === 'string') return { short: held, size };
    const { heard, flush } = veil(setup, (type, text) => { if (purpose === 'turn') live.emit({ type, text }); });
    const answer = await attempt(setup, { line, system, tools, messages: toMessages(entries), maxTokens: held.maxTokens }, {
      signal, start: patience.start(), heard,
    }).catch((error: Error) => { store.landed(held.id); store.abandon(held.id, error.message); throw error; });
    store.landed(held.id);   // 和记账在同一段同步的代码里：中间谁看一眼账，都会当它没能记进去，替它结清
    // 答了却没报读了多少的，照送的长度估（契约 B6）
    const { trouble, estimated } = answer, reply = answer.reply && { ...answer.reply, content: scrubbed(setup, answer.reply.content) }, tokens = estimated && readBy(answer.tokens) === 0 ? { ...answer.tokens, input: lengthOf(size) } : answer.tokens, usd = price(model, tokens);
    if (reply) flush();   // 没答完的，前面吐的都不算，压着的也不要了
    let kept = false;
    try {
      live.tx(() => {
        store.settle(held.id, { usd, estimated, tokens, error: trouble?.why });
        if (reply) keep(reply, JSON.stringify(reply.content) !== JSON.stringify(answer.reply!.content));
      });
      kept = reply !== undefined;
    } finally {   // 答完了、没能记进流水的，吐过的字也不算（契约 A3）
      if (Object.values(tokens).some((n) => n > 0)) live.emit({ type: 'usage', model: line.model, purpose, usd, estimated, ...(kept ? {} : { dropped: true }), tokens });
    }
    if (reply) return { reply };
    if (!trouble || signal.aborted) return { halted: true };
    if (trouble.status === 400 && trouble.cause === 'request' && trouble.kind === 'useless') {   // 没有明说为什么的 400（契约 B2）
      // 刚添过工具结果、程序说的话的，先当厂商不收里面的什么字，换掉再问，只当一次。最后一次也换：没有花钱，算同一次（契约 D8）
      if (withhold(live)) { live.emit({ type: 'notice', text: `${trouble.why}。当它不收刚才的工具结果、程序说的话，换掉再问` }); continue; }
      // 不是它，长度又到了窗口八成的，当太长，也只当一次。写交接的也算：接在后面问的更长，它放不下才会改用文字版（契约 C6）
      if (!last && lengthOf(size) + model.maxOutput > model.window * 0.8 && !justTurned(live.entries)) trouble.kind = 'long';
    }
    if (trouble.kind === 'slept') { live.emit({ type: 'notice', text: '机器睡着了，这一次断在半路，等它醒稳了再来' }); continue; }
    const rest = last ? null : patience.next(trouble);
    if (rest === null) return { trouble };
    live.emit({ type: 'notice', text: `${trouble.why}。${(rest / 1000).toFixed(0)} 秒以后再来` });
    await pause(rest, signal);
  }
};

/** 叫之前有没有要告诉它的：后台的活完了，哪样用到八成，只剩这一次。说了就交回 true */
const prepare = (live: Live, size: Size): boolean => {
  let told = false;
  for (const job of live.place?.jobs ?? []) {
    if (job.exit === null || job.told) continue;
    live.tell(`Job ${job.id} has ended: ${job.exit}${job.left ? '; processes it started are still running' : ''}. What it printed is in ${job.file}${live.follow ? `; use the ${live.follow} tool with wait 0 to see it` : ''}.`);   // 输出和命令都不写在这里：那是材料，这是程序说的话（契约 N1）
    job.told = told = true;
  }
  const { usd, turns, minutes } = live.limits, { store } = live.world, [over] = topped(live, size);
  if (over) { live.tellLast(over); return true; }
  for (const [share, what] of [[usd && store.spent(live.root).usd / usd, `the money for this session ($${tidy(usd ?? 0)})`], [turns && store.turns(live.root) / turns, `the ${turns} replies you have`], [minutes && live.elapsed / minutes / 60_000, `the ${tidy(minutes ?? 0)} minutes you have`]] as const) {
    const text = words.NEARLY(what);
    if (share && share >= 0.8 && !live.entries.some((entry) => entry.kind === 'input' && entry.text === text)) { live.tell(text); told = true; }
  }
  return told;
};

/** 调用号一个会话里不重：和前面重了的，落盘之前改名（契约 D5）。比的是存在盘上叫什么：两个号存成同一个文件，后一份全文就盖掉前一份。文件名不分大小写，所以比的时候也不分 */
const rename = (entries: Entry[], content: Block[]): Block[] => {
  const fileOf = (id: string) => nameOf(id).toLowerCase(), used = new Set(entries.flatMap((entry) => entry.kind === 'reply' ? callsOf(entry).map(({ id }) => fileOf(id)) : []));
  return content.map((block) => {
    if (block.type !== 'tool_use') return block;
    let id = String(block.id);
    if (used.has(fileOf(id))) id = `${RENAMED}${randomBytes(12).toString('hex')}`;
    used.add(fileOf(id));
    return { ...block, id };
  });
};
/** 刚因为太长开了新的一章，还没答过 */
const justTurned = (entries: Entry[]) => { const [first, ...rest] = chapterOf(entries); return first?.kind === 'chapter' && first.because === 'full' && !rest.some(({ kind }) => kind === 'reply'); };

/** 叫一次模型。交回 null 是接着走，'full'、'model' 是该开新的一章了，别的就是收场 */
export const ask = async (live: Live): Promise<End | 'full' | 'model' | null> => {
  if (live.foreign) return 'model';
  const { entries, last, opening: { system, tools } } = live, { line } = live.line;
  if (!last && prepare(live, sizeOf(entries, { system, tools }))) return null;
  const got = await reach(live, { purpose: 'turn', system, tools, asked: () => entries, last: last !== null }, ({ content, stop, tokens }, leaked) => {
    live.add({ kind: 'reply', model: line.model, content: rename(entries, content), stop, tokens });
    const reply = entries.at(-1) as Of<'reply'>;
    if (!leaked || !spoke(reply)) return;   // 拒答的、只有思考的，本来就不送回去，里面也没有要跑的
    live.tell(words.LEAKED);
    skip(live, callsOf(reply), words.LEAKED_CALL);   // 和回复一起记：断在这里再接上的，也不会去跑
  });
  if ('reply' in got || live.stop.signal.aborted) return null;
  // 最后一次不等、不换家。厂商不收的照实说，别的都算在上限头上（契约 D8）。一批的钱也不够的一起说：只给那一样更高的，一接上又停（契约 G3）
  if (last && !('trouble' in got && got.trouble.kind === 'useless')) return { ended: 'limit', cause: last, why: `${LIMIT_WHY[last]}，最后一次也没有答成${'short' in got && got.short === 'group' ? `。${groupEnd(live, got.size).why}` : ''}` };
  if ('halted' in got) return null;                                                 // 再走一圈：到点了的就是最后一次
  if ('short' in got) return got.short === 'session' ? null : groupEnd(live, got.size);
  const { kind, cause, why } = got.trouble, end: End = kind === 'refused' ? { ended: 'refused', why } : { ended: 'vendor', cause, why };
  if (kind === 'refused' && live.collect()) return null;                            // 这时又来了话的，带上再问
  return kind === 'long' ? 'full' : last ? end : live.pass(end);
};
