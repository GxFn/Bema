// 考场的记账口。被考的每一个 Agent 都只连得上它：钥匙只有它有，模型和力度由它定死，用量由它一把尺子量，花到顶由它拦。
// 用法：node exam/proxy.ts --port 18471 --model deepseek-flash --log <文件.jsonl> --run-cap 0.5 --total-cap 20
// 模型名是 claude- 开头的，上游是 Claude 自己的接口，只收 anthropic 这一种格式；别的都是 DeepSeek。
// 地址：http://127.0.0.1:<口>/run/<这一趟的名字>/anthropic 或 …/openai，带上开这一趟时给的钥匙（ticket.ts）
// 钱只有一种算法：照价目表的全价，什么时候跑都一样。一趟的上限和总上限看的是同一个数，都在放行以前算上这一次最多能花的，放不下就不放。
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { hostname, networkInterfaces, userInfo } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { idOf } from './ticket.ts';

const { values } = parseArgs({
  options: {
    port: { type: 'string' }, model: { type: 'string' }, log: { type: 'string' },
    'run-cap': { type: 'string' }, 'total-cap': { type: 'string' }, keys: { type: 'string', default: join(userInfo().homedir, '.bema', 'env') },
    upstream: { type: 'string' },   // 只在试它自己时写：指到本机的假厂商，就不读钥匙
  },
});
const { port, model, log, keys, 'run-cap': runCap, 'total-cap': totalCap } = values;
if (!port || !model || !log || !runCap || !totalCap) throw new Error('缺参数，照开头的用法写');
/** 两家厂商。path：Messages 接口前面的那一截；bytes：几个字节算一个 token，往多里估 */
const vendors = {
  deepseek: { url: 'https://api.deepseek.com', env: 'DEEPSEEK_API_KEY', path: '/anthropic', bytes: 3 },
  claude: { url: 'https://api.anthropic.com', env: 'ANTHROPIC_API_KEY', path: '', bytes: 2 },
};
const claude = model.startsWith('claude-'), from = claude ? vendors.claude : vendors.deepseek, vendor = values.upstream ?? from.url;
const fake = /^http:\/\/127\.0\.0\.1:/.test(vendor);
if (!fake) process.loadEnvFile(keys);
const key = fake ? 'none' : process.env[from.env];
if (!key) throw new Error(`钥匙文件里没有 ${from.env}`);

/** 每百万 token 的美元，都是全价。厂商在有的时段收得便宜，这里不管。
 *  write、write1h：写进五分钟、一小时缓存的价，DeepSeek 不另收。long：整个提示超过 over 个 token 的那一次，样样乘 times */
const prices: Record<string, { miss: number; hit: number; write: number; write1h: number; out: number; long?: { over: number; times: number } }> = {
  'deepseek-v4-pro': { miss: 1.32, hit: 0.044, write: 1.32, write1h: 1.32, out: 3.96 },
  'deepseek-flash': { miss: 0.3, hit: 0.006, write: 0.3, write1h: 0.3, out: 1.2 },
  'claude-haiku-5-5': { miss: 0.1, hit: 0.01, write: 0.125, write1h: 0.2, out: 0.5, long: { over: 100_000, times: 5 } },
  'claude-sonnet-5-6': { miss: 2, hit: 0.1, write: 2.5, write1h: 4, out: 10 },
};
const price = prices[model]!;
if (!price) throw new Error(`没有 ${model} 的价`);

const effort = 'high', mostOut = 32_000;   // 五家一样：力度和一次最多输出多少，由这里写死

interface Usage { miss: number; hit: number; out: number; write: number; write1h: number }   // write、write1h：miss 里头写进五分钟、一小时缓存的那一部分
interface Call extends Usage {
  at: string; run: string; id: string; status: number; ms: number; usd: number; stop: string;
  cut: '' | 'client' | 'vendor';   // 谁先断的
  est: boolean;                    // 厂商没报全，是估的
  asked: string; effort: string; limit: number | null; agent: string; tools: number; dropped: string[];   // 它原来要的
  hid: number;                     // 发出去之前换掉了几处本机的字
}

/** 本机的字不发给厂商：家目录里的路径只留最后一节，用户名、电脑名、本机的地址换成占位的字。同样的话换出来也同样，前缀不变。
 *  用户名是个常用词（max、test）的机器上别用：代码里的同一个词也会被换掉 */
