#!/usr/bin/env node
// 命令行（契约“命令行”一节）。退出码：0 做完，1 别的收场，2 用法或配置写错，130 被叫停。
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { configIn, openBook } from './book.ts';
import { builtin, openAgent, UsageError, type Agent, type Event, type Fence, type Limits, type Network, type Outcome, type Run } from './index.ts';

const USAGE = `用法：
  bema run [选项] "题面"                    题面写成 -，从标准输入读
  bema resume <会话> [选项] ["新的话"]
  bema say <会话> "插一句"
  bema stop <会话>
  bema list | show <会话> | cost [--since 日期]

  --id <号>  --cwd <夹>  --home <夹>  --config <文件>  --route <名字>  --system <文件>  --tools <名字,…>
  --fence workspace | read-only | open   --network off | local | on
  --max-usd <数>  --max-turns <数>  --max-minutes <数>  --group <名字>  --group-usd <数>
  --trust-project  --skills <夹>  --mcp <文件>  --remember <范围>  --delegate  --result-schema <文件>  --json`;

const text = { type: 'string' } as const, flag = { type: 'boolean' } as const;
const COMMON = { home: text, json: flag }, SPEAK = { home: text }, SPEND = { config: text, cwd: text, fence: text, network: text, 'max-usd': text, 'max-turns': text, 'max-minutes': text, 'group-usd': text };
const OPTIONS: Record<string, Record<string, typeof text | typeof flag>> = {
  run: { ...COMMON, ...SPEND, id: text, route: text, system: text, tools: text, group: text, 'trust-project': flag, skills: text, mcp: text, remember: text, delegate: flag, 'result-schema': text },
  resume: { ...COMMON, ...SPEND, mcp: text },
  say: SPEAK, stop: SPEAK, list: COMMON, show: COMMON, cost: { ...COMMON, since: text },
};

const wrong = (why: string): never => { throw new UsageError(why); };
const number = (values: Record<string, unknown>, name: string) => {
  if (values[name] === undefined) return undefined;
  const value = Number(values[name]);
  return Number.isFinite(value) && value > 0 ? value : wrong(`--${name} 要一个大于零的数，给的是 ${values[name]}`);
};
const readText = (path: string) => { try { return readFileSync(path === '-' ? 0 : path, 'utf8'); } catch (error) { return wrong(`读不了 ${path}：${(error as Error).message}`); } };
/** 写坏了的只说在哪一行：Node 说的带着旁边的几个字，外接服务的文件里常有钥匙（契约 L3） */
const readJson = (path: string) => {
  const text = readText(path);
  try { return JSON.parse(text); } catch (error) { const line = /line (\d+)/.exec((error as Error).message)?.[1]; return wrong(`${path} 不是 JSON${line ? `，坏在第 ${line} 行` : ''}`); }
};

/** 一行，终端的控制符去掉：文件名里也能藏 */
const brief = (value: unknown, most: number) => {
  const line = (typeof value === 'string' ? value : JSON.stringify(value)).replace(/[\s\x00-\x1f\x7f-\x9f]+/g, ' ').trim();
  return line.length > most ? `${line.slice(0, most)}…` : line;
};
/** 给人看的进度，写到标准错误。派出去的各说各的，前面写明是第几件 */
const progress = (main: string) => {
  const said = new Map<string, string>();
  return (event: Event) => {
    const { session } = event, words = said.get(session) ?? '', line = (mark: string, words: string) => process.stderr.write(`${mark} ${session === main ? '' : `[${session.split('.').at(-1)}] `}${words}\n`);
    if (event.type === 'start' && session === main) line('▷', `会话 ${session}`);   // 说话、叫停、断了再接，都要这个号
    else if (event.type === 'text') said.set(session, words + event.text);
    else if (event.type === 'usage' && event.dropped) said.delete(session);   // 没答完就断了的，重问的那一次从头再说
    else if (event.type === 'tool' || event.type === 'end' && session !== main) {
      if (words.trim()) line('·', brief(words, 500));
      said.delete(session);
      if (event.type === 'tool') line('→', `${event.name} ${brief(event.input, 200)}`); else line('■', event.outcome.ended);
    } else if (event.type === 'result' && event.error) line('✗', brief(event.text, 200));
    else if (event.type === 'notice') line('!', brief(event.text, 300));
    else if (event.type === 'chapter') line('§', '开了新的一章');
  };
};
const DID = { read: '读 ', write: '写 ', network: '连 ', other: '' };
const summary = ({ session, ended, why, turns, usd, ms, blocked }: Outcome) => [
  `${ended}：${brief(why, 300)}`, `${turns} 轮，$${usd.toFixed(4)}，${(ms / 1000).toFixed(0)} 秒，会话 ${session}`,
  ...(blocked ?? []).map(({ what, target, by, times }) => brief(`围栏挡下 ${times} 次：${DID[what]}${target}${by && `（${by}）`}`, 300)),
].join('\n');

