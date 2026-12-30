// 流水翻成消息（契约 C3）。纯函数：同样的流水，翻出来的字节一样。
import { toolSent, type Block, type Entry, type Message, type Of, type Tokens, type ToolSpec } from '../types.ts';

const thinks = (block: Block) => block.type === 'thinking' || block.type === 'redacted_thinking';
const blank = (block: Block) => block.type === 'text' && !String(block.text).trim();
/** 回复里的字，不带思考 */
export const wordsOf = (reply: Pick<Of<'reply'>, 'content'>) => reply.content.filter((block) => block.type === 'text').map((block) => block.text as string).join('');
/** 有字或者有工具的回复才算说了什么，只有不认得的块的不算（契约 B9）。拒答的不算：留在对话里会一直被拒 */
export const spoke = (reply: Of<'reply'>) => reply.stop !== 'refusal' && reply.content.some((block) => block.type === 'tool_use' || block.type === 'text' && !blank(block));
/** 调用号重了，我们改过的（契约 D5）：这样开头，后面是随机的。不是厂商会给的样子，看得出来是改过的 */
export const RENAMED = 'renamed_';

export const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
/** 落单的半个字换掉，键里的也算：送回去，厂商会说请求不是 JSON。写成 JSON 的时候，只有落单的才写成 \ud 开头的样子 */
const paired = (json: string) => json.replace(/\\(ud[89a-f]..|.)/g, (all, { length }: string) => length > 1 ? '\ufffd' : all);
export const whole = <T>(value: T): T => JSON.parse(paired(JSON.stringify(value)));
/** 带着原文解析（第三样，类型里还没有写）。数照它写的那几个字留着：十九位的编号，变成 JavaScript 的数就是另一个了 */
const { parse, rawJSON } = JSON as unknown as { parse(json: string, look: (key: string, value: unknown, from: { source: string }) => unknown): unknown; rawJSON(text: string): unknown };
const exact = (json: string) => parse(json, (_, value, { source }) => typeof value === 'number' ? rawJSON(source) : value);
/** 工具参数的原文。解析不了的、不是对象的，交回 null（契约 D4） */
export const inputOf = (raw: string): Record<string, unknown> | null => {
  try { const input: unknown = whole(JSON.parse(raw)); return isObject(input) ? input : null; } catch { return null; }
};
/** 参数送回去的样子。解析不了的、不是对象的，交回 null，外面包一层，好叫它看见自己写了什么 */
const argsOf = (raw: string) => { try { return raw.trimStart().startsWith('{') ? exact(raw) : null; } catch { return null; } };
const nameSent = (name: unknown) => String(name ?? '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128) || '_';
/** 一条回复送回去的样子。空白的字不送，名字里不许的字换掉，不然整个请求都被退回来。哪一块送回去变了样，没有送的、改过号的也算，后面的思考就不送：
 *  Claude 拿每一块思考前面的东西去对，同一条回复里的也算，对不上的也整个退回来〔E2〕 */
const sentBack = (content: Block[]): Block[] => {
  let same = true;
  return content.flatMap((block) => {
    if (thinks(block)) return same ? [block] : [];
    if (blank(block)) { same = false; return []; }
    const used = block.type === 'tool_use', args = used ? argsOf(block.input as string) : null, was = JSON.stringify(args ? { ...block, input: args } : block);
    const now = paired(used ? JSON.stringify({ ...block, huge: undefined, name: nameSent(block.name), input: args ?? { unparsed: block.input } }) : was);
    same &&= now === was && !(used && String(block.id).startsWith(RENAMED));
    return [exact(now) as Block];
  });
};
/** huge：参数里有一个太大的数，原文已经没有了（契约 E1），是模型口记下的 */
export interface Call { id: string; name: string; raw: string; huge?: string }
/** 这条回复里叫了哪几样工具 */
export const callsOf = (reply: Of<'reply'>): Call[] => reply.content.filter((block) => block.type === 'tool_use').map((block) => ({ id: block.id as string, name: String(block.name ?? ''), raw: block.input as string, huge: block.huge as string | undefined }));

/** 这一章从哪儿开始 */
export const chapterOf = (entries: Entry[]) => entries.slice(Math.max(0, entries.findLastIndex((entry) => entry.kind === 'chapter')));

/** 厂商不收、换过了的（契约 B2），以后一条为准，位置还在原处：同一个调用的两条结果，instead 说的那一条。没有号的，是临时添在后面问的 */
export const latest = <T extends Entry>(entries: T[]): T[] => [...new Map(entries.map((entry) => [entry.kind === 'result' ? entry.call : entry.kind === 'input' && entry.instead || entry.id || entry, entry] as const)).values()];

export const toMessages = (entries: Entry[]): Message[] => {
  const messages: Message[] = [], text = (value: string): Block => ({ type: 'text', text: value.toWellFormed() });
  const user = (block: Block) => {
    const last = messages.at(-1);
    if (last?.role !== 'user') { messages.push({ role: 'user', content: [block] }); return; }
    // 工具结果在前，别的话在后
    const at = block.type === 'tool_result' ? last.content.findLastIndex((one) => one.type === 'tool_result') + 1 : last.content.length;
    last.content.splice(at, 0, block);
  };
  for (const entry of latest(chapterOf(entries))) {
    if (entry.kind === 'chapter') user(text(entry.opening));
    else if (entry.kind === 'input') user(text(entry.text));
    else if (entry.kind === 'result') user({ type: 'tool_result', tool_use_id: entry.call, content: [text(entry.text)], ...(entry.error ? { is_error: true } : {}) });
    else if (entry.kind === 'reply' && spoke(entry)) messages.push({ role: 'assistant', content: sentBack(entry.content) });
  }
  return messages;
};

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
/** 估长度，不用分词器（契约 C8）：上一次厂商报的输入（sent）和输出（said，还没有送过），和从那以后新添了多少字节，外面的框也算。
 *  没有报的不拿估的数去顶：估的少了，照最坏的占就不是最坏了（契约 G2） */
export const sizeOf = (entries: Entry[], { system, tools }: { system: string; tools: ToolSpec[] }): { sent: number; said: number; fresh: number } => {
  const read = ({ input, cacheRead, cacheWrite }: Tokens) => input + cacheRead + cacheWrite, chapter = chapterOf(entries), at = chapter.findLastIndex((entry) => entry.kind === 'reply' && read(entry.tokens) > 0);
  if (at < 0) return { sent: 0, said: 0, fresh: bytes({ system, tools: tools.map(toolSent) }) + bytes(toMessages(chapter)) };
  const reply = chapter[at] as Of<'reply'>, sent = read(reply.tokens), said = reply.tokens.output;
  if (said === 0) return { sent, said, fresh: bytes(toMessages(chapter.slice(at))) };
  // 工具参数送回去是重新写过的，有的比它说的时候长：断了的要包一层、再转义一遍。长出来的也是新添的（契约 G2）
  const grown = callsOf(reply).reduce((sum, { raw }) => sum + Math.max(0, bytes(argsOf(raw) ?? { unparsed: raw }) - Buffer.byteLength(raw)), 0);
  return { sent, said, fresh: grown + bytes(toMessages(chapter.slice(at + 1))) };
};
