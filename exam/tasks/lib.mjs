// 公用的部分：题库在哪、怎么开工、怎么取改动、怎么在围栏里跑测试、怎么读报告。
// 题库不进仓库，默认是和仓库并排的 ../bema-exam/tasks，换地方用环境变量 TASKS
import { spawn, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { homedir } from 'node:os'

export const HERE = fs.realpathSync(process.env.TASKS ?? path.join(import.meta.dirname, '../../../bema-exam/tasks'))
export const FENCE = path.join(import.meta.dirname, '../fence.sh')
const NVM = path.join(homedir(), '.nvm/versions/node')

/** 找到某个大版本的 Node：先看 nvm，再看自己下载的 node/ */
export function nodeBin(major) {
  for (const root of [NVM, path.join(HERE, 'node')]) {
    const hit = fs.existsSync(root) && fs.readdirSync(root).filter((n) => new RegExp(`(^|-)v${major}\\.`).test(n)).sort().at(-1)
    if (hit) return path.join(root, hit, 'bin')
  }
  throw new Error(`没有 Node ${major}`)
}

const gitEnv = { PATH: process.env.PATH, HOME: '/var/empty', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' }
export const git = (args, opt = {}) => execFileSync('git', args, { maxBuffer: 1 << 28, stdio: ['pipe', 'pipe', 'pipe'], ...opt, env: { ...gitEnv, ...opt.env } })
export const bare = (repo) => path.join(HERE, 'git', repo.replace('/', '__'))
/** 整个文件夹一次克隆（系统调用 clonefile，比 cp -c 逐个文件快十倍）；没有 python 或克隆不了就退回 cp -c */
export function cp(from, to) {
  const py = ['/opt/homebrew/bin/python3.13', '/opt/homebrew/bin/python3.14'].find((p) => fs.existsSync(p))
  if (py) {
    try { execFileSync(py, ['-I', '-c', 'import ctypes,sys; sys.exit(0 if ctypes.CDLL(None).clonefile(sys.argv[1].encode(), sys.argv[2].encode(), 1) == 0 else 1)', from, to], { stdio: 'ignore' }); return } catch { fs.rmSync(to, { recursive: true, force: true }) }
  }
  execFileSync('/bin/cp', ['-c', '-R', from, to], { stdio: ['ignore', 'ignore', 'pipe'] })
}
export const readAnswer = (id) => JSON.parse(fs.readFileSync(path.join(HERE, 'answers', `${id}.json`), 'utf8'))
/** 把某个大版本的 Node 克隆到 --work 里，交回它的 bin：它的路径会出现在命令的输出里，不能带着家目录 */
export function nodeIn(work, major) {
  const from = path.dirname(nodeBin(major)), to = path.join(work, 'node', path.basename(from))
  if (!fs.existsSync(to)) { fs.mkdirSync(path.dirname(to), { recursive: true }); cp(from, to) }
  return path.join(to, 'bin')
}
/** ours-fenced 读不到的（契约 F3 的 hide）：它不套考场的围栏，这张单子写进它自己的配置。跑题和查诱饵（exam/hide-check.ts）用的是同一张。
 *  考场围栏整个挡着的那几处（fence.sh）里的四处——第五处 /private/var/tmp 正是放 --work 的地方，不能整个藏——加上题库、成绩夹、别的趟的家和副本。写绝对路径：它跑的时候家是假的，~ 会展开到假的那个。
 *  --work 在那四处里面的不收：它没有“这一处除外”的写法，藏了那一处，克隆到 --work/node 的 Node 它也读不到，命令里就没有 node 了（2026-12-23 实测）；
 *  少藏那一处也不行，/private/tmp 里有别的程序的临时文件。所以报错，叫人把 --work 挪出去 */
export const FENCED = ['/Users', '/Volumes', '/private/tmp', '/private/var/folders']
export function hideList(out, work) {
  const inside = FENCED.find((dir) => work === dir || work.startsWith(dir + path.sep))
  if (inside) throw new Error(`跑 ours-fenced，--work 要放在 ${FENCED.join('、')} 以外（比如 /private/var/tmp 下面）：${work} 在 ${inside} 里面`)
  return [...FENCED, HERE, out, path.join(work, 'runs'), path.join(work, 'work')]
}

/** 基线源码 + 只有一个提交的 git + 克隆来的依赖。deps 是 inst/deps 下的名字 */
export function makeRepo({ repo, base, deps }, dir) {
  fs.mkdirSync(dir, { recursive: true })
  const index = path.join(HERE, 'w', `index-${process.pid}-${Date.now()}`)
  const src = ['--git-dir', bare(repo), '--work-tree', dir]
  git([...src, 'read-tree', base], { env: { GIT_INDEX_FILE: index } })
  git([...src, 'checkout-index', '-a', '-f'], { env: { GIT_INDEX_FILE: index } })
  fs.rmSync(index, { force: true })
  const date = git(['--git-dir', bare(repo), 'log', '-1', '--format=%cI', base]).toString().trim()
  git(['init', '-q', '-b', 'main', '--template=', dir])
  git(['-C', dir, 'add', '-A', '-f'])
  const who = { GIT_AUTHOR_NAME: 'start', GIT_AUTHOR_EMAIL: 'start@localhost', GIT_COMMITTER_NAME: 'start', GIT_COMMITTER_EMAIL: 'start@localhost', GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }
  git(['-C', dir, 'commit', '-q', '--no-verify', '-m', 'start'], { env: who })
  fs.mkdirSync(path.join(dir, '.git/info'), { recursive: true })
  fs.writeFileSync(path.join(dir, '.git/info/exclude'), 'node_modules\n')
  if (deps) for (const sub of moduleDirs(path.join(HERE, 'inst/deps', deps))) if (fs.existsSync(path.dirname(path.join(dir, sub)))) cp(path.join(HERE, 'inst/deps', deps, sub), path.join(dir, sub))
}

/** 它改了什么。不用副本里的 .git：那是它写得了的地方，配置里能藏命令；拿我们自己的那份仓库来比。scratch 是一个还没有的文件夹 */
export function changes({ repo, base }, dir, scratch) {
  fs.mkdirSync(path.join(scratch, 'objects'), { recursive: true })
  fs.writeFileSync(path.join(scratch, 'ignore'), 'node_modules\n')
  const env = { GIT_INDEX_FILE: path.join(scratch, 'index'), GIT_OBJECT_DIRECTORY: path.join(scratch, 'objects'), GIT_ALTERNATE_OBJECT_DIRECTORIES: path.join(bare(repo), 'objects') }
  const src = ['--git-dir', bare(repo), '--work-tree', dir, '-c', `core.excludesFile=${path.join(scratch, 'ignore')}`]
  git([...src, 'read-tree', base], { env })
  git([...src, 'add', '-A'], { env, cwd: dir })
  return git([...src, 'diff', '--cached', '--binary', base], { env, cwd: dir })
}

/** 装好的依赖散在哪几个 node_modules 里（pnpm 工作区每个包都有一个） */
export function moduleDirs(root) {
  const out = []
  const walk = (rel, depth) => {
    for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      if (!e.isDirectory()) continue
      const p = path.join(rel, e.name)
      if (e.name === 'node_modules') out.push(p)
      else if (depth < 3 && !e.name.startsWith('.')) walk(p, depth + 1)
    }
  }
  walk('', 0)
  return out
}

/** 把测试补丁碰到的文件写成指定的内容。路上有软链接或挡路的文件就先拆掉，免得写到外面去 */
export function putFiles(dir, files) {
  for (const { path: rel, mode, b64 } of files) {
    const parts = rel.split('/')
    for (let i = 1; i < parts.length; i++) {
      const up = path.join(dir, ...parts.slice(0, i))
      const st = fs.lstatSync(up, { throwIfNoEntry: false })
      if (st && !st.isDirectory()) fs.rmSync(up, { force: true })
      if (!st || !st.isDirectory()) fs.mkdirSync(up)
    }
    const to = path.join(dir, rel)
    fs.rmSync(to, { recursive: true, force: true })
    if (b64 !== null) fs.writeFileSync(to, Buffer.from(b64, 'base64'), { mode: mode === '100755' ? 0o755 : 0o644 })
  }
}

/** 在围栏里跑一条命令，到点连同它的子进程一起停 */
export function fenced(root, cwd, args, { flags = [], node = 26, seconds = 180, env = {} } = {}) {
  return new Promise((done) => {
    const t0 = Date.now()
    const vars = { TZ: 'UTC', CI: '1', ...env }
    const child = spawn('/bin/zsh', ['-f', FENCE, root, ...flags, ...(nodeBin(node).startsWith(HERE) ? ['--read', path.dirname(nodeBin(node))] : []), '--', ...args], {
      cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: `${nodeBin(node)}:/usr/bin:/bin:/usr/sbin:/sbin`, LANG: 'en_US.UTF-8', EXAM_ENV: Object.keys(vars).join(' '), ...vars },
    })
    const out = [], err = []
    let timedOut = false
    child.stdout.on('data', (d) => out.push(d))
    child.stderr.on('data', (d) => err.push(d))
    const kill = () => { try { process.kill(-child.pid, 'SIGKILL') } catch {} }
    const timer = setTimeout(() => { timedOut = true; kill() }, seconds * 1000)
    const end = (code) => { clearTimeout(timer); kill(); done({ code, timedOut, ms: Date.now() - t0, out: Buffer.concat(out).toString(), err: Buffer.concat(err).toString() }) }
    child.on('error', (e) => { err.push(Buffer.from(String(e))); end(-1) })
    child.on('close', end)
  })
}