const hide = (text: string) => {
  const { homedir, username } = userInfo(), nets = Object.values(networkInterfaces()).flatMap((list) => list ?? []).filter((net) => !net.internal);
  let hid = 0;
  const swap = (found: RegExp, put: (word: string) => string) => { text = text.replace(found, (word) => { hid++; return put(word); }); };
  swap(new RegExp(`${RegExp.escape(homedir)}(/[^\\s"'\\\\:;,()<>|\`]*)?`, 'gi'), (path) => `~/.../${path.split('/').at(-1)}`);
  for (const word of [hostname(), hostname().replace(/\.local$/, '')]) swap(new RegExp(RegExp.escape(word), 'gi'), () => 'this-computer');
  swap(new RegExp(RegExp.escape(username), 'gi'), () => 'user');
  for (const word of nets.flatMap((net) => [net.address, net.mac]).filter((word) => !/^[0:]+$/.test(word))) swap(new RegExp(`(?<![\\w.:])${RegExp.escape(word)}(?![\\w:])`, 'gi'), () => 'this-address');
  return { text, hid };
};

// write、write1h 只加比没进缓存的贵出来的那一截：DeepSeek 不另收，这两项正好是零，算出来和只有三样时逐位一样
const cost = (used: Usage) => (used.miss * price.miss + used.write * (price.write - price.miss) + used.write1h * (price.write1h - price.miss) + used.hit * price.hit + used.out * price.out)
  * (price.long && used.miss + used.hit > price.long.over ? price.long.times : 1) / 1e6;
/** 这一次最多能花的：提示当成全写一小时的缓存，输出写满。分档的：正文不到 over 个字节，提示就不可能超过 over 个 token，按便宜的那一档；到了的按贵的 */
const worst = (bytes: number, out: number) => (bytes / from.bytes * price.write1h + out * price.out) * (price.long && bytes > price.long.over ? price.long.times : 1) / 1e6;
// 一趟认钥匙的指纹，不认名字：花掉的、还没结账先占着的，都记在指纹上
const spent = new Map<string, number>(), held = new Map<string, number>();
const add = (map: Map<string, number>, id: string, usd: number) => map.set(id, (map.get(id) ?? 0) + usd);
let total = 0, owed = 0;   // 所有趟合起来：花掉的、占着的
const count = (call: Call) => { add(spent, call.id, call.usd); total += call.usd; };
const logged = (): any[] => existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
for (const call of logged()) if (call.usd !== undefined) count(call);
/** 指纹 → 趟名。趟是记账口开着的时候一趟趟登记进日志的，没见过的指纹就再看一遍日志 */
const opened = new Map<string, string>();
const runOf = (id: string) => {
  if (!opened.has(id)) for (const line of logged()) if (line.opened) opened.set(line.opened, line.run);
  return opened.get(id);
};

const refuse = (response: ServerResponse, status: number, why: string) => {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ type: 'error', error: { type: { 400: 'invalid_request_error', 401: 'authentication_error', 404: 'not_found_error', 402: 'billing_error' }[status] ?? 'api_error', message: why } }));
};

/** 这一段里有多少字节是正文：字、思考、工具参数。断了没报用量的，照它估，一个 token 算两个字节 */
const words = (value: any) => {
  const one = value.delta ?? value.choices?.[0]?.delta ?? {};
  return Buffer.byteLength([one.text, one.thinking, one.partial_json, one.content, one.reasoning_content, ...(claude ? [one.signature] : []), ...(one.tool_calls ?? []).map((call: any) => call.function?.arguments)].filter((part) => typeof part === 'string').join(''));
};
/** 从回复里认出用量。两种格式都认，后来的盖掉先来的 */
const readUsage = (value: any, into: Usage & { stop: string; done: boolean }) => {
  const usage = value?.usage ?? value?.message?.usage;
  if (usage?.prompt_tokens !== undefined) {
    into.hit = usage.prompt_cache_hit_tokens ?? usage.prompt_tokens_details?.cached_tokens ?? 0;
    into.miss = usage.prompt_tokens - into.hit;
    into.out = usage.completion_tokens;
    into.done = true;
  } else if (usage) {
    // 流里开头报一次、收尾再报一次，后来的盖掉先来的。写缓存的两种分开报，没分开报的都算五分钟的
    const plain = usage.input_tokens ?? into.miss - into.write - into.write1h, wrote = usage.cache_creation_input_tokens ?? into.write + into.write1h;
    into.write1h = usage.cache_creation?.ephemeral_1h_input_tokens ?? Math.min(into.write1h, wrote);
    into.write = wrote - into.write1h;
    into.miss = plain + wrote;
    into.hit = usage.cache_read_input_tokens ?? into.hit;
    into.out = usage.output_tokens ?? into.out;
    if (value.type !== 'message_start') into.done = true;
  }
  into.stop = value?.delta?.stop_reason ?? value?.stop_reason ?? value?.choices?.[0]?.finish_reason ?? into.stop;
};

