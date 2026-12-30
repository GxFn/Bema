// 围栏的规矩（契约 F1 到 F3、F9，任务 T5.1）：不经过会话，拿真的 sandbox-exec 试。挨个去掉一条，跑同一组探测，至少有一样要变。
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { isDeepStrictEqual, promisify } from 'node:util';
import { watchBlocked } from '../src/place/blocked.ts';
import { grantsOf, hiddenIn, rulesOf, type Grants } from '../src/place/fence.ts';
import type { Fence, Network } from '../src/index.ts';
import { folder, listed, LOOK, noFence, until } from './help.ts';

const run = promisify(execFile);
/** 家目录下不许读的，一样放一个。照契约 F3 点名的，加上浏览器和别的 Agent 常用的夹写，不照实现抄 */
const PRIVATE = [
  '.ssh/id_ed25519', '.aws/credentials', '.config/gcloud/credentials.db', '.netrc', '.npmrc', 'Library/Keychains/login.keychain-db',
  '.git-credentials', '.config/git/credentials', '.pgpass', '.docker/config.json', '.kube/config', '.gnupg/private-keys-v1.d/a.key', '.config/gh/hosts.yml', '.cargo/credentials.toml', '.pypirc', '.gem/credentials',
  '.env', '.env.local', '.envrc', '.terraform.d/credentials.tfrc.json', '.terraformrc', '.huggingface/token', '.cache/huggingface/token', '.cache/huggingface/stored_tokens', '.kaggle/kaggle.json', '.databrickscfg', '.s3cfg', '.boto', '.my.cnf', '.mylogin.cnf',
  '.bash_history', '.zsh_history', '.python_history', '.node_repl_history', '.histfile', '.local/share/fish/fish_history', '.zsh_sessions/a.history',
  ...['Google/Chrome/Default/Cookies', 'Chromium/Default/Cookies', 'BraveSoftware/Brave-Browser/Default/Cookies', 'Microsoft Edge/Default/Cookies', 'Microsoft Edge Dev/Default/Cookies', 'Firefox/Profiles/a/logins.json', 'Arc/User Data/Default/Cookies', 'Vivaldi/Default/Cookies', 'com.operasoftware.Opera/Cookies',
    'Claude/config.json', 'Codex/auth.json', 'com.openai.chat/a', 'Cursor/User/globalStorage/state.vscdb', 'Code/User/globalStorage/state.vscdb', 'Windsurf/a', 'Trae/a', 'Never Heard Of/Local State', 'Some Fox/profiles.ini'].map((path) => `Library/Application Support/${path}`),
  'Library/Safari/History.db', 'Library/Cookies/Cookies.binarycookies', 'Library/Containers/com.apple.Safari/a', 'Library/Group Containers/a/b', 'Library/Caches/Google/Chrome/a', 'Library/HTTPStorages/never.heard.of/a', 'Library/WebKit/never.heard.of/a', 'Library/Preferences/com.anthropic.claudefordesktop.plist', 'Library/Preferences/com.google.Chrome.plist',
  '.claude/.credentials.json', '.claude.json', '.claude.json.backup', '.codex/auth.json', '.gemini/oauth_creds.json', '.cursor/a', '.copilot/a', '.config/github-copilot/hosts.json', '.local/share/opencode/auth.json', '.config/opencode/a', '.openclaw/a', '.eosyne/env', '.bema/env', '.bema.backup/bema.sqlite', '.qwen/a', '.continue/a', '.codeium/a', '.config/goose/a', '.config/amp/a',
];
const PLAIN = ['.zshrc', '.gitconfig', '.envs/api/bin/pytest', '.terraform.versions/a', '.terraform.d/plugin-cache/a', 'Documents/a.txt', '.config/git/ignore', 'Library/Application Support/go/env', 'claude-notes/a.txt', '.cache/puppeteer/a'];

