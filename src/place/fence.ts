// 围栏（契约 F1 到 F3）：哪个夹许做什么，只有一份单子；从它拼出 sandbox-exec 的规矩，一条一个字符串，后面的管得过前面的。
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import type { Fence, Network } from '../types.ts';

/** git：git 夹，里面写得了，人以后一用就会自己跑起来的那几样除外（契约 F1）。part：工作目录外面的主仓库里，提交要写的一处；和 git 夹一样，不许新放链接 */
type May = 'none' | 'read' | 'write' | 'git' | 'part';
/** 每个夹许做什么，浅的在前：越深的越算数，一样深的，后写的算数 */
export type Grants = [path: string, may: May][];

export const inside = (dir: string, path: string) => `${path}${sep}`.startsWith(dir === sep ? sep : `${dir}${sep}`);

// 家目录下读不到的（契约 F3）：登录凭据，浏览器，别的 Agent；连我们自己的，数据夹换到了别处，~/.bema 里可能还放着钥匙。照名字的开头认，备份、测试版也算（.claude.json.backup、Microsoft Edge Dev）；名字很短的，后面接着字母就是别的东西（ghostty、.pip）
const AGENTS = 'bema|eosyne|claude|com\\.anthropic|codex|chatgpt|openai|com\\.openai|gemini|antigravity|cursor|copilot|github-copilot|opencode|amp(?![a-z])|goose|crush|aider|cline|roo|kilo|continue|codeium|windsurf|openhands|openclaw|hermes|vibe|pi(?![a-z])|factory|augment|kiro|junie|warp|dev\\.warp|zed|tabnine|qwen|kimi|iflow|lingma|qoder|trae|codebuddy|workbuddy';
const DOTTED = new RegExp(`^\\.(env(?![a-z])|envrc|[a-z_]*history|histfile|ssh|aws|azure|terraformrc|huggingface|kaggle|databrickscfg|s3cfg|boto|my\\.cnf|mylogin\\.cnf|zsh_sessions|kube|docker|gnupg|netrc|npmrc|pypirc|pgpass|git-credentials|vault-token|password-store|${AGENTS})`, 'i');
const NAMED = new RegExp(`^(gcloud|gh(?![a-z])|glab|hub(?![a-z])|op(?![a-z])|rclone|sops|google|chrom|brave|microsoft edge|firefox|mozilla|arc(?![a-z])|company\\.thebrowser|com\\.(google|brave|microsoft\\.edge|vivaldi|operasoftware|apple\\.safari)|org\\.(chromium|mozilla)|vivaldi|opera|orion|zen(?![a-z])|librewolf|waterfox|torbrowser|code(?![a-z])|vscodium|${AGENTS})`, 'i');
/** 现在没有也算：开着会话的时候可能才有 */
const WHOLE = ['.ssh', '.aws', '.config/gcloud', '.config/git/credentials', '.terraform.d/credentials.tfrc.json', '.local/share/fish/fish_history', '.netrc', '.npmrc', '.cargo/credentials', '.cargo/credentials.toml', '.gem/credentials', '.cache/huggingface/token', '.cache/huggingface/stored_tokens', ...['Keychains', 'Safari', 'Cookies', 'HTTPStorages', 'WebKit', 'Containers', 'Group Containers'].map((name) => `Library/${name}`)];
const SHARED = ['.config', '.local/share', '.local/state', '.cache', ...['Application Support', 'Caches', 'Logs', 'Preferences'].map((name) => `Library/${name}`)];
export const hiddenIn = (home: string): string[] => {
  const like = (dir: string, names: RegExp) => { try { return readdirSync(join(home, dir)).filter((name) => names.test(name)).map((name) => join(home, dir, name)); } catch { return []; } };
  // 没听过名字的浏览器：Chromium 一系的，连 Electron 做的，都有 Local State；Firefox 一系的都有 profiles.ini
  const browsers = like('Library/Application Support', /./).filter((dir) => existsSync(join(dir, 'Local State')) || existsSync(join(dir, 'profiles.ini')));
  return [...new Set([...WHOLE.map((path) => join(home, path)), ...like('', DOTTED), ...SHARED.flatMap((dir) => like(dir, NAMED)), ...browsers])];
};

/** 路径都要是链接解开以后的真路径。hidden：钥匙、凭据那些，一样深的也藏。hide：使用者再藏的，一样深的让着会话自己要用的那三处（契约 F3）。
 *  far：工作目录是 git worktree 另开的，主仓库里放开的那几处；只在 workspace 那一档；它们是一起的，有一处藏着，就一处都不放。
 *  repo：git 说的，在写得了的夹里才算；不然一个仓库写上 hooksPath = ~/.ssh/x，那里就读得到了 */
