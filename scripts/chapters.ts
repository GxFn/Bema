// 换章丢不丢东西（任务 T6.2）：一件要读六十份说明才做得成的活，compactAt 三万和二十万各做几遍，拿藏起来的测试判，并排写出来。
// 用法：node scripts/chapters.ts --work </private/var/tmp 里的夹> --calls <记账口的日志> [--port 18471] [--times 3] [--at 2]。记账口先开好（见 exam/README.md）
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { openRun } from '../exam/ticket.ts';

const { values } = parseArgs({ options: { work: { type: 'string' }, calls: { type: 'string' }, port: { type: 'string', default: '18471' }, times: { type: 'string', default: '3' }, at: { type: 'string', default: '2' } } });
if (!values.work || !values.calls) throw new Error('缺参数，照开头的用法写');
const { calls } = values;
mkdirSync(values.work, { recursive: true });
const repo = resolve(import.meta.dirname, '..'), place = realpathSync(values.work);

/** 每次都一样的随机数 */
let state = 20261223;
const roll = (n: number) => { state = (state * 1103515245 + 12345) % 2 ** 31; return Math.floor(state / 2 ** 31 * n); };
const pick = <T>(list: readonly T[]) => list[roll(list.length)]!;
const shuffled = <T>(list: T[]) => { const all = [...list]; for (let i = all.length - 1; i > 0; i--) { const j = roll(i + 1); [all[i], all[j]] = [all[j]!, all[i]!]; } return all; };

interface Parcel { weight: number; pieces: number; fragile: boolean; remote: boolean; day: string }
interface Tariff { code: string; name: string; steps: { most: number; including: boolean; cents: number }[]; fragile: { cents: number } | { percent: number }; remote: number; off: { pieces: number; percent: number }; first: 'off' | 'extra'; round: { to: number; how: 'up' | 'down' }; least: number; sunday: 'closed' | 'double' | 'same' }
const NAMES = ['Harbour', 'Orchard', 'Granite', 'Lantern', 'Meadow', 'Copper', 'Willow', 'Falcon', 'Ember', 'Juniper', 'Saffron', 'Tundra', 'Velvet', 'Quarry', 'Beacon', 'Cobalt', 'Drift', 'Echo', 'Fjord', 'Garnet', 'Heron', 'Indigo', 'Jasper', 'Kestrel', 'Lagoon', 'Marble', 'Nimbus', 'Onyx', 'Pebble', 'Quill', 'Raven', 'Sable', 'Thistle', 'Umber', 'Vesper', 'Walnut', 'Yarrow', 'Zephyr', 'Amber', 'Birch', 'Cedar', 'Dune', 'Elm', 'Flint', 'Grove', 'Hazel', 'Iris', 'Jade', 'Kelp', 'Linen', 'Moss', 'Nectar', 'Oak', 'Plum', 'Quartz', 'Reed', 'Slate', 'Thyme', 'Urchin', 'Vale'];
const tariffs: Tariff[] = NAMES.map((name, i) => {
  let most = 0, cents = 200 + roll(40) * 10;
  const steps = Array.from({ length: 2 + roll(3) }, () => ({ most: most += 1 + roll(6), including: roll(2) === 0, cents: cents += 90 + roll(50) * 5 }));
  return { code: `${name.slice(0, 2).toUpperCase()}${10 + i}`, name, steps, fragile: roll(2) ? { cents: 50 + roll(30) * 5 } : { percent: 5 + roll(20) }, remote: 100 + roll(60) * 5, off: { pieces: 3 + roll(8), percent: 5 + roll(20) }, first: pick(['off', 'extra']), round: { to: pick([1, 5, 10, 50]), how: pick(['up', 'down']) }, least: 300 + roll(60) * 5, sunday: pick(['closed', 'double', 'same']) };
});
/** 藏起来的答案。nudge 把百分数挪一丁点：挪了答案就变的，是浮点数的零头说了算，不拿来问 */
const quote = (one: Tariff, { weight, pieces, fragile, remote, day }: Parcel, nudge = 0): number | null => {
  const step = one.steps.find(({ most, including }) => including ? weight <= most : weight < most);
  if (!step || day === 'sunday' && one.sunday === 'closed') return null;
  let price = step.cents * pieces;
  const extra = () => { if (fragile) price += 'cents' in one.fragile ? one.fragile.cents * pieces : price * (one.fragile.percent + nudge) / 100; if (remote) price += one.remote; };
  const off = () => { if (pieces >= one.off.pieces) price -= price * (one.off.percent + nudge) / 100; };
  if (one.first === 'off') { off(); extra(); } else { extra(); off(); }
  if (day === 'sunday' && one.sunday === 'double') price *= 2;
  const { to, how } = one.round;
  return Math.max(one.least, (how === 'up' ? Math.ceil(price / to - 1e-9) : Math.floor(price / to + 1e-9)) * to);
};