/** 开一个会话，跟着它跑到收场，交回退出码。先接好信号再开：刚写进库、还没接上时来的一声，会把进程直接杀掉 */
const follow = async (agent: Agent, open: () => Run, json: boolean, wants: (id: string) => boolean): Promise<number> => {
  let run: Run | undefined;
  const halt = () => void run?.stop();
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, halt);
  process.on('SIGHUP', process.stdout.isTTY || process.stderr.isTTY ? halt : () => {});   // 两样都不接终端的，例如 nohup 起的，关了终端照跑
  for (const stream of [process.stdout, process.stderr]) stream.on('error', halt);   // 读的那一头关了，没有人看了
  run = open();
  const show = progress(run.id);
  for await (const event of run) if (json) console.log(JSON.stringify(event)); else show(event);
  const outcome = await run.outcome, { result, text } = outcome;
  if (!json) {
    process.stderr.write(`${summary(outcome)}\n`);
    // 要了结果的，标准输出只有那份结果：没交成的，它说的话写到标准错误
    if (result !== undefined) console.log(JSON.stringify(result)); else if (text) (wants(run.id) ? console.error : console.log)(text);
  }
  return outcome.ended === 'done' ? 0 : outcome.ended === 'stopped' ? 130 : 1;
};

type Values = Record<string, string | boolean | undefined>;
const go = async (command: 'run' | 'resume', values: Values, [first, second]: string[], json: boolean) => {
  const one = (name: string) => values[name] as string | undefined;
  const place = { cwd: one('cwd'), fence: one('fence') as Fence | undefined, network: one('network') as Network | undefined };
  const limits: Limits = { usd: number(values, 'max-usd'), turns: number(values, 'max-turns'), minutes: number(values, 'max-minutes') }, groupUsd = number(values, 'group-usd');
  const mcp = one('mcp') === undefined ? undefined : readJson(one('mcp')!), spec = command === 'resume' ? null : {
    task: first === '-' ? readText('-') : first!, limits, id: one('id'), ...place, route: one('route'), group: one('group'), groupUsd, system: one('system') === undefined ? undefined : readText(one('system')!),
    trustProject: values['trust-project'] as true | undefined, skills: one('skills') === undefined ? undefined : [one('skills')!], mcp, remember: one('remember'),
    delegate: values.delegate ? {} : undefined, result: one('result-schema') === undefined ? undefined : readJson(one('result-schema')!),
    tools: one('tools')?.split(',').map((name) => Object.hasOwn(builtin, name) ? builtin[name as keyof typeof builtin] : wrong(`没有自带的工具 ${name}，有的是 ${Object.keys(builtin).join('、')}`)),
  };
  const agent = openAgent({ home: one('home'), config: one('config') ?? configIn(one('home')) });
  // 要了格式化的结果没有。同号再开的，result 和上次不一样会抛错，看这次的就行；接着跑的看有没有 finish：使用者自己的工具也叫这个名字的，从命令行给不了，接不上
  const wants = (id: string) => spec ? spec.result !== undefined : agent.session(id)!.tools.some(({ name }) => name === 'finish');
  try {
    return await follow(agent, () => spec ? agent.run(spec) : agent.resume(first!, { say: second, ...place, limits, groupUsd, mcp }), json, wants);
  } finally { await agent.close(); }
};

