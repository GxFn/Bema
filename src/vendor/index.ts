// 模型口（契约 B）。一次调用就是一次，在 call.ts；等和重来在 patience.ts，先占后花在 loop/。
import type { Block, Cause, Line, Message, Tokens, ToolSpec } from '../types.ts';

export { loadConfig, price, tierOf, home, type Model, type Setup } from './config.ts';
export { alarm, Patience, steadier } from './patience.ts';

export interface Ask { line: Line; system: string; tools: ToolSpec[]; messages: Message[]; maxTokens: number }
/** 没成。忙和断网等等再来；睡断的不算没成；太长开新的一章；答的话被拦下的、重来也没用的换一家。began：哪一刻开始答的，醒着的钟 */
export interface Trouble { kind: 'busy' | 'offline' | 'slept' | 'long' | 'refused' | 'useless'; cause: Cause; why: string; status?: number; after?: number; began?: number }
/** 两样都没有，就是我们自己掐断的。reply 里的 tokens 是厂商报的，没报的是零；外面的那个，没报的估过了（契约 B6） */
export interface Answer { reply?: { content: Block[]; stop: string; tokens: Tokens }; trouble?: Trouble; tokens: Tokens; estimated: boolean }

/** 一共读了多少。零是厂商没有报 */
export const readBy = ({ input, cacheRead, cacheWrite }: Tokens) => input + cacheRead + cacheWrite;

/** 官方客户端装起来要一百多毫秒，看账、捎话、叫停都用不着它：开跑了才装 */
const load = () => import('./call.ts');
/** 先装着。装不上的，叫的时候会说 */
export const warm = () => load().then(() => {}, () => {});
export const attempt: Awaited<ReturnType<typeof load>>['attempt'] = async (...asked) => { const { attempt: go } = await load(); return go(...asked); };
