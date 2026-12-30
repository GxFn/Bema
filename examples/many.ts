// 一个程序开二十个会话：只给自己的工具，各要一份格式化的结果，核过再收。再跑一遍，做完的直接取回来。
import { openAgent, type Tool } from 'bema';

const shop = (item: number) => ({ cost: 100 + item * 7, price: 180 + item * 11 });
const lookup: Tool = {
  name: 'lookup', description: 'Cost and price of one item.', readOnly: true,
  input: { type: 'object', required: ['item'], properties: { item: { type: 'integer' } } },
  run: ({ item }) => JSON.stringify(shop(item)),
};
const agent = openAgent({ config: 'config.json', parallel: 8 });
const runs = Array.from({ length: 20 }, (_, item) => agent.run({
  id: `margin-${item}`, task: `Look up item ${item} and hand in its margin: price minus cost.`,
  tools: [lookup], group: 'margins', groupUsd: 0.5,
  result: { type: 'object', required: ['margin'], properties: { margin: { type: 'number' } } },
  check: ({ result }) => (result as { margin: number }).margin === shop(item).price - shop(item).cost ? null : 'That is not price minus cost.',
}));
for (const { outcome } of runs) { const { session, ended, result, usd } = await outcome; console.log(session, ended, result, `$${usd.toFixed(4)}`); }
await agent.close();
