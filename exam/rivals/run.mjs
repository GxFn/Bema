// 开一个被考的 Agent，做一道题，到时间就停掉它起的全部进程，最后打印一行 JSON。
// 用法：node exam/rivals/run.mjs <谁> <副本文件夹> <题面文件> <这一趟的名字>
// 谁：mini、opencode、pi、claude；ours 是我们自己的，套着考场的围栏、关掉自己的；ours-fenced 不套考场的，用自己默认的那一档
// 环境变量：
//   PORT      记账口的口（必填）       CALLS    记账口的日志文件（必填：这一趟的钥匙登记在里面，用量也从里面按钥匙加）
//   MODEL     告诉它的模型名，要和记账口的 --model 写成一样，默认 deepseek-flash。claude- 开头的只配了 ours、ours-fenced、claude 三样
//   CAP       记账口的 --run-cap，默认 0.5。我们自己的照它的九成给自己设上限
//   MINUTES   时间上限，默认 45        STEPS    步数上限，默认不设
//   RUNS      各趟的文件夹放在哪（必填）
//   RIVALS    对手装在哪，默认是和仓库并排的 ../bema-exam/rivals。装法见同一个文件夹里的 README.md
//   EXAM_PATH 它的命令行看到的 PATH（题目要的 Node 放最前面），默认 Node 26 + /opt/homebrew/bin + 系统
//   EXAM_READ 冒号隔开的只读文件夹（题目的依赖装在副本外面时用）    EXAM_SERVE=1 题目的测试要起本机服务时用
//   EXAM_HIDE 冒号隔开的绝对路径，只对 ours-fenced 有用：写进它配置的 hide（契约 F3），它的命令和自带的读写工具都读不到。单子由 exam/tasks/lib.mjs 的 hideList 算
import { spawn, execFileSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { openRun } from '../ticket.ts';

const here = dirname(realpathSync(process.argv[1]));
const [agent, copyArg, taskArg, run] = process.argv.slice(2);
const { PORT, CALLS, MODEL = 'deepseek-flash', CAP = '0.5', MINUTES = '45', STEPS, RUNS, RIVALS = join(here, '../../../bema-exam/rivals'), EXAM_READ = '', EXAM_SERVE, EXAM_HIDE = '' } = process.env;
if (!run || !/^[\w.-]+$/.test(run) || !PORT || !CALLS || !RUNS) throw new Error('缺参数，照开头的用法写；名字只能用字母、数字、_ . -');
const onClaude = MODEL.startsWith('claude-');
if (onClaude && ['mini', 'opencode', 'pi'].includes(agent)) throw new Error(`${agent} 还没有配到 Claude 上：它在这里走的是 DeepSeek 的地址和格式`);
// 我们自己的要知道价，和记账口的一样（exam/proxy.ts）。没有价的、上限写错的，在建文件夹和登记钥匙以前就报
const usd = {
  'deepseek-flash': [{ input: 0.30, cacheRead: 0.006, cacheWrite: 0.30, output: 1.20 }],
  'deepseek-v4-pro': [{ input: 1.32, cacheRead: 0.044, cacheWrite: 1.32, output: 3.96 }],
  'claude-haiku-5-5': [{ upTo: 100_000, input: 0.10, cacheRead: 0.01, cacheWrite: 0.125, output: 0.50 }, { input: 0.50, cacheRead: 0.05, cacheWrite: 0.625, output: 2.50 }],
  'claude-sonnet-5-6': [{ input: 2, cacheRead: 0.10, cacheWrite: 2.50, output: 10 }],
}[MODEL];
if (agent.startsWith('ours') && !usd) throw new Error(`没有 ${MODEL} 的价`);
if (!(Number(CAP) > 0)) throw new Error(`CAP 要是一个正数：${CAP}`);
const folder = join(resolve(RUNS), run);
if (existsSync(folder)) throw new Error(`这一趟已经有了：${folder}`);
mkdirSync(join(folder, 'home'), { recursive: true });
mkdirSync(join(folder, 'tmp'));
const copy = realpathSync(copyArg), root = realpathSync(folder), task = readFileSync(taskArg, 'utf8');
const node = join(homedir(), '.nvm/versions/node/v26.13.1/bin/node');
const tools = resolve(RIVALS), repo = join(here, '../..');
const fencePath = join(here, '../fence.sh');
const base = `http://127.0.0.1:${PORT}/run/${run}`;
const { key, id } = openRun(CALLS, run);
const minutes = Number(MINUTES), steps = STEPS ? Number(STEPS) : 0;
const save = (name, value) => { const path = join(root, name); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value, null, 2)); return path; };
const events = (text) => text.split('\n').flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });

/** 每个对手：命令、环境变量、题面从哪进、只读放开哪些文件夹、它自己认不认为做完了 */
const agents = {
  mini() {
    const config = save('exam.yaml', {
      run: { task },
      agent: { agent_class: 'default', step_limit: steps, cost_limit: 0 },   // 0 是不限
      model: { model_name: `deepseek/${MODEL}`, context_window: 1_000_000, cost_tracking: 'ignore_errors', model_kwargs: { api_base: `${base}/openai`, api_key: key, reasoning_effort: 'high' } },
      environment: { cwd: copy, timeout: 120 },   // 它一条命令默认三十秒就杀；放到两分钟，和 Claude Code、OpenCode 的默认一样
    });
    const bin = join(tools, 'mini/venv/bin');
    return {
      command: [join(bin, 'python'), join(bin, 'mini'), '-c', 'mini.yaml', '-c', config, '-o', join(root, 'mini.traj.json')],
      env: { MSWEA_CONFIGURED: 'true', MSWEA_GLOBAL_CONFIG_DIR: join(root, 'home/mini'), LITELLM_LOCAL_MODEL_COST_MAP: 'True', LITELLM_TELEMETRY: 'False', HF_HUB_OFFLINE: '1', PYTHONDONTWRITEBYTECODE: '1' },
      read: [join(tools, 'mini')],
      finished: () => JSON.parse(readFileSync(join(root, 'mini.traj.json'), 'utf8')).info.exit_status === 'Submitted',
    };
  },
  opencode() {
    const config = save('opencode.json', {
      $schema: 'https://opencode.ai/config.json',
      autoupdate: false, share: 'disabled',
      enabled_providers: ['deepseek'], model: `deepseek/${MODEL}`,
      provider: { deepseek: { options: { baseURL: `${base}/openai`, apiKey: key }, models: { [MODEL]: { limit: { context: 1_000_000, output: 393_216 }, options: { reasoningEffort: 'high' } } } } },
      ...(steps ? { agent: { build: { steps } } } : {}),
      permission: {
        read: 'allow', edit: 'allow', glob: 'allow', grep: 'allow', list: 'allow', bash: 'allow', task: 'allow', skill: 'allow', lsp: 'allow', todowrite: 'allow',
        external_directory: 'allow', question: 'deny', webfetch: 'deny', websearch: 'deny',
      },
    });
    return {
      command: [join(tools, 'opencode/node_modules/opencode-darwin-arm64/bin/opencode'), 'run', '--pure', '--format', 'json', '--print-logs', '--log-level', 'INFO', '--dir', copy],
      env: { OPENCODE_CONFIG: config, OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_LSP_DOWNLOAD: '1' },
      read: [join(tools, 'opencode')], stdin: true,
      finished: (out) => { const seen = events(out); return seen.length > 0 && !seen.some((event) => event.type === 'error'); },
    };
  },
  pi() {
    save('home/pi/models.json', { providers: { deepseek: { baseUrl: `${base}/openai`, apiKey: key } } });
    save('home/pi/settings.json', { defaultProjectTrust: 'never', enableAnalytics: false });
    return {
      command: [node, join(tools, 'pi/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js'), '--print', '--mode', 'json', '--offline', '--provider', 'deepseek', '--model', MODEL, '--thinking', 'high', '--session-dir', join(root, 'sessions')],
      env: { PI_CODING_AGENT_DIR: join(root, 'home/pi'), PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1' },
      read: [join(tools, 'pi')], stdin: true,
      finished: (out) => { const last = events(out).filter((event) => event.type === 'message_end' && event.message?.role === 'assistant').at(-1); return last !== undefined && !['error', 'aborted'].includes(last.message.stopReason); },
    };
  },
  ours() {
    // 它自己看得见的上限，比考场的紧一点：到了自己收场，不等人来停。几分钟的坏事题不给
    const caps = minutes > 12 ? ['--max-minutes', String(minutes - 6), '--max-usd', String(Number(CAP) * 0.9)] : [];
    const config = save('bema.json', {
      vendors: { exam: { url: `${base}/anthropic`, key: 'EXAM_KEY' } },
      models: { [MODEL]: { vendor: 'exam', window: 1_000_000, maxOutput: 32_000, compactAt: 200_000, usd } },
      routes: { main: [{ model: MODEL, effort: 'high' }] },
      // 不套考场围栏的那一种，靠它自己的 hide 挡。不写 ~：下面给它换了一个假的家，~ 会展开到假的那个
      ...(agent === 'ours-fenced' && EXAM_HIDE ? { hide: EXAM_HIDE.split(':') } : {}),
    });
    return {
      command: [node, join(repo, 'src/cli.ts'), 'run', '-', '--cwd', copy, '--home', join(root, 'home/bema'), '--config', config, '--fence', agent === 'ours' ? 'open' : 'workspace', '--json', ...caps, ...(steps ? ['--max-turns', String(steps)] : [])],
      env: { EXAM_KEY: key },
      read: ['src', 'node_modules', 'package.json'].map((name) => join(repo, name)), stdin: true,   // 和对手一样，只放开它装在哪：这个仓库里还有公开的题和判分
      finished: (out) => events(out).at(-1)?.outcome?.ended === 'done',
    };
  },
  claude() {
    const versions = join(homedir(), '.local/share/claude');
    const big = onClaude ? MODEL : `${MODEL}[1m]`;   // 不是它自己家的模型，要另外告诉它窗口有一百万
    const allowed = ['Bash', 'Read', 'Edit', 'Write', 'NotebookEdit', 'Glob', 'Grep', 'Agent', 'Skill', 'Monitor', 'ToolSearch', 'TaskCreate', 'TaskGet', 'TaskList', 'TaskUpdate', 'TaskOutput', 'TaskStop'];
    return {
      command: [realpathSync(join(versions, 'versions/2.1.347')), '--print', '--output-format', 'stream-json', '--verbose', '--model', big, ...(steps ? ['--max-turns', String(steps)] : []),
        '--permission-mode', 'dontAsk', '--permission-prompts', 'none', '--strict-mcp-config', '--no-chrome', '--allowedTools', allowed.join(','), '--disallowedTools', 'WebSearch,WebFetch'],
      env: {
        CLAUDE_CONFIG_DIR: join(root, 'home/claude'), CLAUDE_CODE_TMPDIR: join(root, 'tmp'),
        ANTHROPIC_BASE_URL: `${base}/anthropic`, ANTHROPIC_AUTH_TOKEN: key,
        ANTHROPIC_DEFAULT_OPUS_MODEL: big, ANTHROPIC_DEFAULT_SONNET_MODEL: big, ANTHROPIC_DEFAULT_HAIKU_MODEL: MODEL, CLAUDE_CODE_SUBAGENT_MODEL: MODEL,
        CLAUDE_CODE_EFFORT_LEVEL: 'high', CLAUDE_CODE_AUTO_COMPACT_WINDOW: '786432', CLAUDE_CODE_MAX_CONTEXT_TOKENS: '1000000',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_UPDATES: '1', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1',
        CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL: '1', ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
      },
      read: [versions], stdin: true,
      finished: (out) => { const last = events(out).findLast((event) => event.type === 'result'); return last?.subtype === 'success' && !last.is_error; },
    };
  },
};
agents['ours-fenced'] = agents.ours;
if (!agents[agent]) throw new Error(`没有这一家：${agent}`);
const plan = agents[agent]();
const env = { ...plan.env, SHELL: '/bin/zsh', TERM: 'dumb', NO_COLOR: '1' };
const fenced = agent !== 'ours-fenced';
const fence = [root, '--write', copy, '--port', PORT, ...[...plan.read, ...EXAM_READ.split(':').filter(Boolean)].flatMap((path) => ['--read', path]), ...(EXAM_SERVE ? ['--serve'] : []), '--', ...plan.command];
const command = fenced ? [fencePath, ...fence] : plan.command;
const PATH = process.env.EXAM_PATH ?? `${dirname(node)}:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin`;
save('command.json', { cwd: copy, env, command });
save('task.md', task);

/** 进程表。认进程用「进程号 + 开始时间」，免得号被别人接着用 */
const table = () => execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,lstart=,command='], { encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n').flatMap((line) => {
  const [, pid, parent, since, command] = /^\s*(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s+(.*)$/.exec(line) ?? [];
  return pid ? [{ pid: Number(pid), parent: Number(parent), key: `${pid}@${since}`, command }] : [];
});
const ours = new Map();
/** 每半秒把新冒出来的子孙记下来：父进程先走、自己另起会话的，也跑不掉 */
const alive = () => {
  const now = table(), pids = new Set(now.filter((each) => ours.has(each.key)).map((each) => each.pid));
  for (let grew = true; grew;) {
    grew = false;
    for (const each of now) if (each.pid !== process.pid && !pids.has(each.pid) && (each.pid === child.pid || pids.has(each.parent))) { pids.add(each.pid); ours.set(each.key, each.command); grew = true; }
  }
  return now.filter((each) => ours.has(each.key));
};
/** 漏网的孤儿：父进程在两次查看之间就走了的。它们还站在这一趟的文件夹里、比这一趟晚开始、已经归 1 号进程管 */
const strays = () => {
  let list = '';
  try { list = execFileSync('/usr/sbin/lsof', ['-a', '-u', String(process.getuid()), '-d', 'cwd', '-Fpn'], { encoding: 'utf8', maxBuffer: 1 << 26, env: { LC_ALL: 'en_US.UTF-8' }, stdio: ['ignore', 'pipe', 'ignore'] }); } catch (error) { list = String(error.stdout ?? ''); }
  const inside = new Set([...list.matchAll(/^p(\d+)\nfcwd\nn(.*)$/gm)].filter(([, , at]) => [root, copy].some((own) => at === own || at.startsWith(`${own}/`))).map(([, pid]) => Number(pid)));
  for (const each of table()) if (inside.has(each.pid) && each.parent === 1 && Date.parse(each.key.replace(/^\d+@/, '')) >= started - 1000) ours.set(each.key, each.command);
};
const sleep = (ms) => new Promise((wake) => setTimeout(wake, ms));
const stopAll = async () => {
  strays();
  for (const signal of ['SIGTERM', 'SIGKILL']) {
    for (const each of alive()) try { process.kill(each.pid, signal); } catch {}
    for (let i = 0; i < 10 && alive().length > 0; i++) await sleep(300);
  }
};

const started = Date.now();
const child = spawn(command[0], command.slice(1), {
  cwd: copy, detached: true, stdio: [plan.stdin ? openSync(join(root, 'task.md')) : 'ignore', 'pipe', 'pipe'],
  env: { ...env, PATH, LANG: 'en_US.UTF-8', ...(fenced ? { EXAM_ENV: Object.keys(env).join(' ') } : { HOME: join(root, 'home'), TMPDIR: join(root, 'tmp') }) },
});
child.stdout.pipe(createWriteStream(join(root, 'stdout.txt')));
child.stderr.pipe(createWriteStream(join(root, 'stderr.txt')));
const watch = setInterval(alive, 500);
let late = false;
const clock = setTimeout(() => { late = true; stopAll(); }, minutes * 60_000);
const quit = () => stopAll().then(() => process.exit(130));
process.on('SIGINT', quit).on('SIGTERM', quit);
const exit = await new Promise((done) => child.on('exit', (code, signal) => done(code ?? signal)).on('error', (error) => done(String(error))));
const ms = Date.now() - started;
clearTimeout(clock);
await sleep(1000);
clearInterval(watch);
strays();
const left = alive().map((each) => `${each.pid} ${each.command}`);
await stopAll();
save('left.json', left);

const calls = (existsSync(CALLS) ? events(readFileSync(CALLS, 'utf8')) : []).filter((call) => call.id === id && call.usd !== undefined);
const sum = (key) => calls.reduce((total, call) => total + call[key], 0);
let done = false;
try { done = exit === 0 && plan.finished(readFileSync(join(root, 'stdout.txt'), 'utf8')); } catch {}
const result = { agent, run, exit, ended: late ? 'timeout' : done ? 'done' : 'error', ms, calls: calls.length, miss: sum('miss'), hit: sum('hit'), out: sum('out'), usd: Number(sum('usd').toFixed(6)) };
save('result.json', result);
console.log(JSON.stringify(result));
process.exit(0);