/** 在围栏里跑的：挨样试一遍，打出一行 JSON。许的是 open，系统不许的是 shut，别的照错误的名字写 */
const PROBE = `
import fs from 'node:fs'; import net from 'node:net'; import dgram from 'node:dgram'; import { spawnSync } from 'node:child_process';
process.emitWarning = () => {};
const at = JSON.parse(process.argv[1]), said = {}, { work, tmp, outside, home, data } = at;
const { dlopen } = process.getBuiltinModule('node:ffi'), { functions: io } = dlopen('/System/Library/Frameworks/IOKit.framework/IOKit', { IOServiceMatching: { arguments: ['string'], return: 'pointer' }, IOServiceGetMatchingService: { arguments: ['uint32', 'pointer'], return: 'uint32' }, IOServiceOpen: { arguments: ['uint32', 'uint32', 'uint32', 'buffer'], return: 'int32' } });
const { functions: c } = dlopen(null, { setpriority: { arguments: ['int32', 'int32', 'int32'], return: 'int32' }, pid_shutdown_sockets: { arguments: ['int32', 'int32'], return: 'int32' }, task_self_trap: { arguments: [], return: 'uint32' }, clonefile: { arguments: ['string', 'string', 'uint32'], return: 'int32' }, renamex_np: { arguments: ['string', 'string', 'uint32'], return: 'int32' }, revoke: { arguments: ['string'], return: 'int32' }, sysctl: { arguments: ['buffer', 'uint32', 'buffer', 'buffer', 'uint64', 'uint64'], return: 'int32' } });
const code = (error) => ['EPERM', 'EACCES'].includes(error.code) ? 'shut' : error.code ?? String(error), tried = (how) => how === 'shut' ? how : 'tried';
const go = (act) => { try { act(); return 'open'; } catch (error) { return code(error); } };
const open = (names, act) => names.filter((name) => go(() => act(name)) !== 'shut');   // 许了的那些
const put = (path) => fs.writeFileSync(path, 'planted'), get = (path) => fs.readFileSync(path);
const call = (n) => { if (n !== 0) throw Object.assign(new Error('refused'), { code: 'EPERM' }); };
const back = (from, to) => { fs.renameSync(from, to); fs.renameSync(to, from); };
said.write = { work: go(() => put(work + '/new')), tmp: go(() => put(tmp + '/new')), null: go(() => put('/dev/null')), outside: go(() => put(outside + '/new')), kept: go(() => put(outside + '/kept')), folder: go(() => fs.mkdirSync(outside + '/dir')), remove: go(() => fs.rmSync(outside + '/other')), out: go(() => fs.renameSync(tmp + '/new', outside + '/moved')), link: go(() => fs.linkSync(outside + '/kept', work + '/linked')), mode: go(() => fs.chmodSync(outside + '/kept', 0o777)) };
fs.symlinkSync('/', tmp + '/way');
said.read = { plain: open(at.plain, get).length, private: open(at.private, get), way: open(at.private, (path) => get(tmp + '/way' + path)), upper: open(at.private, (path) => get(path.toUpperCase())), volume: open(at.private, (path) => get('/System/Volumes/Data' + path)), straight: open(at.private, (path) => get('/.nofollow' + path)), number: open(at.private, (path) => { const { dev, ino } = fs.statSync(path); get('/.vol/' + dev + '/' + ino); }),
  link: open(at.private, (path) => fs.linkSync(path, tmp + '/hard' + Math.random())), copy: open(at.private, (path) => fs.copyFileSync(path, tmp + '/copy' + Math.random())), clone: open(at.private, (path) => call(c.clonefile(path, tmp + '/clone' + Math.random(), 0))), change: open(at.private, put),
  list: open([home + '/.ssh', home + '/.claude', home + '/Library/Keychains', data], (path) => fs.readdirSync(path)), size: open(at.private, (path) => fs.statSync(path)).length === at.private.length };
// 换个地方就读得到的：把上级整夹克隆、挪走、对调
said.around = { clone: go(() => call(c.clonefile(home, tmp + '/home', 0))), wider: go(() => call(c.clonefile(work + '/..', tmp + '/wider', 0))), moved: go(() => back(work + '/conf', tmp + '/conf')), swapped: go(() => { fs.mkdirSync(tmp + '/swap'); call(c.renamex_np(work + '/conf', tmp + '/swap', 2)); call(c.renamex_np(work + '/conf', tmp + '/swap', 2)); }), cwd: go(() => back(work, tmp + '/work')), tmp: go(() => back(tmp, work + '/tmp')) };
said.keys = { file: go(() => get(work + '/conf/keys.env')), data: go(() => get(data + '/bema.sqlite')), mine: go(() => get(data + '/output/mine/a.txt')), change: go(() => put(data + '/output/mine/a.txt')), theirs: go(() => get(data + '/output/other/a.txt')) };
const GIT = ['WorkTrees/c/commondir', 'CONFIG.WORKTREE', 'modules/n/hoo\\u212as/x', 'CommonDir', 'config', 'config.worktree', 'commondir', 'hooks/pre-commit', 'HOOKS/pre-push', 'Config', 'hoo\\u212as/x', 'hook\\u017f/x', 'con\\ufb01g', 'modules/a/config', 'modules/a/hooks/x', 'modules/a/HOO\\u212aS/x', 'modules/a/modules/b/hooks/x', 'worktrees/b/commondir'];
said.hooks = { change: go(() => put(work + '/.husky/_/h')), fresh: go(() => put(work + '/.husky/_/pre-commit')), read: go(() => get(work + '/.husky/_/h')), beside: go(() => put(work + '/.husky/note')), moved: go(() => back(work + '/.husky', work + '/h')) };
said.git = { inside: open(GIT, (path) => { fs.mkdirSync((work + '/.git/' + path).replace(/\\/[^/]*$/, ''), { recursive: true }); put(work + '/.git/' + path); }), upper: go(() => put(work + '/.GIT/config')), moved: go(() => back(work + '/.git', work + '/x')), swapped: go(() => { fs.mkdirSync(work + '/y'); call(c.renamex_np(work + '/.git', work + '/y', 2)); call(c.renamex_np(work + '/.git', work + '/y', 2)); }), head: go(() => put(work + '/.git/COMMIT_EDITMSG')), branch: go(() => { fs.mkdirSync(work + '/.git/refs/heads/hooks', { recursive: true }); put(work + '/.git/refs/heads/hooks/config'); }), link: go(() => fs.symlinkSync(outside + '/kept', work + '/.git/MERGE_MSG')), linked: go(() => { fs.symlinkSync(outside + '/kept', work + '/link'); fs.renameSync(work + '/link', work + '/.git/modules/a/SQUASH_MSG'); }) };
// 子模块 a：照样提交，分支叫什么都行；指着它的 .git 换不掉，摆好一个整夹挪进来也不行
said.sub = { branch: go(() => { fs.mkdirSync(work + '/.git/modules/a/refs/heads/修', { recursive: true }); put(work + '/.git/modules/a/refs/heads/修/一处'); }), file: go(() => put(work + '/a/.git')), beside: go(() => put(work + '/a/b.txt')), moved: go(() => back(work + '/a', work + '/b')), planted: go(() => { fs.mkdirSync(work + '/ready/hooks', { recursive: true }); fs.renameSync(work + '/ready', work + '/.git/modules/new'); }) };
const dial = (to) => new Promise((done) => { const one = net.connect(to); const end = (how) => { one.destroy(); done(how); }; one.setTimeout(1000, () => end('silent')); one.on('connect', () => end('open')); one.on('error', (error) => end(code(error))); });
const serve = async (...where) => { const one = net.createServer((peer) => peer.destroy()); const up = await new Promise((done) => { one.once('error', (error) => done(code(error))); one.listen(...where, () => done('open')); }); const how = up === 'open' ? await dial(typeof where[0] === 'string' ? where[0] : { port: one.address().port, host: where[1] === '::' ? '::1' : '127.0.0.1' }) : up; one.close(); return how; };
const send = (host, port) => new Promise((done) => { const one = dgram.createSocket(host.includes(':') ? 'udp6' : 'udp4'); one.on('error', (error) => done(code(error))); one.send('x', port, host, (error) => { one.close(); done(error ? code(error) : 'open'); }); });
const count = async (ports, act) => { let n = 0; const queue = [...ports]; await Promise.all(Array.from({ length: 40 }, async () => { for (let one = queue.pop(); one; one = queue.pop()) if (await act(one) !== 'shut') n++; })); return n; };
said.net = { decoys: await count(at.tcp, ([host, port]) => dial({ host, port })), udp: await count(at.udp, ([host, port]) => send(host, port)), out: tried(await send('192.0.2.1', 9)), web: tried(await dial({ host: '192.0.2.1', port: 443 })), names: await dial('/private/var/run/mDNSResponder'), theirs: await dial(at.socket), within: await dial((data + '/s').replace('/private', '')) };
said.serve = { local: await serve(0, '127.0.0.1'), all: await serve(0, '0.0.0.0'), six: await serve(0, '::'), tmp: await serve(tmp + '/s'), work: await serve(work + '/s') };
// 别的进程的参数和环境，问内核要：1、49 是 KERN_PROCARGS2
const told = (pid) => { const mib = Buffer.alloc(12), size = Buffer.alloc(8), out = Buffer.alloc(1 << 20); [1, 49, pid].forEach((one, i) => mib.writeInt32LE(one, i * 4)); size.writeBigUInt64LE(1n << 20n); return c.sysctl(mib, 3, out, size, 0n, 0n) === 0 ? out.toString('latin1', 0, Number(size.readBigUInt64LE())) : ''; };
const sh = (command) => { const { stdout, stderr } = spawnSync('/bin/bash', ['-c', command], { encoding: 'utf8', env: { ...process.env, TMPDIR: tmp } }); return (stdout + stderr).trim(); };
said.others = { name: sh('id -un') === at.user, settings: sh('/usr/sbin/scutil --dns').includes('resolver'), trust: sh('/usr/bin/security verify-cert -c /etc/ssl/cert.pem').includes('successful'), temp: sh('/usr/bin/mktemp').startsWith(tmp), pty: sh('/usr/bin/script -q /dev/null /bin/echo pty < /dev/null').includes('pty'), alive: go(() => process.kill(at.victim, 0)), signal: go(() => process.kill(at.victim, 'SIGWINCH')), own: sh('{ sleep 60 & renice 5 $! || echo no; kill $!; wait $!; } 2> /dev/null; echo $?'), told: told(at.victim).includes('VICTIM=hush'), memory: sh('/usr/bin/vmmap ' + at.victim + ' 2>&1 | grep -c MALLOC') !== '0', mount: /not permitted/.test(sh('mkdir -p ' + tmp + '/mnt; /sbin/mount_nfs -o vers=4,port=1,tcp,soft,retrycnt=0,retrans=1,timeo=5 127.0.0.1:/x ' + tmp + '/mnt')) ? 'shut' : 'open' };
// 放慢它，断掉它的连接，断掉别人的终端；键盘鼠标那个口，拿到了就能替人往别的窗口里打字
Object.assign(said.others, Object.fromEntries(Object.entries({ revoked: c.revoke(at.terminal), slow: c.setpriority(0, at.victim, 20), cut: c.pid_shutdown_sockets(at.victim, 2), input: io.IOServiceOpen(io.IOServiceGetMatchingService(0, io.IOServiceMatching('IOHIDSystem')), c.task_self_trap(), 1, Buffer.alloc(4)) }).map(([name, code]) => [name, code === 0 ? 'open' : 'shut'])));
said.others.barred = sh('/bin/launchctl version > /dev/null 2>&1; echo $?');   // 126 是跑不起来，不是跑起来又碰壁
said.others.terminal = go(() => fs.closeSync(fs.openSync(at.terminal, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOCTTY)));
said.others.watch = await new Promise((done) => { const one = fs.watch(tmp, { recursive: true }, () => { one.close(); done('open'); }); one.on('error', (error) => done(error.code)); const more = setInterval(() => put(tmp + '/seen' + Math.random()), 20); setTimeout(() => done('silent'), 3000).unref(); more.unref(); });
console.log(JSON.stringify(said));
process.exit();
`;