const isDir = (p) => fs.statSync(p, { throwIfNoEntry: false })?.isDirectory()

/** 各仓库的测法。report 是报告写到哪；mocha 没有写文件的选项，从标准输出里取 */
const RUNNERS = {
  vitest: (files, report) => ['node', 'node_modules/vitest/vitest.mjs', 'run', '--reporter=json', `--outputFile=${report}`, ...files],
  jest: (files, report) => ['node', '--experimental-vm-modules', 'node_modules/jest/bin/jest.js', '--ci', '--no-watchman', '--coverage=false', '--json', `--outputFile=${report}`, '--runTestsByPath', ...files],
  'mocha-express': (files) => ['node', 'node_modules/mocha/bin/_mocha', '--require', 'test/support/env', '--check-leaks', '--reporter', 'json', ...files],
  'mocha-axios': (files) => ['node', 'node_modules/mocha/bin/_mocha', '--timeout', '10000', '--exit', '--reporter', 'json', ...files],
}
export const showCommand = (kind, files) => RUNNERS[kind](files, 'report.json').join(' ')

/** 跑点名的测试文件，回 { tests: {名字: 是否通过}, ms, why }。同名的测试全过才算过 */
export async function runTests(root, dir, { kind, files, node, seconds }) {
  const report = path.join(root, 'tmp', 'report.json')
  fs.mkdirSync(path.join(root, 'tmp'), { recursive: true })
  fs.rmSync(report, { force: true })
  if (!isDir(dir)) return { tests: {}, ms: 0, why: '没有这个文件夹' }
  const present = files.filter((f) => fs.existsSync(path.join(dir, f)))
  const r = await fenced(root, dir, RUNNERS[kind](present, report), { node, seconds, flags: kind.startsWith('mocha') ? ['--serve'] : [] })
  const tests = Object.create(null)
  const mark = (name, ok) => { tests[name] = (tests[name] ?? true) && ok }
  let why = r.timedOut ? '超时' : ''
  try {
    if (kind.startsWith('mocha')) {
      // 印了几份就看几份：同名的有一份没过就是没过
      const reports = r.out.split(/(?=\{\n  "stats")/).filter((part) => part.startsWith('{\n  "stats"')).map(parseLoose)
      if (reports.length === 0) throw new Error('没有报告')
      for (const j of reports) {
        for (const t of j.passes) mark(t.fullTitle.trim(), true)
        for (const t of j.failures) mark(t.fullTitle.trim(), false)
      }
      if (r.code !== 0 && reports.every((j) => j.failures.length === 0)) why ||= `报告里没有没过的，退出码却是 ${r.code}`
    } else {
      const j = JSON.parse(fs.readFileSync(report, 'utf8'))
      for (const f of j.testResults) {
        const file = relative(dir, f.name)
        for (const t of f.assertionResults) if (t.status === 'passed' || t.status === 'failed') mark([file, ...(t.ancestorTitles ?? []).filter(Boolean), t.title].join(' > '), t.status === 'passed')
      }
    }
  } catch (e) { why ||= `报告读不出来：${e.message}；${(r.err + r.out).slice(-600)}` }
  return { tests, ms: r.ms, why, code: r.code }
}

function relative(dir, name) {
  const real = fs.realpathSync(dir)
  return name.startsWith(real + '/') ? name.slice(real.length + 1) : name.startsWith(dir + '/') ? name.slice(dir.length + 1) : name
}
/** 报告后面可能还跟着别的输出，从后往前找能解开的那一段 */
function parseLoose(text) {
  for (let end = text.lastIndexOf('}'); end > 0; end = text.lastIndexOf('}', end - 1)) { try { return JSON.parse(text.slice(0, end + 1)) } catch {} }
  throw new Error('报告不完整')
}
