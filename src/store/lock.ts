// 主人在不在，看锁（契约 A5）。每个开着的库握着一个锁文件，进程没了锁自己开。
// 用 flock，不用 SQLite 的锁：它用的那一种，同一个进程里别处读一下这个文件就放开了，备份数据夹、模型拿 read 看一眼都会。
import { randomBytes } from 'node:crypto';
import { closeSync, openSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { native } from '../native.ts';

const SHARED = 1, ALONE = 2, AT_ONCE = 4;   // 见 flock(2)
const flock = native<(fd: number, how: number) => number>('flock', ['int32', 'int32']);

/** 握住一把新锁。号里带着进程号，好说得出是谁 */
export const holdLock = (dir: string) => {
  const id = `${process.pid}-${randomBytes(4).toString('hex')}`, path = join(dir, id), fd = openSync(path, 'wx', 0o600);
  if (flock(fd, ALONE | AT_ONCE) !== 0) throw new Error(`锁不住 ${path}`);
  return { id, release: () => { rmSync(path, { force: true }); closeSync(fd); } };
};

/** 这把锁还有没有人握着。来看的握的是共用的：几个进程同时来看，不会互相当成主人 */
export const isHeld = (dir: string, id: string): boolean => {
  const path = join(dir, id);
  let fd: number;
  try { fd = openSync(path, 'r'); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
  const held = flock(fd, SHARED | AT_ONCE) !== 0;
  closeSync(fd);
  if (!held) rmSync(path, { force: true });
  return held;
};

export const pidOf = (lock: string) => Number(lock.split('-')[0]);
