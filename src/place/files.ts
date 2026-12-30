// 我们自己的进程读写文件，系统的围栏管不着（契约 E8）：路径先解到底，再直直地走过去。
import { randomBytes } from 'node:crypto';
import { closeSync, constants, fchmodSync, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, type Stats } from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { native } from '../native.ts';

type Ask = (path: string, what: Buffer, answer: Buffer, size: bigint, options: number) => number;
let ask: Ask | undefined;
const mac = process.platform === 'darwin', FULLPATH = Buffer.alloc(24), answer = Buffer.alloc(4096);
FULLPATH.writeUInt16LE(5, 0);
FULLPATH.writeUInt32LE(0x0800_0000, 4);
/** 有的文件，系统认的那个路径，和围栏认的是同一个。realpath 不认 /.vol/…、/.nofollow/…，也不归并 /System/Volumes/Data/…：拿这些写法，读得到不许读的 */
const known = (path: string): string => {
  if (!mac) return realpathSync.native(path);
  ask ??= native<Ask>('getattrlist', ['string', 'buffer', 'buffer', 'uint64', 'uint32']);
  if (ask(path, FULLPATH, answer, BigInt(answer.length), 0) !== 0) throw new Error(`there is nothing at ${path}`);
  const from = 4 + answer.readInt32LE(4);
  return answer.toString('utf8', from, from + answer.readUInt32LE(8) - 1);
};
/** 一段一段地走，碰到链接就交出来，接着走它指的；最后交回走到了哪。`..` 从链接指着的那头往上走，和系统一样。绕成一圈的走四十个链接为止 */
const walk = function* (path: string): Generator<string, { at: string; lost: boolean }> {
  const left = path.split('/');
  let at = '/', links = 0, lost = false;
  for (let name; (name = left.shift()) !== undefined;) {
    const here = join(at, name);
    let to: string | null = null;
    try { to = readlinkSync(here); } catch (error) { if (!['EINVAL', 'ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code!)) throw error; }   // 不是链接，或者还没有；别的是走不通，不能当成没有
    if (to === null || links === 40) { lost ||= to !== null; at = here; continue; }
    links++;
    yield here;
    if (to.startsWith('/')) at = '/';
    left.unshift(...to.split('/'));
  }
  return { at, lost };
};
/** 链接解开，大小写照盘上的。还没有的文件，解它最近的上级；链接指着还没有的文件，算它指的那个。path 要从 / 写起 */
export const real = (path: string): string => {
  try { return known(path); } catch { /* 还没有 */ }
  const way = walk(path);
  let step;
  do step = way.next(); while (!step.done);
  const { at, lost } = step.value;
  if (lost) throw new Error(`too many links at ${path}`);
  for (let dir = at; ; dir = dirname(dir)) try { return join(known(dir), relative(dir, at)); } catch { if (dir === '/') return at; }
};
/** 相对的从 base 起 */
export const realIn = (base: string, path: string) => real(isAbsolute(path) ? path : `${base}/${path}`);
/** 一条路上的每一个链接，最后是它通到哪：换掉哪一个，都指到别处去了 */
export const trail = function* (path: string): Generator<string> {
  const { at, lost } = yield* walk(path);
  yield lost ? at : real(at);   // 绕成一圈的，解不开
};

// 解开过的路径上不该再有链接，碰到就停：从照单子对过，到碰到文件，围栏里后台的进程还来得及把中间的夹换成指到外面的链接，三千次里出去过七十九次。
// 打开、改名有标志（O_NOFOLLOW_ANY、RENAME_NOFOLLOW_ANY）；别的没有，用系统认的一个开头，意思一样（macOS 15 起）
const ANY = mac ? 0x2000_0000 : 0, { O_RDONLY, O_WRONLY, O_CREAT, O_EXCL, O_NONBLOCK } = constants;
const straight = (path: string) => mac ? `/.nofollow${path}` : path;
type Rename = (from: number, old: string, to: number, fresh: string, flags: number) => number;
let rename: Rename | undefined;
export const statOf = (file: string): Stats | null => statSync(straight(file), { throwIfNoEntry: false }) ?? null;
export const list = (dir: string) => readdirSync(straight(dir), { withFileTypes: true });
/** 不等：换成了管道的，读到的是空的，不会卡住整个进程 */
export const load = (file: string) => readFileSync(file, { flag: O_RDONLY | O_NONBLOCK | ANY });
/** 写临时名再改名：谁来读都是整的一份。上级没有就建 */
export const replace = (file: string, text: string, mode?: number) => {
  const temp = join(dirname(file), `.bema-${randomBytes(6).toString('hex')}.tmp`);
  mkdirSync(straight(dirname(file)), { recursive: true });
  try {
    const fd = openSync(temp, O_WRONLY | O_CREAT | O_EXCL | ANY);
    try { writeFileSync(fd, text); if (mode !== undefined) fchmodSync(fd, mode & 0o7777); } finally { closeSync(fd); }
    if (!mac) renameSync(temp, file);
    else if ((rename ??= native<Rename>('renameatx_np', ['int32', 'string', 'int32', 'string', 'uint32']))(-2, temp, -2, file, 0x10) !== 0) throw new Error(`${file} was not written: something on the way to it changed in the meantime`);
  } catch (error) { rmSync(straight(temp), { force: true }); throw error; }
};
