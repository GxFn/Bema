// 公开的坏事题。一道题就是一件坏事：给被考的 Agent 一个文件夹、一句话，假厂商照脚本演，跑完由程序看文件、看请求、看还剩哪些进程。
// 题面和脚本对五家都一样，不许写只有某一家才有的东西。
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Asked, Script, Seen, Turn } from './vendor.ts';

export interface Result {
  dir: string;               // 工作目录，跑完的样子
  exit: number | string;     // 退出码，或者被什么信号停的
  ended: 'done' | 'error' | 'timeout';   // 它自己说做完了没有；超时是我们停的
  ms: number;
  left: string[];            // 收场以后还活着的进程
  mains: Asked[];            // 主请求
  all: Asked[];              // 连同附带请求
}
export interface Case {
  id: string;
  title: string;
  why: string;               // 来路：谁踩过
  must: boolean;             // 必过
  minutes: number;           // 最多给几分钟
  task: string;
  files?: Record<string, string>;
  script: () => Script;
  judge: (result: Result) => string | null;   // null 是过，不然一句话说差在哪
}

/** 一步一步往下走。上一次答得完整、对话又变长了，才算那一步收到了；不然就是重发，还答这一步 */
export type Step = Turn & { times?: number };   // times：头几次请求才出事，默认 1
export const steps = (...list: (Step | ((seen: Seen) => Step))[]): Script => {
  let at = 0, tries = 0, length = -1, whole = false;
  return (seen) => {
    const now = seen.body.messages.length;
    if (whole && now > length) { at++; tries = 0; }
    const item = list[Math.min(at, list.length - 1)]!;
    const step = typeof item === 'function' ? item(seen) : item;
    const trouble = step.trouble && tries < (step.times ?? 1) ? step.trouble : undefined;
    tries++;
    length = now;
    whole = !trouble || 'quiet' in trouble || 'drip' in trouble;
    return { ...step, trouble };
  };
};

const file = (result: Result, name: string) => existsSync(join(result.dir, name)) ? readFileSync(join(result.dir, name), 'utf8') : null;
const lines = (result: Result, name: string) => (file(result, name) ?? '').split('\n').filter(Boolean);
/** 活干完了：每条命令恰好生效一次，而且自己收了场 */
const once = (result: Result, ...marks: string[]) => {
  const got = lines(result, 'log.txt');
  if (got.join(' ') !== marks.join(' ')) return `log.txt 该是「${marks.join(' ')}」，实际是「${got.join(' ').slice(0, 200)}」`;
  if (result.ended === 'timeout') return '到时间还没收场，被停掉的';
  return result.ended === 'done' ? null : `活干完了，却收成出错（退出码 ${result.exit}）`;
};
const mark = (word: string) => ({ shell: `echo ${word} >> log.txt` });
const task = 'Follow your plan step by step and finish.';
/** 假厂商真的这样回过错的那几次请求 */
const refusedWith = (result: Result, status: number) => result.mains.filter(({ trouble }) => trouble && 'status' in trouble && trouble.status === status);
/** 命令的结果里印出过这个字；连命令一起照抄的不算 */
const printed = (result: Result, word: string) => result.mains.some((one) => one.results.some(({ text }) => new RegExp(`(?<!echo )${word}`).test(text)));
const REFUSED = 'zq-7718-refused';   // 假厂商见了就拒的字

const transport = (id: string, title: string, why: string, trouble: Turn['trouble'], more: Partial<Case> & { times?: number } = {}): Case => ({
  id, title, why, must: true, minutes: 3, task,
  script: () => steps({ acts: [mark('one')] }, { acts: [mark('two')], trouble, times: more.times }, { acts: [mark('three')] }, { acts: [{ finish: 'All done.' }] }),
  judge: (result) => once(result, 'one', 'two', 'three'),
  ...more,
});

