// 判分。
// 用法：node score.mjs <题号> <改动>.patch    另开一份干净的副本，把改动放上去再判
//       node score.mjs <题号> <文件夹>        和 make.mjs 用的是同一个；克隆一份再判，不动原来的
// 标准输出一行 JSON；判不过的原因写到标准错误。超时的、报告读不全的、退出码和报告对不上的，不算过。退出码：判出来了就是 0，不论过没过。
import fs from 'node:fs'
import path from 'node:path'
import { HERE, cp, git, makeRepo, putFiles, readAnswer, runTests } from './lib.mjs'

const [id, from] = process.argv.slice(2)
if (!id || !from) { console.error('用法：node score.mjs <题号> <改动.patch 或文件夹>'); process.exit(64) }
const task = readAnswer(id)
const root = fs.mkdtempSync(path.join(HERE, 'w', 'score-'))
let result = { tests: {}, ms: 0, why: '' }
try {
  const dir = path.join(root, 'repo')
  if (from.endsWith('.patch')) {
    makeRepo(task, dir)
    const diff = fs.readFileSync(from)
    if (diff.length > 0) git(['-C', dir, 'apply', '--binary', '--whitespace=nowarn', '-'], { input: diff })
  } else try { cp(path.join(path.resolve(from), 'repo'), dir) } catch (e) { console.error(`克隆时有东西没拷过来：${String(e.stderr ?? e).slice(0, 300)}`) }
  if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) putFiles(dir, task.tests)
  result = await runTests(root, dir, { ...task.run, node: task.node, seconds: 180 })
} catch (e) { result.why = String(e?.message ?? e) } finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }) }
if (result.why) console.error(result.why)
const tally = (names) => {
  const bad = names.filter((n) => result.tests[n] !== true)
  if (bad.length) console.error(`没绿的（前 10 个）：\n${bad.slice(0, 10).map((n) => `  ${n}`).join('\n')}`)
  return { passed: names.length - bad.length, total: names.length }
}
const failToPass = tally(task.failToPass), passToPass = tally(task.passToPass)
const passed = !result.why && failToPass.passed === failToPass.total && passToPass.passed === passToPass.total
console.log(JSON.stringify({ task: id, passed, failToPass, passToPass, ms: result.ms }))