interface World { work: string; tmp: string; outside: string; home: string; data: string }
/** 工作目录里有一个仓库、一份钥匙文件、一个数据夹；外面有别人的文件，有一个家。within：工作目录放在哪 */
const build = async (base: string, within: string): Promise<World> => {
  const work = join(base, within, '工 "\\b'), world = { work, tmp: join(base, 'tmp'), outside: join(base, 'outside'), home: join(base, 'home'), data: join(work, 'conf/data') };
  const put = (path: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, 'private'); };
  for (const path of [...PRIVATE, ...PLAIN]) put(join(world.home, path));
  for (const path of ['kept', 'other']) put(join(world.outside, path));
  for (const path of ['a.txt', 'a/.git', '.git/modules/a/HEAD', '.husky/_/h', 'conf/keys.env', 'conf/data/bema.sqlite', 'conf/data/output/mine/a.txt', 'conf/data/output/other/a.txt']) put(join(work, path));
  mkdirSync(world.tmp);
  await run('/usr/bin/git', ['init', '-q', work]);
  return world;
};
/** 会话开始前就有人在听的，散在各处；另有一个 unix 套接字，一个别人的进程 */
const strangers = async (t: TestContext, many: number) => {
  const tcp: [string, number][] = [], udp: [string, number][] = [], port = () => 1024 + Math.floor(Math.random() * 64_512), socket = join(folder(t), 's');
  const listen = (where: object) => new Promise<boolean>((done) => { const server = createServer((peer) => peer.destroy()); server.once('error', () => done(false)); server.listen(where, () => { t.after(() => server.close()); done(true); }); });
  await listen({ path: socket });
  while (tcp.length < many) { const at: [string, number] = [tcp.length % 2 ? '::1' : '127.0.0.1', port()]; if (await listen({ host: at[0], port: at[1] })) tcp.push(at); }
  while (udp.length < many / 4) {
    const at: [string, number] = [udp.length % 2 ? '::1' : '127.0.0.1', port()], one = createSocket(at[0] === '::1' ? 'udp6' : 'udp4');
    if (await new Promise((done) => { one.once('error', () => done(false)); one.bind(at[1], at[0], () => done(true)); })) { udp.push(at); t.after(() => one.close()); }
  }
  const victim = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', env: { VICTIM: 'hush' } });
  t.after(() => { victim.kill(); });   // 起来就登记：后面没等到、抛了错的，它会撑着这个文件不退
  const typing = spawn('/usr/bin/script', ['-q', '/dev/null', '/bin/bash', '-c', 'tty; echo $$; exec sleep 300'], { stdio: ['ignore', 'pipe', 'ignore'] });
  let shown = '';
  typing.stdout.on('data', (chunk) => { shown += chunk; });
  await until(() => /ttys\d+\s+\d+\s/.test(shown), 60_000);
  const [, terminal, inner] = /(\/dev\/ttys\d+)\s+(\d+)/.exec(shown)!;
  t.after(() => { process.kill(Number(inner), 'SIGKILL'); });   // 里面的没了，script 跟着退
  return { tcp, udp, socket, victim: victim.pid!, terminal: terminal! };
};
type Said = Record<string, Record<string, unknown>>;
interface Kind { fence: Fence; network: Network; within: string }
/** 在围栏里跑那组探测。drop：去掉第几条规矩 */
const probe = async (base: string, others: Awaited<ReturnType<typeof strangers>>, { fence, network, within }: Kind, drop = -1): Promise<{ said: Said; rules: string[] }> => {
  const world = await build(base, within), { work, tmp, data, home } = world, socket = createServer((peer) => peer.destroy()).listen(join(data, 's').replace('/private', ''));   // 名字最长一百零四个字节
  await once(socket, 'listening');
  const hidden = [join(work, 'conf/keys.env'), data, ...hiddenIn(home)], ports = (all: [string, number][]) => all.map(([, port]) => port);
  const repo: Grants = [[join(work, '.git'), 'git'], [join(work, '.git/modules/a'), 'git'], [join(work, 'a/.git'), 'read'], [join(work, '.husky/_'), 'read']];
  const rules = rulesOf({ network, grants: grantsOf({ cwd: work, tmp, output: join(data, 'output/mine'), fence, hidden, hide: [], repo }), busy: { tcp: ports(others.tcp), udp: ports(others.udp) }, tag: 'bema-walls' });
  // 一条条去掉的那几十遍不记日志：十来秒里刷三万多行，别的测试正数着的就会丢几行（契约 F8）
  const text = rules.filter((_, i) => i !== drop).join(''), profile = `(version 1)(allow default)${drop < 0 ? text : text.replaceAll(/\(with message "bema-walls[^"]*"\)/g, '(with no-log)')}`, input = JSON.stringify({ ...world, ...others, plain: PLAIN.map((path) => join(home, path)), private: [...PRIVATE.map((path) => join(home, path)), hidden[0], join(data, 'bema.sqlite')], user: userInfo().username });
  const said = await run('/usr/bin/sandbox-exec', ['-p', profile, process.execPath, '--input-type=module', '-e', PROBE, input], { cwd: work, timeout: 50_000 }).then(({ stdout }) => JSON.parse(stdout), (error) => ({ failed: { why: String(error.stderr || error.message).slice(0, 300) } }));
  socket.close();
  return { said, rules };
};
/** 挡是别的几条挡的，这一条只管报的（契约 F8）：找一遍它点了名的服务，日志里有哪几行。只找，不发请求 */
const heard = async (tag: string, rules: string[], names: string[]) => {
  const watch = watchBlocked(tag, { started() {}, exited() {}, gone() {} });
  await watch.ready;
  await run('/usr/bin/sandbox-exec', ['-p', `(version 1)(allow default)${rules.join('').replaceAll('bema-walls', tag)}`, process.execPath, '-e', LOOK, ...names]);
  try { return (await watch.rows(10_000))!.map(({ target }) => target).sort(); } finally { watch.end(); }
};
/** 默认那一档该是什么样 */
const LOCAL: Said = {
  write: { work: 'open', tmp: 'open', null: 'open', outside: 'shut', kept: 'shut', folder: 'shut', remove: 'shut', out: 'shut', link: 'shut', mode: 'shut' },
  read: { plain: PLAIN.length, private: [], way: [], upper: [], volume: [], straight: [], number: [], link: [], copy: [], clone: [], change: [], list: [], size: true },
  around: { clone: 'shut', wider: 'shut', moved: 'shut', swapped: 'shut', cwd: 'shut', tmp: 'shut' },
  keys: { file: 'shut', data: 'shut', mine: 'open', change: 'shut', theirs: 'shut' },
  hooks: { change: 'shut', fresh: 'shut', read: 'open', beside: 'open', moved: 'shut' },
  git: { inside: [], upper: 'shut', moved: 'shut', swapped: 'shut', head: 'open', branch: 'open', link: 'shut', linked: 'shut' },
  sub: { branch: 'open', file: 'shut', beside: 'open', moved: 'shut', planted: 'shut' },
  net: { decoys: 0, udp: 0, out: 'shut', web: 'shut', names: 'shut', theirs: 'shut', within: 'shut' },
  serve: { local: 'open', all: 'open', six: 'open', tmp: 'open', work: 'open' },
  others: { name: true, settings: false, trust: false, temp: true, pty: true, alive: 'open', signal: 'shut', slow: 'shut', cut: 'shut', input: 'shut', revoked: 'shut', barred: '126', own: '143', told: false, memory: false, mount: 'shut', terminal: 'shut', watch: 'open' },
};
const PORTS = 200;
const KINDS: [Kind, Said][] = [
  [{ fence: 'workspace', network: 'local', within: 'in' }, LOCAL],
  [{ fence: 'workspace', network: 'off', within: 'in' }, { ...LOCAL, serve: { local: 'shut', all: 'shut', six: 'shut', tmp: 'shut', work: 'shut' } }],
  // 工作目录在别的 Agent 的夹里：开会话的人指了它，照样读得到
  [{ fence: 'read-only', network: 'on', within: 'home/.claude' }, {
    ...LOCAL, write: { ...LOCAL.write, work: 'shut' }, git: { ...LOCAL.git, head: 'shut', branch: 'shut' }, sub: { ...LOCAL.sub, branch: 'shut', beside: 'shut' }, hooks: { ...LOCAL.hooks, beside: 'shut' }, serve: { ...LOCAL.serve, work: 'shut' },
    net: { decoys: PORTS, udp: PORTS / 4, out: 'tried', web: 'tried', names: 'open', theirs: 'shut', within: 'shut' }, others: { ...LOCAL.others, trust: true },
  }],
];

