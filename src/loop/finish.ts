// 交格式化的结果（契约 D10）：一样叫 finish 的工具，收不收由循环照收场的次序定。
import { plain, tableOf } from '../tools/index.ts';
import type { JsonSchema, Tool } from '../types.ts';

export const FINISH = 'finish';
export const finishTool = (schema: JsonSchema): Tool => ({
  name: FINISH, last: true,
  description: 'Hand in the result of the task. Call it once, on its own, when the work is done and checked: the session ends when the result is accepted. If it is not accepted, you are told why.',
  input: tableOf(schema, 'result'),
  run: () => { throw new Error('finish 由循环来收，不走这里'); },
});
export const unwrap = (schema: JsonSchema, input: any): unknown => plain(schema) ? input : input.result;
