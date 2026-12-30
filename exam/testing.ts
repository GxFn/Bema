// exam/ 里的测试共用的。真题库、真对手一概不碰：TASKS、RIVALS 都由测试指到自己的临时夹。
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import { promisify } from 'node:util';
import { openVendor, type Script } from './trouble/vendor.ts';

/** 用完就删的夹。套着考场围栏跑 ours 的，要放在 /private/var/tmp 下面（和真考时的 --work 一样） */
export const folder = (t: TestContext, parent = tmpdir()) => { const dir = realpathSync(mkdtempSync(join(parent, 'bema-exam-'))); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };
export const WORK = '/private/var/tmp';
export const put = (path: string, text: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); return path; };
export const rows = (path: string): any[] => existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
/** 跑 exam/ 里的一个脚本，交回标准输出 */
export const script = async (path: string, args: string[], env: NodeJS.ProcessEnv = {}) => (await promisify(execFile)(process.execPath, [join(import.meta.dirname, path), ...args], { env: { ...process.env, ...env }, maxBuffer: 1 << 26 })).stdout.trim();

export const vendorOn = async (t: TestContext, answer: Script, options: Parameters<typeof openVendor>[1] = {}) => { const vendor = await openVendor(answer, options); t.after(() => vendor.close()); return vendor; };
/** 开一个记账口，上游指到假厂商。history 是日志里原来就有的几行 */
export const proxyOn = async (t: TestContext, upstream: number, { run = 1, total = 1, history = [], model = 'deepseek-flash' }: { run?: number; total?: number; history?: object[]; model?: string } = {}) => {
  const log = put(join(folder(t), 'calls.jsonl'), history.map((line) => `${JSON.stringify(line)}\n`).join(''));
  const proxy = spawn(process.execPath, [join(import.meta.dirname, 'proxy.ts'), '--port', '0', '--model', model, '--log', log, '--run-cap', String(run), '--total-cap', String(total), '--upstream', `http://127.0.0.1:${upstream}`], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => { proxy.kill(); });
  const port = /开在 (\d+)/.exec(String((await once(proxy.stdout, 'data'))[0]))![1]!;
  /** 照这把钥匙、这个名字问一次，交回状态码 */
  const post = async (key: string, name: string, more: object = {}, path = 'anthropic/v1/messages') => {
    const response = await fetch(`http://127.0.0.1:${port}/run/${name}/${path}`, { method: 'POST', headers: path.startsWith('openai') ? { authorization: `Bearer ${key}` } : { 'x-api-key': key }, body: JSON.stringify({ model: 'm', max_tokens: 32_000, messages: [{ role: 'user', content: 'hi' }], ...more }) });
    await response.text();
    return response.status;
  };
  return { port, log, post, calls: () => rows(log).filter((row) => row.usd !== undefined) };
};
