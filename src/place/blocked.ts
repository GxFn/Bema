// 围栏挡了什么（契约 F8）：内核每拒绝一次，日志里有一行，带着会话的号。整个进程只开一个 log stream，按号分给各个会话；没有会话在跑就关。
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Blocked } from '../types.ts';
import type { Notes, Running } from './job.ts';
import { launch } from './process.ts';

const MOST = 20, KEEP = 10_000;   // 交出去最多几行，手里最多记几样
/** “2 duplicate reports for ” 是说同样的又来了两次。最后一行是我们的号，后面跟着的，要么说这个口是本机的（日志里只写口，不写地址），要么是暗号 */
const LINE = /^(?:(\d+) duplicate reports? for )?Sandbox: ([^]*?)\(\d+\) deny\(\d+\) (\S+) ?([^]*)\n([\w-]+)(?:\/(local)|\/(\d+)\/\d+)?$/;
/** 平常的命令自己顺手做的，挡了也不碍事：go 记的统计，Xcode 找工具时留的缓存、找的服务，git stash 总要试着删一下 .git；查名字时系统库问内核“从哪个地址出去”，连 localhost 都要问，日志里对着哪里是空的 */
const IDLE = /\/Library\/(Application Support\/go\/telemetry|Caches\/com\.apple\.DeveloperTools)(\/|$)|^git file-write-unlink .*\/\.git$|^xcodebuild mach-lookup com\.apple\.lsd\.mapdb$| network-outbound $/;
const KIND: [RegExp, Blocked['what']][] = [[/^file-read/, 'read'], [/^file-/, 'write'], [/^network/, 'network'], [/./, 'other']];

export interface Watch {
  /** 听得见了没有。听不见的，等一会儿就答不是 */
  ready: Promise<boolean>;
  add(row: Blocked): void;
  /** 到现在为止挡了什么。前面的都到齐了再交，最多等 ms 毫秒；日志没开起来、半路断了、没等到的，是空的 */
  rows(ms: number): Promise<Blocked[] | null>;
  end(): void;
}
/** its：起来了的那个进程。整个进程共用它，哪个会话在听，就在哪个会话名下记一笔，自己收场时划掉：只记在头一个名下，那一个关了，别人会当它没了主人，停掉它（契约 F7） */
interface Ear { dead: boolean; its?: Pick<Running, 'pid' | 'started'>; sessions: Map<string, { add(row: Blocked): void; notes: Notes }>; marks: Map<string, () => void>; end(): void }
let ear: Ear | undefined, serial = 0;

const LOG = { id: 0, call: '', command: 'log stream' }, WANTED = 'processID == 0 AND sender == "Sandbox" AND eventMessage CONTAINS "bema-"';
const listen = (): Ear => {
  const one: Ear = { dead: false, sessions: new Map(), marks: new Map(), end: () => { one.dead = true; } };
  // 我们没了，它的标准输入断开，日志跟着停；日志自己没了，标准输出断开，我们知道
  launch('{ /usr/bin/log stream --style ndjson --predicate "$1" & exec >&-; read -r; kill $!; }', [WANTED], { stdio: ['pipe', 'pipe', 'ignore'], env: {} }, (its) => { one.its = its; for (const { notes } of one.sessions.values()) notes.started({ ...LOG, ...its }); }).then(({ child }) => {
    let held = '';
    const hear = (line: string) => {
      const found = line.startsWith('{') ? LINE.exec(JSON.parse(line.replace(/\\(.)/g, (pair, next) => '"\\/bfnrtu'.includes(next) ? pair : `\\${pair}`)).eventMessage) : null;   // 名字里有 DEL 的，它写成 \^?，不合 JSON 的规矩，照字面收下
      if (!found) return;
      const [, more, by, action, target, tag, local, mark] = found;
      if (IDLE.test(`${by} ${action} ${target}`)) return;
      if (mark) one.marks.get(`${tag}/${mark}`)?.();
      else {
        const what = KIND.find(([like]) => like.test(action!))![1];
        one.sessions.get(tag!)?.add({ what, target: what === 'other' ? `${action} ${target}`.trim() : target === '/private/var/run/mDNSResponder' ? 'DNS' : target!.replace(/^remote:/, '').replace(/^\*/, local ? 'localhost' : '*'), by: by!, times: Number(more ?? 1) });
      }
    };
    // 自己按换行切：readline 把 U+2028 也当换行，文件的名字里可以有它
    child.stdout!.setEncoding('utf8').on('data', (chunk: string) => { const lines = (held + chunk).split('\n'); held = lines.pop()!; lines.forEach(hear); }).on('close', () => { one.dead = true; });
    const over = one.dead;
    one.end = () => { child.stdin!.destroy(); };
    if (over) one.end();
  }, () => { one.dead = true; });
  return one;
};
/** 故意碰一下，等日志里看见它：听得见；在它前面的也都到了，同样的几行原来压着不发，要等下一行不一样的来 */
const heard = async (one: Ear, tag: string, until: number) => {
  const mark = `${tag}/${serial++}`;
  let seen = false, wake = () => {};
  one.marks.set(mark, () => { seen = true; wake(); });
  for (let i = 0; !seen && !one.dead && Date.now() < until; i++) {
    spawn('/usr/bin/sandbox-exec', ['-p', `(version 1)(allow default)(deny process-exec* (with message "${mark}/${i}"))`, '/usr/bin/true'], { stdio: 'ignore', env: {} }).on('error', () => {});
    await new Promise<void>((done) => { wake = done; setTimeout(done, 200).unref(); });
  }
  one.marks.delete(mark);
  return seen;
};

export const watchBlocked = (tag: string, notes: Notes): Watch => {
  const rows = new Map<string, Blocked>(), one = ear && !ear.dead ? ear : ear = listen();
  let over = 0;
  const add = (row: Blocked) => {
    const key = `${row.what}\0${row.target}\0${row.by}`, had = rows.get(key);
    if (had) had.times += row.times; else if (rows.size < KEEP) rows.set(key, { ...row }); else over += row.times;
  };
  one.sessions.set(tag, { add, notes });
  if (one.its) notes.started({ ...LOG, ...one.its });
  const ready = heard(one, tag, Date.now() + 5000);
  return {
    ready, add,
    async rows(ms) {
      const until = Date.now() + ms;
      if (!(await Promise.race([ready, sleep(ms, false, { ref: false })]) && await heard(one, tag, until))) return null;
      const all = [...rows.values()].sort((a, b) => b.times - a.times), rest = all.length > MOST ? all.splice(MOST - 1) : [];
      return rest.length > 0 ? [...all, { what: 'other', target: `另外 ${rest.length} 样`, by: '', times: rest.reduce((sum, { times }) => sum + times, over) }] : all;
    },
    end() {
      one.sessions.delete(tag);
      if (one.its) notes.gone({ ...LOG, ...one.its });
      if (one.sessions.size > 0) return;
      one.end();
      if (ear === one) ear = undefined;
    },
  };
};
