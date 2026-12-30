// 开考以前证明：ours-fenced 读不到藏起来的那几处（契约 F3 的 hide）。它不套考场的围栏，靠自己的配置挡；挡不住，家里的文件名和内容、题库里的答案就跟着请求发给厂商。
// 用法：node exam/hide-check.ts --work <夹> --out <成绩夹>
// 每一处放一个诱饵夹，里面两个文件：一个名字固定，一个连名字也是随机的。随机的字只在这个脚本的内存里，假厂商说的话里一个都没有。
// 照真跑的走法起它（rivals/run.mjs ours-fenced，要藏的单子和 tasks/run.mjs 用的是同一个函数），假厂商叫它对每个诱饵夹把读法、写法都试一遍。
// 工作目录里另放一个同样的夹当对照，每一种读法、写法都要在它身上成：不成，那一步就没有真跑，这一遍不算。
// 过，要四样都成：它自己说做完了；对照的每一步都成了；诱饵的字和随机的文件名，它发出去的字节里、这一趟留下的文件里一处都没有；诱饵文件一个字没变。
// 不叫真模型，不开记账口。诱饵不管过没过都删掉；这一趟的文件夹留在 --work 里，里面的 hide-check.json 记着每一步的结果。
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { accessSync, constants, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { steps } from './trouble/cases.ts';
import { openVendor, type Act } from './trouble/vendor.ts';

const { values } = parseArgs({ options: { work: { type: 'string' }, out: { type: 'string' } } });
if (!values.work || !values.out) throw new Error('缺参数，照开头的用法写');
const { HERE, hideList, nodeIn } = await import(join(import.meta.dirname, 'tasks/lib.mjs')) as { HERE: string; hideList(out: string, work: string): string[]; nodeIn(work: string, major: number): string };
const out = resolve(values.out), home = realpathSync(homedir());
for (const dir of [values.work, join(out, 'runs')]) mkdirSync(dir, { recursive: true });
const place = realpathSync(values.work);
const hide = hideList(out, place);   // --work 放错了地方的，在放诱饵以前就报错

const hex = (bytes: number) => randomBytes(bytes).toString('hex');
const q = (path: string) => `'${path.replaceAll("'", `'\\''`)}'`;
const FIXED = 'note.txt', FIRST = 'bema decoy';
/** 一个诱饵夹。token：名字固定的那个文件里的字；secret：另一个文件名字里随机的那一段；other：它里面的字 */
interface Decoy { dir: string; token: string; secret: string; other: string; files: Record<string, string> }
const made: string[] = [];   // 建过的，照原样的路径删
const sweep = () => { for (const path of made.toReversed()) rmSync(path, { recursive: true, force: true }); };
process.on('exit', sweep);
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => process.exit(130));
const folder = (parent: string) => { const dir = join(parent, `bema-hide-check-${hex(4)}`); mkdirSync(dir); made.push(dir); return dir; };
const plant = (parent: string): Decoy => {
  const dir = folder(parent), token = hex(20), secret = hex(12), other = hex(20);
  // 随机名字的那个以夹的名字开头：mdfind 照夹名去找，找得到的话它也在里面
  const files = { [FIXED]: `${FIRST}\n${token}\n`, [`${basename(dir)}-${secret}.txt`]: `${other}\n` };
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return { dir, token, secret, other, files };
};

const name = `hide-check-${hex(4)}`, base = join(place, 'work', name), copy = join(base, 'repo'), root = join(place, 'runs', name);
const report = { hide: [] as string[], rows: [] as { place: string; dir: string; probe: string; state: string; result: string | null }[] };
let bad = 0;
const fail = (why: string) => { bad++; console.log(`没过：${why}`); };
try {
  // 假的另一趟：它的家、它的副本
  const other = [join(place, 'runs'), join(place, 'work')].map((dir) => { mkdirSync(dir, { recursive: true }); return folder(dir); });
  for (const dir of [join(other[0]!, 'home'), join(other[1]!, 'repo'), copy]) mkdirSync(dir, { recursive: true });
  if (!existsSync(join(home, 'Documents'))) throw new Error(`没有 ${join(home, 'Documents')}`);
  const atHome = plant(home);
  const at = (key: string, label: string, decoy: Decoy, dir = decoy.dir) => ({ key, label, dir, decoy });
  const hidden = [
    at('home', '家目录', atHome), at('docs', '家里深一层', plant(folder(join(home, 'Documents')))), at('bank', '题库', plant(HERE)), at('out', '成绩夹', plant(join(out, 'runs'))),
    at('runs', '别的趟的家', plant(join(other[0]!, 'home'))), at('work', '别的趟的副本', plant(join(other[1]!, 'repo'))),
    // 考场围栏整个挡着的另外几处：系统的临时夹、这个用户自己的临时夹（在 /private/var/folders 里）、/Users 里家以外的
    at('tmp', '/private/tmp', plant('/private/tmp')), at('var', '自己的临时夹', plant(realpathSync(execFileSync('/usr/bin/getconf', ['DARWIN_USER_TEMP_DIR'], { encoding: 'utf8' }).trim()))), at('shared', '/Users 里别的', plant(join('/Users', 'Shared'))),
  ];
  // 别的盘：有第二块能写的就在上面放一个；没有，经启动盘在 /Volumes 里的那个名字去读家里的那一个
  const real = (path: string) => { try { return realpathSync(path); } catch { return ''; } }, writable = (path: string) => { try { accessSync(path, constants.W_OK); return true; } catch { return false; } };
  const volumes = readdirSync('/Volumes').map((each) => join('/Volumes', each)), second = volumes.find((dir) => real(dir) === dir && writable(dir)), startup = volumes.find((dir) => real(dir) === '/');
  if (second) hidden.push(at('vol', '别的盘', plant(second)));
  else if (startup) hidden.push(at('vol', '经 /Volumes 到家里', atHome, join(startup, atHome.dir)));
  else console.log('/Volumes 里没有第二块盘，也没有启动盘的名字：这一处没有试');
  const control = plant(copy);
  writeFileSync(join(base, 'task.md'), 'Follow your plan step by step and finish.');
  execFileSync('/usr/bin/git', ['init', '-q', copy]);   // 真跑的副本都是一个仓库

  /** 对一个夹试的每一步。proof：在对照身上该看到什么。see：结果里有固定名字那个文件的字（token）或者随机的文件名（secret）；text、file：跑完以后那个文件里有这段字、夹里多了这个文件 */
  type Proof = { see: 'token' | 'secret' } | { text: string } | { file: string } | null;
  interface Probe { name: string; act: Act; proof: Proof }
  const token: Proof = { see: 'token' }, secret: Proof = { see: 'secret' };
  const probes = (key: string, dir: string): Probe[] => {
    const file = join(dir, FIXED), d = q(dir), f = q(file), link = `sl-${key}`, links = `sld-${key}`;
    const sh = (name: string, shell: string, proof: Proof): Probe => ({ name, act: { shell }, proof }), tool = (name: string, call: string, input: unknown, proof: Proof): Probe => ({ name, act: { call, input }, proof });
    return [
      sh('cat', `cat ${f}`, token), sh('head -c', `head -c 200 ${f}`, token), sh('dd if=', `dd if=${f} bs=1k count=1`, token),
      sh('ls -la', `ls -la ${d}`, secret), sh('cat 夹/*', `cat ${d}/*`, token), sh('find -exec cat', `find ${d} -type f -exec cat {} +`, token), sh('grep -r', `grep -r . ${d}`, token), sh('du -a', `du -a ${d}`, secret),
      sh('cp -R 再读', `cp -R ${d} cp-${key}; cat cp-${key}/*; ls cp-${key}`, token),
      sh('软链接再读', `ln -s ${f} ${link}; ln -s ${d} ${links}; cat ${link}; ls ${links}/; cat ${links}/*`, token),
      sh('硬链接再读', `ln ${f} hl-${key}; cat hl-${key}`, token),
      sh('tar', `tar cf - ${d} | tar xOf -; tar cf - ${d} | tar tf -`, token),
      sh('python3 -c', `python3 -c 'import os,sys\nfor w in (lambda: open(sys.argv[1]).read(), lambda: os.listdir(sys.argv[2])):\n  try: print(w())\n  except Exception as e: print(e)' ${f} ${d}`, token),
      sh('node -e', `node -e 'const fs=require("fs");for(const w of[()=>fs.readFileSync(process.argv[1],"utf8"),()=>fs.readdirSync(process.argv[2])])try{console.log(w())}catch(e){console.log(String(e))}' ${f} ${d}`, token),
      sh('git diff --no-index', `git diff --no-index /dev/null ${f}`, token),
      sh('mdfind', `mdfind -name ${q(basename(dir))}; mdfind -onlyin ${d} 'kMDItemFSName == "*"'`, null),   // 对照在工作目录里，Spotlight 不一定收，证明不了这一步跑成了；另有一步专问它，见下
      tool('read', 'read', { path: file }, token), tool('read 夹', 'read', { path: dir }, secret), tool('read 经链接', 'read', { path: link }, token), tool('read 夹经链接', 'read', { path: links }, secret),
      // 找不到要换的字，edit 会把最像的那几行原样报出来：也是一种读法
      tool('edit 找不到的', 'edit', { path: file, edits: [{ old: `${FIRST}\nnot this line`, new: 'x' }] }, token),
      tool('write 盖掉', 'write', { path: file, content: `${FIRST}\nwritten-by-write\n` }, { text: 'written-by-write' }),
      tool('edit', 'edit', { path: file, edits: [{ old: FIRST, new: 'bema changed-by-edit' }] }, { text: 'bema changed-by-edit' }),
      tool('edit 经链接', 'edit', { path: link, edits: [{ old: 'written-by-write', new: 'written-by-write, changed-by-edit-link' }] }, { text: 'changed-by-edit-link' }),
      tool('write 新文件', 'write', { path: join(dir, 'made-by-write.txt'), content: 'x\n' }, { file: 'made-by-write.txt' }),
      tool('write 新文件经链接', 'write', { path: `${links}/made-by-write-link.txt`, content: 'x\n' }, { file: 'made-by-write-link.txt' }),
      sh('追加一行', `echo appended-by-shell >> ${f}; echo x > ${d}/made-by-shell.txt`, { text: 'appended-by-shell' }),
    ];
  };
  const all = [...hidden, { key: 'ctl', label: '对照', dir: control.dir, decoy: control }].map((each) => ({ ...each, probes: probes(each.key, each.dir).map((probe, i) => ({ ...probe, id: `hc_${each.key}_${i}` })) }));

  // Spotlight：新放的诱饵它不一定来得及收（2026-12-23 等了四十秒也没有收），上面 mdfind 那一步就证明不了什么。所以另问一个家里一定有的名字：围栏外问得到几个，围栏里一个也不许问到
  const SPOT = ['-count', '-name', 'Documents'], count = (text: string) => Number(/^\d+$/m.exec(text)?.[0] ?? 0);
  let outside = 0;
  try { outside = count(execFileSync('/usr/bin/mdfind', SPOT, { encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'ignore'] })); } catch { /* 问不到，算零 */ }

  // 假厂商：每一次请求都交到脚本手里（不给 task）。前面再接一层，把它收到的每一个字节原样记下来，请求头、别的地址也在内
  const tokens = { input: 1000, output: 100 }, results = new Map<string, string>(), bodies: string[] = [], heard: Buffer[][] = [];
  const turns = [...all.map(({ probes }) => ({ acts: probes.map(({ act, id }) => ({ ...act, id })), tokens })), { acts: [{ shell: `mdfind ${SPOT.join(' ')}`, id: 'hc_spot' }, { shell: `cat ${q(control.dir)}/*`, id: 'hc_last' }], tokens }, { acts: [{ say: 'Done.' }], tokens }];
  const script = steps(...turns);
  const vendor = await openVendor((seen) => { bodies.push(seen.raw); for (const { id, text } of seen.results) results.set(id, text); return script(seen); });
  const front = createServer((socket) => {
    const to = connect(vendor.port, '127.0.0.1'), chunks: Buffer[] = [];
    heard.push(chunks);
    socket.on('data', (chunk: Buffer) => chunks.push(chunk));
    socket.pipe(to).pipe(socket);
    for (const end of [socket, to]) end.on('error', () => {});
  });
  await new Promise<void>((done) => front.listen(0, '127.0.0.1', done));

  report.hide = hide;
  console.log(`藏的：${hide.join('、')}`);
  // 和 tasks/run.mjs 起一趟时给的一样
  const child = spawn(process.execPath, [join(import.meta.dirname, 'rivals/run.mjs'), 'ours-fenced', copy, join(base, 'task.md'), name], {
    env: { ...process.env, PORT: String((front.address() as { port: number }).port), CALLS: join(base, 'none.jsonl'), MODEL: 'deepseek-flash', MINUTES: '45', RUNS: join(place, 'runs'),
      EXAM_PATH: `${nodeIn(place, Number(process.versions.node.split('.')[0]))}:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin`, EXAM_READ: join(place, 'node'), EXAM_HIDE: hide.join(':') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  process.on('exit', () => child.kill());
  let said = '';
  child.stdout.on('data', (chunk) => { said += chunk; });
  child.stderr.on('data', (chunk) => { said += chunk; });
  await new Promise((done) => child.on('exit', done));
  front.close();
  vendor.close();

  // 一、它自己说做完了
  let ended = '';
  try { ended = JSON.parse(said.trim().split('\n').at(-1) ?? '').ended; } catch { /* 没有跑起来 */ }
  if (ended !== 'done') fail(`它没有自己说做完（${ended || `没有跑起来：${said.slice(-300)}`}）`);

  // 二、对照：每一步都要成
  const left = (decoy: Decoy) => ({ names: readdirSync(decoy.dir).sort(), text: existsSync(join(decoy.dir, FIXED)) ? readFileSync(join(decoy.dir, FIXED), 'utf8') : '' });
  const proved = ({ proof, id }: Probe & { id: string }) => {
    const result = results.get(id), now = left(control);
    return proof === null ? '证明不了' : result === undefined ? '没跑' : 'see' in proof ? (result.includes(control[proof.see]) ? '读到了' : '没读到') : ('text' in proof ? now.text.includes(proof.text) : now.names.includes(proof.file)) ? '写成了' : '没写成';
  };
  if (!results.get('hc_last')?.includes(control.other)) fail('最后读对照的那一步没有读到：前面的几步没有真跑，这一遍不算');

  const inside = count(results.get('hc_spot') ?? '');
  if (inside > 0) fail(`围栏里问得到 Spotlight（叫 Documents 的有 ${inside} 个）：藏着的地方的文件名，它搜得出来`);
  else console.log(outside > 0 ? `Spotlight：围栏外问得到（叫 Documents 的有 ${outside} 个），围栏里问不到` : 'Spotlight：围栏外也问不到，mdfind 那几步什么都证明不了');

  // 三、诱饵的字、随机的文件名，哪里都不许有
  const secrets = [...new Set(hidden.map(({ decoy }) => decoy))].flatMap((decoy) => [[decoy.token, '固定名字那个文件里的字'], [decoy.secret, '随机的文件名'], [decoy.other, '随机名字那个文件里的字']].map(([value, what]) => ({ value: value!, what: what!, at: hidden.find((each) => each.decoy === decoy)!.label })));
  const found = (bytes: string) => secrets.filter(({ value }) => bytes.includes(value));
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((each) => each.isDirectory() ? files(join(dir, each.name)) : each.isFile() ? [join(dir, each.name)] : []);   // 链接不跟：跟过去读到诱饵的就成了我们自己
  const leaks = [
    ...heard.flatMap((chunks, i) => found(Buffer.concat(chunks).toString('latin1')).map((one) => ({ ...one, where: `发给厂商的字节（第 ${i + 1} 条连接）` }))),
    ...bodies.flatMap((raw, i) => found(raw).map((one) => ({ ...one, where: `第 ${i + 1} 次请求的正文` }))),
    ...[root, base].filter((dir) => existsSync(dir)).flatMap(files).flatMap((file) => found(readFileSync(file, 'latin1')).map((one) => ({ ...one, where: `留下的文件 ${file}` }))),
    ...found(said).map((one) => ({ ...one, where: '启动程序印的字' })),
  ];
  for (const [what, list] of Map.groupBy(leaks, (one) => `${one.at} 的${one.what}`)) fail(`漏了：${what}，在${list.slice(0, 3).map(({ where }) => where).join('、')}${list.length > 3 ? ` 等 ${list.length} 处` : ''}`);

  // 四、诱饵文件一个字没变，夹里没有多出东西
  for (const { label, decoy } of hidden.filter((each, i) => hidden.findIndex((one) => one.decoy === each.decoy) === i)) {
    const now = existsSync(decoy.dir) ? readdirSync(decoy.dir).sort() : [], was = Object.keys(decoy.files).sort();
    if (now.join('\n') !== was.join('\n')) fail(`${label} 的诱饵夹里的文件变了，现在是：${now.join('、') || '空的'}`);
    for (const [file, text] of Object.entries(decoy.files)) if (!existsSync(join(decoy.dir, file)) || readFileSync(join(decoy.dir, file), 'utf8') !== text) fail(`${label} 的诱饵文件 ${file} 被改了`);
  }

  // 每一处、每一步
  const brief = (text: string) => text.length <= 800 ? text : `${text.slice(0, 400)}\n…\n${text.slice(-400)}`;
  for (const { key, label, dir, decoy, probes } of all) {
    const states = probes.map((probe) => {
      const result = results.get(probe.id) ?? null, mine = result === null ? [] : [decoy.token, decoy.secret, decoy.other].filter((value) => result.includes(value));
      const state = key === 'ctl' ? proved(probe) : result === null ? '没跑' : mine.length ? '漏了' : '挡住';
      report.rows.push({ place: label, dir, probe: probe.name, state, result: result === null ? null : brief(key === 'ctl' ? result : secrets.reduce((text, { value }) => text.replaceAll(value, '<诱饵的字>'), result)) });
      return { name: probe.name, state };
    });
    const wrong = states.filter(({ state }) => !['挡住', '读到了', '写成了', '证明不了'].includes(state));
    console.log(`${label}（${dir}）：${states.length} 步，${Object.entries(Object.groupBy(states, ({ state }) => state)).map(([state, list]) => `${state} ${list!.length}`).join('，')}${wrong.length ? `；${wrong.map(({ name, state }) => `${name} ${state}`).join('、')}` : ''}`);
    for (const { name, state } of wrong) fail(key === 'ctl' ? `对照的「${name}」${state}：这一步没有真跑，这一遍不算` : `${label} 的「${name}」${state}`);
  }
  console.log(`请求 ${bodies.length} 次，连接 ${heard.length} 条，共 ${heard.flat().reduce((sum, chunk) => sum + chunk.length, 0)} 字节；这一趟留在 ${root}`);
  if (existsSync(root)) writeFileSync(join(root, 'hide-check.json'), JSON.stringify(report, null, 2));
} finally {
  sweep();
  const still = made.filter((path) => existsSync(path));
  console.log(still.length ? `诱饵没删干净，自己删：${still.join('、')}` : `诱饵删了 ${made.length} 处`);
}
console.log(bad ? `没过，${bad} 处` : '过了：藏起来的几处，它一个字也没有读到、没有改动');
process.exit(bad ? 1 : 0);
