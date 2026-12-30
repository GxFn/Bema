// 自带的五样工具要用的东西，夹在 context 里带进来：使用者把 run 包一层、把 context 原样传下去就行。
import { createHash } from 'node:crypto';
import type { Scrub, Tool, ToolContext } from '../types.ts';
import type { Place } from '../place/index.ts';

export interface Bench {
  place: Place;
  scrub: Scrub;                               // 截短之前先看钥匙：截掉一半的，后面就认不出来了（契约 B8）
  limit: number;                              // 这样工具的结果最多多少个字
  follow: string | null;                      // 等命令、停命令的那样工具叫什么。没有给它的，是空的
  seen: Map<string, string>;                  // 这个会话读过、写过的文件，那时的指纹（契约 E7、H5）
  files: { path: string; hash: string; read: boolean }[];   // 这一次碰过的。跑完了由 settle 并进 seen
  outputs: string[];                          // 这一次的命令，全文各在哪个文件
  failed: string[];                           // 这一次的命令，退了、没有成的，各是怎么退的
}
const BENCH = Symbol('bench');
/** 自带的都打上记号，写着是哪一样：使用者用 {...builtin.shell} 改名、换参数表、包一层，记号还在，认得出要起围栏 */
export const mark = (tool: Tool): Tool => Object.assign(tool, { [BENCH]: tool.name });
/** 是自带的哪一样，不是的是空的 */
export const kindOf = (tool?: Tool): string | undefined => (tool as Record<symbol, string> | undefined)?.[BENCH];
export const needsPlace = (tool: Tool) => kindOf(tool) !== undefined;
export const withBench = (context: ToolContext, bench: Bench): ToolContext => Object.assign(context, { [BENCH]: bench });
export const benchOf = (context: ToolContext): Bench => (context as unknown as Record<symbol, Bench>)[BENCH] ?? (() => { throw new Error('a built-in tool runs only inside a tool made from it: { ...builtin.shell, run }, with the context passed on as it is'); })();

export const hashOf = (data: Buffer) => createHash('sha256').update(data).digest('hex');
/** 记下碰过的文件现在的样子。read：只是读 */
export const touch = (bench: Bench, path: string, hash: string, read = false) => { bench.files.push({ path, hash, read }); };
/** 模型见过的，是什么样子 */
export const seenOf = (bench: Bench, path: string) => bench.files.findLast((one) => one.path === path)?.hash ?? bench.seen.get(path);
/** 一次跑完了，碰过哪几个。出错的，读了也没有给它看，不算（契约 E7） */
export const settle = (bench: Bench, error: boolean) => {
  const files = bench.files.filter(({ read }) => !(read && error)).map(({ path, hash }) => ({ path, hash }));
  for (const { path, hash } of files) bench.seen.set(path, hash);
  return files;
};
