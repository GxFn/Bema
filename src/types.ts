// 共用的类型。上半截照抄契约“门面”一节，一个字不改（test/shape.test.ts 会比）；下半截是模块之间用的。

/** 用法或配置写错：当场抛，一次模型也不叫 */
export class UsageError extends Error {}

export interface Agent {
  run(spec: SessionSpec): Run;
  resume(session: string, more?: Resume): Run;
  session(id: string): SessionInfo | null;
  sessions(filter?: { since?: Date; group?: string }): SessionInfo[];
  entries(session: string): Entry[];         // 流水：开场白以后，谁看过什么都在里面
  cost(filter?: { since?: Date; group?: string }): { session: string; group: string | null; model: string; calls: number; usd: number; tokens: Tokens }[];
  memory: Memory;
  close(): Promise<void>;                    // 停掉所有在跑的，进程收干净
}

export interface SessionSpec {
  id?: string;                               // 自己起的号，字母、数字、点、横线、下划线；见 H8
  task: string;
  route?: string;                            // 默认 main
  system?: string;                           // 换掉自带的角色说明
  tools?: Tool[];                            // 给了就只有这些，自带的一样不带；要自带的，从 builtin 里取
  cwd?: string;                              // 有自带的工具时，默认是当前目录
  fence?: Fence; network?: Network;          // 默认 workspace、local；open 时不许写 network
  trustProject?: boolean;                    // 读项目自己的说明文件
  skills?: string[];                         // 放技能的文件夹
  mcp?: Record<string, { command: string; args?: string[]; env?: Record<string, string> }>;
  limits?: Limits;
  group?: string; groupUsd?: number;         // 一批：同名的会话合计最多花多少，跨进程、跨天都算在一起；上限存在库里，不写的照库里的（G1）
  result?: JsonSchema;                       // 要格式化的结果
  check?: Check; checkTimes?: number;        // 核验，和最多退回几次，默认 3
  answer?: 'reply' | 'tool';                 // 答案在哪。默认 reply：最后一次回复。tool：靠工具交（D11），见 D9
  delegate?: { route?: string; parallel?: number };   // 许它自己派子会话：走哪条路由，默认和自己一样；同时几个，默认 4
  remember?: string;                         // 许它用记忆，写范围：general，或者项目的名字
}
/** 接着跑。开会话时有自己的工具、有核验的，这里要再给一次，见 H7 */
export interface Resume { say?: string; cwd?: string; fence?: Fence; network?: Network; limits?: Limits; groupUsd?: number; tools?: Tool[]; check?: Check; mcp?: SessionSpec['mcp'] }
/** 都从会话开头累计，派出去的算在内 */
export interface Limits { usd?: number; turns?: number; minutes?: number }
/** 交回一句“差在哪”就退回，null 是过 */
export type Check = (answer: { session: string; text: string; result?: unknown }) => Promise<string | null> | string | null;

export interface Run extends AsyncIterable<Event> {      // 没人读的事件丢掉。读到一半停下的、来不及读的：output、text、thinking 最多留一千件，满了丢最早的；别的一件不丢，留到会话收场
  id: string;
  outcome: Promise<Outcome>;                 // 不抛：会话怎么坏，都是一种收场
  steer(text: string): boolean;              // 落盘了才交回 true；已经收场了，交回 false
  stop(): Promise<Outcome>;
}

export interface Outcome {
  session: string;
  ended: Ended;
  cause?: Cause;                             // limit 和 vendor 必有，程序照它分头处理
  why: string;                               // 给人看的一句话
  text: string;                              // 最后一次回答。被截断又接着写的几段，按次序连在一起；人说了新话还没有答的，是空的
  result?: unknown;                          // 要了格式化的结果、也核过了，才有
  models: string[];                          // 真答过的，按先后；不含派出去的
  turns: number; usd: number; ms: number;    // 都从会话开头累计，派出去的算在内；ms 只算在跑的时候
  tokens: Tokens;
  blocked: Blocked[] | null;                 // 这一趟围栏挡下的，见 F8；null 是不知道
}
export interface Blocked { what: 'read' | 'write' | 'network' | 'other'; target: string; by: string; times: number }   // by 是哪个程序
export type Ended = 'done' | 'stopped' | 'limit' | 'stuck' | 'refused' | 'vendor' | 'no_result' | 'too_long' | 'empty' | 'broken';
export type Cause =
  | 'usd' | 'group' | 'turns' | 'minutes' | 'truncated'                                      // limit
  | 'busy' | 'offline' | 'auth' | 'quota' | 'request' | 'wrong_model' | 'stop_reason';       // vendor
export interface Tokens { input: number; cacheRead: number; cacheWrite: number; output: number }

export interface Tool {
  name: string; description: string; input: JsonSchema;
  readOnly?: boolean;                        // 可以和别的只读的一起跑
  repeatable?: boolean;                      // 不知道跑没跑完时，可以重跑
  last?: boolean;                            // 到顶以后那一次还许叫，见 D8
  limit?: number;                            // 结果最多给模型看多少字符，默认 30000。自带的 read 是 65000
  run(input: any, context: ToolContext): Promise<ToolResult> | ToolResult;
}
export type ToolResult = string | { text: string; error?: boolean; end?: boolean };          // end：收下了，会话到此为止；标着出错的不算（D11）
export interface ToolContext { session: string; call: string; signal: AbortSignal; progress(text: string): void }
export interface SessionInfo {
  id: string; parent?: string; group?: string; task: string; cwd?: string; route: string; startedAt: number;
  groupUsd?: number;                         // 开会话时写了一批的上限的，写的是多少（G1）
  system: string; tools: { name: string; description: string; input: JsonSchema }[];         // 送给模型的原样
  notes: number[];                           // 开场白里放了哪几条记忆
  outcome?: Outcome;                         // 收了场才有
}

