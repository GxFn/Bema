// 起进程、认进程、停进程（契约 F6、F7）。认一个进程用进程号加启动时刻：号会轮到别人用。
import { spawn, type SpawnOptions } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { uptime } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { native } from '../native.ts';
import { NOBODY, OURS } from './fence.ts';

type Info = (pid: number, flavor: number, arg: bigint, buffer: Buffer, size: number) => number;
let info: Info | undefined;
const buffer = Buffer.alloc(136);
/** 叫系统的 proc_pidinfo。不用 ps：考场的围栏里跑不了它〔E9〕 */
const ask = (pid: number) => (info ??= native<Info>('proc_pidinfo', ['int32', 'int32', 'uint64', 'buffer', 'int32']))(pid, 3, 0n, buffer, buffer.length) === buffer.length;
/** 一个进程的启动时刻。没有这个进程，或者看不了，是 0 */
export const startOf = (pid: number): number => {
  if (process.platform === 'darwin') return ask(pid) ? Number(buffer.readBigUInt64LE(120)) + Number(buffer.readBigUInt64LE(128)) / 1e6 : 0;
  try { return Number(readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1)!.split(' ')[19]); } catch { return 0; }
};

/** 起一个，自成一组。先记下，再放它跑（契约 F7）：外面这层 bash 等着读一行，记下了才给；我们先没了，它读到头就退。它没有围着，-p 叫它别去跑使用者 BASH_ENV 指着的文件：那个文件可以在工作目录里 */
export const launch = async (script: string, args: string[], options: SpawnOptions, note: (one: { pid: number; started: number }) => void) => {
  const child = spawn('/bin/bash', ['-p', '-c', `read -r && ${script}`, '_', ...args], { ...options, detached: true });
  await new Promise<void>((done, fail) => { child.once('spawn', done); child.once('error', fail); });
  const one = { pid: child.pid!, started: startOf(child.pid!) };
  child.stdin!.on('error', () => {});   // 它先没了：怎么没的，看它的退出
  try { note(one); } catch (error) { child.stdin!.destroy(); throw error; }
  child.stdin!.write('\n');
  return { child, ...one };
};

/** 发给整组。组里没有人了，交回 false */
const signal = (group: number, name: NodeJS.Signals | 0) => { try { return process.kill(-group, name); } catch { return false; } };
export const anyLeft = (group: number) => signal(group, 0);
/** 去停的时候看见的：命令自己还在跑，只剩它留下的，一个也没有 */
export type Met = 'running' | 'left' | 'none';
/** 这次开机以前的，号和组号都早轮到别人了。别的系统上，启动时刻从开机数起，看不出来 */
const before = (started: number) => process.platform === 'darwin' && started < Date.now() / 1000 - uptime();
/** 组长的号已经轮到别人用的，当成没有人 */
export const look = (group: number, started: number): Met => {
  const now = startOf(group);
  return before(started) || now !== 0 && now !== started || !anyLeft(group) ? 'none' : now === 0 ? 'left' : 'running';
};
/** 停掉整组（契约 F6）。先定住再请它停：不定住，停 a; b 时 a 先走，b 会跑起来 */
export const stopGroup = async (group: number, started: number) => {
  if (look(group, started) === 'none' || !signal(group, 'SIGSTOP')) return;
  signal(group, 'SIGTERM');
  signal(group, 'SIGCONT');
  for (const end = Date.now() + 500; Date.now() < end;) { await sleep(20); if (!anyLeft(group)) return; }
  // 一直补发到没有人，越密越好：生一个就走的，每一轮都会漏掉正在生的那个，只发一次的四十次漏了四十次
  for (const end = Date.now() + 900; Date.now() < end && signal(group, 'SIGSTOP'); await sleep(1)) signal(group, 'SIGKILL');
};

type Check = (pid: number, operation: string, type: number, a: bigint, b: bigint, c: bigint, d: bigint, e: bigint, name: string) => number;
type List = (buffer: Buffer, size: number) => number;
type Group = (pid: number) => number;
let check: Check | undefined, list: List | undefined, group: Group | undefined;
const all = Buffer.alloc(4 * 100_000);
/** 全机的进程号，新的在前。别的系统上没有围栏，也就没有人 */
const everyone = () => { if (process.platform !== 'darwin') return []; const n = (list ??= native<List>('proc_listallpids', ['buffer', 'int32']))(all, all.length); return Array.from({ length: Math.max(0, n) }, (_, i) => all.readInt32LE(i * 4)); };
/** 这个进程的围栏让不让它找这个名字的服务。名字是可变参数，Apple 芯片上走栈，中间五个只是占住寄存器〔E6〕；0x40000002 是“按服务的名字问，不记日志” */
const lets = (pid: number, name: string) => (check ??= native<Check>('sandbox_check', ['int32', 'string', 'int32', 'uint64', 'uint64', 'uint64', 'uint64', 'uint64', 'string']))(pid, 'mach-lookup', 0x40000002, 0n, 0n, 0n, 0n, 0n, name) === 0;
/**
 * 看一遍全机。没围的什么名字都许，所以先问一个谁也没放行的；围着的，放行了 name 的交给 found，别的记进 settled，不再看。
 * 见到了没见过的，就还要再看一遍：查到时已经没了的，可能刚生过一个，不在这份名单里，在下一份里
 */
const sweep = (name: string, settled: Set<number>, found: (pid: number) => void) => {
  let again = false;
  for (const pid of everyone()) if (!settled.has(pid) && !lets(pid, NOBODY)) {
    again = true;
    if (lets(pid, name)) found(pid); else settled.add(pid);
  }
  return again;
};
/** 一条命令自己的围栏里还有没有人。它起的都比它晚，早的不看：全机问一遍要几毫秒，每条命令都要问 */
export const anyIn = (name: string, since: number) => {
  const settled = new Set(everyone().filter((pid) => startOf(pid) < since));
  let met = false;
  for (let i = 0; !met && i < 20 && sweep(name, settled, () => { met = true; }); i++);
  return met;
};
/** 这几个围栏里，哪些还有人 */
export const peopled = (tags: string[]) => {
  const settled = new Set<number>(), full = new Set<string>();
  for (let i = 0; tags.length > 0 && i < 20 && sweep(OURS, settled, (pid) => { settled.add(pid); for (const tag of tags) if (lets(pid, tag)) full.add(tag); }); i++);
  return [...full];
};
/** 关在这个围栏里的一个不剩，换了组的、改了名的、清空了环境的、父进程没了的都算（契约 F6）。groups 有人在停，这里不再请一遍；still 答不是了就罢手 */
export const stopFenced = async (tag: string, groups: number[] = [], still = () => true) => {
  const from = Date.now(), settled = new Set<number>(), send = (pid: number, name: NodeJS.Signals) => { try { process.kill(pid, name); } catch { /* 刚走 */ } };
  for (let asked = false; Date.now() - from < 1400; asked = true) {
    const late = Date.now() - from >= 500, held: number[] = [];
    let met = false;
    const again = sweep(tag, settled, (pid) => {   // 找到一个定住一个：生一个就走的，等全机找完一遍，它早换了号
      met = true;
      if (still() && (late || !asked && !groups.includes((group ??= native<Group>('getpgid', ['int32']))(pid)))) { send(pid, 'SIGSTOP'); held.push(pid); }
    });
    for (const pid of held) if (late) send(pid, 'SIGKILL'); else { send(pid, 'SIGTERM'); send(pid, 'SIGCONT'); }
    if (!again || !still()) return;
    if (met) await sleep(late ? 1 : 20);
  }
};
