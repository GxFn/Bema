// 严的那道检查自己的测试：合规矩的一声不吭，每条规矩各犯一次都要响。node --test exam/trouble/strict.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { marked, openRules } from './strict.ts';

const mark = { cache_control: { type: 'ephemeral' } };
const think = { type: 'thinking', thinking: 'let me see', signature: 'sig-10' };
const call = (id: string) => ({ type: 'tool_use', id, name: 'shell', input: { command: 'ls' } });
const result = (id: string, more = {}) => ({ type: 'tool_result', tool_use_id: id, content: 'ok', ...more });
const say = (text: string, more = {}) => ({ type: 'text', text, ...more });
const good = (): any => ({
  max_tokens: 1000, system: [say('You are an agent.', mark)], tools: [{ name: 'shell', input_schema: { type: 'object' } }],
  messages: [{ role: 'user', content: [say('task')] }, { role: 'assistant', content: [think, call('a'), call('b')] }, { role: 'user', content: [result('a'), result('b'), say('80% used', mark)] }],
});
const later = { ...think, thinking: 'and then', signature: 'sig-11' };
/** 问一次、答一次，再照好的问一次、答一次，然后改一处，看它说什么 */
const after = (change: (body: any) => void) => {
  const rules = openRules(), body = good();
  const first = rules.check({ ...body, messages: body.messages.slice(0, 1) });
  first.sent(body.messages[1].content);
  const second = rules.check(body);
  second.sent([later, call('c')]);
  assert.deepEqual([...first.wrong, ...second.wrong], []);
  const next = structuredClone(body);
  next.messages.push({ role: 'assistant', content: [later, call('c')] }, { role: 'user', content: [result('c')] });
  change(next);
  return rules.check(next).wrong.join('；');
};

test('合规矩的：接着加两条，标记挪到新的一条上，没有话说', () => {
  assert.equal(after((body) => { delete body.messages[2].content[2].cache_control; Object.assign(body.messages[4].content[0], mark); }), '');
  assert.ok(marked(good()));
});
test('在最后一条后面加一块，不算改了前面', () => {
  assert.equal(after((body) => { body.messages.splice(3); body.messages[2].content.push(say('one more thing')); }), '');
});
test('问了没人答成的那句话，换掉也行：没有一条回复建在它上面', () => {
  assert.equal(after((body) => { body.messages.splice(3); body.messages[2].content[2] = say('something else'); }), '');
});
/** 一章里接连问几次，每次用这样的力度，看最后一次它说什么 */
const efforts = (...all: string[]) => {
  const rules = openRules(), body = good();
  body.messages = [body.messages[0]];
  return all.map((effort, i) => {
    const { wrong, sent } = rules.check({ ...body, output_config: { effort } }), content = [{ ...think, signature: `sig-${i}` }, call(`e${i}`)];
    sent(content);
    body.messages.push({ role: 'assistant', content }, { role: 'user', content: [result(`e${i}`)] });
    return wrong.join('；');
  }).at(-1)!;
};
test('一章里力度变一次，没有话说：接着跑时照路由第一行的（契约 H7）', () => {
  assert.equal(efforts('high', 'high', 'low'), '');
  assert.equal(efforts('high', 'low', 'low'), '');
});
test('会响：一章里力度变了两次，变回原来的也算', () => {
  assert.match(efforts('high', 'low', 'max'), /同一章里力度改了 2 次，只许一次/);
  assert.match(efforts('high', 'low', 'high'), /同一章里力度改了 2 次，只许一次/);
});
test('几个会话同时连着，题面一样也认得清', () => {
  const rules = openRules();
  const one = good(), two = good();
  two.system[0].text = 'You are another agent.';
  two.messages[1].content[0] = later;
  for (const body of [one, two]) { const { wrong, sent } = rules.check({ ...body, messages: body.messages.slice(0, 1) }); assert.deepEqual(wrong, []); sent(body.messages[1].content); }
  for (const body of [two, one, two]) assert.deepEqual(rules.check(body).wrong, []);
});
test('新的一章开头后面跟着插话，也是新的一章', () => {
  const rules = openRules();
  rules.check(good()).sent([later, call('c')]);
  assert.deepEqual(rules.check({ ...good(), messages: [{ role: 'user', content: [say('task\n## Goal\n…')] }, { role: 'user', content: [say('one more thing', mark)] }] }).wrong, []);
});
test('模型把用过的号再用一次，外壳改了名，两条的思考都认', () => {
  const rules = openRules();
  const first = good();
  first.messages = [first.messages[0]];
  rules.check(first).sent([think, call('a')]);
  first.messages.push({ role: 'assistant', content: [think, call('a')] }, { role: 'user', content: [result('a')] });
  const { wrong, sent } = rules.check(first);
  assert.deepEqual(wrong, []);
  sent([later, call('a')]);
  const next = structuredClone(first);
  next.messages.push({ role: 'assistant', content: [later, call('a-2')] }, { role: 'user', content: [result('a-2')] });
  assert.deepEqual(rules.check(next).wrong, []);
});
test('另起一章，不算改了前面', () => {
  assert.equal(after((body) => { body.messages = [{ role: 'user', content: [say('task, and the handover')] }]; }), '');
});

