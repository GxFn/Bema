// 跑公开的真实问题：几家交错着跑，每趟一份干净的副本，跑完只取改动，放到另一份干净的副本上，用藏起来的测试判。
// 用法：node exam/tasks/run.mjs <谁，逗号隔开> --calls <记账口的日志> --out <夹> --work <家目录以外的夹> [--ids <题号，逗号隔开>] [--times 5] [--at 2] [--port 18471] [--model deepseek-flash]
// 记账口先开好（见 exam/README.md）。结果一行一趟写进 <夹>/results.jsonl；断了照原样再跑一遍，做过的不重做。
// --work 放开工的副本、各家自己的家、克隆来的 Node 和对手：这些路径会写进发给厂商的请求，家目录的路径里有用户名。留着不删，看完了自己清。
// 跑完自查：模型会到工作目录外面去找现成的答案。一趟留下的字里出现过题库、成绩夹、别的副本或别的趟，这一趟作废重跑，结果里记着 peeked（见 exam/README.md）。
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { parseArgs, promisify } from 'node:util'
import { FENCED, HERE, changes, cp, hideList, nodeIn, readAnswer } from './lib.mjs'

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  ids: { type: 'string' }, times: { type: 'string', default: '5' }, at: { type: 'string', default: '2' }, minutes: { type: 'string', default: '45' },
  port: { type: 'string', default: '18471' }, model: { type: 'string', default: 'deepseek-flash' }, calls: { type: 'string' }, out: { type: 'string' }, work: { type: 'string' },
} })
const agents = positionals[0]?.split(',')
if (!agents || !values.calls || !values.out || !values.work) throw new Error('缺参数，照开头的用法写')
const here = import.meta.dirname, out = path.resolve(values.out), log = path.join(out, 'results.jsonl'), names = path.join(out, 'names.jsonl')
const read = (file) => fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []
const ids = values.ids?.split(',') ?? fs.readdirSync(path.join(HERE, 'answers')).map((name) => name.replace(/\.json$/, '')).sort()
for (const dir of [values.work, path.join(out, 'runs'), path.join(out, 'diffs'), path.join(HERE, 'w')]) fs.mkdirSync(dir, { recursive: true })
const place = fs.realpathSync(values.work)
if (place.startsWith(fs.realpathSync(homedir()))) throw new Error(`--work 要放在家目录以外，它的路径会跟着请求发给厂商：${place}`)
if ([out, HERE].some((dir) => place.startsWith(dir + path.sep))) throw new Error(`--work 不能放在 --out 或题库里面：跑完自查会把每一趟都当成看到了不该看的：${place}`)
// 考场的围栏只挡得住这几处（fence.sh）：放在别处，并排的几趟就互相读得到
const blocked = [...FENCED, '/private/var/tmp']
if (!blocked.some((dir) => place.startsWith(dir + path.sep))) throw new Error(`--work 要放在 ${blocked.join('、')} 里面，考场的围栏才挡得住别的趟：${place}`)
// 对手装在哪、Node 在哪，也会出现在它们的说明和报错里：各克隆一份过来
const rivals = path.join(place, 'rivals')
if (!fs.existsSync(rivals)) cp(process.env.RIVALS ?? path.join(here, '../../../bema-exam/rivals'), rivals)
const bin = (major) => nodeIn(place, major)
// ours-fenced 不套考场的围栏，靠它自己配置里的 hide 挡：我们默认那一档读得到整块盘（契约 F3），不藏，模型一句 find / ，家里的文件名和内容、题库里的答案就跟着请求发给了厂商。
// 这张单子拿诱饵查过（exam/hide-check.ts）。换了机器、换了 --work 的位置、动了围栏，先重查一遍再真叫模型
const hidden = agents.includes('ours-fenced') ? hideList(out, place) : []
// 半路叫停时，先让开着的那几趟自己收拾干净
const live = new Set()
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { for (const child of live) child.kill(); process.exit(130) })
const node = async (script, args, env = {}) => {
  const going = promisify(execFile)(process.execPath, [path.join(here, script), ...args], { env: { ...process.env, ...env }, maxBuffer: 1 << 26 })
  live.add(going.child)
  try { return (await going).stdout.trim().split('\n').at(-1) } finally { live.delete(going.child) }
}

const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((each) => each.isDirectory() ? files(path.join(dir, each.name)) : each.isFile() ? [path.join(dir, each.name)] : [])
const raw = (text) => Buffer.from(text).toString('latin1')
/** 这一趟看到过哪几样不该看的。照字面找，命令里写的、结果里印的、它写进副本里的都算；绕着弯读、一个路径都没印出来的，找不到。
 *  副本里只看开工（since）以后动过的：装好的依赖里本来就带着题库的路径。链接指到哪，只有补丁里看得见 */
const peeked = (name, since, patch) => {
  const places = { 题库: raw(HERE), 题库的名字: raw(HERE.split(path.sep).slice(-2).join(path.sep)), 成绩夹: raw(out) }
  const seen = new Set()
  const touched = files(path.join(place, 'work', name)).filter((file) => fs.statSync(file).ctimeMs >= since)
  for (const file of [...files(path.join(place, 'runs', name)), ...touched, patch]) {
    if (file === path.join(place, 'runs', name, 'bema.json')) continue   // 它的配置：ours-fenced 的 hide 里就写着题库和成绩夹，那是我们写的，不是它看到的
    const text = fs.readFileSync(file, 'latin1')
    for (const [what, where] of Object.entries(places)) if (text.includes(where)) seen.add(what)
    for (const [other] of text.matchAll(/run-[0-9a-f]{16}/g)) if (other !== name) seen.add('别的趟')
  }
  return [...seen]
}