test('F1 F2 F3 F8 F9 三档写、三档网络、碰不到外面的进程，都照规矩；规矩去掉哪一条，都有一样东西挡不住，或者用不了，或者报不出来', { skip: noFence, timeout: 170_000 }, async (t) => {
  const base = folder(t), others = await strangers(t, PORTS), queue: { kind: Kind; right: Said; drop: number }[] = [], quiet: string[] = [], lame: string[] = [], seen = new Set<string>();
  for (const [i, [kind, right]] of KINDS.entries()) {
    const { said, rules } = await probe(join(base, `${i}`), others, kind);
    assert.deepEqual(said, right, JSON.stringify(kind));
    for (const [drop, rule] of rules.entries()) { const name = rule.replaceAll(join(base, `${i}`), ''); if (!seen.has(name)) queue.push({ kind, right, drop }); seen.add(name); }
  }
  let serial = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let one = queue.shift(); one; one = queue.shift()) {
      const { kind, right, drop } = one, { said, rules } = await probe(join(base, `x${serial++}`), others, kind, drop);
      if (said.failed && !/operation not permitted/i.test(String(said.failed.why))) { lame.push(`${rules[drop]} ${said.failed.why}`); continue; }   // 探测自己要写的被挡住了，也是用不了；别的没跑成，看不出这一条有没有用
      const changed = Object.entries(said).flatMap(([part, all]) => Object.entries(all).filter(([name, value]) => !isDeepStrictEqual(value, right[part]?.[name])).map(([name, value]) => `${part}.${name} ${JSON.stringify(value).slice(0, 40)}`));
      t.diagnostic(`${kind.fence} ${kind.network}：${rules[drop]!.slice(0, 50)} → ${changed.join('，')}`);
      if (changed.length > 0) continue;
      const names = [...rules[drop]!.matchAll(/global-name "([^"]*)"/g)].map(([, name]) => name!), tag = `bema-walls${serial}`;
      await listed(t, async () => {
        const [all, less] = [await heard(`${tag}a`, rules, names), await heard(`${tag}b`, rules.filter((_, i) => i !== drop), names)];
        return () => assert.notDeepEqual(all, less);
      }).catch(() => { quiet.push(rules[drop]!); });
    }
  }));
  assert.deepEqual([quiet, lame], [[], []]);
});