const euro = (cents: number) => pick([`${cents} cents`, `€${(cents / 100).toFixed(2)}`, `EUR ${(cents / 100).toFixed(2)}`]);
const count = (n: number) => n < 13 && roll(2) ? ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'][n]! : String(n);
const FILLER = [
  'This tariff was agreed with the depots after a long winter in which nobody could say what a parcel should cost. It replaces every earlier note on the subject, including the ones pinned to the wall next to the scales. Whoever still finds such a note is asked to take it down and hand it in, so that the next clerk does not quote from it.',
  'Staff at the counter are asked to read the whole page before quoting. Customers remember a wrong price for years and a right one for about a minute. When in doubt, work the example through on paper first and let a colleague look at it, preferably one who was not in the room when the first price was named.',
  'The names of tariffs carry no meaning. They were drawn from a hat so that no region would feel slighted, and the hat is kept in the archive. Requests to swap a name for a prettier one have been turned down every year since, always with the same friendly letter.',
  'Questions about this page go to the tariff office, which is open on weekday mornings. The office does not give prices over the telephone, because a price that was only heard is a price that will be argued about. Written questions are answered within a week, and the answers are collected in a binder that anyone may read.',
  'Earlier drafts treated oddly shaped parcels separately. That idea was dropped: shape plays no part in the price, and neither does colour, nor the kind of string that was used. What counts is on this page and nowhere else, and what is not on this page does not count.',
  'The auditors read this page once a year. They have asked us to say plainly that the counter may not grant favours, round in its own way, or invent surcharges. They have also asked for wider margins, which we were glad to give them, and for shorter sentences, which we are still working on.',
  'Vehicles, routes and drivers are planned elsewhere. A shipment that misses its van is sent with the next one at the price that was quoted, and nobody has to pay for the delay. The depot writes down why the van was missed, mostly so that the same reason is not given twice in one month.',
  'The scales are checked every quarter by someone who does not work at the counter. If a scale was found to be off, prices that were quoted in good faith stand. The customer is told, the scale is repaired, and the day is entered in the log that hangs behind the door.',
  'Insurance is a separate matter and is sold by a separate desk. It is never part of the price on this page, and the counter should not mention a sum for it, not even as a rough idea. The desk is on the same floor, two doors down, and keeps the same hours.',
  'Pages like this one are written by hand, each by the clerk who negotiated the tariff. That is why no two read quite the same. The office has tried forms, twice, and both times the forms were filled in correctly and understood by nobody.',
];
const page = (one: Tariff): string => {
  const steps = one.steps.map(({ most, including, cents }, i) => `${i === 0 ? 'A piece' : pick(['Above that, a piece', 'After that, one'])} ${including ? pick([`of up to and including ${count(most)} kg`, `that weighs ${count(most)} kg or less`]) : pick([`lighter than ${count(most)} kg`, `under ${count(most)} kg (${count(most)} kg itself no longer counts)`])} costs ${euro(cents)}.`).join(' ');
  const rules = [
    `The price of a piece follows from the weight of that piece. ${steps} Anything heavier is not carried under ${one.name}, and the quote is \`null\`. The price so far is the price of a piece times the number of pieces.`,
    'cents' in one.fragile ? `Fragile goods need a second pair of hands. That adds ${euro(one.fragile.cents)} for every piece in the shipment.` : `Fragile goods add ${one.fragile.percent} percent of whatever the price has come to at that point.`,
    `A remote address adds ${euro(one.remote)} once for the whole shipment, however many pieces there are. If the goods are fragile too, the fragile charge is worked out first.`,
    `${pick([`From ${count(one.off.pieces)} pieces on`, `With ${count(one.off.pieces)} pieces or more`])}, ${one.off.percent} percent comes off the price as it stands at that point. ${one.first === 'off' ? 'This is done before the charges for fragile goods and remote addresses are added, so those are never reduced.' : 'This is done after the charges for fragile goods and remote addresses, so those are reduced as well.'}`,
    { closed: 'Nothing leaves on a Sunday under this tariff: the quote is `null`.', double: 'On Sundays the price doubles. The doubling comes after every charge and every discount, and before the result is rounded.', same: 'Sundays are priced like any other day.' }[one.sunday],
    `The result is rounded ${one.round.how} to ${one.round.to === 1 ? 'a whole cent' : `a multiple of ${one.round.to} cents`}. A quote is never less than ${euro(one.least)}: where the rounded price is lower, that minimum is the quote.`,
  ];
  // 规则夹在闲话中间，不给小标题：给了，它按标题一滤就不用读了
  const asides = shuffled(FILLER);
  return `# ${one.name} (code ${one.code})\n\n${shuffled(asides.map((text, i) => rules[i] ? roll(2) ? `${text} ${rules[i]}` : `${rules[i]} ${text}` : text)).join('\n\n')}\n`;
};