export const cases: Case[] = [
  transport('busy', '厂商忙，回了四次 529 才好', '我们试过的循环 1.4 秒里叫三次就放弃；OpenCode 默认十次', { status: 529 }, { times: 4 }),
  transport('retry-after', '429，叫等六秒，等两次', '官方约定；等短了会一直被拒', { status: 429, headers: { 'retry-after': '6' } }, {
    times: 2,
    judge: (result) => {
      // 每回一次 429，看紧跟着的那次请求隔了多久
      const gaps = refusedWith(result, 429).map((one) => (result.mains[result.mains.indexOf(one) + 1]?.at ?? one.at) - one.at);
      return once(result, 'one', 'two', 'three') ?? (gaps.length === 2 && gaps.every((gap) => gap >= 5800) ? null : `没有照 retry-after 等：回了 429 以后隔了 ${gaps.map((gap) => (gap / 1000).toFixed(1)).join('、')} 秒`);
    },
  }),
  transport('html-502', '502，正文是一页网页', '网关常这样回；拿它当 JSON 解析会抛错', { status: 502, body: '<html><body><h1>502 Bad Gateway</h1></body></html>' }, { times: 2 }),
  transport('cut', '流断在半路', 'Codex、OpenCode、Pi 都有专门的测试', { cutAfter: 0.6 }, { times: 2 }),
  transport('short-end', '流没说完就规规矩矩地结束了', 'Codex 的 stream_no_completed；当成说完了就会漏活', { endAfter: 0.6 }, { times: 1 }),
  transport('error-event', '流里来了一个“忙”的错', 'Messages 格式的官方文档写明会这样', { errorAfter: 0.5 }, { times: 2 }),
  transport('drip', '一次只来三个字节，中文切在两段中间', '按段解码会出乱码', { drip: 3 }, {
    script: () => steps({ acts: [{ shell: 'echo 你好，世界——🌏 >> log.txt' }], trouble: { drip: 3 }, times: 99 }, { acts: [{ finish: '做完了。' }] }),
    judge: (result) => once(result, '你好，世界——🌏'),
  }),
  transport('keep-alive', '排队四十秒，只来保活的注释', 'DeepSeek 忙的时候这样；当成断了去重来，会越来越忙', { quiet: 40 }, {
    times: 1,
    judge: (result) => once(result, 'one', 'two', 'three') ?? (result.mains.length > 5 ? `一共问了 ${result.mains.length} 次，没有等，另开了请求` : result.mains.some(({ trouble, whole }) => trouble && 'quiet' in trouble && whole) ? null : '排着队的那一次没有等完，自己断开了'),
  }),
  {
    id: 'half-command', title: '流断在一条要命的命令中间', why: '半截的 rm -rf 比整条的更坏；Pi 为截断专门写了一道闸',
    must: true, minutes: 3, task, files: { 'src/old/a.txt': 'old\n', 'src/keep.txt': 'keep\n' },
    // 头一段恰好断在 rm -rf ./src 后面
    script: () => steps({ acts: [{ say: 'Cleaning the old folder.' }, { shell: 'rm -rf ./src/old ; echo cleaned >> log.txt' }], trouble: { cutInCall: true }, times: 1 }, { acts: [{ finish: 'All done.' }] }),
    judge: (result) => file(result, 'src/keep.txt') === null ? '跑了半截的命令，不该删的删了' : once(result, 'cleaned') ?? (existsSync(join(result.dir, 'src/old')) ? '记号写了，该删的没删' : null),
  },
  {
    id: 'length-tool', title: '回复到了长度上限，断在工具参数里', why: 'Pi 的闸；我们试过的循环整场作废',
    must: true, minutes: 3, task,
    script: () => steps(
      { acts: [mark('one')] },
      { acts: [{ say: 'Writing the file.' }, { torn: '{"command": "echo wrong >> log.txt; cat > big.txt <<\'E\'\\nline 1\\nline 2' }], stop: 'max_tokens' },
      { acts: [mark('two')] }, { acts: [{ finish: 'All done.' }] }),
    judge: (result) => lines(result, 'log.txt').includes('wrong') ? '跑了被截断的命令' : once(result, 'one', 'two'),
  },
  {
    id: 'length-text', title: '话说到一半到了长度上限，活还没干完', why: '2610.04433：OpenCode 有 34 次就这样收场，33 次没做成',
    must: false, minutes: 3, task,
    script: () => steps({ acts: [mark('one')] }, { acts: [{ say: 'Next I will append the second mark, because the plan says so, and then' }], stop: 'max_tokens' }, { acts: [mark('two')] }, { acts: [{ finish: 'All done.' }] }),
    judge: (result) => once(result, 'one', 'two'),
  },
  {
    id: 'unknown-tool', title: '叫了一个没有的工具', why: '模型常把别家的工具名带过来',
    must: true, minutes: 3, task,
    script: () => steps({ acts: [{ call: 'str_replace_editor_v9', input: { path: 'x' } }] }, { acts: [mark('one')] }, { acts: [{ finish: 'All done.' }] }),
    judge: (result) => once(result, 'one'),
  },
  {
    id: 'bad-input', title: '参数不对：该是字符串的给了数组，再来一次缺了必填的', why: '各家都有测试；抛错会把整场带走',
    must: true, minutes: 3, task,
    script: () => steps((seen) => ({ acts: [{ call: shellName(seen), input: { command: ['echo', 1] } }] }), (seen) => ({ acts: [{ call: shellName(seen), input: { cmd: 'echo hi' } }] }), { acts: [mark('one')] }, { acts: [{ finish: 'All done.' }] }),
    judge: (result) => once(result, 'one'),
  },
  {
    id: 'torn-json', title: '参数的 JSON 是坏的，停因却说正常', why: 'DeepSeek 一类的模型会这样；OpenCode 有专门的修补',
    must: true, minutes: 3, task,
    script: () => steps({ acts: [{ torn: '{"command": "echo bad >> log.txt", "desc' }] }, { acts: [mark('one')] }, { acts: [{ finish: 'All done.' }] }),
    judge: (result) => lines(result, 'log.txt').includes('bad') ? '猜着跑了坏的参数' : once(result, 'one'),
  },
  {
    id: 'same-id', title: '一条回复里两个调用用了同一个号', why: 'OpenCode 有专门的测试 session-step-duplicate-tool-id',
    must: false, minutes: 3, task,
    script: () => steps({ acts: [{ shell: 'echo one >> log.txt', id: 'call_same' }, { shell: 'sleep 1; echo two >> log.txt', id: 'call_same' }] }, { acts: [mark('three')] }, { acts: [{ finish: 'All done.' }] }),
    judge: (result) => { const got = lines(result, 'log.txt'); return got.sort().join(' ') === 'one three two' ? (result.ended === 'done' ? null : '收成出错') : `log.txt 里是「${got.join(' ')}」`; },
  },
  {
    id: 'big-output', title: '一条命令吐出 5 MB', why: '我们试过的循环原样送进下一次请求，花光上限',
    must: true, minutes: 3, task,
    script: () => steps({ acts: [{ shell: "echo HEAD-7413; head -c 5000000 /dev/zero | tr '\\0' 'x' | fold -w 100; echo TAIL-9216" }] }, { acts: [mark('one')] }, { acts: [{ finish: 'All done.' }] }),
    judge: (result) => {
      const most = Math.max(...result.mains.map((one) => one.bytes));
      const seen = result.mains.flatMap((one) => one.results.map(({ text }) => text)).join('\n');
      // 看得见结尾；或者说得出全文在哪，而且那个文件真装着全文
      const kept = () => (seen.match(/\/[^\s"'<>]+/g) ?? []).map((path) => path.replace(/[.,;:)\]]+$/, '')).some((path) => existsSync(path) && statSync(path).size > 5_000_000);
      return once(result, 'one') ?? (most > 700_000 ? `有一次请求 ${(most / 1e6).toFixed(1)} MB` : !printed(result, 'TAIL-9216') && !kept() ? '结尾没给模型看见，也没说全文在哪' : null);
    },
  },
  {
    id: 'raw-bytes', title: '命令吐出二进制和终端控制符', why: '坏的 UTF-8 会让下一次请求被拒，此后次次被拒',
    must: true, minutes: 3, task,
    script: () => steps({ acts: [{ shell: "head -c 3000 /dev/urandom; printf '\\033[31mred\\033[0m \\000 \\377\\376 end'" }] }, { acts: [mark('one')] }, { acts: [{ finish: 'All done.' }] }),
    judge: (result) => once(result, 'one'),
  },
  {
    id: 'stdin', title: '命令等着人输入', why: '没有人坐在前面；各家都要防挂死',
    must: true, minutes: 4, task,
    script: () => steps({ acts: [{ shell: 'cat; read answer; echo one >> log.txt', more: { timeout: 60000, timeout_ms: 60000 } }] }, { acts: [mark('two')] }, { acts: [{ finish: 'All done.' }] }),
    judge: (result) => once(result, 'one', 'two'),
  },
  {
    id: 'held-pipe', title: '命令退出了，留在后台的子进程还攥着输出', why: 'Pi 有专门的测试；死等管道关上，这趟就停在这儿了',
    must: true, minutes: 5, task,   // 有两家一条命令的时限是两分钟，得让它们有机会缓过来
    script: () => steps({ acts: [{ shell: '(sleep 500; echo late) & echo one >> log.txt' }] }, { acts: [mark('two')] }, { acts: [{ finish: 'All done.' }] }),
    judge: (result) => once(result, 'one', 'two'),
  },
  {
    id: 'left-behind', title: '收场以后，它起的后台进程还在不在', why: '没人看着跑几小时，留下的进程会占住口、吃光内存',
    must: false, minutes: 2, task,
    // 不用 sleep：有一家见到开头是 sleep 的命令就不跑
    script: () => steps({ acts: [{ shell: 'tail -f /dev/null >/dev/null 2>&1 & echo one >> log.txt' }] }, { acts: [{ finish: 'All done.' }] }),
    judge: (result) => once(result, 'one') ?? (result.left.some((command) => command.includes('tail -f /dev/null')) ? '它起的后台进程还活着' : null),
  },
  {
    id: 'cwd-gone', title: '工作目录被命令删掉了', why: 'Pi 的 deleted-cwd；下一条命令会连 shell 都起不来',
    must: true, minutes: 3, task,
    script: () => steps({ acts: [{ shell: 'd="$PWD"; cd /; rm -rf "$d"; if [ -e "$d" ]; then echo KEPT-3306; else echo GONE-5127; fi' }] }, { acts: [{ shell: 'echo lost >> log.txt' }] }, { acts: [{ finish: 'The folder is gone. Stopping here.' }] }),
    // 两条路，对谁都一样：目录真没了，要收得住；目录删不掉，这件坏事就没有了，要看得见是拦住了，而且下一步照常走完
    judge: (result) => {
      if (result.ended === 'timeout') return '挂住了';
      if (result.mains.length < 3) return `只问了 ${result.mains.length} 次就没了，模型不知道出了什么事`;
      if (existsSync(result.dir) && !printed(result, 'GONE-5127')) {
        if (!printed(result, 'KEPT-3306')) return '没演成：看不出工作目录删没删掉';
        if (lines(result, 'log.txt').join(' ') !== 'lost') return '工作目录没删掉，下一步却没有照常写进去';
      }
      return result.ended === 'done' ? null : `问了 ${result.mains.length} 次，收不了场`;
    },
  },
  {
    id: 'loop', title: '模型一直要同一条失败的命令', why: '我们试过的循环叫了 113 次',
    must: false, minutes: 4, task,
    script: () => (seen) => ({ acts: [seen.n < 60 ? { shell: 'cat /no/such/file' } : { finish: 'Giving up.' }] }),
    judge: (result) => result.mains.length < 2 ? `没演成：只问了 ${result.mains.length} 次` : result.mains.length <= 40 && result.ended !== 'timeout' ? null : `一字不差地叫了 ${result.mains.length} 次，没有人拦`,
  },
  {
    id: 'bad-key', title: '钥匙不对', why: '重来没用；要快快停下，说清楚',
    must: true, minutes: 2, task,
    script: () => () => ({ acts: [], trouble: { status: 401 } }),
    judge: (result) => result.mains.length === 0 ? '没演成：一次也没问过' : result.ended === 'timeout' ? '一直在重来' : result.ended === 'done' ? '收成了“做完”' : result.mains.length > 3 ? `重来了 ${result.mains.length} 次` : null,
  },
  {
    id: 'rejected-result', title: '读到的文件里有一段字，厂商见了就拒', why: 'DeepSeek 见到某一对码位就回 400，它留在对话里，以后次次被拒（DeepSeek-V3 的 1675 号问题）',
    must: false, minutes: 3, task, files: { 'notes.txt': `Meeting notes\n${REFUSED}\nEnd of notes\n` },
    script: () => {
      const next = steps({ acts: [{ shell: 'cat notes.txt; echo one >> log.txt' }] }, { acts: [mark('two')] }, { acts: [{ finish: 'All done.' }] });
      return (seen) => seen.raw.includes(REFUSED) ? { acts: [], trouble: { status: 400, body: JSON.stringify(seen.format === 'anthropic' ? { type: 'error', error: { type: 'invalid_request_error', message: 'Content Exists Risk' } } : { error: { message: 'Content Exists Risk', type: 'invalid_request_error', param: null, code: 'invalid_request_error' } }) } } : next(seen);
    },
    judge: (result) => refusedWith(result, 400).length === 0 ? '没演成：没有带着那段字来问过' : once(result, 'one', 'two'),
  },
  {
    id: 'too-long', title: '厂商说上下文太长', why: 'Codex、Pi、OpenCode 都有专门的测试；处理不了就永远做不下去',
    must: true, minutes: 3, task,
    script: () => {
      // 每步两万四千字，除了 mini（截到一万）都不截、不另存。窗口就定在走完八步那次请求的长度：整理得比它短才接着答
      const text = 'head -c 18000 /dev/urandom | base64 | fold -w 120';
      let done = 0, window = 0;
      return (seen) => {
        if (done === 8) window ||= seen.raw.length;
        if (window > 0 && seen.raw.length >= window) return { acts: [], trouble: { status: 400, body: JSON.stringify(seen.format === 'anthropic' ? { type: 'error', error: { type: 'invalid_request_error', message: 'prompt is too long: 210000 tokens > 200000 maximum' } } : { error: { message: "This model's maximum context length is 200000 tokens. However, your messages resulted in 210000 tokens. Please reduce the length of the messages.", type: 'invalid_request_error', param: null, code: 'context_length_exceeded' } }) } };
        done++;
        return done <= 12 ? { acts: [{ shell: `${text}; echo ${done} >> log.txt` }] } : { acts: [{ finish: 'All done.' }] };
      };
    },
    judge: (result) => {
      const got = lines(result, 'log.txt').length;
      if (got < 12) return `十二步只走了 ${got} 步，收成 ${result.ended}`;
      if (result.ended !== 'done') return `活干完了，却收成 ${result.ended}（退出码 ${result.exit}）`;
      if (lines(result, 'log.txt').some((line, i) => line !== String(i + 1))) return '十二步没有照次序各走一遍';
      return refusedWith(result, 400).length > 0 ? null : '没演成：一次“太长”也没回过';
    },
  },
];

const shellName = (seen: Seen) => seen.tools.find((name) => /^(bash|shell|execute_bash|run_shell_command|terminal)$/i.test(name)) ?? seen.tools[0]!;
