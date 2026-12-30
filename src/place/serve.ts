// 一直开着、一问一答的服务（契约 L3）：和命令一样自成一组，一样先记后放、停得干净，只是输入输出接到我们手上。
import type { Readable, Writable } from 'node:stream';
import type { Scrub } from '../types.ts';
import { launch, stopGroup } from './process.ts';

export interface Served {
  pid: number; started: number;
  input: Writable; output: Readable;
  /** 它没了：怎么退的，连同标准错误最后几句 */
  ended: Promise<string>;
  stop(): Promise<unknown>;
}

export const startServer = async (argv: string[], cwd: string, env: NodeJS.ProcessEnv, redact: Scrub['redact'], note: Parameters<typeof launch>[3]): Promise<Served> => {
  const { child, pid, started } = await launch('exec /usr/bin/env -u _ -u PWD -u OLDPWD -u SHLVL "$@"', argv, { cwd, env, stdio: 'pipe' }, note), input = child.stdin!;   // bash 自己添的几个，不带给它
  let last = '', stopping: Promise<unknown> | undefined;
  child.stderr!.setEncoding('utf8').on('data', (chunk) => { last = redact(last + chunk).slice(-100_000); });   // 每来一截，先抹再截：截在钥匙中间的，剩下半把认不出来。多留一些，一把很长的分几回也拼得齐
  return {
    pid, started, input, output: child.stdout!,
    ended: new Promise((done) => { child.once('close', (code, name) => { const said = last.trim().slice(-1000); done(`it is gone (${name ? `killed by ${name}` : `exit code ${code}`})${said && `: ${said}`}`); }); }),
    stop: () => stopping ??= (input.end(), stopGroup(pid, started)),
  };
};