/** 只放行说话和看名单。厂商还有替人上网、替人搜索的接口和工具，放过去就能取到答案 */
const allowed = (method: string, kind: string, path: string) => (!claude || kind === 'anthropic') &&
  (method === 'GET' ? /^(\/v1)?\/models$/.test(path) : method === 'POST' && (kind === 'anthropic' ? path === '/v1/messages' : /^(\/v1)?\/chat\/completions$/.test(path)));

createServer(async (request, response) => {
  const [, run, kind, rest] = /^\/run\/([\w.-]+)\/(anthropic|openai)(\/[^?]*)/.exec(request.url ?? '') ?? [];
  if (!run || !kind || !rest) return refuse(response, 404, '地址要写成 /run/<名字>/anthropic/… 或 /run/<名字>/openai/…');
  if (!allowed(request.method ?? '', kind, rest)) {
    appendFileSync(log, `${JSON.stringify({ at: new Date().toISOString(), run, refused: `${request.method} ${rest}` })}\n`);
    return refuse(response, 404, '考场不放行这个接口');
  }
  const id = idOf(String(request.headers['x-api-key'] ?? request.headers.authorization?.replace(/^Bearer /i, '') ?? ''));
  if (runOf(id) !== run) return refuse(response, 401, `这把钥匙开的不是 ${run} 这一趟`);
  // 说到一半断线的、说的不是 JSON 的，只坏它自己这一次，别带倒整个记账口
  const chunks: Buffer[] = [];
  try { for await (const chunk of request) chunks.push(chunk as Buffer); } catch { return; }
  const raw = Buffer.concat(chunks);
  let body: any;
  try { body = raw.length > 0 ? JSON.parse(raw.toString('utf8')) : undefined; } catch { return refuse(response, 400, '正文不是 JSON'); }
  if (body !== undefined && (typeof body !== 'object' || body === null || Array.isArray(body))) return refuse(response, 400, '正文不是一个 JSON 对象');
  // 最大输出不是正数的不收：算出来不是数，占着的钱再也结不清，这一趟的上限从此拦不住
  const limit = body?.max_tokens ?? body?.max_completion_tokens ?? null;
  if (limit !== null && !(typeof limit === 'number' && limit > 0)) return refuse(response, 400, 'max_tokens 要是一个正数');
  const call: Call = {
    at: new Date().toISOString(), run, id, status: 0, ms: 0, miss: 0, hit: 0, out: 0, write: 0, write1h: 0, usd: 0, stop: '', cut: '', est: false,
    hid: 0, asked: String(body?.model ?? ''), effort: String(body?.output_config?.effort ?? body?.reasoning_effort ?? ''), limit,
    agent: String(request.headers['user-agent'] ?? '').slice(0, 80), tools: body?.tools?.length ?? 0, dropped: [],
  };
  let hold = 0;
  const started = Date.now();
  // 正文的样子不对的（tools 是个数、system 是个对象……），只坏它自己这一次
  if (body) try {
    body.model = model;
    const server = (tool: any) => tool.type !== undefined && tool.type !== null && tool.type !== 'function' && tool.type !== 'custom';
    if (body.tools?.some(server)) { call.dropped = body.tools.filter(server).map((tool: any) => String(tool.name ?? tool.type)); body.tools = body.tools.filter((tool: any) => !server(tool)); if (body.tools.length === 0) delete body.tools; }
    if (kind === 'anthropic') body.output_config = { ...body.output_config, effort }; else body.reasoning_effort = effort;
    if (claude) {
      // Claude 的接口严：思考写预算的它不收，改成由它自己定；采样的数不收。换价的、换模型的、叫厂商连外面服务的几样去掉
      if (body.thinking?.type === 'enabled') body.thinking = { type: 'adaptive', ...(body.thinking.display ? { display: body.thinking.display } : {}) };
      for (const name of ['temperature', 'top_p', 'top_k', 'inference_geo', 'service_tier', 'speed', 'fallbacks', 'mcp_servers', 'container']) if (name in body) { call.dropped.push(name); delete body[name]; }
      // 它认图、认文档，来源还能写成网址叫它自己去取；这两样的 token 也不跟着字节走，占不准。一律换成一句话
      const plain = (blocks: any): any => Array.isArray(blocks) ? blocks.map((block) => {
        if (block?.type === 'tool_result') return { ...block, content: plain(block.content) };
        if (block?.type !== 'image' && block?.type !== 'document') return block;
        call.dropped.push(block.type);
        return { type: 'text', text: `[${block.type} removed by the exam]`, ...(block.cache_control ? { cache_control: block.cache_control } : {}) };
      }) : blocks;
      for (const message of body.messages) message.content = plain(message.content);
      // 它的缓存不认 user_id：同一家的开场白趟趟一样，后一趟会读到前一趟写的。开场白最前面加一行趟名，开场白和消息上的缓存标记就各是各的前缀。
      // 标记打在工具上的挡不住（工具排在开场白前面）；现在这两家都不这样打
      body.system = [{ type: 'text', text: `[${run}]` }, ...(typeof body.system === 'string' ? [{ type: 'text', text: body.system }] : body.system ?? [])];
    }
    body.max_tokens = Math.min(call.limit ?? mostOut, mostOut);
    delete body.max_completion_tokens;
    // DeepSeek 的缓存按 user_id 隔开。一趟一个，谁也吃不到上一趟的缓存
    const user = run.replaceAll('.', '-');
    if (kind === 'anthropic') body.metadata = { ...body.metadata, user_id: user }; else body.user_id = user;
    if (body.stream && kind === 'openai') body.stream_options = { ...body.stream_options, include_usage: true };
    hold = worst(raw.length, body.max_tokens);
  } catch { return refuse(response, 400, '正文的样子不对'); }
  // 从这里的查到下面的占，中间不许有 await：不然两个同时来的，看到的是同一份余额
  if ((spent.get(id) ?? 0) + (held.get(id) ?? 0) + hold > Number(runCap)) return refuse(response, 402, `这一趟花到顶了：${runCap} 美元，放不下这一次最多能花的`);
  if (total + owed + hold > Number(totalCap)) return refuse(response, 402, `总共花到顶了：${totalCap} 美元，放不下这一次最多能花的`);
  add(held, id, hold);
  owed += hold;
  const sent = hide(body ? JSON.stringify(body) : '');
  call.hid = sent.hid;
  const used = { miss: 0, hit: 0, out: 0, write: 0, write1h: 0, stop: '', done: false };
  const stop = new AbortController();
  let gone = false, got = 0, began = false;
  // 对方先断了，不掐上游：再读两分钟，把用量读全。不然谁爱断谁就显得便宜
  response.on('close', () => { if (!response.writableFinished) { gone = true; setTimeout(() => stop.abort(), 120_000).unref(); } });
  try {
    const answer = await fetch(`${vendor}${kind === 'anthropic' ? from.path : ''}${rest}`, {
      method: request.method ?? 'POST', signal: stop.signal, ...(body ? { body: sent.text } : {}),
      headers: { 'content-type': 'application/json', ...(kind === 'anthropic' ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' } : { authorization: `Bearer ${key}` }) },
    });
    call.status = answer.status;
    const type = answer.headers.get('content-type') ?? 'application/json';
    const after = answer.headers.get('retry-after');
    if (!gone) response.writeHead(answer.status, { 'content-type': type, ...(after ? { 'retry-after': after } : {}) });
    let tail = '';
    const text = new TextDecoder();
    for await (const chunk of answer.body ?? []) {
      if (!gone) response.write(chunk);
      tail += text.decode(chunk, { stream: true });
      if (!type.includes('event-stream')) continue;
      const lines = tail.split('\n');
      tail = lines.pop() ?? '';
      for (const line of lines) {
        const data = /^data: ?(\{.*)/.exec(line)?.[1];
        if (data) { began = true; const value: any = JSON.parse(data); readUsage(value, used); got += words(value); }
      }
    }
    if (type.includes('json') && tail) readUsage(JSON.parse(tail), used);
    if (gone) call.cut = 'client';
  } catch (error) {
    call.cut = gone ? 'client' : 'vendor';
    // 流到一半断了，就让对方也看见断了；规规矩矩地收尾会让它以为说完了
    if (!response.headersSent && !gone) refuse(response, 502, `连不上厂商：${(error as Error).message}`); else response.destroy();
  }
  if (!body) { if (!call.cut) response.end(); return; }
  add(held, id, -hold);
  owed -= hold;
  if (call.status === 200 && began && !used.done) { call.est = true; if (used.miss + used.hit === 0) used.miss = Math.ceil(raw.length / from.bytes); used.out = Math.min(body.max_tokens ?? Infinity, Math.max(used.out, Math.ceil(got / 2))); }
  Object.assign(call, { ms: Date.now() - started, miss: used.miss, hit: used.hit, out: used.out, write: used.write, write1h: used.write1h, stop: used.stop, usd: cost(used) });
  count(call);
  appendFileSync(log, `${JSON.stringify(call)}\n`);
  // 账记下了再答完：对面一看到答完就去读账的，读得到这一条
  if (!call.cut) response.end();
}).listen(Number(port), '127.0.0.1', function (this: any) { console.log(`记账口开在 ${this.address().port}，模型 ${model}，一趟 ${runCap}、总共 ${totalCap} 美元`); });