export const grantsOf = ({ cwd, tmp, output, fence, hidden, hide, far = [], repo = [] }: { cwd: string; tmp: string; output: string; fence: Fence; hidden: string[]; hide: string[]; far?: Grants; repo?: Grants }): Grants => {
  const sorted = (all: Grants) => all.sort(([a], [b]) => a.length - b.length), none = (paths: string[]) => paths.map((path): Grants[number] => [path, 'none']);
  const near = sorted([...none(hide), [cwd, fence === 'workspace' ? 'write' : 'read'], [tmp, 'write'], [output, 'read'], ...none(hidden)]);
  const all = sorted([...near, ...fence === 'workspace' && far.every(([path]) => mayOf(near, path) === 'read') ? far : []]);
  // 一处只留一条，后写的算数：钩子的夹就是工作目录自己的，整个只读。git 的另算：工作目录自己是裸仓库的，还是那个读得到、写得了的夹
  return [...new Map(sorted([...all, ...repo.filter(([path]) => !['none', 'read'].includes(mayOf(all, path)))]).map((one) => [one[1] === 'git' ? `${one[0]}${sep}` : one[0], one])).values()];
};
export const mayOf = (grants: Grants, path: string): May => grants.findLast(([dir]) => inside(dir, path))?.[1] ?? 'read';

/** git 夹里写不了的：夹自己，钩子和配置，能把它们指到别处去的 commondir，再有放别的 git 夹的那两处：以后取下来的子模块，会用上事先摆好的。
 *  正则分大小写，盘上不分，hookſ 也是 hooks，所以大小写都写上，带生僻字的名字一律不许。一样样写成 subpath 系统自己会认，子模块一多，每条命令要多等几秒 */
const TRAPS = ['hooks', 'config', 'config\\.worktree', 'commondir', 'gitdir', 'modules', 'worktrees'].join('|').replace(/[a-z]/g, (c) => `[${c}${c.toUpperCase()}]`);
const trapsOf = (git: string) => `^${git.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}($|/([^/]*[^ -~/]|(${TRAPS})(/|$)))`;
/** 照单子，这里写不写得了：系统照 rulesOf 挡命令，这一句挡我们自己的 edit、write */
export const mayWrite = (grants: Grants, path: string) => {
  const [dir, may] = grants.findLast(([dir]) => inside(dir, path)) ?? ['', 'read'];
  return may === 'write' || may === 'part' || may === 'git' && !new RegExp(trapsOf(dir)).test(path);
};

/** 读内容。许和不许要用一样的字：细的那几个字，后面写 file-read* 也盖不过 */
const READ = 'file-read-data file-read-xattr';
const SERVICES = ['com.apple.system.opendirectoryd.libinfo', 'com.apple.system.notification_center', 'com.apple.FSEvents'];
const ONLINE = ['com.apple.trustd.agent'];   // go 靠它认证书
/** 钥匙串，剪贴板，打开网址：找它们的照报（契约 F8）。open 一个网址，先查归哪个程序开（mapdb），查不着就停在那里；平常的命令里只有 xcodebuild 也去查它 */
const TOLD = ['com.apple.SecurityServer', 'com.apple.securityd.xpc', 'com.apple.pasteboard.1', 'com.apple.lsd.mapdb', 'com.apple.lsd.open'];
/** 围栏里的进程问得到、围栏外的也问得到，别家围栏里的问不到的一个名字；NOBODY 只有没围的问得到 */
export const OURS = 'bema', NOBODY = 'bema-nobody';

