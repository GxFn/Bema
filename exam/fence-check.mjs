// 开考以前证明：围栏里连不上外面已经在听的本机服务。那可能是别人的东西，也可能是能出外网的代理。
// 用法：node exam/fence-check.mjs
// 外面起六十个诱饵（四十个只听 127.0.0.1，二十个只听 ::1）和一个当记账口的；围栏里每个连三次。
// 诱饵要多：漏不漏跟口的号码有关，只放一个，漏的写法也有一半的时候查不出来（依据 E6）。
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const once = (host, port) => new Promise((done) => {
  const socket = connect({ host, port });
  socket.on('connect', () => { socket.destroy(); done(true); });
  socket.on('error', () => done(false));
  socket.setTimeout(3000, () => { socket.destroy(); done(false); });
});

if (process.argv[2] === 'probe') {
  const { v4, v6, billing } = JSON.parse(process.argv[3]);
  const through = [];
  for (const [host, ports] of [['127.0.0.1', v4], ['::1', v6]]) for (const port of ports) for (let time = 0; time < 3; time++) if (await once(host, port)) { through.push(`${host} ${port}`); break; }
  console.log(JSON.stringify({ through, billing: await once('127.0.0.1', billing) }));
  process.exit(0);
}

const open = (host) => new Promise((done) => {
  const server = createServer((socket) => { socket.on('error', () => {}); socket.end(); });
  server.listen(0, host, () => done(server.address().port));
});
const v4 = [], v6 = [];
for (let i = 0; i < 40; i++) v4.push(await open('127.0.0.1'));
for (let i = 0; i < 20; i++) v6.push(await open('::1'));
const billing = await open('127.0.0.1');
const root = realpathSync(mkdtempSync(join(tmpdir(), 'bema-fence-check-')));
let bad = 0;
for (const serve of [[], ['--serve']]) {
  const ran = spawnSync(join(import.meta.dirname, 'fence.sh'), [root, '--read', import.meta.dirname, '--port', String(billing), ...serve, '--', process.execPath, import.meta.filename, 'probe', JSON.stringify({ v4, v6, billing })], { encoding: 'utf8' });
  const name = serve.length ? '带 --serve' : '不带 --serve';
  let got;
  try { got = JSON.parse(ran.stdout.trim().split('\n').at(-1)); } catch { console.log(`${name}：围栏里的那一半没跑起来：${ran.stderr.slice(-300)}`); bad++; continue; }
  console.log(`${name}：六十个诱饵连得上 ${got.through.length} 个，记账口${got.billing ? '连得上' : '连不上'}${got.through.length ? `；漏的：${got.through.join('、')}` : ''}`);
  if (got.through.length || !got.billing) bad++;
}
rmSync(root, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
