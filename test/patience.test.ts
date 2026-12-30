// 等得起（契约 B2、B3）：哪个错算哪一类，等多久，什么时候换下一行；路由是数据，力度总是明写（契约 J1、J3）。
import assert from 'node:assert/strict';
import dns from 'node:dns';
import { writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import type { Config, Entry } from '../src/index.ts';
import { clock } from '../src/native.ts';
import { attempt, loadConfig, Patience, type Trouble } from '../src/vendor/index.ts';
import { configOf, folder, head, MODEL, only, play, rawVendor, say, sh, SPARE, stage, tail, usd, vendorOf, words, type Seen, type Turn } from './help.ts';

const NOTE = '## Goal\nFinish it.\n## Findings\nNone.\n## Changes\nNone.\n## Unfinished\nThe rest.\n## Next\nGo on.';
const wanted = (seen: Seen) => /Write the handover for this work/.test(seen.last), opened = (entries: Entry[]) => only(entries, 'chapter').map(({ because }) => because);
/** 回一个错，正文照接口的样子写 */
const fail = (status: number, message = 'Error', headers: Record<string, string> = {}, more: object = {}): Turn => ({ acts: [], trouble: { status, headers, body: JSON.stringify({ type: 'error', error: { type: 'some_error', message, ...more } }) } });
const small = (window: number, maxOutput: number): Partial<Config> => ({ models: { [MODEL]: { vendor: 'fake', window, maxOutput, compactAt: window, usd } } });
const pair: Partial<Config> = { routes: { main: [{ model: MODEL, effort: 'high' }, { model: SPARE, effort: 'high' }] } };
/** 只叫一次 */
const once = (config: Config, how: { signal?: AbortSignal; start?: number } = {}) => attempt(loadConfig(config), { line: { model: MODEL, effort: 'high' }, system: 'x', tools: [], messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi.' }] }], maxTokens: 1000 }, { signal: new AbortController().signal, start: 10_000, heard: () => {}, ...how });
const kindOf = ({ trouble }: { trouble?: Trouble }) => trouble && `${trouble.kind} ${trouble.cause}`;
/** 名字查得到查不到，由 codes 说了算：给一个码就是那个错，不给就是本机。别的照旧 */
const names = (t: TestContext, code: (host: string) => string | undefined) => {
  const real = dns.lookup;
  t.mock.method(dns, 'lookup', ((host: string, options: any, done: any) => {
    if (!host.endsWith('.test')) return real(host, options, done);
    const why = code(host);
    if (why) done(Object.assign(new Error(`getaddrinfo ${why} ${host}`), { code: why })); else options.all ? done(null, [{ address: '127.0.0.1', family: 4 }]) : done(null, '127.0.0.1', 4);
  }) as any);
};

test('B2 厂商回的错，一样一样归类，写哪个 cause；先看额度，再看太长，最后才看忙不忙；厂商的原文留着', async (t) => {
  const no = { 'x-should-retry': 'false' }, spend = { details: { error_code: 'workspace_spend_limit_reached' } }, both = 'The load balancer has insufficient capacity, balance the load';
  const cases: [string, Turn][] = [
    ...[408, 409, 429, 500, 502, 503, 504, 529].map((status): [string, Turn] => ['busy busy', fail(status)]),
    ...[429, 503].map((status): [string, Turn] => ['busy busy', fail(status, both)]), ['busy busy', fail(429, 'Your request waited too long')], ['busy busy', fail(500, 'Cannot read your usage limits')],
    ['long request', fail(413)], ['long request', fail(413, 'x', no)], ...['Prompt is too long: 9 > 8', 'exceeds the context length', 'over the context window', 'the maximum context is 8'].map((text): [string, Turn] => ['long request', fail(400, text, no)]),
    ['useless quota', fail(402)], ['useless quota', fail(403, 'x', {}, spend)], ['useless quota', fail(429, 'x', {}, spend)], ['useless quota', fail(400, 'Your credit balance is too low and the prompt is too long')],
    ...[400, 429].flatMap((status) => ['You have reached your usage limits', 'Your credit balance is too low', 'Insufficient Balance', 'You exceeded your current quota'].map((text): [string, Turn] => ['useless quota', fail(status, text)])),
    ['useless busy', fail(429, 'x', no)], ['useless busy', fail(529, 'x', no)],
    ['useless auth', fail(401)], ['useless auth', fail(403)], ...[400, 404, 405, 422].map((status): [string, Turn] => ['useless request', fail(status)]),
  ];
  const { config } = await vendorOf(t, cases.map(([, turn]) => turn));
  for (const [due, turn] of cases) {
    const got = await once(config), { status, body } = turn.trouble as { status: number; body: string };
    assert.equal(kindOf(got), due, `${status} ${body}`);
    assert.ok(got.trouble!.why.includes(JSON.parse(body).error.message) && got.trouble!.why.includes(String(status)), got.trouble!.why);
  }
});

test('B2 流里来的错、连接被拒、被断、流断了、没等到 message_stop 就结束、正文是一页网页，都算忙', async (t) => {
  const started = [head({ input_tokens: 9, output_tokens: 1 }), ...words(0, 'Half of')];
  for (const [type, due] of [['overloaded_error', 'busy busy'], ['api_error', 'busy busy'], ['timeout_error', 'busy busy'], ['rate_limit_error', 'busy busy'], ['invalid_request_error', 'useless request']] as const)
    for (const before of [[], started]) assert.equal(kindOf(await once((await rawVendor(t, () => [...before, { type: 'error', error: { type, message: 'x' } }])).config)), due, type);
  const gone = await rawVendor(t, () => []), closed = createServer().listen(0, '127.0.0.1'), { port } = await new Promise<AddressInfo>((done) => closed.once('listening', () => done(closed.address() as AddressInfo)));
  await new Promise((done) => closed.close(done));
  assert.equal(kindOf(await once(configOf(port))), 'busy busy', '连接被拒');
  assert.equal(kindOf(await once(gone.config)), 'busy busy', '一个事件都没有就结束了');
  const text = 'A long story about a small agent. '.repeat(20), { config } = await vendorOf(t, [{ ...say(text), trouble: { hangup: true } }, { ...say(text), trouble: { cutAfter: 0.5 } }, { ...say(text), trouble: { endAfter: 0.5 } }, { acts: [], trouble: { status: 502, body: '<html>Bad gateway</html>' } }]);
  for (const why of [/./, /./, /没说完/, /502/]) { const got = await once(config); assert.equal(kindOf(got), 'busy busy'); assert.match(got.trouble!.why, why); }
});

test('B2 断网的五种码算断网；证书不对的，重来也没用，是 auth；别的码都是忙', async (t) => {
  let code = '';
  names(t, () => code);
  const config = configOf(1);
  config.vendors.fake!.url = 'http://vendor.test:80';
  const cases = { 'offline offline': ['ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'ENETDOWN'], 'useless auth': ['DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'CERT_HAS_EXPIRED', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'ERR_TLS_CERT_ALTNAME_INVALID'], 'busy busy': ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE'] };
  for (const [due, codes] of Object.entries(cases)) for (code of codes) {
    const got = await once(config);
    assert.equal(kindOf(got), due, code);
    if (due !== 'busy busy') assert.ok(got.trouble!.why.includes(code), got.trouble!.why);
  }
});

test('B2 连着 silence 秒一个字节没来，算忙：头都没回的、开了头没字的、说到一半不动的；一直有动静的不掐，保活的注释也算动静', async (t) => {
  const whole = [head({ input_tokens: 9, output_tokens: 1 }), ...words(0, 'All of it.'), ...tail('end_turn', { output_tokens: 5 })], write = (response: ServerResponse, events: object[]) => { for (const event of events) response.write(`event: x\ndata: ${JSON.stringify(event)}\n\n`); };
  const steady = async (response: ServerResponse) => {
    for (let i = 0; i < 5; i++) { response.write(': keep-alive\n\n'); await sleep(300); }
    for (const event of whole) { write(response, [event]); await sleep(300); }
    response.end();
  };
  const cases: [string, object[], (response: ServerResponse) => void, string | undefined][] = [['没有头', [], () => {}, 'busy busy'], ['没有字', [], (response) => response.flushHeaders(), 'busy busy'], ['说到一半', whole.slice(0, 3), () => {}, 'busy busy'], ['一直有动静', [], steady, undefined]];
  await Promise.all(cases.map(async ([name, events, over, due]) => {
    const { config } = await rawVendor(t, () => events, over), at = Date.now(), got = await once({ ...config, patience: { silence: 1 } }), took = Date.now() - at;
    assert.deepEqual([kindOf(got), got.reply?.content[0]!.text], [due, due ? undefined : 'All of it.'], name);
    assert.ok(due ? took > 900 && took < 3000 : took > 2500, `${name}：${took} 毫秒`);
  }));
});

test('B2 没有明说的 400，长度又到了窗口八成的，先当太长：交接也放不下就用文字版写，开新的一章做到完', async (t) => {
  const odd = fail(400, 'The request could not be processed.'), full = (seen: Seen) => Math.ceil(seen.raw.length / 3) + seen.body.max_tokens > 30_000;
  const { outcome, entries, vendor } = await play(t, (seen) => full(seen) ? odd : wanted(seen) ? say(NOTE) : /<task>/.test(seen.last) ? say('Done.') : sh(`echo ${seen.n}; head -c 9000 /dev/zero | tr '\\0' 'x'`), {}, small(30_000, 8000));
  assert.deepEqual([outcome.ended, outcome.text, opened(entries)], ['done', 'Done.', ['full']], outcome.why);
  assert.deepEqual(vendor.requests.slice(-4).map((seen) => [wanted(seen), seen.tools.length > 0, full(seen)]), [[false, true, true], [true, true, true], [true, false, false], [false, true, false]]);
});

test('B2 先当太长只当一次：新的一章还是 400，就是别的毛病，收场 vendor，厂商的原文留下；离窗口还远的，当场收', async (t) => {
  const odd = fail(400, 'Something else is wrong.');
  for (const [more, chapters] of [[small(30_000, 25_000), ['full']], [{}, []]] as [Partial<Config>, string[]][]) {
    const { outcome, entries, vendor } = await play(t, [odd], {}, more);
    assert.deepEqual([outcome.ended, outcome.cause, opened(entries), vendor.requests.length], ['vendor', 'request', chapters, chapters.length + 1]);
    assert.match(outcome.why, /Something else is wrong/);
  }
});

const LIMITS = { busy: 1800, offline: 3600, switchAfter: 120, silence: 300 }, trouble = (kind: Trouble['kind'], after?: number): Trouble => ({ kind, cause: 'busy', why: 'x', ...(after ? { after } : {}) });
/** 一只拨着走的钟，交回拨它的函数 */
const dial = (t: TestContext) => { let now = 0; t.mock.method(clock, 'awake', () => now); return (ms: number) => { now += ms; }; };
/** 发一次，过 took 毫秒没成；要等多久，就把钟拨过去多久 */
const fails = (tick: (ms: number) => void, patience: Patience, one: Trouble, took = 0) => { patience.start(); tick(took); const rest = patience.next(one); tick(rest ?? 0); return rest; };
/** 从头等到不等了，每次隔多久 */
const waits = (tick: (ms: number) => void, patience: Patience, one: Trouble, took = 0) => { const all: number[] = []; for (let rest = fails(tick, patience, one, took); rest !== null; rest = fails(tick, patience, one, took)) all.push(rest); return all; };
const sum = (all: number[]) => all.reduce((one, other) => one + other, 0);

test('B2 一直忙：两秒起翻倍，带随机，最长一分钟，恰好等满半小时；断网一样，等满一小时', (t) => {
  const tick = dial(t);
  for (const [kind, total, times] of [['busy', 1_800_000, 34], ['offline', 3_600_000, 64]] as const) {
    const runs = Array.from({ length: 50 }, () => waits(tick, new Patience(LIMITS, false), trouble(kind)));
    for (const all of runs) {
      assert.deepEqual([Math.round(sum(all)), all.length], [total, times]);
      for (const [i, ms] of all.slice(0, -1).entries()) assert.ok(ms >= Math.min(60_000, 2000 * 2 ** i) && ms <= Math.min(60_000, 2500 * 2 ** i), `第 ${i} 次隔了 ${ms}`);
    }
    for (const i of [0, 4]) assert.ok(new Set(runs.map((all) => all[i])).size > 40, '几个会话一起断的，不会一起回来');
    const slow = waits(tick, new Patience(LIMITS, false), trouble(kind), 45_000), all = sum(slow) + slow.length * 45_000;
    assert.ok(all <= total + 1 && all > total - 45_000, `每次过四十五秒才知道没成的，那四十五秒也算：${all}`);
  }
});

test('B2 有 retry-after 的，和退避比，取长的，比一分钟长也照；比剩下的耐心还长的不等', (t) => {
  const tick = dial(t), patience = new Patience(LIMITS, false), short = waits(tick, new Patience(LIMITS, false), trouble('busy', 300));
  assert.ok(short.slice(0, 5).every((ms, i) => ms >= 2000 * 2 ** i), `一直说三百毫秒以后再来的，照样越等越久：${short.slice(0, 5)}`);
  assert.deepEqual([90_000, 1_705_000, 5001].map((after) => fails(tick, patience, trouble('busy', after))), [90_000, 1_705_000, null], '只剩五秒了');
  assert.deepEqual([fails(tick, patience, trouble('busy')), fails(tick, patience, trouble('busy'))], [5000, null], '最后一次在耐心用完的那一刻发出');
  for (const kind of ['long', 'useless'] as const) assert.equal(new Patience(LIMITS, false).next(trouble(kind)), null);
});

test('B2 断网和忙交错着来，两笔耐心各数各的；B3 有下一行的，两笔合起来数', (t) => {
  const tick = dial(t), mixed = new Patience(LIMITS, false), first = new Patience(LIMITS, true);
  for (let i = 0; i < 6; i++) {
    assert.equal(mixed.start(), 1_800_000 - i * 300_000, '断网的那几段不算进忙，也不少让它排队');
    assert.deepEqual([fails(tick, mixed, trouble('offline', 600_000)), fails(tick, mixed, trouble('busy', 300_000))], [600_000, 300_000]);
  }
  assert.deepEqual([fails(tick, mixed, trouble('offline')), fails(tick, mixed, trouble('busy'))], [null, null], '断满一小时、忙满半小时，都等够了');
  assert.deepEqual([fails(tick, first, trouble('offline', 50_000)), fails(tick, first, trouble('busy', 50_000)), first.start()], [50_000, 50_000, 20_000]);
  assert.deepEqual([fails(tick, first, trouble('offline', 20_001)), fails(tick, first, trouble('offline', 20_000)), fails(tick, first, trouble('busy'))], [null, 20_000, null]);
});

test('B2 retry-after 写秒数、写日期都认；过去的、看不懂的当没写', async (t) => {
  const date = (ms: number) => new Date(Date.now() + ms).toUTCString(), cases: [string, number | undefined][] = [['7', 7000], ['0.25', 250], [date(60_000), 60_000], ['0', undefined], [date(-60_000), undefined], ['soon', undefined]];
  const { config } = await vendorOf(t, cases.map(([header]) => fail(529, 'x', { 'retry-after': header })));
  for (const [header, due] of cases) {
    const { after } = (await once(config)).trouble!;
    assert.ok(due === undefined ? after === undefined : after! <= due && after! > due - 5000 && (due > 7000 || after === due), `${header}：${after}`);
  }
});

test('B2 retry-after 写成日期的，拿厂商自己的钟去减：本机的钟不准，一次 429 就当成要等几个小时', async (t) => {
  const { config } = await vendorOf(t, [0, 3_600_000, -3_600_000].map((ahead) => fail(429, 'x', { date: new Date(Date.now() + ahead).toUTCString(), 'retry-after': new Date(Date.now() + ahead + 30_000).toUTCString() })));
  for (let i = 0; i < 3; i++) assert.equal((await once(config)).trouble!.after, 30_000);
  // 它没说自己几点，只好拿本机的
  const { config: mute } = await vendorOf(t, [fail(429, 'x', { date: 'x', 'retry-after': new Date(Date.now() + 30_000).toUTCString() })]), { after } = (await once(mute)).trouble!;
  assert.ok(after! > 20_000 && after! <= 30_000, String(after));
});

test('B2 排队也算在等的里：越往后，一次许排的队越短；最后一次留五秒开口；B3 有下一行的只等 switchAfter', (t) => {
  const tick = dial(t), alone = new Patience(LIMITS, false), first = new Patience(LIMITS, true), short = new Patience({ ...LIMITS, busy: 60 }, true);
  assert.deepEqual([alone.start(), first.start(), short.start(), new Patience({ ...LIMITS, switchAfter: 1 }, true).start()], [1_800_000, 120_000, 60_000, 1000]);
  tick(90_000);
  assert.deepEqual([alone, first, short].map((patience) => patience.next(trouble('busy', 10_000))), [10_000, 10_000, null]);
  tick(10_000);
  assert.deepEqual([alone.start(), first.start()], [1_700_000, 20_000]);
  tick(20_000);
  assert.deepEqual([first.next(trouble('busy')), first.start()], [null, 5000]);
  assert.ok(alone.next(trouble('busy'))! > 0);
});

test('B2 排着队的到点就不排了，算忙；已经在答的，多久都不掐；自己叫停的，哪一类都不归', async (t) => {
  const story = say('word '.repeat(400)), vendor = await vendorOf(t, [{ ...story, trouble: { quiet: 60 } }, { ...story, trouble: { drip: 15 } }, { ...story, trouble: { quiet: 60 } }, { ...story, trouble: { stallAfter: 0.5 } }]);
  const at = Date.now(), queued = await once(vendor.config, { start: 300 });
  assert.deepEqual([kindOf(queued), queued.trouble!.why, queued.tokens.input], ['busy busy', '排了很久的队，还没有开始答', 0]);
  assert.ok(Date.now() - at >= 290 && Date.now() - at < 2000);
  const since = Date.now(), slow = await once(vendor.config, { start: 300 });
  assert.equal(slow.reply?.content.at(-1)!.text, 'word '.repeat(400));
  assert.ok(Date.now() - since > 600, `只答了 ${Date.now() - since} 毫秒，没有试到`);
  for (const estimated of [false, true]) {
    const got = await once(vendor.config, { signal: AbortSignal.timeout(400) });
    assert.deepEqual([got.trouble, got.reply, got.estimated], [undefined, undefined, estimated]);
  }
});

const gaps = (requests: Seen[]) => requests.slice(1).map(({ at }, i) => at - requests[i]!.at);
/** 厂商的地址换成一个要查的名字 */
const farOf = (config: Config, host = 'far.test') => { const [fake] = Object.values(config.vendors); fake!.url = fake!.url.replace('127.0.0.1', host); return config; };

test('B2 真的等一遍：一直忙的，等够了才收场；半路好了的，接着做到完，下一步的等从头算起；断网和忙交错着来，各数各的', async (t) => {
  // far 头一次查不到；mixed 断、忙、再断，才好。两秒多加一秒，比忙的那笔长；再加上最后半秒，也比断网的长
  const asked = { 'far.test': ['ENOTFOUND'], 'mixed.test': ['ENOTFOUND', undefined, 'ENOTFOUND'] } as Record<string, (string | undefined)[]>;
  names(t, (host) => asked[host]!.shift());
  const far = await vendorOf(t, [say('Back.')]), mixed = await vendorOf(t, [fail(529, 'x', { connection: 'close' }), say('Through.')]);
  const [never, twice, back, long, through] = await Promise.all([
    play(t, [fail(529)], { tools: [] }, { patience: { busy: 3 } }),
    play(t, [fail(529), sh('echo one'), { ...say('Half of it'), trouble: { cutAfter: 0.5 } }, say('Done.')]),
    stage(t, farOf(far.config)).agent.run({ task: 'Do it.', tools: [] }).outcome,
    play(t, [fail(429, 'Slow down', { 'retry-after': '4' })], { tools: [] }, { patience: { busy: 3 } }),
    stage(t, { ...farOf(mixed.config, 'mixed.test'), patience: { busy: 1, offline: 3 } }).agent.run({ task: 'Do it.', tools: [] }).outcome,
  ]);
  assert.deepEqual([never.outcome.ended, never.outcome.cause, never.vendor.requests.length], ['vendor', 'busy', 3]);
  assert.match(never.outcome.why, /529/);
  assert.ok(never.outcome.ms >= 2990 && never.outcome.ms < 6000, `${never.outcome.ms}`);
  assert.deepEqual([twice.outcome.ended, twice.outcome.text, twice.vendor.requests.length], ['done', 'Done.', 4]);
  const [first, , second] = gaps(twice.vendor.requests) as [number, number, number];
  for (const gap of [gaps(never.vendor.requests)[0]!, first, second]) assert.ok(gap > 1990 && gap < 3800, `隔了 ${gap} 毫秒`);
  assert.deepEqual([back.ended, back.text], ['done', 'Back.']);
  assert.ok(back.ms > 1990 && back.ms < 4500, `${back.ms}`);
  assert.deepEqual([through.ended, through.text, mixed.requests.length, asked['mixed.test']], ['done', 'Through.', 2, []], through.why);
  assert.deepEqual([long.outcome.ended, long.outcome.cause, long.vendor.requests.length], ['vendor', 'busy', 1]);
  assert.ok(long.outcome.ms < 2900, `retry-after 比耐心长的，当场就收：${long.outcome.ms}`);
});

test('B3 忙、断网、一直排队，等满 switchAfter 秒才换下一行，不早换；已经在答的不换', async (t) => {
  names(t, (host) => host === 'down.test' ? 'ENOTFOUND' : undefined);
  const patience = { switchAfter: 1 }, spare = (turn: Turn) => (seen: Seen) => seen.body.model === MODEL ? turn : say('Second.'), story = 'word '.repeat(1200);
  const offline = async () => {
    const vendor = await vendorOf(t, [say('Second.')]), config = { ...vendor.config, ...pair, patience, vendors: { fake: { url: 'http://down.test:80', key: 'BEMA_TEST_KEY' }, spare: vendor.config.vendors.fake! } };
    config.models[SPARE]!.vendor = 'spare';
    const { agent } = stage(t, config), outcome = await agent.run({ task: 'Do it.', tools: [] }).outcome;
    return { outcome, entries: agent.entries(outcome.session), vendor };
  };
  const [busy, far, queue, slow] = await Promise.all([
    play(t, spare(fail(529)), { tools: [] }, { ...pair, patience }), offline(),
    play(t, spare({ ...say('Never.'), trouble: { quiet: 60 } }), { tools: [] }, { ...pair, patience }),
    play(t, spare({ ...say(story), trouble: { drip: 20 } }), { tools: [] }, { ...pair, patience }),
  ]);
  for (const [name, { outcome, entries }, least, most] of [['忙', busy, 990, 3000], ['断网', far, 990, 3000], ['排队', queue, 990, 3000]] as const) {
    assert.deepEqual([outcome.ended, outcome.text, only(entries, 'switch').map(({ from, to }) => [from, to])], ['done', 'Second.', [[MODEL, SPARE]]], name);
    assert.match(only(entries, 'switch')[0]!.why, /^(busy|offline)：./);
    const waited = only(entries, 'switch')[0]!.at - entries[0]!.at;
    assert.ok(waited >= least && waited < most, `${name}：${waited} 毫秒以后才换`);
  }
  assert.deepEqual(busy.vendor.requests.map(({ body }) => body.model), [MODEL, MODEL, SPARE], '到点那一刻还试了一次');
  assert.deepEqual([slow.outcome.text, slow.outcome.models, slow.vendor.requests.length], [story, [MODEL], 1]);
  assert.ok(slow.outcome.ms > 1500, `只答了 ${slow.outcome.ms} 毫秒，没有试到`);
});

test('B2 x-should-retry 是 false 的不等：没有下一行当场收场，有就当场换', async (t) => {
  const no = fail(529, 'Come back tomorrow', { 'x-should-retry': 'false' }), alone = await play(t, [no], { tools: [] }), moved = await play(t, (seen) => seen.body.model === MODEL ? no : say('Second.'), { tools: [] }, pair);
  assert.deepEqual([alone.outcome.ended, alone.outcome.cause, alone.vendor.requests.length], ['vendor', 'busy', 1]);
  assert.match(alone.outcome.why, /Come back tomorrow/);
  assert.deepEqual([moved.outcome.text, moved.vendor.requests.length], ['Second.', 2]);
});

test('J1 加一家厂商、加一个没听说过的模型、改一行候选，都只改配置：各用各的地址、钥匙、名字、价', async (t) => {
  const answer = ({ model }: any) => [head({ input_tokens: 1000, output_tokens: 1 }, { model }), ...words(0, `I am ${model}.`), ...tail('end_turn', { output_tokens: 1000 })], base = folder(t);
  const [near, far] = [await rawVendor(t, answer), await rawVendor(t, answer)], own = (input: number) => [{ input, cacheRead: 0, cacheWrite: input, output: 2 * input }];
  Object.assign(process.env, { BEMA_NEAR: 'near-key', BEMA_FAR: 'far-key' });
  t.after(() => { delete process.env.BEMA_NEAR; delete process.env.BEMA_FAR; });
  const model = { window: 100_000, maxOutput: 8000, compactAt: 80_000 };
  const before: Config = { vendors: { near: { url: near.config.vendors.fake!.url, key: 'BEMA_NEAR' } }, models: { 'near-1': { vendor: 'near', ...model, usd: own(1) } }, routes: { main: [{ model: 'near-1', effort: 'low' }] } };
  const after: Config = { ...before, vendors: { ...before.vendors, far: { url: far.config.vendors.fake!.url, key: 'BEMA_FAR' } }, models: { ...before.models, 'far-9-huge@2031': { vendor: 'far', ...model, usd: own(7) } }, routes: { main: [{ model: 'far-9-huge@2031', effort: 'max' }] } };
  const said: string[] = [], spent: number[] = [];
  for (const config of [before, after]) {
    const file = join(base, 'config.json');
    writeFileSync(file, JSON.stringify(config));
    const { text, usd } = await stage(t, file as unknown as Config).agent.run({ task: 'Who are you?', tools: [] }).outcome;
    said.push(text);
    spent.push(usd);
  }
  assert.deepEqual([said, spent.map((usd) => Math.round(usd * 1e6))], [['I am near-1.', 'I am far-9-huge@2031.'], [3000, 21_000]]);
  for (const [{ bodies, headers }, name, key, effort] of [[near, 'near-1', 'near-key', 'low'], [far, 'far-9-huge@2031', 'far-key', 'max']] as const)
    assert.deepEqual([bodies.length, bodies[0].model, headers[0]!.authorization, bodies[0].output_config.effort], [1, name, `Bearer ${key}`, effort]);
});

test('J1 B7 同一个型号配两家：键各起各的名字，发出去的、对的是 as，换家、流水、账、事件认的是键', async (t) => {
  const base = folder(t), seen: any[] = [], answer = (from: string) => rawVendor(t, (body) => { seen.push([from, body.model]); return [head({ input_tokens: 1000, output_tokens: 1 }, { model: from === 'near' ? 'same-9-lite' : body.model }), ...words(0, 'Hi.'), ...tail('end_turn', { output_tokens: 1000 })]; });
  const [near, far] = [await answer('near'), await answer('far')], own = (input: number) => [{ input, cacheRead: 0, cacheWrite: input, output: 2 * input }], model = { window: 100_000, maxOutput: 8000, compactAt: 80_000 };
  const config = (first: string, more = {}): Config => ({ vendors: { near: { url: near.config.vendors.fake!.url, key: 'BEMA_TEST_KEY' }, far: { url: far.config.vendors.fake!.url, key: 'BEMA_TEST_KEY' }, dead: { url: 'http://127.0.0.1:1', key: 'BEMA_TEST_KEY' } },
    models: { gone: { vendor: 'dead', as: 'same-9', ...model, usd: own(1) }, near: { vendor: 'near', as: 'same-9', ...model, usd: own(1) }, far: { vendor: 'far', as: 'same-9', ...model, usd: own(7) } }, routes: { main: [first, 'far'].map((name) => ({ model: name, effort: 'high' })) }, patience: { switchAfter: 0 }, ...more });
  const { agent } = stage(t, config('gone'), base), run = agent.run({ task: 'Hi.', tools: [] }), events = [];
  for await (const event of run) events.push(event);
  const { session, ended, models, usd } = await run.outcome, entries = agent.entries(session);
  assert.deepEqual([ended, models, Math.round(usd * 1e6), seen], ['done', ['far'], 21_000, [['far', 'same-9']]]);
  assert.deepEqual([only(entries, 'switch').map(({ from, to }) => [from, to]), only(entries, 'reply').map(({ model }) => model), agent.cost().map(({ model }) => model), events.flatMap((event) => event.type === 'usage' || event.type === 'start' ? [event.model] : [])], [[['gone', 'far']], ['far'], ['gone', 'far'], ['gone', 'far']]);
  const wrong = await stage(t, config('near')).agent.run({ task: 'Hi.', tools: [] }).outcome;
  assert.deepEqual([wrong.ended, wrong.cause], ['vendor', 'wrong_model']);
  assert.match(wrong.why, /要的是 same-9，答的是 same-9-lite/);
});

test('J3 力度总是明写：五档都照写，每一次叫都带着，写交接的、另开一次的、最后一次的也带；配置里没写的不收', async (t) => {
  for (const effort of ['low', 'medium', 'high', 'xhigh', 'max'] as const) {
    const cut = { ...say(NOTE), stop: 'max_tokens' }, asks: string[] = [];
    const { outcome, vendor } = await play(t, (seen) => wanted(seen) ? seen.tools.length > 0 ? (asks.push('inside'), cut) : (asks.push('apart'), say(NOTE)) : (asks.push(seen.body.max_tokens === 8000 ? 'last' : 'turn'), sh(`echo ${seen.n}; head -c 8000 /dev/zero | tr '\\0' 'x'`)),
      { limits: { turns: 7 } }, { routes: { main: [{ model: MODEL, effort }] }, models: { [MODEL]: { vendor: 'fake', window: 1_000_000, maxOutput: 32_000, compactAt: 12_000, usd } } });
    assert.equal(outcome.ended, 'limit');
    assert.deepEqual([...new Set(asks)].sort(), ['apart', 'inside', 'last', 'turn']);
    assert.ok(vendor.requests.every(({ body }) => body.output_config.effort === effort && body.thinking.type === 'adaptive'), effort);
  }
  assert.throws(() => loadConfig({ ...configOf(1), routes: { main: [{ model: MODEL } as any] } }), /effort/);
  assert.throws(() => loadConfig({ ...configOf(1), routes: { main: [{ model: MODEL, effort: 'huge' } as any] } }), /effort 只能是 low、medium、high、xhigh、max/);
});

test('B2 B3 H1 等的时候有人插话：带上它再问，等了多久接着数，不从头来；到时候照样收场、照样换家', async (t) => {
  const go = async (script: (seen: Seen) => Turn, more: Partial<Config>) => {
    const vendor = await vendorOf(t, script), run = stage(t, { ...vendor.config, ...more }).agent.run({ task: 'Do it.', tools: [], limits: { minutes: 0.2 } });
    const talk = setInterval(() => run.steer('Still there?'), 300);
    try { return { outcome: await run.outcome, last: vendor.requests.findLast(({ body }) => body.model === MODEL)! }; } finally { clearInterval(talk); }
  };
  const [alone, moved] = await Promise.all([go(() => fail(529), { patience: { busy: 3 } }), go((seen) => seen.body.model === MODEL ? fail(529) : say('Second.'), { ...pair, patience: { switchAfter: 3 } })]);
  assert.deepEqual([alone.outcome.ended, alone.outcome.cause, moved.outcome.ended, moved.outcome.text], ['vendor', 'busy', 'done', 'Second.'], alone.outcome.why);
  for (const { last } of [alone, moved]) assert.match(last.last, /Still there\?/, '等着的时候来的话，下一次就带上');
});

test('C5 等的时候来的话，加上它就到了 compactAt 的，先开新的一章再问，不带着它硬发', async (t) => {
  const added = 'x'.repeat(30_000), vendor = await vendorOf(t, (seen) => { if (seen.n > 0) return wanted(seen) ? say(NOTE) : say('Done.'); run.steer(added); return fail(529); });
  const { agent } = stage(t, { ...vendor.config, models: { [MODEL]: { vendor: 'fake', window: 1_000_000, maxOutput: 32_000, compactAt: 12_000, usd } } }), run = agent.run({ task: 'Do it.', tools: [] });
  assert.equal((await run.outcome).ended, 'done');
  assert.deepEqual([opened(agent.entries(run.id)), vendor.requests.some(({ raw }) => raw.includes(added))], [['full'], false]);
});

test('B3 答到一半断了的不换家：它活着，答的那一段不算在等的里；忙的那笔耐心照算', async (t) => {
  let n = 0;
  const { config, bodies } = await rawVendor(t, (body, at) => [head({ input_tokens: 9, output_tokens: 1 }, { model: body.model }), ...at === 0 ? words(0, 'x').slice(0, 1) : [...words(0, `Whole, from ${body.model}.`), ...tail('end_turn', { output_tokens: 5 })]], async (response) => {
    if (n++ > 0) { response.end(); return; }
    for (let i = 0; i < 8; i++) { await sleep(200); response.write(`event: x\ndata: ${JSON.stringify(words(0, 'word ')[1])}\n\n`); }   // 答了一秒半还多，断了
    response.destroy();
  });
  const outcome = await stage(t, { ...config, ...pair, patience: { switchAfter: 1 } }).agent.run({ task: 'Do it.', tools: [] }).outcome;
  assert.deepEqual([outcome.text, bodies.length], [`Whole, from ${MODEL}.`, 2]);
  const tick = dial(t), patience = new Patience(LIMITS, true), cut = (queue: number, answer: number) => { patience.start(); tick(queue); const began = clock.awake(); tick(answer); const rest = patience.next({ ...trouble('busy', 5000), began }); tick(rest ?? 0); return rest; };
  assert.deepEqual([cut(1000, 180_000), patience.start()], [5000, 114_000], '排队一秒、歇五秒的算，答的三分钟不算');
  assert.equal(cut(1000, 1_700_000), null);
});

test('B2 回了 200，来的不是一段一段的流：算忙，写出来的是什么', async (t) => {
  const server = createServer((_, response) => { response.writeHead(200, { 'content-type': 'text/html' }); response.end('<html><body>Please log in</body></html>'); }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise((done) => server.once('listening', done));
  const got = await once(configOf((server.address() as AddressInfo).port));
  assert.equal(kindOf(got), 'busy busy');
  assert.match(got.trouble!.why, /200.*text\/html/);
});
