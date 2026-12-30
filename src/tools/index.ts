// 工具这一层：自带的五样、参数校验、截断。
import type { Tool } from '../types.ts';
import { mark } from './bench.ts';
import { edit, read, write } from './files.ts';
import { job, shell } from './shell.ts';

export { hashOf, kindOf, needsPlace, settle, withBench, type Bench } from './bench.ts';
export { compile, hugeIn, later, plain, resolves, standard, tableOf, type Checked } from './check.ts';
export { cut } from './cut.ts';
export { openServers } from './mcp.ts';
export { stillRunning, withFailure, wentWrong } from './shell.ts';

/** 自带的五样。想拦、想改，把 run 包一层，context 原样传下去 */
export const builtin: Record<'shell' | 'job' | 'read' | 'edit' | 'write', Tool> = { shell: mark(shell), job: mark(job), read: mark(read), edit: mark(edit), write: mark(write) };
