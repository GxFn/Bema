// 叫一次（契约 B1、B2、B6）：官方客户端、流式、不替我们重试。只有这个文件用得着官方客户端。
import Anthropic, { APIConnectionError, APIError, type ClientOptions } from '@anthropic-ai/sdk';
import { clock } from '../native.ts';
import { toolSent, type Block, type Tokens } from '../types.ts';
import type { Setup } from './config.ts';
import { readBy, type Answer, type Ask, type Trouble } from './index.ts';
import { alarm, napped } from './patience.ts';

const PINGS = 900_000;   // 只来保活的，最多等这么久

const mark = (block: Block): Block => ({ ...block, cache_control: { type: 'ephemeral' } });
const markLast = (blocks: Block[]) => blocks.map((block, i) => i === blocks.length - 1 ? mark(block) : block);

/** 请求体。缓存标记恰好两个：开场白的最后一块，最后一条用户消息的最后一块（契约 C2）。工具参数边写边发，不攒完整（契约 B1） */
const bodyOf = ({ line, system, tools, messages, maxTokens }: Ask, model: string) => ({
  model, max_tokens: maxTokens, stream: true as const,
  thinking: { type: 'adaptive' }, output_config: { effort: line.effort },
  system: markLast([{ type: 'text', text: system }]),
  ...(tools.length > 0 ? { tools: tools.map(toolSent) } : {}),
  messages: messages.map((message, i) => i === messages.length - 1 ? { role: message.role, content: markLast(message.content) } : message),
});

