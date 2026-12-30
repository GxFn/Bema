// 外接工具（契约 L3）：本机进程，标准输入输出，一行一条 JSON-RPC。服务怎么坏，都只坏它自己的工具。
// 先照老规矩握手（2025-11-25 和更早）；不认 initialize 的，是 2026-07-28 以后的，没有握手，每次请求自己带着版本。
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { Place, Served } from '../place/index.ts';
import type { Named, Scrub, SessionSpec, Tool } from '../types.ts';
import { exactly, standard, written } from './check.ts';

const START = 30_000, CALL = 10 * 60_000;   // 等一个服务起来、等一次工具，最多多少毫秒：没有人看着，不能一直等
const LONGEST = 16;                         // 一行最多几兆，再长就当它坏了：解析的时候整个进程都停着，最费的样子（一个对象里几百万个键）每兆要一百毫秒，再长，叫停就等不到两秒内了（契约 H2）
const OLD = '2025-11-25', NEW = '2026-07-28', client = { name: 'bema', version: '0' };

/** 外接来的一样工具。from：是哪个服务的哪一样 */
export interface Lent extends Tool { from: [server: string, tool: string] }

/** 套得有没有一千层。写回 JSON 要的时间照层数的平方长：十六兆全是括号的，要四十秒 */
const deep = (line: string) => {
  let now = 0, quoted = false;
  for (let i = 0; i < line.length && now <= 1000; i++) {
    const c = line.charCodeAt(i);
    if (c === 92) i++; else if (c === 34) quoted = !quoted; else if (!quoted && (c === 91 || c === 123)) now++; else if (!quoted && (c === 93 || c === 125)) now--;
  }
  return now > 1000;
};
/** 和一个服务说话：问一句等一句，按号对上。peek：它回了不合规矩的，给人看个开头 */
const talk = (server: Served, peek: (value: unknown) => string) => {
  const waiting = new Map<number, { method: string; done(result: any): void; fail(error: Error): void }>();
  let serial = 0, held: Buffer[] = [], size = 0, meta: object | undefined, dead: Error | undefined;
  const die = (why: string) => { dead ??= new Error(why); for (const { fail } of waiting.values()) fail(dead); waiting.clear(); };
  const send = (message: object) => { server.input.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`); };
  const quit = (what: string) => { die(`it sent a line ${what}, so it was stopped`); void server.stop(); };
  const hear = (line: string) => {
    let message; try { message = JSON.parse(line); } catch { return; }   // 有的服务往标准输出里打日志
    if (message?.jsonrpc !== '2.0') return;   // 日志也有写成 JSON 的，里面碰巧也有一样的号
    if (deep(line)) { quit('nested more than 1000 levels deep'); return; }
    // 老规矩里它也能来问。只答得了它问在不在
    if (message.method !== undefined) { if (message.id !== undefined) send({ id: message.id, ...(message.method === 'ping' ? { result: {} } : { error: { code: -32601, message: 'not supported by this client' } }) }); return; }
    const one = waiting.get(message.id);
    if (!one || message.result === undefined && !message.error) return;
    const { result, error } = one.method === 'tools/call' ? exactly(line, message) : message;   // 工具表里的数照旧是数：要拿去校验
    waiting.delete(message.id);
    if (error) one.fail(new Error(written(typeof error.message === 'string' ? [error.message, ...(error.data === undefined ? [] : [JSON.stringify(error.data)])].join(': ') : JSON.stringify(error)))); else one.done(result);
  };
  server.output.on('data', (chunk: Buffer) => {
    if (dead) return;   // 停它要一会儿，那一行也许就在这时候到了头
    for (let rest: Buffer | null = chunk; rest && !dead;) {
      const at: number = rest.indexOf(10), piece: Buffer = at < 0 ? rest : rest.subarray(0, at);
      held.push(piece);
      if ((size += piece.length) > LONGEST * 2 ** 20) quit(`longer than ${LONGEST} MB`);
      else if (at >= 0) { hear(Buffer.concat(held).toString()); [held, size] = [[], 0]; }
      rest = at < 0 ? null : rest.subarray(at + 1);
    }
  });
  void server.ended.then(die);
  const ask = (method: string, params: object, ms: number, signal: AbortSignal) => new Promise<any>((done, fail) => {
    if (dead || signal.aborted) { fail(dead ?? signal.reason); return; }
    const id = ++serial, give = (why: string) => { send({ method: 'notifications/cancelled', params: { requestId: id, reason: why } }); end(); fail(new Error(why)); };
    const timer = setTimeout(() => give(`no answer in ${Math.round(ms / 1000)} seconds`), ms), halt = () => give((signal.reason as Error).message);
    const end = () => { clearTimeout(timer); signal.removeEventListener('abort', halt); waiting.delete(id); };
    waiting.set(id, { method, done: (result) => { end(); done(result); }, fail: (error) => { end(); fail(error); } });
    signal.addEventListener('abort', halt);
    send({ id, method, params: { ...params, ...(meta ? { _meta: meta } : {}) } });
  });
  /** 打招呼，拿来它的工具表 */
  const list = async (signal: AbortSignal) => {
    const due = Date.now() + START, soon = (method: string, params: object) => ask(method, params, Math.max(0, due - Date.now()), signal), listed: any[] = [];
    let refused = '';
    try {
      await soon('initialize', { protocolVersion: OLD, capabilities: {}, clientInfo: client });
      send({ method: 'notifications/initialized' });
    } catch (error) {
      if (dead || signal.aborted || Date.now() >= due) throw error;
      refused = `${(error as Error).message}; `;   // 也许说的就是为什么不行，例如执照过期了
      const key = 'io.modelcontextprotocol';
      meta = { [`${key}/protocolVersion`]: NEW, [`${key}/clientInfo`]: client, [`${key}/clientCapabilities`]: {} };
    }
    for (let cursor: unknown; ;) {
      const page = await soon('tools/list', cursor === undefined ? {} : { cursor }).catch((error: Error) => { throw new Error(refused + error.message); });
      if (!Array.isArray(page?.tools)) throw new Error(`its list of tools is not a list: ${peek(page)}`);
      listed.push(...page.tools);
      if (typeof (cursor = page.nextCursor) !== 'string' || cursor === '') return listed;   // 有的没有下一页也给个空的
    }
  };
  return { ask, list };
};

const same = (text: string, data: unknown) => { if (text === data) return true; try { return isDeepStrictEqual(exactly(text), data); } catch { return false; } };
/** 这几块字说的就是这份数据。官方的 Python 库把不是对象的包成 {"result": …}，字照原样写，一列东西一样写一块 */
const told = (parts: string[], data: any): boolean => parts.some((text) => same(text, data)) || Array.isArray(data) && data.length > 0 && data.every((one, i) => i in parts && same(parts[i]!, one))
  || typeof data === 'object' && data !== null && String(Object.keys(data)) === 'result' && told(parts, data.result);
/** 结果翻成字。看图听音不做，写明有这么一块 */
const textOf = (result: any, peek: (value: unknown) => string) => {
  if (result?.resultType !== undefined && result.resultType !== 'complete') throw new Error('the tool wants an answer from a person, and nobody is here to give it');
  const { content, structuredContent, isError } = result ?? {};
  if (!Array.isArray(content) && structuredContent === undefined) throw new Error(`the server sent back something that is not a tool result: ${peek(result)}`);
  const parts: string[] = (content ?? []).map((part: any) => part?.type === 'text' ? typeof part.text === 'string' ? part.text : JSON.stringify(part.text) : typeof part?.resource?.text === 'string' ? `${part.resource.uri}\n${part.resource.text}`
    : part?.type === 'resource_link' ? `${part.name}: ${part.uri}` : `[${[part?.type ?? 'something', part?.resource?.uri, part?.mimeType ?? part?.resource?.mimeType].filter(Boolean).join(' ')}, not shown]`);
  // 规范叫服务把数据也写成一块字，有的只写了一句话。哪一块说的都不是它，就补在后面
  if (structuredContent !== undefined && !told(parts, structuredContent)) parts.push(JSON.stringify(structuredContent));
  return { text: written(parts.join('\n')), error: isError === true };
};

/** 服务给的名字，也许不是一段字 */
const shown = (name: unknown) => `${JSON.stringify(name)}`;
/** 起几个服务，拿来它们的工具。taken：已经有的工具名。known：开会话时定下的，什么名字是哪个服务的哪一样，照它叫，里面没有的不要：换过字以后会有同名的，这次又不一定都起得来，
 *  重新起一遍名，叫到的就是另一个服务。scrub：会话自己的钥匙。起不来的、说明不合规矩的，说一声就算了 */
export const openServers = async (specs: NonNullable<SessionSpec['mcp']>, place: Place, taken: string[], known: Named[] | undefined, { redact }: Scrub, signal: AbortSignal, tell: (text: string) => void): Promise<Lent[]> => {
  // 要截短的在这里先抹（契约 B8）：截在钥匙中间的，剩下半把认不出来
  const names = new Set(taken), peek = (value: unknown) => redact(written(JSON.stringify(value) ?? 'nothing')).slice(0, 200);
  const nameOf = (server: string, tool: string) => {
    if (known) { const name = known.find(([name, from, own]) => from === server && own === tool && !names.has(name))?.[0]; if (name) names.add(name); return name; }   // 有的把一样列两遍
    const plain = `${server}_${tool}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
    for (let n = 1, name = plain; ; name = `${plain.slice(0, 127 - String(++n).length)}_${n}`) if (!names.has(name)) { names.add(name); return name; }
  };
  const found = await Promise.all(Object.entries(specs).map(async ([server, { command, args = [], env = {} }]) => {
    let served: Served | undefined;
    try {
      served = await place.serve(command, args, env, signal);
      const { ask, list } = talk(served, peek);
      return { server, ask, listed: await list(signal) };
    } catch (error) {
      void served?.stop();
      // 一整条命令都写进 command 的，系统的报错会把它原样印出来，里面常有钥匙
      tell(`外接服务 ${server} 用不了：${/\s/.test(command) && !existsSync(resolve(place.cwd, command)) ? '找不到 command 写的程序。那里只写程序，后面的参数写进 args' : (error as Error).message}`);
      return null;
    }
  }));
  // 一样工具先整个抹过再用：名字、来处要进库，名字、说明要截短。真叫它的时候用原来的名字 real。照名字排：换过字以后同名的，谁叫什么每次都一样，不看它这次先列了哪个
  const tidy = (server: string, raw: any) => {
    try { return [{ ...JSON.parse(redact(JSON.stringify(raw))), real: raw?.name }]; } catch { tell(`外接服务 ${server} 的工具 ${redact(shown(raw?.name))} 不要：说明、参数表里有一个数正好是钥匙，抹不掉`); return []; }
  };
  return found.flatMap((one) => one === null ? [] : one.listed.flatMap((raw) => tidy(one.server, raw)).sort((a, b) => shown(a.name) < shown(b.name) ? -1 : 1).flatMap(({ name: own, description, inputSchema, real }): Lent[] => {
    const { server, ask } = one;
    try {
      if (typeof own !== 'string') throw new Error('没有名字');
      standard(inputSchema);
    } catch (error) { tell(`外接服务 ${server} 的工具 ${shown(own)} 不要：${(error as Error).message}`); return []; }
    const name = nameOf(server, own);
    return name === undefined ? [] : [{
      name, from: [server, own], description: `[${server}] ${typeof description === 'string' ? description : ''}`.slice(0, 1000), input: inputSchema,
      run: async (input, { signal }) => textOf(await ask('tools/call', { name: real, arguments: input }, CALL, signal), peek),
    }];
  }));
};