const broken: [string, (body: any) => void, RegExp][] = [
  ['以模型的话结尾', (body) => body.messages.pop(), /结尾/],
  ['第一条不是用户', (body) => body.messages.shift(), /第一条/],
  ['少一条结果', (body) => body.messages[2].content.splice(1, 1), /调用 b 有 0 条结果/],
  ['多一条结果', (body) => body.messages[4].content.push(result('c')), /调用 c 有 2 条结果/],
  ['结果找不到调用', (body) => body.messages[4].content.push(result('z')), /结果 z 找不到/],
  ['话排在结果前面', (body) => body.messages[4].content.unshift(say('note')), /排在了工具结果前面/],
  ['空的一条', (body) => { body.messages[0].content = []; }, /是空的/],
  ['空的文字块', (body) => body.messages[4].content.push(say(' ')), /空的文字块/],
  ['丢了思考', (body) => body.messages[1].content.shift(), /思考和它发出去的不一样/],
  ['改了思考', (body) => { body.messages[1].content[0].thinking = 'x'; }, /思考和它发出去的不一样/],
  ['改了前面的话', (body) => { body.messages[2].content[2].text = '81% used'; }, /改了说过的第 7 块/],
  ['删了前面的话', (body) => { body.messages[2].content.pop(); }, /改了说过的第 7 块/],
  ['改了第一条消息', (body) => { body.messages[0].content[0].text += ' '; }, /改了说过的第 1 块/],
  ['改了思考的写法', (body) => { body.thinking = { type: 'adaptive' }; }, /同一章里改了思考、tool_choice/],
  ['改了 output_config 里力度以外的', (body) => { body.output_config = { format: { type: 'json_schema' } }; }, /同一章里改了思考、tool_choice/],
  ['调用号不合规矩', (body) => { body.messages[3].content[1].id = body.messages[4].content[0].tool_use_id = 'a.b'; }, /调用号不合规矩/],
  ['历史里的工具名不合规矩', (body) => { body.messages[3].content[1].name = 'functions.shell'; }, /的工具名不合规矩/],
  ['有落单的半个字', (body) => { body.messages[4].content[0].content = 'half \ud83d'; }, /落单的半个字/],
  ['插了一句在前面', (body) => { body.messages[2].content.push(say('by the way')); }, /改了说过的第 8 块/],
  ['改了开场白', (body) => { body.system[0].text += '!'; }, /改了开场白/],
  ['改了工具表', (body) => { body.tools.push({ name: 'read', input_schema: { type: 'object' } }); }, /改了工具表/],
  ['工具名不合规矩', (body) => { body.tools[0].name = 'a.b'; }, /工具名不合规矩/],
  ['参数表顶层不是对象', (body) => { body.tools[0].input_schema = { type: 'array' }; }, /顶层不是对象/],
  ['标记太多', (body) => { for (const message of body.messages) Object.assign(message.content.at(-1), mark); }, /缓存标记，最多四个/],
  ['标记放在思考上', (body) => { Object.assign(body.messages[1].content[0], mark); }, /思考块上放了缓存标记/],
  ['没写最大输出', (body) => { delete body.max_tokens; }, /max_tokens/],
];
for (const [name, change, expect] of broken) test(`会响：${name}`, () => assert.match(after(change), expect));

