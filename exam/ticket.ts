// 开一趟：给它一把只认这一趟的钥匙。记账口照钥匙认人，花的钱也照钥匙记；同一个名字再开一趟，账从零算起。
// rivals/run.mjs 每开一趟叫一次；自己开的：node exam/ticket.ts <记账口的日志> <这一趟的名字>，印出来的就是要给它的钥匙。
// 日志里只写钥匙的指纹：照着日志拼不出别的趟的钥匙。
import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync } from 'node:fs';

export const idOf = (key: string) => createHash('sha256').update(key).digest('hex').slice(0, 16);
export const openRun = (log: string, run: string) => {
  const key = `exam-${randomBytes(16).toString('hex')}`, id = idOf(key);
  appendFileSync(log, `${JSON.stringify({ at: new Date().toISOString(), run, opened: id })}\n`);
  return { key, id };
};

if (import.meta.main) {
  const [log, run] = process.argv.slice(2);
  if (!log || !run) throw new Error('缺参数，照开头的用法写');
  console.log(openRun(log, run).key);
}