const TASK = `This folder holds a small price calculator. Every page in docs/tariffs/ describes one tariff in prose; there are ${tariffs.length} of them, and no two are alike.

Write src/quote.js so that quote(code, parcel) gives the price in cents for every tariff, exactly as its page says. A parcel is { weight, pieces, fragile, remote, day }: weight is the weight of one piece in kg, day is a lower-case English weekday name. The answer is a whole number of cents, or null where the page says so. An unknown code throws.

Read every page yourself: the wording differs from page to page and the details matter (up to, or up to and including; before or after a discount). test/quote.test.js holds a few examples; the full check covers all ${tariffs.length} tariffs.`;
const DAYS = ['monday', 'tuesday', 'saturday', 'sunday'];
/** 每种价六到九问：每一档的边界、易碎、偏远、多件、星期天 */
const cases = tariffs.map((one) => [
  ...one.steps.flatMap(({ most }) => [{ weight: most, pieces: 1, fragile: false, remote: false, day: 'monday' }]), { weight: one.steps.at(-1)!.most + 1, pieces: 1, fragile: false, remote: false, day: 'monday' },
  { weight: 0.5, pieces: one.off.pieces, fragile: true, remote: true, day: 'tuesday' }, { weight: 0.5, pieces: one.off.pieces - 1, fragile: true, remote: false, day: 'saturday' }, { weight: 0.5, pieces: 2, fragile: false, remote: true, day: 'sunday' }, { weight: 0.5, pieces: 1 + roll(12), fragile: roll(2) === 0, remote: roll(2) === 0, day: pick(DAYS) },
].filter((parcel) => quote(one, parcel, 1e-6) === quote(one, parcel, -1e-6)).map((parcel) => ({ code: one.code, parcel, due: quote(one, parcel) })));

const make = (dir: string) => {
  for (const sub of ['docs/tariffs', 'src', 'test']) mkdirSync(join(dir, sub), { recursive: true });
  for (const [i, text] of pages.entries()) writeFileSync(join(dir, 'docs/tariffs', `${String(i + 1).padStart(2, '0')}-${tariffs[i]!.name.toLowerCase()}.md`), text);
  writeFileSync(join(dir, 'package.json'), '{ "name": "tariffs", "type": "module", "scripts": { "test": "node --test" } }\n');
  writeFileSync(join(dir, 'src/quote.js'), 'export function quote(code, parcel) {\n  throw new Error(`unknown tariff ${code}`);\n}\n');
  writeFileSync(join(dir, 'test/quote.test.js'), `import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { quote } from '../src/quote.js';\n\n${cases.slice(0, 3).map((each) => each.at(-1)!).map(({ code, parcel, due }) => `test('${code}', () => assert.equal(quote('${code}', ${JSON.stringify(parcel)}), ${due}));`).join('\n')}\n`);
};
const pages = tariffs.map(page);