export type Entry = { id: number; session: string; at: number } & (
  | { kind: 'input'; from: 'user' | 'program'; text: string; last?: true; instead?: number }  // 题面是第一条；last：“只剩这一次”那一句（D8）；instead：厂商不收前面第几条程序说的话，这一条换掉它（B2）
  | { kind: 'reply'; model: string; content: Block[]; stop: string; tokens: Tokens }
  | { kind: 'result'; call: string; tool: string; text: string; error: boolean; end?: true;
      full?: string; notes?: number[]; files?: { path: string; hash: string }[] }            // full：全文在哪；notes：recall 给了哪几条；files：读过、写过的文件那时的样子
  | { kind: 'chapter'; because: 'full' | 'model' | 'place' | 'key'; opening: string }
  | { kind: 'switch'; from: string; to: string; why: string }
  | { kind: 'resume'; limits?: Limits; groupUsd?: number; cwd?: string; fence?: Fence; network?: Network }
  | { kind: 'end'; ended: Ended; cause?: Cause; why: string; result?: unknown; blocked: Blocked[] | null });
export type Block = { type: string; [field: string]: unknown };                              // 厂商给的原样；tool_use 的 input 是原文

export type Event = { session: string; at: number } & (                                      // 子会话的也从上级这里出来，session 是它自己的
  | { type: 'start'; model: string; resumed: boolean }
  | { type: 'text' | 'thinking'; text: string }                                              // 一段一段地来
  | { type: 'tool'; call: string; name: string; input: unknown }
  | { type: 'output'; call: string; text: string }                                           // 工具跑到一半吐的字
  | { type: 'result'; call: string; text: string; error: boolean }
  | { type: 'usage'; model: string; purpose: 'turn' | 'handover'; usd: number; estimated: boolean; dropped?: true; tokens: Tokens }   // dropped：这一次没答完就断了，它吐过的字不算（A3）
  | { type: 'notice'; text: string }                                                         // 在等、换了一家、提醒过它
  | { type: 'chapter'; because: 'full' | 'model' | 'place' | 'key' }
  | { type: 'end'; outcome: Outcome });

export interface Memory {
  add(note: { text: string; when: string; scope: string; session?: string }): number;
  find(query: string, scope: string, limit?: number): Note[];
  outcome(id: number, what: 'used' | 'helped' | 'wrong'): void;                              // wrong 就作废
}
export interface Note { id: number; text: string; when: string; scope: string; session?: string; at: number; used: number; helped: number; wrong: boolean }

export type JsonSchema = Record<string, unknown>;
export type Fence = 'workspace' | 'read-only' | 'open';
export type Network = 'off' | 'local' | 'on';
export interface Config {
  keys?: string;
  vendors: Record<string, { url: string; key: string }>;
  models: Record<string, { vendor: string; as?: string; window: number; maxOutput: number; compactAt: number; usd?: Price[] }>;   // as：发给厂商的名字，不写就是键（J1）
  routes: Record<string, { model: string; effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max' }[]>;
  patience?: { busy?: number; offline?: number; switchAfter?: number; silence?: number };
  hide?: string[];                           // 再藏起来不给读的文件夹、文件，绝对路径或者 ~ 开头（F3）
}
export interface Price { upTo?: number; input: number; cacheRead: number; cacheWrite: number; output: number }

// ---- 以下不在门面里，模块之间用 ----

export type Effort = Config['routes'][string][number]['effort'];
/** 路由的一行 */
export interface Line { model: string; effort: Effort }
export interface Message { role: 'user' | 'assistant'; content: Block[] }
/** 送给模型的工具表里的一样 */
export type ToolSpec = SessionInfo['tools'][number];
/** 它送出去的样子（契约 B1）。估长度的也照这个数：一样差几十个字节，工具一多，照最坏的占就不是最坏了（契约 G2） */
export const toolSent = ({ name, description, input }: ToolSpec) => ({ name, description, input_schema: input, eager_input_streaming: true });
/** 外接来的工具，给模型看的叫什么，是哪个服务的哪一样（契约 L3） */
export type Named = [name: string, server: string, tool: string];
type Bare<T> = T extends unknown ? Omit<T, 'id' | 'session' | 'at'> : never;
/** 流水里的一件事，还没有编号 */
export type Fact = Bare<Entry>;
export type Of<K extends Entry['kind']> = Extract<Entry, { kind: K }>;
/** 名字里有这几个词的，当里面是钥匙（契约 F4、B8） */
export const SECRET = /KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/i;
/** 抹掉的钥匙，原来的地方写着它 */
export const REMOVED = '[key removed]';
/** 抹钥匙（契约 B8）。held：这段字的结尾有几个字可能是半把钥匙，得等下一段来了才知道 */
export interface Scrub { redact(text: string): string; held(text: string): number }
