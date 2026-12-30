// 记账口：发出去的话里不带本机的字；上限在放行以前就算上这一次；账跟着钥匙走；力度写死。node --test exam/proxy.test.ts
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { hostname, networkInterfaces, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { WORK, folder, proxyOn, put, rows, script, vendorOn } from './testing.ts';
import { openRun } from './ticket.ts';
import { openVendor } from './trouble/vendor.ts';

const { homedir, username } = userInfo(), nets = Object.values(networkInterfaces()).flatMap((list) => list ?? []).filter((net) => !net.internal);
const words = [homedir, username, hostname(), ...nets.flatMap((net) => [net.address, net.mac])].filter((word) => !/^[0:]+$/.test(word));

test('用户名、家目录、电脑名、本机的地址一样都不发出去；别的一个字不改，同样的话换出来也同样', async () => {
  const got: string[] = [], vendor = await openVendor((seen) => { got.push(seen.raw); return { acts: [{ say: 'ok' }] }; });
  const dir = mkdtempSync(join(tmpdir(), 'exam-proxy-')), log = join(dir, 'calls.jsonl');
  const proxy = spawn(process.execPath, [join(import.meta.dirname, 'proxy.ts'), '--port', '0', '--model', 'deepseek-flash', '--log', log, '--run-cap', '1', '--total-cap', '1', '--upstream', `http://127.0.0.1:${vendor.port}`], { stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    const port = /开在 (\d+)/.exec(String((await once(proxy.stdout, 'data'))[0]))![1];
    const loud = `drwxr-xr-x 3 ${username} staff\n${homedir}/a/b.js:12 "${homedir}/Library/x y" file://${homedir}/c\nLinux ${hostname()} 6.1\n${words.join(' | ')}\n${hostname().toUpperCase()}`, plain = 'src/index.ts:3 “照旧” 203.0.113.7 00:00:00:00:00:00 \\n';
    const body = { model: 'm', max_tokens: 100, messages: [{ role: 'user', content: `${loud}\n${plain}` }] }, { key } = openRun(log, 'r');
    for (const path of ['anthropic/v1/messages', 'anthropic/v1/messages', 'openai/chat/completions']) assert.equal((await fetch(`http://127.0.0.1:${port}/run/r/${path}`, { method: 'POST', headers: { 'x-api-key': key }, body: JSON.stringify(body) })).status, 200);
    assert.equal(got.length, 3);
    assert.equal(got[0], got[1]);
    for (const raw of got) {
      for (const word of words) assert.ok(!raw.toLowerCase().includes(word.toLowerCase()), '还带着本机的字');
      const said: string = JSON.parse(raw).messages[0].content;
      assert.ok(said.endsWith(plain) && said.includes('drwxr-xr-x 3 user staff\n~/.../b.js:12 "~/.../x y" file://~/.../c\nLinux this-computer 6.1\n'), said);
    }
    const calls = rows(log).filter((row) => row.hid !== undefined);
    assert.equal(calls.length, 3);
    for (const { hid } of calls) assert.ok(hid >= words.length);
  } finally { proxy.kill(); vendor.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('正文不是对象的、最大输出不是正数的、工具不是一张单子的，当场退回，记账口照常开着', async () => {
  const vendor = await openVendor(() => ({ acts: [{ say: 'ok' }] }));
  const dir = mkdtempSync(join(tmpdir(), 'exam-proxy-')), log = join(dir, 'calls.jsonl');
  const proxy = spawn(process.execPath, [join(import.meta.dirname, 'proxy.ts'), '--port', '0', '--model', 'deepseek-flash', '--log', log, '--run-cap', '1', '--total-cap', '1', '--upstream', `http://127.0.0.1:${vendor.port}`], { stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    const port = /开在 (\d+)/.exec(String((await once(proxy.stdout, 'data'))[0]))![1];
    const { key } = openRun(log, 'r');
    const post = async (body: string) => (await fetch(`http://127.0.0.1:${port}/run/r/anthropic/v1/messages`, { method: 'POST', headers: { 'x-api-key': key }, body })).status;
    const good = { model: 'm', max_tokens: 100, messages: [{ role: 'user', content: 'hi' }] };
    for (const bad of ['"abc"', '123', 'true', 'null', '[]']) assert.equal(await post(bad), 400, bad);
    for (const most of ['abc', {}, 0, -5, '100']) assert.equal(await post(JSON.stringify({ ...good, max_tokens: most })), 400, JSON.stringify(most));
    assert.equal(await post(JSON.stringify({ ...good, tools: 5 })), 400);
    assert.equal(await post(JSON.stringify(good)), 200);
  } finally { proxy.kill(); vendor.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('一趟的上限、总共的上限，放行以前都把这一次最多能花的算进去；别的趟还没结账的也算', async (t) => {
  const big = await vendorOn(t, () => ({ acts: [{ say: 'ok' }], tokens: { input: 1000, output: 32_000 } }));
  for (const caps of [{ run: 0.01 }, { total: 0.01 }]) {
    const proxy = await proxyOn(t, big.port, caps);
    assert.equal(await proxy.post(openRun(proxy.log, 'r').key, 'r'), 402, JSON.stringify(caps));
  }
  assert.equal(big.asked.length, 0);
  // 头一趟还在上游等着，第二趟来问：两趟加起来放不下
  const gate = Promise.withResolvers<void>(), arrived = Promise.withResolvers<void>();
  const slow = await vendorOn(t, async (seen) => { if (seen.n === 0) { arrived.resolve(); await gate.promise; } return { acts: [{ say: 'ok' }], tokens: { input: 1000, output: 16_000 } }; });
  // 一次占 0.0192 多一点，两次 0.0384：先放行的那一次少占一点，第二趟就放进去了
  const ask = { max_tokens: 16_000 };
  const proxy = await proxyOn(t, slow.port, { total: 0.038 }), one = openRun(proxy.log, 'one').key, two = openRun(proxy.log, 'two').key;
  const first = proxy.post(one, 'one', ask);
  try { await arrived.promise; assert.equal(await proxy.post(two, 'two', ask), 402); } finally { gate.resolve(); }
  assert.equal(await first, 200);
  assert.equal(slow.asked.length, 1);
});

test('一趟的上限和总上限看的是同一个数，照全价：花过一次以后，两样在同一处拦、同一处放', async (t) => {
  // 头一次花 1000 × 0.3 + 32,000 × 1.2，每百万，是 0.0387；第二次最多能花 0.0384 多一点。合起来 0.0771
  const vendor = await vendorOn(t, () => ({ acts: [{ say: 'ok' }], tokens: { input: 1000, output: 32_000 } }));
  for (const [caps, second] of [[{ run: 0.076 }, 402], [{ total: 0.076 }, 402], [{ run: 0.078 }, 200], [{ total: 0.078 }, 200]] as const) {
    const proxy = await proxyOn(t, vendor.port, caps), { key } = openRun(proxy.log, 'r');
    assert.deepEqual([await proxy.post(key, 'r'), await proxy.post(key, 'r')], [200, second], JSON.stringify(caps));
    assert.equal(proxy.calls()[0].usd.toFixed(6), '0.038700');
  }
});

test('账跟着开这一趟时给的钥匙走：换个名字、拿没登记过的钥匙来问，都不放行', async (t) => {
  const vendor = await vendorOn(t, () => ({ acts: [{ say: 'ok' }], tokens: { input: 1000, output: 32_000 } }));
  const proxy = await proxyOn(t, vendor.port, { run: 0.05 }), a = openRun(proxy.log, 'a').key;
  openRun(proxy.log, 'b');
  assert.deepEqual([await proxy.post(a, 'a'), await proxy.post(a, 'a'), await proxy.post(a, 'b'), await proxy.post(a, 'c'), await proxy.post('not-a-key', 'b')], [200, 402, 401, 401, 401]);
  assert.equal(vendor.asked.length, 1);
});

test('同一个名字再开一趟，账从零算起，不占旧的额度', async (t) => {
  const vendor = await vendorOn(t, () => ({ acts: [{ say: 'ok' }] }));
  const proxy = await proxyOn(t, vendor.port, { run: 0.0003, history: [{ run: 'r', miss: 1000, hit: 0, out: 0, usd: 0.0003 }] });
  assert.equal(await proxy.post(openRun(proxy.log, 'r').key, 'r', { max_tokens: 1 }), 200);
});

test('同一个名字再开一趟，成绩里没有旧的账', async (t) => {
  const vendor = await vendorOn(t, () => ({ acts: [{ say: 'ok' }] })), proxy = await proxyOn(t, vendor.port, { history: [{ run: 'r', miss: 1000, hit: 0, out: 0, usd: 0.0003 }] });
  // 步数是负的，它一次也不问就退出
  const base = folder(t), copy = folder(t);
  const result = JSON.parse((await script('rivals/run.mjs', ['ours', copy, put(join(base, 'task.md'), 'Say ok.'), 'r'], { PORT: proxy.port, CALLS: proxy.log, RUNS: join(base, 'runs'), RIVALS: folder(t), STEPS: '-1' })).split('\n').at(-1)!);
  assert.deepEqual([result.calls, result.usd, vendor.asked.length], [0, 0, 0]);
});

test('流里的 data: 后面不带空格，照样记账', async (t) => {
  const server = createServer((request, response) => { request.resume(); response.writeHead(200, { 'content-type': 'text/event-stream' }); response.end('data:{"usage":{"prompt_tokens":1000,"completion_tokens":100}}\r\n\r\n'); });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  t.after(() => server.close());
  const proxy = await proxyOn(t, (server.address() as AddressInfo).port);
  assert.equal(await proxy.post(openRun(proxy.log, 'r').key, 'r', { stream: true }, 'openai/chat/completions'), 200);
  assert.deepEqual(proxy.calls().map(({ miss, out }) => [miss, out]), [[1000, 100]]);
});

test('力度一律是 high：带不带工具、开不开思考、哪种格式，都一样', async (t) => {
  const efforts: string[] = [], vendor = await vendorOn(t, ({ body }) => { efforts.push(body.reasoning_effort ?? body.output_config?.effort); return { acts: [{ say: 'ok' }] }; });
  const proxy = await proxyOn(t, vendor.port), { key } = openRun(proxy.log, 'r'), low = { output_config: { effort: 'low' } }, tools = [{ name: 'x', input_schema: { type: 'object' } }];
  await proxy.post(key, 'r', { reasoning_effort: 'low' }, 'openai/chat/completions');
  for (const more of [low, { ...low, tools }, { ...low, tools, thinking: { type: 'disabled' } }]) await proxy.post(key, 'r', more);
  assert.deepEqual(efforts, ['high', 'high', 'high', 'high']);
});

test('起一趟的那个程序自己登记、自己给钥匙：真跑一趟，问了几次、花了多少都记在它名下', async (t) => {
  const vendor = await vendorOn(t, () => ({ acts: [{ say: 'ok' }] }), { strict: true }), proxy = await proxyOn(t, vendor.port);
  const base = folder(t, WORK), copy = folder(t, WORK);
  const result = JSON.parse((await script('rivals/run.mjs', ['ours', copy, put(join(base, 'task.md'), 'Say ok.'), 'r'], { PORT: proxy.port, CALLS: proxy.log, RUNS: join(base, 'runs'), RIVALS: folder(t) })).split('\n').at(-1)!);
  assert.deepEqual([result.ended, result.calls, proxy.calls().map(({ run }) => run)], ['done', 1, ['r']]);
});

/** 照 Claude 的样子回话的上游：记下每次问的地址、请求头、正文。reply 是一个对象就整段回、当用量报；是一串事件就照流回 */
const claudeOn = async (t: TestContext, reply: object | object[] = { input_tokens: 10, output_tokens: 1 }) => {
  const asked: { url: string; headers: IncomingHttpHeaders; body: any }[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    asked.push({ url: request.url ?? '', headers: request.headers, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
    response.writeHead(200, { 'content-type': Array.isArray(reply) ? 'text/event-stream' : 'application/json' });
    response.end(Array.isArray(reply) ? reply.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')
      : JSON.stringify({ type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: reply }));
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  t.after(() => server.close());
  return { port: (server.address() as AddressInfo).port, asked };
};
// 1000 没进缓存的，2000 写五分钟缓存的，1000 写一小时缓存的，20000 读缓存的，500 输出
const mixed = { input_tokens: 1000, cache_read_input_tokens: 20_000, cache_creation_input_tokens: 3000, cache_creation: { ephemeral_5m_input_tokens: 2000, ephemeral_1h_input_tokens: 1000 }, output_tokens: 500 };

test('模型是 Claude 的：问的是它自己的 /v1/messages，只收 anthropic 这一种格式；写缓存的两种各按各的价', async (t) => {
  const up = await claudeOn(t, mixed), proxy = await proxyOn(t, up.port, { model: 'claude-haiku-5-5' }), { key } = openRun(proxy.log, 'r');
  assert.deepEqual([await proxy.post(key, 'r'), await proxy.post(key, 'r', {}, 'openai/chat/completions')], [200, 404]);
  assert.deepEqual(up.asked.map(({ url, headers, body }) => [url, headers['anthropic-version'], body.model]), [['/v1/messages', '2023-06-01', 'claude-haiku-5-5']]);
  // 各乘各的价 0.1、0.125、0.2、0.01、0.5，合起来每百万 1000 美元
  assert.deepEqual(proxy.calls().map(({ miss, hit, write, write1h, out, usd }) => [miss, hit, write, write1h, out, usd.toFixed(9)]), [[4000, 20_000, 2000, 1000, 500, '0.001000000']]);
});

test('Claude 的价：Haiku 5.5 整个提示超过十万 token 的那一次样样五倍，正好十万的不算；Sonnet 5.6 不分档', async (t) => {
  const cases = [['claude-haiku-5-5', { input_tokens: 80_000, cache_read_input_tokens: 20_000, output_tokens: 100 }, '0.008250'], ['claude-haiku-5-5', { input_tokens: 80_001, cache_read_input_tokens: 20_000, output_tokens: 100 }, '0.041251'], ['claude-sonnet-5-6', mixed, '0.018000']] as const;
  for (const [model, usage, want] of cases) {
    const up = await claudeOn(t, usage), proxy = await proxyOn(t, up.port, { model });
    assert.equal(await proxy.post(openRun(proxy.log, 'r').key, 'r'), 200);
    assert.deepEqual(proxy.calls().map(({ usd }) => usd.toFixed(6)), [want]);
  }
});

test('Claude 的流：开头报一次、收尾再报一次，合起来不多不少；断了没报全的，签名也当字数', async (t) => {
  const start = { type: 'message_start', message: { usage: { ...mixed, output_tokens: 1 } } }, said = { type: 'content_block_delta', delta: { type: 'text_delta', text: 'ok' } };
  const ends = [{ output_tokens: 500 }, { input_tokens: 1000, cache_read_input_tokens: 20_000, cache_creation_input_tokens: 3000, output_tokens: 500 }];
  for (const usage of ends) {
    const up = await claudeOn(t, [start, said, { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage }]), proxy = await proxyOn(t, up.port, { model: 'claude-haiku-5-5' });
    await proxy.post(openRun(proxy.log, 'r').key, 'r', { stream: true });
    assert.deepEqual(proxy.calls().map(({ miss, hit, write, write1h, out, est, stop }) => [miss, hit, write, write1h, out, est, stop]), [[4000, 20_000, 2000, 1000, 500, false, 'end_turn']], JSON.stringify(usage));
  }
  // 它默认不回思考的字，只在那一块末尾回一段签名。四千个字节当两千个 token
  const up = await claudeOn(t, [start, { type: 'content_block_delta', delta: { type: 'signature_delta', signature: 'A'.repeat(4000) } }]), proxy = await proxyOn(t, up.port, { model: 'claude-haiku-5-5' });
  await proxy.post(openRun(proxy.log, 'r').key, 'r', { stream: true });
  assert.deepEqual(proxy.calls().map(({ miss, out, est }) => [miss, out, est]), [[4000, 2000, true]]);
});

test('Claude 的上限：放行以前把提示当成全写一小时的缓存、两个字节一个 token，输出写满；正文不到十万字节的按便宜的那一档，到了的按贵的', async (t) => {
  // 六万字节：30,000 × 0.2 + 32,000 × 0.5，每百万 22,000 美元，占 0.0220。十五万字节：（75,000 × 0.2 + 32,000 × 0.5）× 5，占 0.1550
  for (const [bytes, run, status] of [[60_000, 0.0215, 402], [60_000, 0.0225, 200], [150_000, 0.15, 402], [150_000, 0.16, 200]] as const) {
    const up = await claudeOn(t), proxy = await proxyOn(t, up.port, { model: 'claude-haiku-5-5', run });
    assert.equal(await proxy.post(openRun(proxy.log, 'r').key, 'r', { messages: [{ role: 'user', content: 'x'.repeat(bytes) }] }), status, `${bytes} ${run}`);
    assert.equal(up.asked.length, status === 200 ? 1 : 0);
  }
});

test('发给 Claude 的正文：思考写预算的改成由它自己定，关着的照旧关着；采样的数、换价换模型的、叫它连外面的几样都去掉，去掉了哪几样记在账上；开场白前面加一行趟名', async (t) => {
  const up = await claudeOn(t), proxy = await proxyOn(t, up.port, { model: 'claude-haiku-5-5' }), { key } = openRun(proxy.log, 'r');
  const extra = { temperature: 0, top_p: 0.9, top_k: 5, inference_geo: 'us', service_tier: 'auto', speed: 'fast', fallbacks: [{ model: 'claude-sonnet-5-6' }], mcp_servers: [{ type: 'url', url: 'https://example.com/mcp', name: 'x' }], container: 'c' };
  await proxy.post(key, 'r', { ...extra, thinking: { type: 'enabled', budget_tokens: 2000, display: 'summarized' }, output_config: { effort: 'low' } });
  await proxy.post(key, 'r', { thinking: { type: 'disabled' }, system: 'S' });
  await proxy.post(key, 'r', { system: [{ type: 'text', text: 'S', cache_control: { type: 'ephemeral' } }] });
  const [first, second, third] = up.asked.map(({ body }) => body);
  assert.deepEqual([first.thinking, first.output_config, second.thinking], [{ type: 'adaptive', display: 'summarized' }, { effort: 'high' }, { type: 'disabled' }]);
  // 开场白最前面多一行趟名：Claude 的缓存不按趟隔开，靠它把前缀错开
  const name = { type: 'text', text: '[r]' };
  assert.deepEqual([first.system, second.system, third.system], [[name], [name, { type: 'text', text: 'S' }], [name, { type: 'text', text: 'S', cache_control: { type: 'ephemeral' } }]]);
  for (const name of Object.keys(extra)) assert.ok(!(name in first), name);
  assert.deepEqual(proxy.calls().map(({ dropped }) => dropped), [Object.keys(extra), [], []]);
});

test('发给 Claude 的图和文档一律换成一句话，来源写成网址的、夹在工具结果里的也一样，缓存标记留着；工具参数里长得像的不动', async (t) => {
  const up = await claudeOn(t), proxy = await proxyOn(t, up.port, { model: 'claude-haiku-5-5' }), { key } = openRun(proxy.log, 'r');
  const remote = { type: 'url', url: 'https://example.com/a.png' }, mark = { cache_control: { type: 'ephemeral' } };
  const call = { type: 'tool_use', id: 't', name: 'fetch', input: { type: 'image', source: remote } };
  const messages = [
    { role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AA==' } }, { type: 'image', source: remote, ...mark }] },
    { role: 'assistant', content: [call] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: [{ type: 'document', source: remote }, { type: 'text', text: 'done' }] }] },
    { role: 'user', content: 'plain words' },
  ];
  assert.equal(await proxy.post(key, 'r', { messages }), 200);
  const gone = (type: string) => ({ type: 'text', text: `[${type} removed by the exam]` });
  assert.deepEqual(up.asked[0]!.body.messages, [
    { role: 'user', content: [{ type: 'text', text: 'look' }, gone('image'), { ...gone('image'), ...mark }] },
    { role: 'assistant', content: [call] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: [gone('document'), { type: 'text', text: 'done' }] }] },
    { role: 'user', content: 'plain words' },
  ]);
  assert.deepEqual(proxy.calls().map(({ dropped }) => dropped), [['image', 'image', 'document']]);
});

test('发给 Claude 的正文样子不对的，当场退回，记账口照常开着', async (t) => {
  const up = await claudeOn(t), proxy = await proxyOn(t, up.port, { model: 'claude-haiku-5-5' }), { key } = openRun(proxy.log, 'r');
  for (const bad of [{ system: 5 }, { system: { type: 'text', text: 'x' } }, { tools: 5 }, { messages: 5 }]) assert.equal(await proxy.post(key, 'r', bad), 400, JSON.stringify(bad));
  assert.deepEqual([await proxy.post(key, 'r'), up.asked.length], [200, 1]);
});

test('模型换成 Claude 的：我们自己的照样跑得完；没配过的三家当场报明白，一次也不问', async (t) => {
  const vendor = await vendorOn(t, () => ({ acts: [{ say: 'ok' }] }), { strict: true }), proxy = await proxyOn(t, vendor.port, { model: 'claude-haiku-5-5' });
  const base = folder(t, WORK), copy = folder(t, WORK), task = put(join(base, 'task.md'), 'Say ok.');
  const env = { PORT: proxy.port, CALLS: proxy.log, RUNS: join(base, 'runs'), RIVALS: folder(t), MODEL: 'claude-haiku-5-5' };
  const result = JSON.parse((await script('rivals/run.mjs', ['ours', copy, task, 'r'], env)).split('\n').at(-1)!);
  assert.deepEqual([result.ended, result.calls], ['done', 1]);
  for (const rival of ['mini', 'opencode', 'pi']) await assert.rejects(script('rivals/run.mjs', [rival, copy, task, rival], env), /还没有配到 Claude 上/);
  assert.equal(vendor.asked.length, 1);
});
