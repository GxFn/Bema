// 汇总开发进度：读 devlog/tasks 和 devlog/journal，校验后打印。
// 有不一致时退出码为 1。格式说明见 devlog/README.md。
// 用法：node scripts/status.ts [--since YYYY-MM-DD]
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

type Exit = { id: string; text: string; met: boolean; evidence: string[] };
type Task = {
  id: string;
  title: string;
  stage: number;
  owner: string;
  reviewer: string | null;
  depends: string[];
  state: string;
  updated: string;
  exits: Exit[];
  blockers: string[];
  reviewed: { by: string; date: string } | null;
};
type Journal = {
  file: string;
  date: string;
  actor: string;
  task: string;
  commits: string[];
  decisions: string[];
  deviations: string[];
  questions: string[];
};

const STATES = ['todo', 'doing', 'review', 'done', 'blocked'];
const ACTORS = ['builder', 'architect', 'owner'];
const STATE_NAMES: Record<string, string> = {
  todo: '未开始',
  doing: '进行中',
  review: '待复核',
  done: '完成',
  blocked: '阻塞',
};

const root = fileURLToPath(new URL('..', import.meta.url));
const tasksDir = join(root, 'devlog', 'tasks');
const journalDir = join(root, 'devlog', 'journal');
const sinceIndex = process.argv.indexOf('--since');
const since = sinceIndex === -1 ? '' : process.argv[sinceIndex + 1];
const problems: string[] = [];

const tasks = readdirSync(tasksDir)
  .filter((name) => name.endsWith('.json'))
  .map((name) => {
    const task = JSON.parse(readFileSync(join(tasksDir, name), 'utf8')) as Task;
    if (`${task.id}.json` !== name) problems.push(`${name}：文件名和 id 不一致`);
    return task;
  })
  .sort((a, b) => a.stage - b.stage || a.id.localeCompare(b.id, undefined, { numeric: true }));
const ids = new Set(tasks.map((task) => task.id));

for (const task of tasks) {
  if (!STATES.includes(task.state)) problems.push(`${task.id}：未知的状态 ${task.state}`);
  if (!ACTORS.includes(task.owner)) problems.push(`${task.id}：未知的负责人 ${task.owner}`);
  for (const dep of task.depends) {
    if (!ids.has(dep)) problems.push(`${task.id}：依赖的任务 ${dep} 不存在`);
  }
  for (const exit of task.exits) {
    if (exit.met && exit.evidence.length === 0) problems.push(`${exit.id}：标为达到，但没有证据`);
    for (const item of exit.evidence) {
      if (item.startsWith('file:') && !existsSync(join(root, item.slice(5)))) {
        problems.push(`${exit.id}：证据文件不存在 ${item.slice(5)}`);
      }
    }
  }
  if (task.state === 'done') {
    if (task.exits.some((exit) => !exit.met)) problems.push(`${task.id}：标为完成，但有出口没有达到`);
    if (task.reviewer !== null && task.reviewed === null) problems.push(`${task.id}：标为完成，但没有复核记录`);
  }
  if (task.state === 'blocked' && task.blockers.length === 0) problems.push(`${task.id}：标为阻塞，但没有写原因`);
}

const journals = readdirSync(journalDir)
  .filter((name) => /^\d{4}-\d{2}-\d{2}-/.test(name))
  .sort()
  .map((name): Journal => {
    const text = readFileSync(join(journalDir, name), 'utf8');
    const entry = JSON.parse(text.slice(4, text.indexOf('\n---\n', 4))) as Omit<Journal, 'file'>;
    if (!name.startsWith(`${entry.date}-${entry.actor}-${entry.task}`)) problems.push(`${name}：文件名和 front matter 不一致`);
    if (!ACTORS.includes(entry.actor)) problems.push(`${name}：未知的执行者 ${entry.actor}`);
    if (!ids.has(entry.task)) problems.push(`${name}：任务 ${entry.task} 不存在`);
    return { file: name, ...entry };
  })
  .filter((entry) => entry.date >= since);

const lines: string[] = [];
lines.push('# 开发进度', '');
lines.push('| 任务 | 名称 | 段 | 谁做 | 状态 | 出口 | 日志 | 更新 |', '|---|---|---|---|---|---|---|---|');
for (const task of tasks) {
  const met = task.exits.filter((exit) => exit.met).length;
  const count = journals.filter((entry) => entry.task === task.id).length;
  lines.push(
    `| ${task.id} | ${task.title} | ${task.stage} | ${task.owner} | ${STATE_NAMES[task.state] ?? task.state} | ${met}/${task.exits.length} | ${count} | ${task.updated} |`,
  );
}

const open = tasks.filter((task) => task.state === 'doing' || task.state === 'review' || task.state === 'blocked');
lines.push('', '## 进行中的任务还差什么', '');
for (const task of open) {
  for (const exit of task.exits.filter((item) => !item.met)) lines.push(`- ${exit.id} ${exit.text}`);
  for (const blocker of task.blockers) lines.push(`- ${task.id} 阻塞：${blocker}`);
}
if (open.length === 0) lines.push('（没有）');

lines.push('', `## 日志里的决定、偏离和问题${since ? `（${since} 起）` : ''}`, '');
const notes = journals.flatMap((entry) => [
  ...entry.decisions.map((text) => `- ${entry.date} ${entry.actor} ${entry.task} 决定：${text}`),
  ...entry.deviations.map((text) => `- ${entry.date} ${entry.actor} ${entry.task} 偏离：${text}`),
  ...entry.questions.map((text) => `- ${entry.date} ${entry.actor} ${entry.task} 问题：${text}`),
]);
lines.push(...(notes.length === 0 ? ['（没有）'] : notes));

lines.push('', '## 校验', '');
lines.push(...(problems.length === 0 ? ['没有发现不一致。'] : problems.map((text) => `- ${text}`)));

console.log(lines.join('\n'));
if (problems.length > 0) process.exitCode = 1;