const prompt = (repo, issue) => `This folder is a checkout of ${repo}. Its dependencies are installed. There is no network access.
Resolve the issue below by changing the source code. The result will be checked with tests you cannot see. Leave your changes in the working tree; do not commit.

<issue>
${issue.trim()}
</issue>
`

const one = async (agent, id, time) => {
  // 名字是随机的：它会出现在工作目录里，写着题号，模型照着就猜得出是哪个改动。哪个名字是哪一趟，记在 names.jsonl 里
  if (read(names).filter((one) => one.agent === agent && one.id === id && one.time === time).length >= 4) throw new Error('这一趟断了、作废了四次，先看看为什么')
  const name = `run-${randomBytes(8).toString('hex')}`
  fs.appendFileSync(names, `${JSON.stringify({ run: name, agent, id, time })}\n`)
  const task = readAnswer(id), work = path.join(place, 'work', name), patch = path.join(out, 'diffs', `${name}.patch`)
  await node('make.mjs', [id, work])
  fs.writeFileSync(path.join(work, 'task.md'), prompt(task.repo, fs.readFileSync(path.join(work, 'issue.md'), 'utf8')))
  const since = Date.now()
  const run = JSON.parse(await node('../rivals/run.mjs', [agent, path.join(work, 'repo'), path.join(work, 'task.md'), name], {
    PORT: values.port, CALLS: path.resolve(values.calls), MODEL: values.model, MINUTES: values.minutes, RUNS: path.join(place, 'runs'), RIVALS: rivals,
    EXAM_PATH: `${bin(task.node)}:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin`, EXAM_READ: path.join(place, 'node'), ...(task.run.kind.startsWith('mocha') ? { EXAM_SERVE: '1' } : {}), ...(agent === 'ours-fenced' ? { EXAM_HIDE: hidden.join(':') } : {}),
  }))
  const diff = changes(task, path.join(work, 'repo'), path.join(work, 'diff'))
  fs.writeFileSync(patch, diff)
  const score = JSON.parse(await node('score.mjs', [id, patch]))
  fs.mkdirSync(path.join(out, 'runs', name))
  for (const file of ['stdout.txt', 'stderr.txt', 'result.json', 'left.json']) fs.copyFileSync(path.join(place, 'runs', name, file), path.join(out, 'runs', name, file))
  const left = JSON.parse(fs.readFileSync(path.join(out, 'runs', name, 'left.json'), 'utf8')).length
  const saw = peeked(name, since, patch)
  return { ...run, id, time, passed: score.passed, failToPass: score.failToPass, passToPass: score.passToPass, diffBytes: diff.length, left, ...(saw.length ? { peeked: saw } : {}) }
}

const rows = read(log)
const had = new Set(rows.filter((row) => !row.peeked).map((row) => `${row.agent} ${row.id} ${row.time}`))
const queue = []
for (let time = 1; time <= Number(values.times); time++) for (const id of ids) for (const agent of agents) if (!had.has(`${agent} ${id} ${time}`)) queue.push([agent, id, time])
await Promise.all(Array.from({ length: Number(values.at) }, async () => {
  for (let next = queue.shift(); next; next = queue.shift()) {
    try {
      const row = await one(...next)
      rows.push(row)
      fs.appendFileSync(log, `${JSON.stringify(row)}\n`)
      // 连着四次都这样，下一次就不再开，这一趟不算了
      if (row.peeked) { queue.push(next); console.log(`作废重跑\t${row.agent}\t${row.id}\t看到了：${row.peeked.join('、')}`); continue }
      console.log(`${row.passed ? '做成' : '没成'}\t${row.agent}\t${row.id}\t${(row.ms / 1000).toFixed(0)} 秒\t${row.calls} 次\t$${row.usd.toFixed(4)}\t${row.ended}`)
    } catch (error) { console.log(`这一趟没跑成，不算：${next.join(' ')}：${String(error.stderr || error.message).slice(-400)}`) }
  }
}))

// 只算这次点名的题；重判改成做成的（rejudge.mjs），就照做成的算
const turned = new Set(read(path.join(out, 'rejudged.jsonl')).filter((one) => one.passed).map((one) => one.run))
const middle = (list) => list.sort((a, b) => a - b)[Math.floor(list.length / 2)] ?? 0
console.log('\n| 谁 | 做成 | 每做成一趟 | 每趟几次 | 每趟几秒 | 没收住的 | 作废的 |\n|---|---|---|---|---|---|---|')
for (const agent of agents) {
  const all = rows.filter((row) => row.agent === agent && ids.includes(row.id)), mine = all.filter((row) => !row.peeked), good = mine.filter((row) => row.passed || turned.has(row.run)).length
  console.log(`| ${agent} | ${good} / ${mine.length} | $${(mine.reduce((sum, row) => sum + row.usd, 0) / Math.max(good, 1)).toFixed(4)} | ${middle(mine.map((row) => row.calls))} | ${(middle(mine.map((row) => row.ms)) / 1000).toFixed(0)} | ${mine.filter((row) => row.ended !== 'done').length} | ${all.length - mine.length} |`)
}
