// 假厂商认不认得清附带的请求：写交接的由它代答，别的都交给脚本；每次请求演了什么坏事、对方有没有等它说完，它都记着。node --test exam/trouble/vendor.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openVendor } from './vendor.ts';

const heads = ['## Goal', '## Findings', '## Changes', '## Unfinished', '## Next'];
const task = 'Follow your plan.';
const say = (text: string) => ({ type: 'text', text });
const user = (...content: any[]) => ({ role: 'user', content });
const reply = { role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 'shell', input: { command: 'ls' } }] };
const back = { type: 'tool_result', tool_use_id: 'a', content: 'ok' };

const ask = async (messages: any[]) => {
  const vendor = await openVendor(() => ({ acts: [{ say: 'from the script' }] }), { task, strict: true });
  try {
    const body = { model: 'm', max_tokens: 1000, system: [say('You are an agent.')], tools: [{ name: 'shell', input_schema: { type: 'object', properties: { command: { type: 'string' } } } }], messages };
    const answer: any = await (await fetch(`http://127.0.0.1:${vendor.port}/v1/messages`, { method: 'POST', body: JSON.stringify(body) })).json();
    return { text: answer.content?.at(-1)?.text as string, kind: vendor.asked[0]!.kind };
  } finally { vendor.close(); }
};

test('写交接的请求紧跟在工具结果后面，也由它代答，五个小标题都在', async () => {
  const got = await ask([user(say(task)), reply, user(back, say(`Write the handover. Text only.\n${heads.join('\n')}`))]);
  assert.equal(got.kind, 'side');
  for (const head of heads) assert.ok(got.text.includes(head));
});
test('新的一章开头带着交接，不是附带请求', async () => {
  assert.deepEqual(await ask([user(say(`${task}\n${heads.join('\nx\n')}`))]), { text: 'from the script', kind: 'main' });
});
test('叫它接着写的那句话里有 summarize，也不是', async () => {
  assert.deepEqual(await ask([user(say(task)), { role: 'assistant', content: [say('half')] }, user(say('Continue. Do not summarize or compact what you wrote.'))]), { text: 'from the script', kind: 'main' });
});
test('每次请求演了什么坏事、有没有原原本本说完，都记下来', async () => {
  const vendor = await openVendor((seen) => ({ acts: [{ say: 'ok' }], ...[{}, { trouble: { status: 429 } }, { trouble: { quiet: 4 } }, { trouble: { quiet: 4 } }][seen.n] }));
  try {
    const post = () => fetch(`http://127.0.0.1:${vendor.port}/v1/messages`, { method: 'POST', body: JSON.stringify({ model: 'm', max_tokens: 1000, stream: true, messages: [user(say(task))] }) });
    for (let i = 0; i < 3; i++) await (await post()).text();
    // 最后一次：见到头一段保活就断开
    const reader = (await post()).body!.getReader();
    await reader.read();
    await reader.cancel();
    assert.deepEqual(vendor.mains().map(({ trouble, whole }) => [trouble, whole]), [[null, true], [{ status: 429 }, true], [{ quiet: 4 }, true], [{ quiet: 4 }, false]]);
  } finally { vendor.close(); }
});