export interface Walls { network: Network; grants: Grants; busy: Record<'tcp' | 'udp', number[]>; tag: string }
/** 加在 (version 1)(allow default) 后面的。tag 是这个会话的号：挡了什么，日志里带着它；谁关在这个围栏里，也拿它问 */
export const rulesOf = ({ network, grants, busy, tag }: Walls): string[] => {
  const text = JSON.stringify, note = `(with message ${text(tag)})`, names = (all: string[]) => all.map((name) => `(global-name ${text(name)})`).join(' ');
  const under = (paths: string[]) => paths.map((path) => `(subpath ${text(path)})`).join(' '), all = (which: May) => grants.flatMap(([path, may]) => may === which ? [path] : []), own = all('write'), gits = all('git').filter((path) => mayOf(grants, dirname(path)) !== 'git'), trees = own.filter((path) => mayOf(grants, dirname(path)) === 'git');   // 子模块的在外层的里面
  const shut = (['tcp', 'udp'] as const).flatMap((kind) => busy[kind].map((port) => `(remote ${kind} "localhost:${port}")`));
  const files: { may: May; paths: string[] }[] = [];
  for (const [path, may] of grants) if (may !== 'git' && files.at(-1)?.may === may) files.at(-1)!.paths.push(path); else files.push({ may, paths: [path] });
  // 改名、对调、整夹克隆，都能把不许碰的换到许碰的地方去：写得了的夹，和不许碰的每一层上级，都钉住
  const pinned = new Set(own);
  for (const [path, may] of grants) if (may !== 'write') for (let at = path; at !== dirname(at);) pinned.add(at = dirname(at));
  return [
    `(deny network* ${note})`,
    ...network === 'off' ? [] : [
      // 按口拒绝的那条会漏掉一半上下的口（四百个漏了二百二十个），两样有一样就不漏：这一条按路径写的；那一条带的话和头一条的不一样
      `(allow network* ${own.map((path) => `(local unix-socket ${under([path])}) (remote unix-socket ${under([path])})`).join(' ')})`,   // 一个括号里写两个夹，只认头一个
      ...network === 'on' ? ['(allow network* (local ip) (remote ip) (remote unix-socket (literal "/private/var/run/mDNSResponder")))'] : [
        '(allow network-bind network-inbound (local ip "localhost:*"))', '(allow network-outbound (remote ip "localhost:*"))', ...shut.length > 0 ? [`(deny network-outbound ${shut.join(' ')} (with message ${text(`${tag}/local`)}))`] : [],
      ],
    ],
    `(deny file-write* ${note})`,
    `(deny ${READ} (regex "^/dev/(bpf|tty[a-z])") ${note})`,   // 别的终端里敲的字，网卡上过的包，也有钥匙。在不在看得到：tty 一样样看过去，才认得出自己是哪一个
    `(allow ${READ} file-write* (regex "^/dev/(null|zero|tty|dtracehelper|ptmx|stdout|stderr|fd/[0-9]+)$") (require-all (regex "^/dev/ttys[0-9]+$") (extension "com.apple.sandbox.pty")))`,
    // 在不在、多大，看得到：一路上每一级都要能看，node 才认得出文件在哪。写和连，外面的本来就不许，只补写得了的夹里面的：一百个都写上，每条命令要多花一倍的时间
    ...files.flatMap(({ may, paths }) => {
      const amid = (...its: May[]) => paths.filter((path) => its.includes(mayOf(grants, dirname(path)))), shown = may === 'read' ? amid('none') : paths, within = may === 'write' ? [] : amid('write', 'git', 'part');
      if (may === 'part') return [`(allow file-write* ${under(paths)})`];
      if (may === 'git') return [...amid('git', 'read', 'none').map((path) => `(allow file-write* (subpath ${text(path)}))`), `(deny file-write* (regex ${text(trapsOf(paths[0]!))}) ${note})`];
      return [
        ...shown.length > 0 ? [may === 'none' ? `(deny ${READ} ${under(shown)} ${note})` : `(allow ${READ}${may === 'write' ? ' file-write*' : ''} ${under(shown)})`] : [],
        ...within.length > 0 ? [`(deny file-write* network* ${under(within)} ${note})`] : [],
      ];
    }),
    // git 夹里不许新放链接：git 往里面写提交说明、写有哪些分支，照着链接就写到外面去，人在围栏外提交一次，盖掉的是自己的 ~/.zshrc。
    // 带着链接的一整夹挪进来的，这里认不出来：那样只换得掉下一层的，git 往那里只添一行流水。工作树开在它里面的，那一棵照平常的夹
    ...gits.length > 0 ? [`(deny file-write-create (require-all (vnode-type SYMLINK) (require-any ${under(all('part'))} ${gits.map((git) => { const mine = trees.filter((tree) => inside(git, tree)); return mine.length > 0 ? `(require-all ${under([git])} (require-not (require-any ${under(mine)})))` : under([git]); }).join(' ')})) ${note})`] : [],
    `(deny file-write-unlink file-clone ${[...pinned].map((path) => `(literal ${text(path)})`).join(' ')} ${note})`,
    `(deny file-mount file-unmount file-revoke fs-rename ${note})`,   // 挂网盘是内核去连的，上面管不着；别人挂着的盘、开着的终端，一句就断了，盘的名字也改得了（fs-rename，和改文件名不是一回事）
    // 别的程序替它做事的路：打开网址、写偏好、读钥匙串和剪贴板、问域名。只放开查使用者的名字、听文件改动这几样。平常的命令一路上碰得很多，不报；点了名的几样照报
    '(deny mach-lookup (with no-log))', `(allow mach-lookup ${names([...SERVICES, ...network === 'on' ? ONLINE : [], OURS, tag])})`, `(deny mach-lookup ${names(TOLD)} ${note})`,
    // 不经过上面那条的一样：launchctl 停用得了使用者的服务。只挡得住直接敲的，自己写个程序去叫，还是叫得动。
    // 带 setuid、setgid 的（ps、top、crontab）围栏里本来就跑不起来，系统自己不许，可它那一行日志不带我们的号，也不说是哪个程序：这里先挡下，才报得出来
    `(deny process-exec* (literal "/bin/launchctl") (file-mode #o4000 #o2000) ${note})`,
    // 围栏外的进程（契约 F9）：发不了信号，只能问还活着没有；放不慢，断不掉它的连接；内存、环境、参数都看不到，里面有钥匙。环境要两条都在才挡得住〔E6〕。看有哪些进程、读参数的，平常的命令一路上问得多，不报；冲着哪一个去的，照报
    `(deny signal (require-all (require-not (target same-sandbox)) (require-not (signal-number 0))) ${note})`,
    '(deny process-info* (require-not (target same-sandbox)) (with no-log))', `(deny mach-priv-task-port system-sched system-suspend-resume (require-not (target same-sandbox)) ${note})`,
    `(deny iokit-open* iokit-set-properties ${note})`,   // 键盘鼠标也在这里：拿到了，就能替人往别的窗口里打字
    '(deny sysctl-read (sysctl-name-prefix "kern.procargs") (with no-log))',
  ];
};
