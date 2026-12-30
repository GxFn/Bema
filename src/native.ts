// 叫系统自带的 C 函数，和睡着就不走的那只钟。
import type { ArgumentType } from 'node:ffi';

/** 载入 node:ffi 时它要往标准错误里写一句“还在试验”，给人看的地方不要它 */
export const native = <F>(name: string, args: ArgumentType[], result: ArgumentType = 'int32'): F => {
  const { emitWarning } = process;
  process.emitWarning = () => {};
  try {
    const ffi = process.getBuiltinModule('node:ffi') as typeof import('node:ffi') | undefined;
    if (!ffi) throw new Error(`要 Node 26.13.1 或更新，没有关掉 ffi 的；这个是 ${process.version}`);
    return ffi.dlopen(null, { [name]: { arguments: args, return: result } }).functions[name] as F;
  } finally { process.emitWarning = emitWarning; }
};

const UPTIME_RAW = 8;   // 见 clock_gettime(3)
/** 睡着就不走的那只，从开机算起。Node 自己的那只，macOS 上睡着也走，别的系统上不走 */
const uptime: (which: number) => bigint = process.platform === 'darwin' ? native('clock_gettime_nsec_np', ['int32'], 'uint64') : process.hrtime.bigint;
/** 机器醒了多久、睡了多久，毫秒（契约 B2）。睡着没法真试，所以做成换得了的，测试里喂假的 */
export const clock = {
  awake: () => Number(uptime(UPTIME_RAW)) / 1e6,
  slept: () => Number(process.hrtime.bigint()) / 1e6 - clock.awake(),
};
