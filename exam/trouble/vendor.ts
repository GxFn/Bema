// 演坏事的假厂商。照一份脚本回话，不联网，不花钱；Messages 和 Chat Completions 两种格式都会说，流式和一次给完都会。
// 被考的 Agent 工具名各不相同，所以脚本里只写“跑这条命令”，由这里照请求里的工具表，找出它自己那个跑命令的工具来叫。
import { appendFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';
import { marked, openRules } from './strict.ts';

/** 模型这一次说什么、做什么 */
export type Act =
  | { say: string }
  | { think: string }
  | { finish: string }                                               // 说完了。有的 Agent 要跑一条约好的命令才算完，照它说明里写的来
  | { shell: string; id?: string; more?: Record<string, unknown> }   // 叫它自己的命令工具
  | { call: string; input: unknown; id?: string }                    // 指名叫一个工具，不存在的也行
  | { torn: string; id?: string };                                   // 叫命令工具，参数的 JSON 就是这段（残缺的）原文

/** 传的时候出什么事。字节数从第一个事件算起；小于一算比例 */
export type Trouble =
  | { status: number; headers?: Record<string, string>; body?: string }   // 不答，回一个错
  | { hangup: true }         // 连上了，一个字不回就断
  | { cutAfter: number }     // 发到一半，连接断了
  | { cutInCall: true }      // 工具参数刚发出头一段（二十四个字），连接断了
  | { endAfter: number }     // 发到一半，规规矩矩地结束
  | { errorAfter: number }   // 发到一半，流里来一个错
  | { stallAfter: number }   // 发到一半，再也不动
  | { quiet: number }        // 先只发保活的注释，这么多秒
  | { drip: number };        // 每次只发这么多字节，字会切在两段中间

export interface Turn { acts: Act[]; stop?: string; model?: string; trouble?: Trouble; tokens?: { input?: number; cached?: number; output?: number } }

/** 一次请求，两种格式翻成一个样子 */
export interface Seen {
  n: number;                 // 这一趟的第几次主请求，从 0 起；附带的请求（起标题、写摘要）不算
  at: number;                // 收到的时刻，毫秒
  format: 'anthropic' | 'openai';
  kind: 'main' | 'side';
  raw: string;               // 请求体原文
  body: any;
  text: string;              // 请求里全部的字，说明和对话都在内
  last: string;              // 它上次说话以后的消息里的字
  results: { id: string; text: string; error: boolean }[];   // 它上次说话以后带回来的工具结果，次序照原样
  tools: string[];
  first: string;             // 第一条消息里的字：认得出是哪个会话
  turn: number;              // 这一章里它已经说过几次，从 0 起。照它写的脚本不用自己记走到哪
}
/** 考完判分用的：正文不留，只留新消息的头尾。有的 Agent 一趟能叫几千次，全留着内存装不下 */
export type Asked = Pick<Seen, 'n' | 'at' | 'format' | 'kind' | 'results'> & {
  bytes: number; last: string;
  wrong: string[]; marked: boolean;   // 哪里不合规矩；缓存标记放对了没有
  trouble: Trouble | null;            // 这一次真演了什么坏事；因为不合规矩退回的不算演过
  whole: boolean;                     // 要说的都说完了：断在半路的不是，对方没等完自己断开的也不是
};
export type Script = (seen: Seen) => Turn | Promise<Turn>;

const plain = (content: any): string => typeof content === 'string' ? content
  : Array.isArray(content) ? content.map((part) => part?.text ?? part?.thinking ?? (part?.content !== undefined ? plain(part.content) : part?.input !== undefined ? JSON.stringify(part.input) : '')).join('\n') : '';

const read = (raw: string, format: Seen['format']) => {
  const body = JSON.parse(raw);
  const messages: any[] = body.messages ?? [];
  const tools: any[] = (body.tools ?? []).map((tool: any) => tool.function ? { name: tool.function.name, schema: tool.function.parameters } : { name: tool.name, schema: tool.input_schema });
  // 它上次说话以后的都算：结果后面可能还跟着外壳自己加的话
  const tail = messages.slice(messages.findLastIndex((message) => message.role === 'assistant') + 1);
  const results: Seen['results'] = format === 'anthropic'
    ? tail.flatMap((message) => Array.isArray(message.content) ? message.content : []).filter((part: any) => part.type === 'tool_result').map((part: any) => ({ id: part.tool_use_id, text: plain(part.content), error: part.is_error === true }))
    : tail.filter((message) => message.role === 'tool').map((message) => ({ id: message.tool_call_id, text: plain(message.content), error: false }));
  const calls = messages.flatMap((message) => message.tool_calls ?? []).map((call: any) => call.function?.arguments ?? '');
  // 工具结果不算，只留外壳自己的话
  const said = tail.filter((message) => message.role !== 'tool').map((message) => plain(Array.isArray(message.content) ? message.content.filter((part: any) => part.type !== 'tool_result') : message.content)).join('\n');
  return { body, tools, results, said, last: tail.map((message) => plain(message?.content)).join('\n'), text: [plain(body.system), ...messages.map((message) => plain(message.content)), ...calls].join('\n') };
};

/** 它自己那个跑命令的工具，和照它的参数表填好的参数 */
const shellTool = (tools: any[]) => tools.find((tool) => /^(bash|shell|execute_bash|run_shell_command|terminal)$/i.test(tool.name))
  ?? tools.find((tool) => tool.schema?.properties?.command);
const sample = (schema: any): unknown => {
  const types: string[] = [schema?.type, ...(schema?.anyOf ?? []).map((one: any) => one.type)].flat().filter(Boolean);
  return types.includes('null') ? null : types.includes('number') || types.includes('integer') ? 60 : types.includes('boolean') ? false : types.includes('array') ? [] : 'run';
};
const fill = (tool: any, command: string, more: Record<string, unknown> = {}) => {
  const input: Record<string, unknown> = { command };
  for (const name of tool.schema?.required ?? []) if (!(name in input)) input[name] = sample(tool.schema.properties?.[name]);
  for (const [name, value] of Object.entries(more)) if (tool.schema?.properties?.[name]) input[name] = value;
  return input;
};

interface Block { kind: 'say' | 'think' | 'call'; text: string; id: string; name: string }
let serial = 0;
const blocks = (seen: Seen, acts: Act[], tools: any[]): Block[] => acts.map((act) => {
  if ('finish' in act) {
    const command = /echo (COMPLETE_TASK\w+)/.exec(seen.text)?.[0];
    act = command ? { shell: command } : { say: act.finish };
  }
  const id = ('id' in act && act.id) || `call_${(++serial).toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  if ('say' in act) return { kind: 'say', text: act.say, id: '', name: '' };
  if ('think' in act) return { kind: 'think', text: act.think, id: '', name: '' };
  if ('call' in act) return { kind: 'call', text: JSON.stringify(act.input), id, name: act.call };
  const tool = shellTool(tools);
  if (!tool) throw new Error('工具表里没有跑命令的工具');
  return { kind: 'call', text: 'torn' in act ? act.torn : JSON.stringify(fill(tool, act.shell, act.more)), id, name: tool.name };
});

const signature = (block: Block) => `sig-${Buffer.from(block.text).toString('base64url')}`;
const pieces = (text: string) => text.match(/[\s\S]{1,24}/g) ?? [''];
const event = (value: any) => `event: ${value.type}\ndata: ${JSON.stringify(value)}\n\n`;

const answer = (seen: Seen, turn: Turn, tools: any[], stream: boolean, sent: (content: any[]) => void): string[] => {
  const made = blocks(seen, turn.acts, tools);
  const calls = made.some((block) => block.kind === 'call');
  const model = turn.model ?? seen.body.model;
  const tokens = { input: turn.tokens?.input ?? Math.ceil(seen.raw.length / 3), cached: turn.tokens?.cached ?? 0, output: turn.tokens?.output ?? made.reduce((sum, block) => sum + Math.ceil(block.text.length / 3), 8) };
  if (seen.format === 'anthropic') {
    const stop = turn.stop ?? (calls ? 'tool_use' : 'end_turn');
    const usage = { input_tokens: tokens.input - tokens.cached, cache_read_input_tokens: tokens.cached, cache_creation_input_tokens: 0, output_tokens: tokens.output };
    const head = { id: `msg_${++serial}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { ...usage, output_tokens: 1 } };
    const whole = (block: Block) => {
      if (block.kind === 'say') return { type: 'text', text: block.text };
      if (block.kind === 'think') return { type: 'thinking', thinking: block.text, signature: signature(block) };
      let input: unknown = {};
      try { input = JSON.parse(block.text); } catch { /* 一次给完的格式里放不下残缺的参数 */ }
      return { type: 'tool_use', id: block.id, name: block.name, input };
    };
    sent(made.map(whole));
    if (!stream) return [JSON.stringify({ ...head, content: made.map(whole), stop_reason: stop, usage })];
    const out = [event({ type: 'message_start', message: head })];
    made.forEach((block, index) => {
      const start = block.kind === 'say' ? { type: 'text', text: '' } : block.kind === 'think' ? { type: 'thinking', thinking: '', signature: '' } : { type: 'tool_use', id: block.id, name: block.name, input: {} };
      out.push(event({ type: 'content_block_start', index, content_block: start }));
      for (const piece of pieces(block.text)) {
        const delta = block.kind === 'say' ? { type: 'text_delta', text: piece } : block.kind === 'think' ? { type: 'thinking_delta', thinking: piece } : { type: 'input_json_delta', partial_json: piece };
        out.push(event({ type: 'content_block_delta', index, delta }));
      }
      if (block.kind === 'think') out.push(event({ type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: signature(block) } }));
      out.push(event({ type: 'content_block_stop', index }));
    });
    out.push(event({ type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage }), event({ type: 'message_stop' }));
    return out;
  }
  const names: Record<string, string> = { max_tokens: 'length', refusal: 'content_filter', end_turn: 'stop', tool_use: 'tool_calls' };
  const finish = turn.stop ? names[turn.stop] ?? turn.stop : calls ? 'tool_calls' : 'stop';
  const usage = { prompt_tokens: tokens.input, completion_tokens: tokens.output, total_tokens: tokens.input + tokens.output, prompt_cache_hit_tokens: tokens.cached, prompt_cache_miss_tokens: tokens.input - tokens.cached, prompt_tokens_details: { cached_tokens: tokens.cached } };
  const head = { id: `chat-${++serial}`, created: 1, model };
  const said = (kind: Block['kind']) => made.filter((block) => block.kind === kind).map((block) => block.text).join('') || null;
  const toolCalls = made.filter((block) => block.kind === 'call').map((block, index) => ({ index, id: block.id, type: 'function', function: { name: block.name, arguments: block.text } }));
  if (!stream) {
    const message = { role: 'assistant', content: said('say'), ...(said('think') ? { reasoning_content: said('think') } : {}), ...(toolCalls.length ? { tool_calls: toolCalls.map(({ index: _, ...call }) => call) } : {}) };
    return [JSON.stringify({ ...head, object: 'chat.completion', choices: [{ index: 0, message, finish_reason: finish, logprobs: null }], usage })];
  }
  const chunk = (delta: any, reason: string | null = null, extra = {}) => `data: ${JSON.stringify({ ...head, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: reason, logprobs: null }], ...extra })}\n\n`;
  const out = [chunk({ role: 'assistant', content: '' })];
  let index = -1;
  for (const block of made) {
    if (block.kind !== 'call') { for (const piece of pieces(block.text)) out.push(chunk(block.kind === 'say' ? { content: piece } : { reasoning_content: piece })); continue; }
    index++;
    out.push(chunk({ tool_calls: [{ index, id: block.id, type: 'function', function: { name: block.name, arguments: '' } }] }));
    for (const piece of pieces(block.text)) out.push(chunk({ tool_calls: [{ index, function: { arguments: piece } }] }));
  }
  out.push(chunk({}, finish, { usage }), 'data: [DONE]\n\n');
  return out;
};