/** 只看不跑的那几个 */
const look = (command: string, values: Values, [first, second]: string[], json: boolean): number => {
  const book = openBook(values.home as string | undefined), line = (value: unknown) => console.log(JSON.stringify(value));
  try {
    if (command === 'list') {
      for (const one of book.sessions()) {
        if (json) { line(one); continue; }
        const running = !one.outcome && book.store.runs(one.id), outcome = one.outcome ?? (running ? undefined : book.session(one.id)!.outcome);   // 列出来以后才收场的，再看一眼
        console.log([one.id, new Date(one.startedAt).toLocaleString('sv'), outcome ? `${outcome.ended} $${outcome.usd.toFixed(4)}` : running ? '在跑' : '断了', brief(one.task, 80)].join('  '));
      }
      return 0;
    }
    if (command === 'cost') {
      const day = values.since as string | undefined, since = day === undefined ? undefined : new Date(`${day}T00:00`);   // 从本地那一天的零点算起
      if (since && since.toLocaleDateString('sv') !== day) return wrong(`--since 要一个日期，写成 2026-01-31 这样，给的是 ${day}`);   // 二月三十日读得出来，成了三月二日
      for (const row of book.cost({ since })) if (json) line(row); else console.log([row.session, row.group ?? '-', row.model, `${row.calls} 次`, `$${row.usd.toFixed(4)}`, `入 ${row.tokens.input}＋缓存 ${row.tokens.cacheRead}`, `出 ${row.tokens.output}`].join('  '));
      return 0;
    }
    const info = book.session(first!) ?? wrong(`没有会话 ${first}`);
    if (command === 'show') {
      if (json) line(info);
      for (const entry of book.entries(first!)) {
        const { id, session: _, at, kind, ...more } = entry;
        if (json) line(entry); else console.log(`${id}  ${new Date(at).toLocaleTimeString('sv')}  ${kind}  ${brief('text' in more ? more.text : more, 300)}`);
      }
      if (!json && info.outcome) console.log(summary(info.outcome));
      return 0;
    }
    const sent = book.post(first!, command as 'say' | 'stop', second);
    console.log(sent ? '送到了' : `会话 ${first} 没在跑，没有送。要接着跑，用 resume`);
    return sent ? 0 : 1;
  } finally { book.store.close(); }
};

const main = async (): Promise<number> => {
  const [command = '', ...args] = process.argv.slice(2);
  if (['', '--help', '-h', 'help'].includes(command)) { console.log(USAGE); return command ? 0 : 2; }
  if (!Object.hasOwn(OPTIONS, command)) return wrong(`没有 ${command} 这个命令\n${USAGE}`);
  let parsed: { values: Values; positionals: string[]; tokens: { kind: string; name?: string }[] };
  try { parsed = parseArgs({ args, allowPositionals: true, options: OPTIONS[command]!, tokens: true }); } catch (error) {
    const { code, message } = error as NodeJS.ErrnoException, name = /'(-[^' ]*)/.exec(message)?.[1];
    if (name === '--help' || name === '-h') { console.log(USAGE); return 0; }
    return wrong(code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' ? `没有 ${name} 这个选项。要说的话以横线开头的，前面单独写一个 --` : `选项 ${name} 后面少了值，或者不该有值`);
  }
  for (const [name, value] of Object.entries(parsed.values)) if (value === '') return wrong(`--${name} 是空的`);
  const given = parsed.tokens.flatMap(({ name }) => name ?? []), twice = given.find((name, i) => given.indexOf(name) !== i);
  if (twice) return wrong(`--${twice} 写了两遍，只许写一遍`);   // 不说，就只有后一遍作数
  const { values, positionals } = parsed, most = { list: 0, cost: 0, run: 1, stop: 1, show: 1, resume: 2, say: 2 }[command]!;
  if (positionals.length > most || positionals.length < (command === 'resume' ? 1 : most)) return wrong(`${command} 后面要 ${command === 'resume' ? '1 到 2' : most} 样，给了 ${positionals.length} 样${command === 'run' ? '。题面要放在引号里' : ''}`);
  return command === 'run' || command === 'resume' ? go(command, values, positionals, values.json === true) : look(command, values, positionals, values.json === true);
};

try { process.exitCode = await main(); } catch (error) {
  if (!(error instanceof UsageError)) throw error;
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 2;
}
// 该写的都写完了，当场就退：让 Node 自己收拾，它先把接信号的卸掉，这几毫秒里又来一声的，就不是 130 了
process.on('exit', () => process.exit());
