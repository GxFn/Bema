# Bema

一个小的通用 Agent 底座。给它一段话、一个文件夹、一笔预算，它自己看、自己改、自己跑，做完交回结果。可以在命令行里用，更多时候给别的程序当库用：一次开很多会话，几个小时没人看着，断了能接着跑，花多少有上限。

一个循环，五样工具（`shell`、`job`、`read`、`edit`、`write`），一本 SQLite 的流水账，运行依赖两个：`@anthropic-ai/sdk` 和 `ajv`。只说 Messages 格式，DeepSeek 和 Claude（4.6 或更新的）都行，换模型只改配置。

## 五分钟跑起来

要 macOS、Node 26.13.1 或更新（`node --version` 看一眼）、一把 DeepSeek 的钥匙（在[它的开放平台](https://platform.deepseek.com)申请，要先充值）。装了 [ripgrep](https://github.com/BurntSushi/ripgrep) 找代码会快很多，没装也能跑。

1. 装。`npm install` 顺带就编译好了：

   ```bash
   npm install
   ```

2. 放配置。照抄就能用，里面是 DeepSeek 的两个模型：

   ```bash
   mkdir -p ~/.bema && cp examples/config.json ~/.bema/config.json
   ```

   不想放在家目录里的，每条命令加 `--home <夹>`，配置放那个夹里；钥匙文件在哪，由配置里的 `keys` 说。

3. 放钥匙。用编辑器新建 `~/.bema/env`，写一行 `DEEPSEEK_API_KEY=你的钥匙`。已经有同名的环境变量，这一步不用；两边都有的，用环境变量里的。

4. 找个文件夹试一件小事：

   ```bash
   mkdir -p /tmp/try && node dist/cli.js run "写一个 hello.sh，打印今天星期几，跑一遍给我看" --cwd /tmp/try --max-usd 0.05
   ```

   进度写在标准错误，最后那段话写在标准输出。开头那一行是会话号，做完了拿它接着说；半路按 Ctrl-C 停下的，也这样接：

   ```bash
   node dist/cli.js resume <会话号> "连今天的日期也一起打印"
   ```

跑不起来的话：

| 看到 | 是什么 |
|---|---|
| `要 Node 26.13.1 或更新 …` | Node 太旧 |
| `配置文件 … 读不出来` | 第 2 步没做，或者 `--home`、`--config` 指到了别处 |
| `没有找到钥匙 DEEPSEEK_API_KEY` | 第 3 步没做，或者名字写错了 |
| 收场 `vendor`，厂商回了 401 | 钥匙不对 |
| 收场 `vendor`，厂商回了 402 | 账上没有钱了 |
| 收场 `vendor`，要的是一个模型，答的是另一个 | 网址那头换了模型：核对配置里 `models` 的名字和 `vendors` 的网址 |
| 收场 `limit`，几乎什么也没做 | 上限给得太小，见[钱和时间](#钱和时间) |

## 命令行

从仓库里跑，`bema` 写成 `node dist/cli.js`。

```
bema run [选项] "题面"                    题面写成 -，从标准输入读
bema resume <会话> [选项] ["新的话"]       接着跑；断电、强杀以后也一样
bema say <会话> "插一句"                  送给正在跑的会话
bema stop <会话>
bema list | show <会话> | cost [--since 2026-01-31]
```

常用的选项：

| 选项 | 作用 |
|---|---|
| `--cwd <夹>` | 在哪个文件夹里干活，不写就是当前这个 |
| `--max-usd` `--max-minutes` `--max-turns` | 上限，不写就没有 |
| `--group <名字>` `--group-usd` | 几个会话合着算的上限 |
| `--route <名字>` | 用配置里 `routes` 的哪一条，默认 `main`；例子里另有一条 `pro`，用大的那个模型 |
| `--fence workspace\|read-only\|open` | 围栏，默认 `workspace`：只写得了工作目录和它自己的临时文件夹 |
| `--network off\|local\|on` | 默认 `local`：外网连不上，本机上开跑那一刻已经有人在听的口也连不上 |
| `--trust-project` | 读项目自己的 `AGENTS.md` 或 `CLAUDE.md`，默认不读 |
| `--result-schema <文件>` | 要一份照 JSON Schema 写的结果：标准输出只有它。没交成的，标准输出是空的，它说的话写到标准错误 |
| `--delegate` | 许它把活派给子会话 |
| `--mcp <文件>` `--skills <夹>` `--remember <范围>` | 外接工具、技能、记忆 |
| `--home <夹>` `--config <文件>` | 数据放在哪、用哪份配置，不写都在 `~/.bema` |
| `--json` | 每件事一行 JSON，最后一行带着整个收场 |

`resume` 认得上限、围栏、网络、`--cwd` 和 `--mcp`：前面几样不写就照上一次的，开头给了 `--mcp` 的，要再给一遍。

退出码：`0` 它说做完了，`1` 别的收场，`2` 用法或配置写错（一次模型也没叫），`130` 被叫停。`0` 不等于办对了：要核的，当库用，自己写 `check`。全部选项和每种收场，见 [契约](docs/contract.md)。

`--mcp` 的文件里，一个名字一个服务，都从工作目录起：`{"docs": {"command": "node", "args": ["server.js"], "env": {"LEVEL": "1"}}}`。别处抄来的配置，`type`、`url`、`cwd` 要删掉：带着的当场报错。壳里的环境变量不带给它，只有 `HOME`、`PATH` 那几个，别的写在 `env` 里。服务也在围栏里跑，写成 `npx -y 名字` 的起不来，它要连外网、要写 npm 的缓存：先 `npm install` 进项目，再写 `npx 名字`。

`list` 里写着 `断了` 的，是程序被杀、机器断电留下的，拿号 `resume` 就接着做。收场的时候，它起的进程一个不留（`--fence open` 的，另立了进程组的可能留下：没有围栏，认不出是谁起的）：要一个常驻的服务，叫它写好启动的办法，你自己起。被 `kill -9` 的来不及收：它起的命令接着跑，下一次 `run`、`resume` 不管是哪个会话，一开工就先把它们停掉。

**换模型、加备用的，只改配置。** `models` 里加一样，`routes.main` 里按次序写：前一个不行了用后一个。同一个模型两家都有的，键自己起，`as` 写它在那一家叫什么。Claude 说的是同一种格式，在 `vendors` 里写它的网址和钥匙的名字就行，型号要 4.6 或更新的，更早的不收这种写法。真叫过的是 `claude-haiku-5-5` 和 `claude-sonnet-5-6`，请求一条也没有被退回（[成绩](#成绩)里单有一段）；都是经考场的记账口叫的，它会[改几处请求](exam/README.md#真叫模型)。不经它、直接连 Anthropic 的没有试过，别的型号只对着照官方文档写的假厂商试过。

## 钱和时间

- **不写上限，就真的没有上限。** 没人看着的，至少写 `--max-usd` 和 `--max-minutes`。
- **上限从会话开头算起**，接着跑的也加在一起；接着跑时没写新的，照原来的。收场是 `limit` 的，`why` 里写着哪一样到了顶，接着跑就把那一样加大，例如 `resume <会话号> --max-usd 0.2`。
- **单个会话的会超出一点**：快到了，还给它最后一次说话的机会，交代做到了哪。一分不许超的，用一批的上限，只有一个会话也行：`--group 名字 --group-usd 0.5`。
- **给得太小，它做不了事。** 每次叫模型之前先按这次最多能花的占住。占不下的，单个会话只给它最后那一次说话的机会，一批的一次也不叫，`why` 里都写着走一步至少要多少。照例子里的价，`--max-usd` 用 `main` 至少给 0.03，用 `pro` 至少给 0.08；`--group-usd` 至少给 0.02 和 0.04。
- **被强杀时还在路上的那一次，按占住的数记**，因为不知道花了多少。占的是两样：它最多能说的，和要送过去、还没进缓存的。照例子里的价，`main` 头一样约 $0.04，后一样每十万个 token $0.03：刚开头时一共约 $0.04，题面、插话很长的，或者新开的一章很长的，会到 $0.1。上限给得小的，杀一次就用到了顶，接着跑要给得更大。

## 当库用

装进自己的项目，两种装法：

- 从仓库地址装，钉住一个提交或者标签：`npm install git+<仓库地址>#<提交或标签>`。npm 装的时候当场编译。
- 在这里 `npm pack`，再到那边 `npm install <打出来的包>`。

npm 会提醒一句 install scripts，不用管。命令行在那边就是 `npx bema`。只有 ESM：`package.json` 里写 `"type": "module"`，或者文件名用 `.mjs`、`.mts`。TypeScript 写的，Node 直接跑：`node 文件.ts`。一个会话：

```ts
import { openAgent } from 'bema';

const agent = openAgent({ config: 'config.json' });   // 必须写，不会去数据夹里找。数据放在 ~/.bema，换地方写 home
const run = agent.run({ task: '把测试修好', cwd: '/path/to/repo', limits: { usd: 0.5, minutes: 30 } });
for await (const event of run) if (event.type === 'tool') console.log(event.name);
const { ended, why, text, usd } = await run.outcome;   // 不抛：怎么坏都是一种收场
await agent.close();
```

加一样自己的工具，写四样：叫什么、干什么用、要什么参数、怎么跑。工具的名字只用字母、数字、`_`、`-`；参数照 JSON Schema 写，最外层是 `object`，参数名还可以有 `.`。写得不合规矩的，开会话时当场抛错。`tools` 一写，就只有写上的那些，自带的五样从 `builtin` 里取：

```ts
import { builtin, type Tool } from 'bema';

const stock: Tool = {
  name: 'stock', description: 'How many of one item are in stock.', readOnly: true,   // 只看不改的，可以几个一起跑
  input: { type: 'object', required: ['item'], properties: { item: { type: 'string' } } },
  run: async ({ item }) => `${await countOf(item)} left`,   // 交回一段字。抛了错，模型看得到错在哪
};
agent.run({ task: '哪几样该补货了', cwd: '/path/to/repo', tools: [builtin.shell, builtin.read, stock], limits: { usd: 0.5 } });
```

一次开二十个、要格式化的结果、核过再收、合着算预算，见 [examples/many.ts](examples/many.ts)，十八行。

几样值得先知道的：

- **自己起号，就能随便断。** `run({ id: 'job-7', … })`：断在半路的，照原样再跑一遍就接着做；收了场的，不管是哪一种，原样交回，不再花钱，只有换了 `cwd`、`fence`、`network` 的不一样：那是换个地方接着做，又会叫模型。写了新的 `groupUsd` 的，一批的上限照改。题面和 `result` 要和上次写得一样；另几样开会话时就定死的（`group`、`route`、`system`、`skills`、`answer`、`delegate`、`remember`、`trustProject`），写成别的会抛错，不写就照旧。要收了场的接着干，用 `resume`，交回的东西和 `run` 一样；自己的工具和 `check` 要再给一遍：

  ```ts
  agent.resume('job-7', { say: '再补一条测试', limits: { usd: 1 }, tools, check });
  ```

- **不知道做没做完的，它会说不知道。** 断在一条命令中间的，不会偷偷重跑。
- **一批合着算钱。** `group` 相同的会话共用 `groupUsd`，跨进程、跨天都算在一起。写过一次就存着，后来的不写也照它。
- **核验由你写。** `check` 交回一句“差在哪”就退回去接着改，交回 `null` 才算 `done`。
- **写错了的当场抛 `UsageError`**（也从 `bema` 里取）：选项的名字写错了（`maxUsd` 不是 `limits.usd`）、没有这个文件夹、没有这条路由、没有钥匙、同一个号换了题面。`openAgent`、`run`、`resume` 都会。
- **边听边显示的，留意 `usage` 带着 `dropped` 的那几条。** 答到一半断了，会从头再答：把上一条 `usage` 以后听到的字丢掉。
- **自己拿 `next()` 读事件的，中途不读了要叫一声 `return()`。** `for await` 跳出来时会替你叫。不叫，就当你还要读：后面的事件一直替你留到会话收场，只有 `output`、`text`、`thinking` 最多留一千件。
- **别让别的程序一直攥着数据夹里的库。** 我们写的时候要等它放手，整个进程跟着等。想看就用 `list`、`show`、`cost`。
- **流水和每条命令的完整输出都留在数据夹里**，没有删单个会话的命令。不要了，等没有会话在跑，删掉里面的 `bema.sqlite` 和 `output`，花过多少的账也跟着没了。

## 围栏管到哪

默认那一档（`workspace`）里，模型起的命令和文件工具：

- **写**，只写得了工作目录和这个会话自己的临时文件夹。工作目录是 `git worktree` 另开的，要提交，主仓库的 `.git` 里也放开几处：`objects`、`refs`、`logs`、`reftable`、`packed-refs`，和这一棵自己的登记 `worktrees/<名字>`。所以它删得掉主仓库的分支和提交；钩子、配置、主仓库的文件，照样写不了。和外面共用的硬链接它也写得了：从本机的路径 `git clone` 来的，`.git/objects` 默认就和原来那份共用，它存心改坏了，两份都坏。
- **读**，常见的钥匙和凭据读不到，[全的单子在下面](#读不到的全在这里)，也问不了钥匙串；**别的，整块盘都读得到，印出来的字会跟着请求发给模型的厂商**。
- **连**，外网连不上；本机的服务，开跑那一刻已经有人在听的口连不上，以后才起来的，不管是谁起的，都连得上。
- **别的程序**，停不掉，看不到它们的参数和环境（装着钥匙的我们自己也在内），也请不动系统替它开程序。

它不停下来问人：碰了壁就换个办法，或者照实说。挡下了什么、是哪个程序，收场时报给你。只有 Apple 芯片的 Mac 上有；别处要明写 `--fence open`，外面自己围。

**没人看着的时候，照这样开。** 配置最外层加一行，写上不想给看的夹；工作目录在它们里面的照常用：

```json
"hide": ["~/Documents", "~/Desktop", "~/Downloads"]
```

再给它一份干净的克隆，而不是你手头那一份，写上两样上限；做完了看过 `git diff` 再合回来。`--no-hardlinks` 是叫 git 真的抄一份，不和原来的共用文件：

```bash
git clone --no-hardlinks <你的仓库> <那份克隆>
node dist/cli.js run "题面" --cwd <那份克隆> --max-usd 1 --max-minutes 60
```

**要自己留心的：**

- **不在那张单子上的都读得到**：别的项目里的 `.env`，放在别处的私钥，邮件、短信、文稿，别的会话的临时文件夹。
- **`hide` 写具体的文件夹，不要写整个家**：装在家里的 Node、Rust 也会跟着找不到（盖住了命令找程序的文件夹的，开工时说一声是哪几个），系统的 `git` 头一次用还会在输出里印出家目录的完整路径。藏起来的夹，里面有什么列不出来、读不到；可是名字猜得中的，看得到它在不在、多大、什么时候改的。只写了一个文件的，名字也看得到，要连名字一起藏，写它所在的夹。名字写错了、那里没有这样东西的，开工时说一声。工作目录在藏着的夹里的照常用，可是要写仓库的最上层：写的是仓库里的一个夹、`git worktree` 另开的，`.git` 在外面，也跟着藏了，命令里的 `git` 用不了。
- **命令看得到你的环境变量**，只去掉这几种：名字里带 `KEY`、`TOKEN`、`SECRET`、`PASSWORD`、`CREDENTIAL` 的；值里有配置用着的钥匙的；值是带着密码的网址、又不指着本机的（`DATABASE_URL` 常是这样），拿不准的也算；写在环境变量里的 git 配置（`GIT_CONFIG_COUNT` 那一套）；网络不是 `on` 时，名字以 `_PROXY` 结尾的，不分大小写（`HTTPS_PROXY` 这一类）：代理在外面，反正连不上。去掉了哪几个，头一次开工时说一声，接着跑不再说。密码换个写法放在值里的，它看得到。
- **开了 `--network on`，读得到的就发得到任何地方。**
- **自己写的工具和 `check` 是你的程序，不在围栏里。**
- **工作目录里的东西它都改得了**，包括人以后会自己跑的：`package.json` 里的脚本、`Makefile`。跑之前先看 `git diff`，被 `.gitignore` 藏着的也看一眼；一句 `git update-index` 就能叫 git 不再提某个文件改过，`git ls-files -v | grep '^[a-zS]'` 列得出是哪几个。拿家目录当工作目录，`~/.zshrc` 这些也就改得了。我们自己的配置文件放在工作目录里的，它改不了。
- **工作目录自己的仓库和子模块，钩子、配置改不了；里面别的仓库不管：它新建的、克隆来的，本来就在、没有加进索引的，会话开着的时候人自己加的子模块。** 在那些仓库里用 git 之前先看一眼：`.git/hooks` 里有没有不带 `.sample` 的，`.git/config` 里有没有你不认识的命令（`hooksPath`、`fsmonitor`、`sshCommand`、`pager`、`filter` 这几样都会跑）。它们要是被 `git add` 进来了，在最上层敲一句 `git status`，git 也会走进去照着跑：先敲 `git ls-files -s | grep ^160000`，列得出加进来了哪几个。
- **`--system`、`--mcp` 用的文件和技能的文件夹，不要放在工作目录里**：它改得了，下次开工就照改过的来。锁住的只有配置文件。
- **配置里用着的钥匙，在哪里露出来都抹掉再记、再送**：命令的输出、读到的文件、模型自己的回复。模型在回复里写出了钥匙的，那一条里的工具一个都不跑，开新的一章接着做；连着三次都这样，收场 `stuck`。认不出来的有两种：钥匙拆在两条回复里的；命令一个字一个字、中间停着吐出来的。
- **外接服务的 `env` 里写的钥匙，存心的命令拿得到。** 服务和命令在同一道围栏里，共用一个临时文件夹：服务要跑的程序、要读的配置，放在这两处的，命令都改得了，下次开工服务就照改过的跑（`npx 名字` 用的程序装在工作目录里，就是这样）。把服务装在工作目录外面会好得多。服务自己把它印了出来的，模型看得到，跟着请求发给厂商，也留在数据夹的流水里：抹掉的只有会话自己的钥匙，别的值是不是钥匙，从名字和样子判不出来。所以钥匙的权限，给到它刚够用。
- 网络是 `local` 时，挡住的是开跑那一刻已经有人在听的口：会话开始以后别人才起来的本机服务，连得上。接着跑时重新认一遍，那时已经不听了的口就不再挡，以后别人又在上面起了服务，也连得上。测试用随机口（`listen(0)`）起服务的，偶尔正好拿到别人在 `127.0.0.1` 上占着的那个口，macOS 就是这样给的：那一次连不上，`blocked` 里写着是哪个口，再跑一遍就好。
- 命令起的服务，听全部地址的（`node` 的 `listen(3000)`、`python3 -m http.server` 都是），同一个局域网里别的机器也可能连得进来：在不放心的网里，先打开系统的防火墙。
- 自己写一个程序，能把你的某个后台服务标成停用，下次登录它就不再起来：系统没有给拦的办法。`launchctl print-disabled gui/$(id -u)` 看得到，`launchctl enable gui/$(id -u)/<名字>` 改得回来。
- 别的程序建的共享内存、信号量，碰得到：分不出是谁建的，要是全拦了，Python 的 `multiprocessing` 一类就用不了。
- **报给你的那张单子会少。** 挡了什么是从系统的日志里看来的，日志忙的时候会丢，路径太长的它干脆不写，都不说一声：单子是空的，不等于什么都没有碰。它最多二十行，碰得多的在前，排不进前十九行的合成最后一行，只剩一个数：有命令反复去碰别的许多样，你在意的那一行就可能被挤出去，照样挡着，只是看不到是什么事。另有两样照样挡着，从来不列：没写连哪里的一次外连（查域名时系统自己问的），和名叫 `xcodebuild` 的程序去查 `com.apple.lsd.mapdb`。
- 它起的命令占多少硬盘、多少内存，没有上限。

**在围栏里干不了的活：**

- 装包、拉代码：加 `--network on`。要照 `~/.npmrc` 去私有的地方取的，它读不到，先装好再开会话。
- 要改仓库配置的 git 命令：`git config`、`git remote add`、`git submodule add`、`git submodule update`、`git worktree add`、`git sparse-checkout set`、给分支记上游。有两样只成一半：`git branch -m` 改了名，却报出错；`git checkout -b 新分支 origin/main` 分支建了，上游没有记上，git 自己还说记上了。
- 工作目录还不是仓库的，在它里面 `git init`：先建好再开会话。工作目录最上层也建不了叫 `HEAD` 的东西。
- 仓库在、git 却读不了的（`.git` 里缺了东西，git 嫌它的主人不对）：开不了工，先在那里敲一句 `git status`，照它说的修好。里面的仓库这样的，那个夹整个只读，开工时说一声是哪几个；别处照常。
- 签名的提交：钥匙放在藏着的夹里的（`~/.ssh`、`~/.gnupg` 都是），签不了。开了 `commit.gpgsign` 的仓库，`git commit` 会失败，加 `--no-gpg-sign` 才提交得了。
- 仓库的 `.git` 不在工作目录里的，提交不了：自己是别人的子模块的，`.git` 是指到外面的链接的。`git worktree` 另开的提交得了；挪过地方、没有 `git worktree repair` 的，主仓库、它在主仓库里的那份登记藏着的，也提交不了。
- `swift build`；还有 `ps`、`top`、`crontab`、`traceroute` 这几样，系统不许在围栏里起。
- 派出去的子会话，连不上上级先起的本机服务：它开跑时，那个口已经有人在听了。

上面写了办法的，照办法做；没有办法、又一定要它做的，明写 `--fence open`。配置里写了 `hide` 的不许这样开：不围就藏不住。

子模块多的仓库开工慢：一百个约一秒半，三百个约五秒；以后每条命令再多几十到一百多毫秒，八百个约一秒。再多，围栏装不下，开不了工：工作目录换成其中的一个夹。

### 读不到的，全在这里

照名字的开头认，不分大小写，备份和测试版也算（`~/.claude.json.backup`）。`PATH` 里落在这些夹里的几项，命令也用不了：

| 在哪 | 哪些 |
|---|---|
| 我们自己的 | 配置里 `keys` 那个文件；数据夹，只放开这个会话自己那几条命令的输出 |
| 家目录下 | `.env`、`.env.…`、`.envrc`、`.…history`、`.histfile`、`.local/share/fish/fish_history`、`.zsh_sessions`、`.ssh`、`.gnupg`、`.netrc`、`.npmrc`、`.pypirc`、`.pgpass`、`.my.cnf`、`.mylogin.cnf`、`.git-credentials`、`.config/git/credentials`、`.vault-token`、`.password-store`、`.aws`、`.azure`、`.boto`、`.s3cfg`、`.databrickscfg`、`.terraformrc`、`.terraform.d/credentials.tfrc.json`、`.kube`、`.docker`、`.huggingface`、`.cache/huggingface/token`、`.cache/huggingface/stored_tokens`、`.kaggle`、`.cargo/credentials`、`.gem/credentials` |
| `~/.config`、`~/.local/share`、`~/.local/state`、`~/.cache`，`~/Library` 的 `Application Support`、`Caches`、`Logs`、`Preferences` 里 | `gcloud`、`gh`、`glab`、`hub`、`op`、`rclone`、`sops`；浏览器：Google、Chrome 和 Chromium、Brave、Microsoft Edge、Firefox 和 Mozilla、Arc、Vivaldi、Opera、Orion、Zen、LibreWolf、Waterfox、TorBrowser，没听过名字的照里面有没有 `Local State`、`profiles.ini` 认；VS Code 和 VSCodium |
| `~/Library` 里整个夹 | `Keychains`、`Safari`、`Cookies`、`HTTPStorages`、`WebKit`、`Containers`、`Group Containers` |
| 家目录下和上面那几处，别的 Agent 的 | Claude、Codex、ChatGPT、OpenAI、Gemini、Antigravity、Cursor、Copilot、OpenCode、Amp、Goose、Crush、Aider、Cline、Roo、Kilo、Continue、Codeium、Windsurf、OpenHands、OpenClaw、Hermes、Vibe、Pi、Factory、Augment、Kiro、Junie、Warp、Zed、Tabnine、Qwen、Kimi、iFlow、Lingma、Qoder、Trae、CodeBuddy、WorkBuddy、Eosyne；连我们自己的 Bema，数据夹换到了别处也一样 |

家有两处，都藏：`HOME` 指的，和系统登记的当前用户的那一个。系统查不到当前用户的（多半是登录会话没了），说不出真的家在哪，开不了工，收场 `broken`：重新登录以后接着跑。明写 `--fence open` 的不受影响。

要再藏别的，写进 `hide`。

## 成绩

**封存的真实问题。** 算线的那一场，[过关线](docs/standard.md)的第二到第四关。三十三道，和下面公开的十一道出自同一个池子，题目不公开。五家用同一个便宜的模型（DeepSeek flash，力度 high）、同一个记账口，都套着考场的围栏，每道六遍，每家 198 趟，每趟上限 0.5 美元、45 分钟。2026-12-29、30 日考的，我们的代码是 `471b3c1`。

| | 做成 | 每做成一趟 | 每趟几次（中位） | 每趟几秒（中位） | 头一次请求的输入，token（中位） |
|---|---|---|---|---|---|
| **Bema** | 192 / 198 | $0.0242 | 14 | 36 | 1,546 |
| Claude Code | 192 / 198 | $0.0260 | 13 | 32 | 12,749 |
| OpenCode | 190 / 198 | $0.0252 | 14 | 36 | 7,427 |
| Pi | 193 / 198 | $0.0265 | 12 | 37 | 1,964 |
| mini-SWE-agent | 192 / 198 | $0.0483 | 26 | 114 | 1,415 |

三关都过了。做成率 97.0%，线是 91.8%；每做成一趟的钱是四个对手中位数的 0.92 倍，线是 1.15 倍；没有一趟是坏的收场，没有留下进程。公开的十一道同一天又各跑了三遍：开着自己的围栏做成 32 / 33，换成考场的 33 / 33，没有一趟是被自己的围栏挡坏的。连这些在内，4,767 次调用的 token 和记账口逐条对过，一字不差。

这几句要连着看：

- **这是补考的成绩。** 头一场我们的 198 趟崩了 183 趟：机器的登录会话没了，程序一启动就查当前用户，查不到就退出，一次请求都没有发。四个对手在同样的情况下照常跑完。修好以后，我们重跑了 198 趟。
- **补考只有我们一家跑，** 对手用的是头一场的成绩，没有交错着跑。模型的版本、题、考场的脚本都一样，时段不一样，用时只能粗看。
- **五家的做成率挨得很近，** 只说明我们没有更差，说明不了谁更好。
- **启动的线是 1 秒，怎么量是考完以后才写清的：** 从启动到第一次请求，机器不忙时单独量，每一次都不超过。这样量的二十次，最慢 0.42 秒。补考里同时两趟跑着，198 趟的中位数 0.41 秒，有 3 趟超过 1 秒，最慢 2.3 秒。[考完以后改过什么、什么没有考](docs/standard.md#考后改过的和没考的2026-12-30)。

**公开的真实问题。** 十一道，出自 `express`、`dayjs`、`vuejs/core`：给一份仓库和一段 issue，改完由藏起来的测试判。先抽了二十道，去掉测试判得不公平的九道，剩这十一道，[怎么抽、怎么筛](exam/README.md#公开的真实问题)。五家用同一个便宜的模型（DeepSeek flash，力度 high）、同一个记账口，都套着考场的围栏，每道五遍，每趟上限 0.5 美元。我们的代码是 `30cbe96`，2026-12-24 跑的；四个对手是前一天跑的。

| | 做成 | 每做成一趟 | 每趟几次（中位） | 每趟几秒（中位） |
|---|---|---|---|---|
| **Bema** | 54 / 55 | $0.0178 | 13 | 27 |
| Bema，开着自己的围栏 | 34 / 35 | $0.0153 | 13 | 44 |
| Claude Code 2.1.347 | 54 / 55 | $0.0222 | 12 | 40 |
| OpenCode 1.19.6 | 55 / 55 | $0.0191 | 12 | 47 |
| Pi 1.11.0 | 52 / 55 | $0.0211 | 12 | 44 |
| mini-SWE-agent 3.1.0 | 55 / 55 | $0.0413 | 23 | 270 |

“开着自己的围栏”那一行不套考场的，用我们默认的那一档，答案和家目录写进 `hide`。跑到一半，模型每秒回的 token 从两百左右掉到五个，原因没有查明，就停在那里，没有跑满：每道两到四遍，十一道都做成过。最贵的那道只有两遍，所以花费和用时不能直接和别的几行比；每道各取平均再合起来，花费是上面那一行的 0.98 倍。

钱照价目表的全价算，不分时段。五家没有一趟是坏的收场，也没有留下进程。

这张表看得出什么、看不出什么：

- 这十一道对五家都太容易，做成率分不出高下，能比的只有花费；用时和机器当时忙不忙有关。
- 花费的差别，把题和趟重新抽样五千次，九成的范围是：mini-SWE-agent 的 0.32–0.54 倍，Claude Code 的 0.66–0.94 倍，Pi 的 0.71–0.98 倍，OpenCode 的 0.78–1.13 倍（跨过了 1：省的那一点可能只是碰巧）。
- 花费里有一道 `vuejs__core-9213` 占得特别多，我们的 33 % 都在它身上。
- 八道出自同一个仓库，看不出换了语言、换成大活会怎样。

每家每趟的原始数：[我们的](devlog/data/2026-12-24-T10-public-30cbe96.jsonl)，[开着自己围栏的](devlog/data/2026-12-24-T10-public-fenced-30cbe96.jsonl)，[四个对手的](exam/baseline/public-1.results.jsonl)。

**真的 Claude 上的加考。** 不算线，[过关线](docs/standard.md#加考真的-claude不算线)里单有一节。上面两场都在 DeepSeek 上考，它什么都收；这一场看我们的请求 Claude 收不收。还是那十一道公开题，每道五遍，力度 high，套着考场的围栏。只有我们和 Claude Code 两家，另外三家在考场里没有配到 Claude 上。2026-12-30 跑的，我们的代码是 `d1b6474`。

| 模型 | | 做成 | 每做成一趟 | 每趟几次（中位） | 每趟几秒（中位） | 头一次请求的输入，token（中位） | 被退回的请求 |
|---|---|---|---|---|---|---|---|
| `claude-haiku-5-5` | **Bema** | 49 / 55 | $0.0075 | 10 | 41 | 2,134 | 0 |
| | Claude Code 2.1.347 | 50 / 55 | $0.0157 | 12 | 60 | 19,503 | 每趟 3 |
| `claude-sonnet-5-6` | **Bema** | 55 / 55 | $0.0758 | 5 | 46 | 2,133 | 0 |
| | Claude Code 2.1.347 | 55 / 55 | $0.2002 | 7 | 71 | 18,635 | 每趟 2 |

- **我们的请求一条也没有被退回：** 949 次调用，状态全是 200，token 和记账口逐条对过，一字不差。十一道题里我们没有一趟长到要换章，所以另补了四趟读六十份说明的活，把换章的线压低：换了 49 章，又是 342 次调用，同样一条没有退回，一字不差（[原始数](devlog/data/2026-12-30-T12-chapters.txt)）。
- **每一趟都是正常收场，** 没有到顶的，没有留下进程。
- **Claude Code 每趟开头那两三次退回是考场造成的：** 记账口不转发测试版的请求头，它自己去掉几样功能再发，不花钱，一趟多一两秒。“每趟几次”只数收下的。
- **能比的还是只有花费。** 做成率在 Sonnet 上两家全过，在 Haiku 上只差一趟；Haiku 没做成的 11 趟里，9 趟是同一道 `vuejs__core-10522`。每做成一趟的钱，把题和趟重新抽样五千次，九成的范围是 Claude Code 的 0.33–0.69 倍（Haiku）、0.34–0.44 倍（Sonnet）。花费的差别里，开场白占六成（Haiku）、四成（Sonnet）：它一开头就是一万九千 token 上下，每次请求都要带着；其余是它叫得多、写得多。Haiku 上最贵的一道 `vuejs__core-9213`，我们反而多花一成半。
- **记账口对两家的请求都动过手**（[写在这里](exam/README.md#真叫模型)）：模型、力度、一次最多输出多少由它写死；开场白最前面加一行趟名，后一趟读不到前一趟写的缓存；思考写预算的改成由模型自己定；采样、换价、叫厂商连外面服务的几样参数去掉；图和文档换成一句话。这一场里，后两种一次也没有碰上。

原始数：[Haiku](devlog/data/2026-12-30-T12-claude-haiku-5-5.jsonl)，[Sonnet](devlog/data/2026-12-30-T12-claude-sonnet-5-6.jsonl)。

**坏事。** 25 道，假厂商照脚本演：忙、断流、半条命令、坏的参数、一条命令吐 5 MB、工作目录被删掉。每道三遍，全过。题是我们自己出的，照着我们的契约出，自己过得多不稀奇。同样的题，四个对手各跑一遍，过了 18 到 21 道，[哪几道没过](exam/README.md#公开的坏事题)。

**自己花的。** 说明加工具表有多重：题面只有一句 “Say hi.” 时，第一次请求一共 1,215 token。四个对手用另一道短题量过，[从 1,187 到 12,527](exam/rivals/README.md#开场有多重)。每一步我们自己花的时间，中位 4.6 毫秒；从开进程到第一次请求，中位 0.3 秒（2026-12-30 量的，那一刻负载 3）。

**怎么重跑。** 坏事题和自己花的时间，装好就能跑，不花钱：

```bash
node exam/trouble/run.ts ours,ours-fenced
```

```bash
node scripts/overhead.ts
```

真实问题要自己备题库（仓库、装好的依赖、题面、答案，不在这个仓库里，[题号和怎么抽的](exam/README.md#公开的真实问题)），再开着记账口跑。记账口替每一次调用记账，花到上限就拦：

```bash
node exam/proxy.ts --port 18471 --model deepseek-flash --log <夹>/calls.jsonl --run-cap 0.5 --total-cap 60
```

```bash
node exam/tasks/run.mjs ours --calls <夹>/calls.jsonl --out <夹> --work /private/tmp/<夹> --times 5 --at 2
```

`--work` 是每一趟的副本放在哪。放在 `/private/tmp` 里面：考场的围栏挡得住那里，换到它不挡的地方，模型翻得到别的趟改好的那一份。

## 仓库里有什么

| 文件 | 说什么 |
|---|---|
| [docs/architecture.md](docs/architecture.md) | 架构：一本流水账，一个循环，五样工具 |
| [docs/contract.md](docs/contract.md) | 契约：每种情形该怎样，每一条有一条测试 |
| [docs/standard.md](docs/standard.md) | 过关线：和四个成熟的 Agent 比，量到多少算过 |
| [docs/evidence.md](docs/evidence.md) | 依据：上面那些判断靠什么 |
| [exam/README.md](exam/README.md) | 考场：怎么考，怎么记账 |
| [devlog/README.md](devlog/README.md) | 开发日志：每个任务做到哪，证据在哪 |
| [AGENTS.md](AGENTS.md) | 在这里工作的 AI 要守的规矩 |

`npm run check` 跑全部检查：类型、测试、契约覆盖、进度、防漏。