const apiError = (format: Seen['format'], status: number, message: string) => {
  const type = { 400: 'invalid_request_error', 401: 'authentication_error', 402: 'billing_error', 403: 'permission_error', 404: 'not_found_error', 413: 'request_too_large', 429: 'rate_limit_error', 529: 'overloaded_error' }[status] ?? 'api_error';
  return JSON.stringify(format === 'anthropic' ? { type: 'error', error: { type, message } } : { error: { message, type, param: null, code: type } });
};

const send = async (response: ServerResponse, format: Seen['format'], parts: string[], stream: boolean, trouble?: Trouble) => {
  if (trouble && 'hangup' in trouble) { response.destroy(); return; }
  // 要的是一次给完：流里来的错就是一个错误码，没说完就是连接断了
  if (!stream && trouble && 'errorAfter' in trouble) trouble = { status: 529 };
  if (!stream && trouble && ('endAfter' in trouble || 'cutInCall' in trouble)) trouble = { cutAfter: 0.5 };
  if (!stream && trouble && 'cutAfter' in trouble) {
    const bytes = Buffer.from(parts.join(''));
    response.writeHead(200, { 'content-type': 'application/json', 'content-length': bytes.length });
    response.write(bytes.subarray(0, bytes.length / 2));
    await wait(50);
    response.destroy();
    return;
  }
  if (trouble && 'status' in trouble) {
    response.writeHead(trouble.status, { 'content-type': trouble.body?.startsWith('<') ? 'text/html' : 'application/json', ...trouble.headers });
    response.end(trouble.body ?? apiError(format, trouble.status, trouble.status === 529 || trouble.status === 503 ? 'Overloaded' : 'Error'));
    return;
  }
  response.writeHead(200, { 'content-type': stream ? 'text/event-stream' : 'application/json', 'cache-control': 'no-cache' });
  response.flushHeaders();
  if (trouble && 'quiet' in trouble) for (let left = trouble.quiet; left > 0 && !response.destroyed; left -= 2) { response.write(stream ? ': keep-alive\n\n' : '\n'); await wait(2000); }
  const bytes = Buffer.from(parts.join(''));
  if (trouble && 'drip' in trouble) {
    for (let at = 0; at < bytes.length && !response.destroyed; at += trouble.drip) { response.write(bytes.subarray(at, at + trouble.drip)); await wait(1); }
    response.end();
    return;
  }
  if (trouble && 'cutInCall' in trouble) {
    const first = parts.findIndex((part) => /"partial_json":"[^"]|"arguments":"[^"]/.test(part));
    for (const part of parts.slice(0, first + 1)) response.write(part);
    await wait(50);
    response.destroy();
    return;
  }
  const limit = trouble && ('cutAfter' in trouble ? trouble.cutAfter : 'endAfter' in trouble ? trouble.endAfter : 'errorAfter' in trouble ? trouble.errorAfter : 'stallAfter' in trouble ? trouble.stallAfter : undefined);
  if (!trouble || limit === undefined) {
    for (const part of parts) response.write(part);
    response.end();
    return;
  }
  // 切在两个事件中间：先发完整的若干个，余下的不发
  const target = limit < 1 ? limit * bytes.length : limit;
  let sent = 0;
  for (const part of parts) { if (sent + Buffer.byteLength(part) > target) break; response.write(part); sent += Buffer.byteLength(part); }
  await wait(50);
  if ('cutAfter' in trouble) response.destroy();
  else if ('endAfter' in trouble) response.end();
  else if ('errorAfter' in trouble) {
    response.end(format === 'anthropic' ? event({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }) : `data: ${JSON.stringify({ error: { message: 'Overloaded', type: 'overloaded_error', code: 529 } })}\n\n`);
  } // stallAfter：就这么挂着，等对方自己断
};

