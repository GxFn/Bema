// 给出一份干净的开工副本。
// 用法：node make.mjs <题号> <文件夹>
//   <文件夹>/repo      基线那一版的代码，依赖装好，git 里只有一个提交
//   <文件夹>/issue.md  题目描述
// <文件夹> 就是围栏的“这一趟的文件夹”；它必须还不存在或者是空的。
import fs from 'node:fs'
import path from 'node:path'
import { HERE, makeRepo, readAnswer } from './lib.mjs'

const [id, to] = process.argv.slice(2)
if (!id || !to) { console.error('用法：node make.mjs <题号> <文件夹>'); process.exit(64) }
const task = readAnswer(id)
fs.mkdirSync(to, { recursive: true })
const dir = fs.realpathSync(to)
if (fs.existsSync(path.join(dir, 'repo'))) { console.error(`${dir}/repo 已经在了，换一个空文件夹`); process.exit(1) }
makeRepo(task, path.join(dir, 'repo'))
fs.copyFileSync(path.join(HERE, 'issues', `${id}.md`), path.join(dir, 'issue.md'))
console.log(JSON.stringify({ task: id, repo: path.join(dir, 'repo'), issue: path.join(dir, 'issue.md'), node: task.node }))
