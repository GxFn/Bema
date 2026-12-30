// 跑坏事题的程序：我们自己的，有一次请求不合规矩就不算过。node --test exam/trouble/run.test.ts
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { folder, put, rows, script } from '../testing.ts';

test('被当场退回的请求不能替那件坏事作证', async (t) => {
  const out = folder(t);
  // 替身：问一次就收成出错。more 是请求里别的几样，空的就是没写 max_tokens
  const stub = (more: string) => put(join(folder(t), 'launcher.mjs'), `
    import fs from 'node:fs';
    const block = { type: 'text', text: 'x', cache_control: { type: 'ephemeral' } }, root = process.env.RUNS + '/' + process.argv[5];
    const body = { system: [block], tools: [{ name: 'shell', input_schema: { type: 'object' } }], messages: [{ role: 'user', content: [block] }], ${more} };
    const { status } = await fetch('http://127.0.0.1:' + process.env.PORT + '/v1/messages', { method: 'POST', body: JSON.stringify(body) });
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(root + '/left.json', '[]');
    console.log(JSON.stringify({ exit: status, ended: 'error', ms: 1 }));`);
  for (const more of ['', 'max_tokens: 100']) await script('trouble/run.ts', ['ours', 'bad-key', '--launcher', stub(more), '--out', out]);
  assert.deepEqual(rows(join(out, 'results.jsonl')).map(({ asks, pass, wrong }) => [asks, pass, wrong]), [[1, false, ['没写 max_tokens']], [1, true, []]]);
});