const OFFLINE = ['ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'ENETDOWN'];
const STATUS: Record<string, number> = { invalid_request_error: 400, authentication_error: 401, billing_error: 402, permission_error: 403, not_found_error: 404, request_too_large: 413, rate_limit_error: 429 };
const codeOf = (error: any): string => typeof error?.code === 'string' ? error.code : error?.cause ? codeOf(error.cause) : '';

/** 这个错是哪一类（契约 B2） */
const classify = (error: APIError | Error): Trouble => {
  const known = error instanceof APIError ? error : undefined, code = codeOf(error);
  const body = (known?.error as any)?.error, text = String(body?.message ?? error.message).replace(/\s+/g, ' ');
  if (known instanceof APIConnectionError || !known) {
    if (/CERT|SELF_SIGNED|UNABLE_TO_/.test(code)) return { kind: 'useless', cause: 'auth', why: `证书不对：${code}` };
    if (OFFLINE.includes(code)) return { kind: 'offline', cause: 'offline', why: `连不上网：${code}` };
    return { kind: 'busy', cause: 'busy', why: code ? `${text}（${code}）` : text };
  }
  const status = known.status ?? STATUS[known.type ?? ''] ?? 529;   // 流里来的错没有状态码，只有名字
  const header = known.headers?.get('retry-after');
  // 写成日期的，拿厂商那头的钟去减：本机的钟会不准
  const after = header ? (Number.isNaN(Number(header)) ? Date.parse(header) - (Date.parse(known.headers?.get('date') ?? '') || Date.now()) : Number(header) * 1000) : 0;
  const all = { why: `厂商回了 ${known.status ?? known.type}：${text}`, status, ...(after > 0 ? { after } : {}) };
  // 先看额度，再看太长，最后才看忙不忙。认整个词组：单认 balance，会把 load balancer 也算进去
  if (status === 402 || /spend_limit_reached$/.test(String(body?.details?.error_code)) || (status === 400 || status === 429) && /usage limits|credit balance|insufficient balance|exceeded your current quota/i.test(text)) return { ...all, kind: 'useless', cause: 'quota' };
  if (status === 413 || status === 400 && /too long|context length|context window|maximum context/i.test(text)) return { ...all, kind: 'long', cause: 'request' };
  if (status === 400 && /content filtering policy/i.test(text)) return { ...all, kind: 'refused', cause: 'request' };
  if (status === 408 || status === 409 || status === 429 || status >= 500) return { ...all, kind: known.headers?.get('x-should-retry') === 'false' ? 'useless' : 'busy', cause: 'busy' };
  return { ...all, kind: 'useless', cause: status === 401 || status === 403 ? 'auth' : 'request' };
};

const usage = (seen: any, before: Tokens): Tokens => ({
  input: seen?.input_tokens ?? before.input, cacheRead: seen?.cache_read_input_tokens ?? before.cacheRead,
  cacheWrite: seen?.cache_creation_input_tokens ?? before.cacheWrite, output: seen?.output_tokens ?? before.output,
});
/** 收到的正文：字、思考、工具参数，不算 JSON 的壳（契约 B6） */
const bodyText = ({ text, thinking, input }: Block, raw: string) => `${text ?? thinking ?? ''}${raw || (Object.keys(input ?? {}).length > 0 ? JSON.stringify(input) : '')}`;
/** 少了要紧的一块，或者还没开头就来了正文，是流坏了（契约 B2）。不认得的不算：官方说以后会加新的 */
const torn = ({ type, index, message, content_block: block, delta }: any, began: boolean) => type === 'message_start' ? !message : !began && /^(message|content_block)_/.test(type) || (type === 'content_block_start' ? !(index >= 0 && block?.type) : type === 'content_block_delta' && !delta);
/** 整个写在开头那一块里的参数，客户端已经解析过。到了 2^53 的数，原文是不是它，看不出来了：头一个记在 huge 里，照它退回（契约 E1） */
const parsed = (given: unknown): { input: string; huge?: string } => {
  let huge: string | undefined;
  const input = JSON.stringify(given ?? {}, (_, value) => { if (typeof value === 'number' && Math.abs(value) >= 2 ** 53) huge ??= String(value); return value; });
  return { input, ...(huge ? { huge } : {}) };
};
/** 一段段来的接起来，没有来的照开头那一块里写的。工具的留原文，不认得的块照接口的样子存（契约 A3） */
const whole = (block: Block, raw: string): Block => block.type === 'tool_use' ? { ...block, ...(raw ? { input: raw } : parsed(block.input)) } : raw ? { ...block, input: JSON.parse(raw) } : block;

/** 造客户端。它会把环境里 ANTHROPIC_CUSTOM_HEADERS 写的头带给每一家，里面常有别家的钥匙（契约 B8），造的时候先拿开 */
const clientOf = (options: ClientOptions) => {
  const { ANTHROPIC_CUSTOM_HEADERS: headers } = process.env;
  delete process.env.ANTHROPIC_CUSTOM_HEADERS;
  try { return new Anthropic(options); } finally { if (headers !== undefined) process.env.ANTHROPIC_CUSTOM_HEADERS = headers; }
};

/** 叫一次。signal 是我们自己要停；start 是最多排多久的队（毫秒），已经在答的不掐 */
export const attempt = async (setup: Setup, ask: Ask, how: { signal: AbortSignal; start: number; heard(type: 'text' | 'thinking', text: string): void }): Promise<Answer> => {
  const { url, key, name: model } = setup.access(ask.line.model), silence = Math.round(setup.patience.silence * 1000);
  const client = clientOf({ baseURL: url, apiKey: key, maxRetries: 0, timeout: silence, streamIdleTimeout: silence, logLevel: 'off' });
  let tokens: Tokens = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  let began = 0, told = false, done = false, stop = '', form: string | null = null, reply: Answer['reply'], trouble: Trouble | undefined;   // told：输出多少，报了没有
  const blocks: Block[] = [], raw: string[] = [];
  // 还没开始答的，看排了多久的队；开始了的，看多久没有新东西。客户端不把 ping 交出来（契约 B2）
  let since = clock.awake(), most = Math.min(how.start, PINGS);
  const slept = clock.slept(), late = alarm(() => since + most - clock.awake());
  try {
    const { data: stream, response } = await client.messages.create(bodyOf(ask, model) as unknown as Anthropic.MessageCreateParamsStreaming, { signal: AbortSignal.any([how.signal, late.signal]) }).withResponse();
    form = response.headers.get('content-type');
    for await (const event of stream as AsyncIterable<any>) {
      since = clock.awake();
      most = PINGS;
      if (!event || torn(event, began > 0)) throw new SyntaxError(`流坏了：来了一条残缺的 ${event?.type}`);
      if (event.type === 'message_start') {
        began = since;
        tokens = usage(event.message.usage, tokens);
        if (event.message.model !== model) {
          trouble = { kind: 'useless', cause: 'wrong_model', why: `要的是 ${model}，答的是 ${event.message.model}` };
          break;
        }
      } else if (event.type === 'content_block_start') {
        const block: Block = blocks[event.index] = { ...event.content_block };
        raw[event.index] = '';
        for (const type of ['text', 'thinking'] as const) if (block[type]) how.heard(type, block[type] as string);   // 有的厂商把头几个字写在这里
      } else if (event.type === 'content_block_delta') {
        const { type, ...fields } = event.delta, block = blocks[event.index];
        if (!block) throw new SyntaxError(`流坏了：第 ${event.index} 块没有开头就来了正文`);
        if (type === 'input_json_delta') raw[event.index] += fields.partial_json;
        else for (const [name, value] of Object.entries(fields)) block[name] = typeof value === 'string' && typeof block[name] === 'string' ? block[name] + value : value;
        if (type === 'text_delta') how.heard('text', fields.text);
        if (type === 'thinking_delta') how.heard('thinking', fields.thinking);
      } else if (event.type === 'message_delta') {
        stop = event.delta?.stop_reason ?? stop;
        tokens = usage(event.usage, tokens);
        told ||= event.usage?.output_tokens > 0;
      } else if (event.type === 'message_stop') { done = true; break; }   // 说完了：以后来什么都不看
    }
    if (done) reply = { stop, tokens: told ? tokens : { ...tokens, output: 0 }, content: blocks.map((block, i) => whole(block, raw[i]!)).filter(Boolean) };
    if (done && stop === 'model_context_window_exceeded') trouble = { kind: 'long', cause: 'request', why: '答到一半，窗口用完了' };
    if (!done && !trouble && !how.signal.aborted) trouble = { kind: 'busy', cause: 'busy', why: began ? '流没说完就结束了' : `厂商回了 200，里面没有一件事，写的是 ${form}` };
  } catch (error) {
    // 半截的 JSON 是流坏了；别的不认得的错是我们自己的毛病，往上抛
    if (!how.signal.aborted) {
      if (!(error instanceof Anthropic.AnthropicError || error instanceof SyntaxError)) throw error;
      trouble = classify(error);
    }
  } finally { late.stop(); }
  if (late.signal.aborted && !done && !how.signal.aborted) trouble = { kind: 'busy', cause: 'busy', why: began ? '答到一半，十五分钟里只来保活' : '排了很久的队，还没有开始答' };
  if (!done) told = false;   // 没说完就断了的，报过多少都不作数：后面也许还有
  // 开始答了，没有报全：输出照收到的正文估，两个字节算一个 token（契约 B6），不会比许它的还多。输入没有报的，叫的人来估
  if (began && !told) tokens.output = Math.max(tokens.output, Math.min(ask.maxTokens, Math.ceil(blocks.reduce((sum, block, i) => sum + Buffer.byteLength(bodyText(block, raw[i]!)), 0) / 2)));
  const spent = { tokens, estimated: began > 0 && !(told && readBy(tokens) > 0) };
  if (trouble) {
    if ((trouble.kind === 'busy' || trouble.kind === 'offline') && napped(slept)) trouble.kind = 'slept';
    trouble.why = setup.redact(trouble.why).slice(0, 500);   // 先抹再截：截在钥匙中间的，剩下半把认不出来
    if (began) trouble.began = began;
    return { ...spent, trouble };
  }
  return { ...spent, ...(reply ? { reply } : {}) };
};