/** 一条回复里思考夹在中间：发出去的是 [想, 调用 a, 再想, 调用 b]，送回来的是 back */
const mixed = (back: (reply: any[]) => any[], change: (body: any) => void = () => {}) => {
  const rules = openRules(), body = good(), reply = [think, call('a'), later, call('b')];
  body.messages = [body.messages[0]];
  const first = rules.check(body);
  first.sent(reply);
  assert.deepEqual(first.wrong, []);
  body.messages.push({ role: 'assistant', content: back(structuredClone(reply)) }, { role: 'user', content: [result('a'), result('b', mark)] });
  change(body);
  return rules.check(body).wrong.join('；');
};
const torn = (reply: any[]) => { reply[1].input = { unparsed: '{"command": ' }; return reply; };
test('前面有块送回来变了样，它后面的思考不带，没有话说；它前面的思考照带', () => {
  assert.equal(mixed((reply) => torn(reply).filter((block) => block !== reply[2])), '');
  assert.equal(mixed((reply) => reply), '');
});
test('会响：前面有块变了样，后面的思考还带着', () => assert.match(mixed(torn), /第 1 条里有块和发出去的不一样，后面还带着思考/));
test('会响：前面什么都没变，后面的思考却不带了', () => assert.match(mixed((reply) => reply.filter((block) => block !== reply[2])), /第 1 条的思考和它发出去的不一样/));
test('会响：前面有块变了样，连它前面的思考也不带了', () => assert.match(mixed((reply) => torn(reply).slice(1).filter((block) => block !== reply[2])), /思考和它发出去的不一样/));
test('会响：挨着的两块思考只带了头一块', () => {
  const rules = openRules(), body = good();
  rules.check({ ...body, messages: body.messages.slice(0, 1) }).sent([think, later, call('a'), call('b')]);
  body.messages[1].content = [think, call('a'), call('b')];
  assert.match(rules.check(body).wrong.join('；'), /第 1 条的思考和它发出去的不一样/);
});
test('会响：后面的思考没带的那一条，它前面的话改了照样认得出', () => {
  const keep = (reply: any[]) => torn(reply).filter((block) => block !== reply[2]);
  assert.match(mixed(keep, (body) => { body.messages[0].content[0].text += ' '; }), /改了说过的第 1 块/);
  assert.match(mixed(keep, (body) => { body.system[0].text += '!'; }), /改了开场白/);
});
test('参数表写着别的版本的 $schema、带 $ref 的，合 2020-12 就没有话说', () => {
  const body = good();
  body.tools[0].input_schema = { $schema: 'http://json-schema.org/draft-07/schema#', type: 'object', properties: { 'a.b-c_1': { $ref: '#/$defs/x' } }, $defs: { x: { anyOf: [{ type: 'string' }, { type: 'null' }] } }, additionalProperties: false };
  assert.deepEqual(openRules().check(body).wrong, []);
});
const schemas: [string, object, RegExp][] = [
  ['顶层有 anyOf', { type: 'object', anyOf: [{ required: ['a'] }, { required: ['b'] }] }, /顶层有 anyOf/],
  ['顶层有 oneOf', { type: 'object', oneOf: [{ required: ['a'] }] }, /顶层有 anyOf/],
  ['顶层有 allOf', { type: 'object', allOf: [{ required: ['a'] }] }, /顶层有 anyOf/],
  ['属性名里有怪字', { type: 'object', properties: { 'user id': { type: 'string' }, $filter: { type: 'string' }, ok: {} } }, /属性名不合规矩：user id、\$filter$/],
  ['属性名太长', { type: 'object', properties: { ['a'.repeat(65)]: {} } }, /属性名不合规矩/],
  ['参数表不合 2020-12：没有的类型', { type: 'object', properties: { a: { type: 'strng' } } }, /不合 JSON Schema 2020-12/],
  ['参数表不合 2020-12：required 不是数组', { type: 'object', required: 'a' }, /不合 JSON Schema 2020-12/],
  ['参数表不合 2020-12：items 写成数组', { type: 'object', properties: { a: { type: 'array', items: [{ type: 'string' }] } } }, /不合 JSON Schema 2020-12/],
];
for (const [name, schema, expect] of schemas) test(`会响：${name}`, () => { const body = good(); body.tools[0].input_schema = schema; assert.match(openRules().check(body).wrong.join('；'), expect); });
