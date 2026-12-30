// 项目自己的说明，和技能的目录（契约 L1、L2）。都只在开会话时读一次。
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

const MOST = 32 * 1024;   // 说明合起来最多这么多字节

/** 从仓库根到工作目录，每层取 AGENTS.md，没有就取 CLAUDE.md。不在仓库里的，只看工作目录。放不下时先保近的，切短的、没放进去的留一行说在哪。open：读一份，不该读的交回空的 */
export const projectDocs = (cwd: string, open: (path: string, root: string) => Buffer | null): { path: string; text: string }[] => {
  const levels = [cwd];
  while (!existsSync(join(levels[0]!, '.git')) && dirname(levels[0]!) !== levels[0]) levels.unshift(dirname(levels[0]!));
  if (!existsSync(join(levels[0]!, '.git'))) levels.splice(0, levels.length - 1);
  let left = MOST;
  return levels.toReversed().flatMap((dir) => {
    for (const name of ['AGENTS.md', 'CLAUDE.md']) {
      const path = join(dir, name), data = statSync(path, { throwIfNoEntry: false })?.isFile() ? open(path, levels[0]!) : null;
      if (!data) continue;
      const text = data.subarray(0, left).toString('utf8').replace(/\ufffd+$/, '').trim(), cut = data.length > left;
      left -= Math.min(left, data.length);
      return [{ path, text: !cut ? text : text ? `${text}\n[Cut here: the rest is in ${path}]` : `[Left out, there was no room: it is in ${path}]` }];
    }
    return [];
  }).toReversed();
};

export interface Skill { name: string; description: string; path: string }
/** 一个文件夹里的每个 SKILL.md。链接过来的也算，绕成一圈的只走一遍。open：读一份，换成了管道的也不等，不该读的交回空的，这一样就不要 */
export const skillsIn = (folder: string, open: (path: string) => Buffer | null, seen = new Set<string>()): Skill[] => {
  const real = realpathSync(folder);
  if (seen.has(real)) return [];
  seen.add(real);
  const path = join(folder, 'SKILL.md'), text = existsSync(path) ? open(path) : null, below = readdirSync(folder).toSorted().map((name) => join(folder, name)).filter((dir) => statSync(dir, { throwIfNoEntry: false })?.isDirectory());
  return [...(text ? [skillOf(path, String(text))] : []), ...below.flatMap((dir) => skillsIn(dir, open, seen))];
};
const skillOf = (path: string, text: string): Skill => {
  const head = /^\ufeff?---\n([^]*?)\n---/.exec(text.replaceAll('\r\n', '\n'))?.[1] ?? '';
  // 一个字段：这一行，和下面缩进着接着写的；去掉折行的记号和引号
  const field = (name: string) => (new RegExp(`^${name}:(.*(?:\\n[ \\t]+.*)*)`, 'm').exec(head)?.[1] ?? '').trim().replace(/^[>|][+-]?\s/, '').replace(/\s+/g, ' ').trim().replace(/^(["'])(.*)\1$/, '$2');
  return { name: field('name') || basename(dirname(path)), description: field('description').slice(0, 1000), path };
};