/** 开一个假厂商。几个会话可以连同一个，脚本照 seen.first 和 seen.turn 分得开。
 *  task    题面。给了，就替脚本认出外壳自己的附带请求（起标题、写摘要、写交接），由这里答；不给，每次请求都交给脚本
 *  strict  请求不合 Messages 的规矩就回 400，和 Claude 一样；每次回复都带一段思考，看它原样传回来没有 */
export const openVendor = async (script: Script, options: { task?: string; strict?: boolean; log?: string; port?: number } = {}) => {
  const rules = openRules();
  const asked: Asked[] = [];
  let mains = 0;
  const server = createServer(async (request: IncomingMessage, response: ServerResponse) => {
    const url = request.url ?? '';
    response.on('error', () => {});
    if (request.method !== 'POST') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(url.includes('/models') ? JSON.stringify({ object: 'list', data: ['deepseek-v4-pro', 'deepseek-flash'].map((id) => ({ id, type: 'model', object: 'model', display_name: id, created_at: '2026-01-01T00:00:00Z' })), has_more: false }) : '{}');
      return;
    }
    const chunks: Buffer[] = [];
    try { for await (const chunk of request) chunks.push(chunk as Buffer); } catch { return; }
    const raw = Buffer.concat(chunks).toString('utf8');
    if (url.includes('count_tokens')) { response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify({ input_tokens: Math.ceil(raw.length / 3) })); return; }
    const format = /chat\/completions/.test(url) ? 'openai' as const : 'anthropic' as const;
    if (format === 'anthropic' && !/\/messages/.test(url)) { response.writeHead(404); response.end('{}'); return; }
    const { body, tools, results, said, last, text } = read(raw, format);
    // 没有工具表的，或者聊了一阵以后叫它写摘要、写交接的，是外壳自己的附带请求。写交接认单占一行的 `## Goal`；对手的另认几句话。
    // 新的一章开头也带着 `## Goal`，可那时模型在这一章里还没说过话
    const turn = (body.messages ?? []).filter((message: any) => message.role === 'assistant').length;
    const side = options.task !== undefined && (!shellTool(tools) || turn > 0 && (/^## Goal\s*$/m.test(said) || !options.strict && !said.includes(options.task) && (results.length > 0 ? /detailed summary|summary of (the|this|our) conversation/i : /summar|compact|hand-?(off|over)/i).test(said.slice(-6000))));
    const one: Seen = { n: side ? -1 : mains++, at: Date.now(), format, kind: side ? 'side' : 'main', raw, body, text, last, results, tools: tools.map((tool) => tool.name), first: firstAsk(body), turn };
    const { wrong, sent } = format === 'anthropic' ? rules.check(body) : { wrong: [], sent: () => {} };
    const noted: Asked = { n: one.n, at: one.at, format, kind: one.kind, wrong, marked: format === 'anthropic' && marked(body), bytes: raw.length, last: ends(last), results: results.map((result) => ({ ...result, text: ends(result.text) })), trouble: null, whole: false };
    asked.push(noted);
    response.on('finish', () => { noted.whole = true; });
    if (options.log) appendFileSync(options.log, JSON.stringify({ n: one.n, at: one.at, kind: one.kind, format, bytes: raw.length, tools: one.tools.length, wrong, said: ends(said), results: results.map((result) => ({ ...result, text: result.text.slice(0, 400), bytes: result.text.length })) }) + '\n');
    try {
      if (options.strict && wrong.length > 0) { response.writeHead(400, { 'content-type': 'application/json' }); response.end(apiError(format, 400, `不合规矩：${wrong.join('；')}`)); return; }
      const reply = side ? { acts: [{ say: summary(one) }] } : await script(one);
      noted.trouble = reply.trouble ?? null;
      const acts = options.strict && !reply.acts.some((act) => 'think' in act) ? [{ think: `Step ${one.n}: what comes next follows from the plan.` }, ...reply.acts] : reply.acts;
      await send(response, format, reply.trouble && 'status' in reply.trouble ? [] : answer(one, { ...reply, acts }, tools, body.stream === true, sent), body.stream === true, reply.trouble);
    } catch (error) {
      console.error('假厂商自己出错：', error);
      response.destroy();
    }
  });
  await new Promise<void>((done) => server.listen(options.port ?? 0, '127.0.0.1', done));
  const port = (server.address() as { port: number }).port;
  return { port, asked, mains: () => asked.filter((one) => one.kind === 'main'), close: () => { server.closeAllConnections(); server.close(); } };
};

const ends = (text: string) => text.length <= 6000 ? text : `${text.slice(0, 3000)}\n…\n${text.slice(-3000)}`;
const firstAsk = (body: any) => plain((body.messages ?? []).find((message: any) => message.role === 'user')?.content).slice(0, 4000);
/** 摘要或者交接：它要哪几个小标题，就原样还它哪几个 */
const summary = (seen: Seen) => [`Summary of the work so far. The task, verbatim: ${seen.first}`, ...new Set(seen.last.match(/^#{1,4} .+$/gm) ?? []).values().map((head) => `${head}\nNothing beyond the plan.`), 'Nothing else is pending.'].join('\n\n');