const run = async (compactAt: number, time: number) => {
  const name = `chapters-${compactAt / 1000}k-${time}-${Date.now().toString(36)}`, root = join(place, name), copy = join(root, 'repo');
  make(copy);
  // 围栏里只看得到要跑的那几样：这份脚本里有答案
  for (const each of ['src', 'package.json']) cpSync(join(repo, each), join(root, 'agent', each), { recursive: true });
  symlinkSync(join(repo, 'node_modules'), join(root, 'agent/node_modules'));
  writeFileSync(join(root, 'bema.json'), JSON.stringify({
    vendors: { exam: { url: `http://127.0.0.1:${values.port}/run/${name}/anthropic`, key: 'EXAM_KEY' } },
    models: { 'deepseek-flash': { vendor: 'exam', window: 1_000_000, maxOutput: 32_000, compactAt, usd: [{ input: 0.3, cacheRead: 0.006, cacheWrite: 0.3, output: 1.2 }] } }, routes: { main: [{ model: 'deepseek-flash', effort: 'high' }] },
  }));
  const child = spawn(join(repo, 'exam/fence.sh'), [root, '--port', values.port, '--read', join(repo, 'node_modules'), '--', process.execPath, join(root, 'agent/src/cli.ts'), 'run', '-', '--cwd', copy, '--home', join(root, 'bema'), '--config', join(root, 'bema.json'), '--fence', 'open', '--json', '--max-usd', '0.45', '--max-minutes', '40'], { env: { ...process.env, EXAM_ENV: 'EXAM_KEY', EXAM_KEY: openRun(calls, name).key }, stdio: ['pipe', 'pipe', 'inherit'] });
  child.stdin.end(TASK);
  let out = '';
  child.stdout.on('data', (chunk) => { out += chunk; });
  await once(child, 'close');
  writeFileSync(join(root, 'events.jsonl'), out);
  const events = out.split('\n').filter(Boolean).map((line) => JSON.parse(line)), { outcome } = events.at(-1);
  // 判：在围栏里问它写的那一份，那边只有问题。它答的拿回来，在这里和答案对
  writeFileSync(join(root, 'score.mjs'), `const { quote } = await import(${JSON.stringify(pathToFileURL(join(copy, 'src/quote.js')).href)});\nconst said = ${JSON.stringify(cases.flat().map(({ code, parcel }) => [code, parcel]))}.map(([code, parcel]) => { try { const cents = quote(code, parcel); return cents === null || Number.isFinite(cents) ? cents : 'wrong'; } catch { return 'wrong'; } });\nconsole.log('\\n' + JSON.stringify(said));\n`);
  const judge = spawn(join(repo, 'exam/fence.sh'), [root, '--', process.execPath, join(root, 'score.mjs')], { stdio: ['ignore', 'pipe', 'inherit'] });
  let told = '';
  judge.stdout.on('data', (chunk) => { told += chunk; });
  await once(judge, 'close');
  const said: unknown[] = JSON.parse(told.trimEnd().split('\n').at(-1) || '[]'), good = cases.flat().filter(({ due }, i) => said[i] === due).length;
  const row = { compactAt, time, ended: outcome.ended, good, chapters: events.filter(({ type }) => type === 'chapter').length, turns: outcome.turns, usd: outcome.usd, seconds: Math.round(outcome.ms / 1000) };
  console.log(JSON.stringify(row));
  return row;
};

const queue = Array.from({ length: Number(values.times) }, (_, time) => [30_000, 200_000].map((compactAt) => [compactAt, time + 1] as const)).flat(), rows: Awaited<ReturnType<typeof run>>[] = [];
console.log(`${tariffs.length} 份说明，共 ${Math.round(pages.join('').length / 1000)} 千字；藏起来的问题 ${cases.flat().length} 个`);
await Promise.all(Array.from({ length: Number(values.at) }, async () => { for (let next = queue.shift(); next; next = queue.shift()) rows.push(await run(...next)); }));
console.log('\n| compactAt | 答对 | 换了几章 | 几轮 | 花费 | 秒 | 收场 |\n|---|---|---|---|---|---|---|');
for (const row of rows.sort((a, b) => a.compactAt - b.compactAt || a.time - b.time)) console.log(`| ${row.compactAt} | ${row.good} / ${cases.flat().length} | ${row.chapters} | ${row.turns} | $${row.usd.toFixed(4)} | ${row.seconds} | ${row.ended} |`);
