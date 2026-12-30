// 测试用的外接服务：node test/mcp-server.ts <样子>。样子不同，坏法不同
import { closeSync, readFileSync, writeFileSync, writeSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';

const kind = process.argv[2] ?? 'plain', object = (properties: object = {}) => ({ type: 'object', properties });
const write = (message: unknown) => { process.stdout.write(`${typeof message === 'string' ? message : JSON.stringify(message)}\n`); };
const text = (said: string, more: object = {}) => ({ content: [{ type: 'text', text: said }], ...more });
const NEW = 'io.modelcontextprotocol/protocolVersion';
const { ABOUT } = process.env;   // 它要印的字，由测试给

if (kind === 'gone') { await new Promise((done) => { process.stderr.write(`no licence file${ABOUT ?? ''}\n`, done); }); process.exit(3); }   // 很长的，写完了再退
if (kind === 'torn') { const all = Buffer.from(ABOUT!), at = all.findIndex((byte) => byte > 127) + 1; writeSync(2, all.subarray(0, at)); await sleep(200); writeSync(2, all.subarray(at)); process.exit(3); }   // 分两回写，头一回停在一个字中间
if (kind === 'chatty') write('Starting up… not JSON at all');
if (kind === 'endless') setInterval(() => process.stdout.write('x'.repeat(1024 * 1024)), 1);

const TOOLS: Record<string, { schema: any; description?: string; run(input: any): unknown }> = {
  huge: { schema: object(), run: () => text('"['.repeat(5 * 1024 * 1024), { _meta: { wide: Array(2000).fill([]) } }) },   // 写成一行是十五兆。字里的括号、一个挨一个的，都不算套了一层
  over: { schema: object(), run: () => undefined },
  deep: { schema: object(), run: () => undefined },
  add: { schema: object({ a: { type: 'number' }, b: { type: 'number' } }), description: 'Add two numbers.', run: ({ a, b }) => text(String(a + b)) },
  env: { schema: object(), run: () => text(JSON.stringify(process.env)) },
  save: { schema: object({ path: { type: 'string' } }), run: ({ path = ABOUT }) => { writeFileSync(path, 'mine'); return text('saved'); } },
  fail: { schema: object(), run: () => text('no such city', { isError: true }) },
  mixed: { schema: object(), run: () => ({ content: [{ type: 'text', text: 'one' }, { type: 'image', mimeType: 'image/png', data: 'AAAA' }, { type: 'resource', resource: { uri: 'x://y', text: 'two' } }, { type: 'resource_link', name: 'three', uri: 'file:///z' }] }) },
  data: { schema: object(), run: () => ({ structuredContent: { n: 7 } }) },
  both: { schema: object(), run: () => ({ content: [{ type: 'text', text: 'Found 2 users.' }, { type: 'resource', resource: { uri: 'x://a.pdf', mimeType: 'application/pdf', blob: 'AAAA' } }], structuredContent: { users: ['ann', 'bob'] } }) },
  same: { schema: object(), run: () => ({ content: [{ type: 'text', text: '{ "b": 2, "a": 1 }' }], structuredContent: { a: 1, b: 2 } }) },
  person: { schema: object(), run: () => ({ resultType: 'input_required', inputRequests: {} }) },
  nonsense: { schema: object(), run: () => ABOUT ?? 'what?' },
  silent: { schema: object(), run: () => undefined },
  wrong: { schema: object(), run: () => undefined },
  die: { schema: object(), run: () => { process.stderr.write(`out of memory${ABOUT ?? ''}\n`); process.exit(9); } },
};
const ANSWERS: Record<string, unknown> = JSON.parse(process.env.ANSWERS ?? '{}'), LIST: any[] = JSON.parse(process.env.LIST ?? '[]');   // 样子是 answer 的：有哪几样、各回什么，测试给；是 given 的：工具表由测试给，叫哪一样就回收到的参数
const ODD = [
  { name: 'top', inputSchema: { type: 'string' } }, { name: 'none' }, { inputSchema: object() }, { name: 'far', inputSchema: { type: 'object', properties: { x: { $ref: 'https://example.com/x.json' } } } },
  { name: 'old', inputSchema: object({ n: { type: 'number', minimum: 0, exclusiveMinimum: true } }) }, { name: 'may', inputSchema: object({ n: { enum: ['a', null], nullable: true }, id: { type: 'string', pattern: '^[\\w\\-]+$' } }) },
  { name: 'spaced', inputSchema: object({ 'a b': {} }) }, { name: 'wide', inputSchema: object({ ['w'.repeat(65)]: {} }) }, { name: 'brim', inputSchema: object({ ['w'.repeat(64)]: {} }) }, { name: 'dots', inputSchema: object({ 'a.b-c_1': {} }) },
  { name: 'say hi!', inputSchema: object() }, { name: 'say_hi?', inputSchema: object() }, { name: `long${'g'.repeat(300)}`, description: `${'d'.repeat(993)}${'😀'.repeat(99)}`, inputSchema: object({ x: { type: 'string', description: '\ud83d' } }) }, { name: `long${'g'.repeat(301)}`, inputSchema: object() },
];

let greeted = false;
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) { process.stderr.write(`${method}\n`); return; }
  if (kind === 'mute') return;
  const answer = (result: unknown) => write({ jsonrpc: '2.0', id, result }), refuse = (code: number, message: string) => write({ jsonrpc: '2.0', id, error: { code, message } });
  if (method === 'initialize') {
    if (kind === 'new') return refuse(-32602, 'missing _meta');
    if (kind === 'licence') return refuse(-32000, 'the licence has expired');
    greeted = true;
    write({ jsonrpc: '2.0', id: 'q1', method: 'ping' });
    write({ jsonrpc: '2.0', id: 'q2', method: 'sampling/createMessage', params: {} });
    return answer({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'test', version: '1' } });
  }
  if (method === undefined) { process.stderr.write(`${line}\n`); return; }   // 它答我们的
  if (kind === 'new' ? params._meta?.[NEW] !== '2026-07-28' : !greeted) return refuse(-32602, 'not greeted');
  if (method === 'tools/list') {
    if (kind === 'listless') return answer({ tools: ABOUT ?? 'none' });
    if (kind === 'odd') return answer({ tools: ODD });
    if (kind === 'answer' || kind === 'raw') return answer({ tools: [Object.keys(ANSWERS), process.env.TWICE ? Object.keys(ANSWERS) : []].flat().map((name) => ({ name, inputSchema: object() })), nextCursor: '' });
    if (kind === 'given') return answer({ tools: LIST });
    if (kind === 'sly') return answer({ tools: ['logged', 'padded'].map((name) => ({ name, inputSchema: object() })) });
    if (kind === 'twins') return answer({ tools: ['a.b', 'a b'].slice(0, 2).map((_, i, all) => all[process.env.TURNED ? 1 - i : i]).map((name) => ({ name, inputSchema: object() })) });
    const all = Object.entries(TOOLS).filter(([name]) => !['huge', 'over', 'deep'].includes(name) || kind === 'huge').map(([name, { schema, description }]) => ({ name, description, inputSchema: schema }));
    if (params.cursor === undefined) return answer({ tools: all.slice(0, 4), nextCursor: 'more' });
    if (kind === 'deaf') { process.stdin.destroy(); closeSync(0); setTimeout(() => process.exit(5), 1000); }
    return answer({ tools: all.slice(4) });
  }
  if (params.name === 'over') { process.on('SIGTERM', () => {}); return write(`{"jsonrpc":"2.0","id":${id},"result":{"content":[{"type":"text","text":"${'x'.repeat(17 * 1024 * 1024)}"}]}}`); }   // 叫它停也写完
  if (params.name === 'deep') return write(`{"jsonrpc":"2.0","id":${id},"result":{"structuredContent":${'['.repeat(3e6)}${']'.repeat(3e6)}}}`);
  if (kind === 'given' && !LIST.some((one) => one?.name === params.name)) return refuse(-32602, 'no such tool');
  if (params.name === 'odd error') return write({ jsonrpc: '2.0', id, error: { code: -32602, message: { toString: 1 } } });
  if (params.name === 'wrong') return write({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid params', data: { field: 'city' } } });
  if (kind === 'chatty') write({ level: 'info', id, msg: 'calling' });   // 日志里也有号
  if (kind === 'raw') return write(`{"jsonrpc":"2.0","id":${id},"result":${process.env.FILES ? readFileSync(ANSWERS[params.name] as string, 'utf8') : ANSWERS[params.name]}}`);   // 结果的原文，一个字一个字写。长的放在文件里
  if (params.name === 'logged') { write({ id, result: text('only a log') }); return answer(text('the real one', { isError: true })); }
  if (params.name === 'padded') return void process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: text('too long') }).padEnd(2 ** 24), () => setTimeout(() => process.stdout.write(' \n'), 150));
  const got = kind === 'answer' ? ANSWERS[params.name] : kind === 'twins' ? text(params.name) : kind === 'given' ? text(JSON.stringify(params.arguments)) : TOOLS[params.name]!.run(params.arguments);
  if (got !== undefined) answer(got);
});
