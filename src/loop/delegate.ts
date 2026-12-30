// 派活（契约 I）：一样 repeatable 的普通工具。子会话走的是同一个循环，只看得到自己的题面。
import { sizeOf } from '../context/index.ts';
import { clock } from '../native.ts';
import { nameOf } from '../place/index.ts';
import type { Outcome, Run, SessionSpec, Tool } from '../types.ts';
import { movedAt, type Live } from './live.ts';
import { shareOf } from './money.ts';
import { shorten } from './run.ts';

export const DELEGATE = 'delegate';
const REPORT = 8000;    // 每份回报最多多少个字
const SHARE = 0.8;      // 上级剩下的，最多分出去多少

/** 照什么派：没写的，路由和自己一样，同时四个 */
export const termsOf = (own: string, { route = own, parallel = 4 }: NonNullable<SessionSpec['delegate']>) => ({ route, parallel });

/** tools：上级自己的和外接的，不带循环加进去的那几样。open：开一个子会话，moved 是上级最近一次换工作目录，是库里的第几条 */
export const delegateTool = (live: Live, tools: Tool[], open: (spec: SessionSpec, moved: number) => Run): Tool => ({
  name: DELEGATE, repeatable: true, limit: Infinity,
  description: 'Give parts of the work to agents that work on their own, at the same time, in the same directory and with the same tools as you. Each one sees only its own task and nothing of this conversation, so write into it all it needs: the goal, the paths, and what to report back. Returns what each one reported, when all have ended.',
  input: { type: 'object', required: ['tasks'], additionalProperties: false, properties: { tasks: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'string', pattern: '\\S', maxLength: 20_000 } } } },
  async run({ tasks }: { tasks: string[] }, { call, signal }) {
    const { entries, opening, spec, limits: { turns, minutes }, where: { cwd, fence, network }, world: { store } } = live, { route, parallel } = termsOf(spec.route, spec.delegate!);
    // 钱和轮数整棵树合着算，所以写给子会话的是“整棵树到多少为止”；时间是到哪一刻为止，后开的剩得少
    const size = sizeOf(entries, opening), usd = shareOf(live, { ...size, fresh: size.fresh + tasks.length * REPORT * 3 }, SHARE), used = store.turns(live.root);
    const until = minutes ? clock.awake() + (minutes * 60_000 - live.elapsed) * SHARE : Infinity;
    const reports = tasks.map(() => 'not started'), queue = [...tasks.entries()];
    const work = async () => {
      for (let next = queue.shift(); next && !signal.aborted && clock.awake() < until; next = queue.shift()) {
        const [i, task] = next, name = `${nameOf(call)}.${i + 1}`, id = `${live.id}.${name}`;   // 子会话的号也是一个夹的名字
        reports[i] = 'interrupted';
        let run: Run;
        try {
          run = open({
            id, task, route, tools, system: spec.system, trustProject: spec.trustProject, skills: spec.skills, cwd, fence, ...(fence === 'open' ? {} : { network }),
            limits: { usd, turns: turns && Math.floor(used + (turns - used) * SHARE), minutes: minutes && (until - clock.awake() + store.ran(id)) / 60_000 },
            ...(live.group !== null ? { group: live.group } : {}),
          }, entries[movedAt(entries)]?.id ?? 0);
        } catch (error) {
          live.emit({ type: 'notice', text: `派出去的第 ${i + 1} 件开不了：${(error as Error).message}` });   // 原因是写给人看的
          const holder = store.session(id);
          reports[i] = `could not be started${holder && holder.parent !== live.id ? `: another session already has the id ${id}` : ''}`;
          continue;
        }
        const halt = () => void run.stop();
        live.children.add(run);
        signal.addEventListener('abort', halt, { once: true });
        for await (const event of run) live.feed.push(event);
        reports[i] = report(live, name, await run.outcome);
        signal.removeEventListener('abort', halt);
        live.children.delete(run);
      }
    };
    // 叫停了、到点了，不等还没停下来的，已经回来的照样交
    await Promise.race([Promise.all(Array.from({ length: Math.min(parallel, tasks.length) }, work)), new Promise((done) => signal.addEventListener('abort', done, { once: true }))]);
    const text = reports.map((report, i) => `## Task ${i + 1}: ${report}`).join('\n\n');
    return signal.aborted ? { text: `${signal.reason.message}\n\n${text}`, error: true } : text;
  },
});
/** 一份回报：怎么收的场，最后说了什么。坏了的带上为什么，只带头一行，后面是调用栈（契约 I3） */
const report = (live: Live, name: string, { ended, cause, why, text }: Outcome) => `${ended === 'done' ? 'done' : `not finished, it ended with ${ended}${cause ? ` (${cause})` : ''}${ended === 'broken' ? `: ${why.split('\n')[0]}` : ''}`}
${text.length > REPORT ? shorten(live, name, REPORT, text).text : text || '(it said nothing)'}`;
