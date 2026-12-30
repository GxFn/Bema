# 开发记录

这里记录开发过程本身：每个任务的状态和证据，每次会话做了什么。它写给不在场的人看：所有者、复核的 AI、下一个接手的 AI。

运行 `npm run status` 看汇总。它同时做校验，有不一致时退出码为 1。

## 任务文件

`tasks/` 下一个任务一个 JSON 文件，文件名就是任务编号。

| 字段 | 含义 |
|---|---|
| `id` | 任务编号，与 `docs/plan.md` 一致 |
| `title` | 名称 |
| `stage` | 属于哪一段（1、2、3……） |
| `owner` | 谁做：`builder`（实现窗口）、`architect`（架构窗口）、`owner`（项目所有者） |
| `reviewer` | 谁复核。没有复核人时是 `null` |
| `depends` | 依赖的任务 |
| `state` | `todo`、`doing`、`review`、`done`、`blocked` |
| `updated` | 最后更新的日期 |
| `exits` | 出口。每条有 `id`、`text`、`met`、`evidence` |
| `blockers` | 阻塞的原因 |
| `reviewed` | 复核记录：`by` 和 `date`。没有复核时是 `null` |

规则：

- 出口的文字以任务文件为准。改出口要在日志的 `decisions` 里写明。
- `met` 为 `true` 的出口必须有证据。证据是仓库里的文件时写成 `file:路径`，脚本会检查文件在不在。别的证据写清楚是什么，例如提交号、命令和它的输出。
- 标为 `done` 的任务，出口必须全部达到；有复核人的还必须有复核记录。

## 日志

`journal/` 下一次会话一份 Markdown，文件名是 `日期-执行者-任务编号-序号.md`，例如 `2026-12-23-builder-T1-1.md`。开头是一段用 JSON 写的 front matter：

```markdown
---
{
  "date": "2026-12-23",
  "actor": "builder",
  "task": "T1",
  "commits": ["abc1234"],
  "decisions": ["契约没有规定、我选了一种做法的地方"],
  "deviations": ["没有照契约或架构做的地方，以及原因"],
  "questions": ["要架构窗口或所有者回答的问题"]
}
---
```

正文写三段：做了什么；没有做什么、没有验证什么；下一步。写给没有看过这次会话的人。

## 看什么

- 进度：任务表里的状态和出口。
- 风险：`deviations` 和 `blockers`。
- 待答复：`questions`。
- 没有人过目的主意：`decisions`。
