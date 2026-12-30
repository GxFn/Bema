// 重判。没判过的那几趟，在安静的机器上把存下来的改动再判两遍；两遍都过，才改成做成（见 exam/README.md“怎么判”）。
// 用法：node exam/tasks/rejudge.mjs <成绩夹> [--ids <题号，逗号隔开>]
// 一趟一行写进 <成绩夹>/rejudged.jsonl，判过的不重判；最后照改过的结论打印一张表。
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { availableParallelism, loadavg } from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'

const { values, positionals } = parseArgs({ allowPositionals: true, options: { ids: { type: 'string' } } })
if (!positionals[0]) throw new Error('写明成绩夹，照开头的用法')
const out = path.resolve(positionals[0]), log = path.join(out, 'rejudged.jsonl')
const read = (file) => fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []
const ids = values.ids?.split(',')
const rows = read(path.join(out, 'results.jsonl')).filter((row) => !row.peeked && (!ids || ids.includes(row.id))), again = read(log)
const judge = (row) => JSON.parse(execFileSync(process.execPath, [path.join(import.meta.dirname, 'score.mjs'), row.id, path.join(out, 'diffs', `${row.run}.patch`)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 1 << 26 }).trim().split('\n').at(-1)).passed

for (const row of rows.filter((row) => !row.passed && !again.some((one) => one.run === row.run))) {
  // 机器忙的时候判出来的红，正是要重判的那一种：忙着就不判
  const busy = loadavg()[0], cores = availableParallelism()
  if (busy > cores) throw new Error(`机器正忙（一分钟的负载 ${busy.toFixed(1)}，核 ${cores} 个），等安静了再判`)
  const twice = [judge(row), judge(row)]
  const one = { run: row.run, agent: row.agent, id: row.id, time: row.time, twice, passed: twice.every(Boolean) }
  again.push(one)
  fs.appendFileSync(log, `${JSON.stringify(one)}\n`)
  console.log(`${one.passed ? '改成做成' : '还是没成'}\t${row.run}\t两遍：${twice.map((ok) => ok ? '过' : '没过').join('、')}`)
}

const turned = new Set(again.filter((one) => one.passed).map((one) => one.run))
console.log('\n| 谁 | 做成 | 重判改成做成的 | 没成、还没重判的 |\n|---|---|---|---|')
for (const agent of [...new Set(rows.map((row) => row.agent))]) {
  const mine = rows.filter((row) => row.agent === agent), bad = mine.filter((row) => !row.passed)
  console.log(`| ${agent} | ${mine.filter((row) => row.passed || turned.has(row.run)).length} / ${mine.length} | ${bad.filter((row) => turned.has(row.run)).length} | ${bad.filter((row) => !again.some((one) => one.run === row.run)).length} |`)
}
