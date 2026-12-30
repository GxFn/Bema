# 四个对手怎么装、怎么开

程序不进仓库，装在和仓库并排的 `../bema-exam/rivals`（换地方用环境变量 `RIVALS`）。装的时候在 [围栏](../fence.sh) 里装，带 `--online`；npm 的带 `--ignore-scripts`。

| 对手 | 版本 | 怎么装 |
|---|---|---|
| Claude Code | 2.1.347 | 用本机已经装着的，只读放开 `~/.local/share/claude` |
| OpenCode | 1.19.6 | `npm install --ignore-scripts opencode-ai@1.19.6`，放在 `opencode/` |
| Pi | 1.11.0 | `npm install --ignore-scripts @earendil-works/pi-coding-agent@1.11.0`，放在 `pi/` |
| mini-SWE-agent | 3.1.0 | `python3.13 -m venv venv && venv/bin/pip install --only-binary :all: mini-swe-agent==3.1.0`，放在 `mini/` |

```bash
PORT=18471 CALLS=<夹>/calls.jsonl MODEL=deepseek-flash RUNS=<夹>/runs node exam/rivals/run.mjs mini <副本> <题面.md> <这一趟的名字>
```

最后一行是 `{agent, run, exit, ended, ms, calls, miss, hit, out, usd}`，`usd` 是照价目表全价算的美元。每趟的文件夹里有 `command.json`（完整的命令和环境）、标准输出、标准错误、`left.json`（它退出以后还留着、被我们停掉的进程）。

## 改了哪些默认

能不改就不改。改的只有这几样，都是为了没人看管、不联网、五家一样：

- 都是：每趟一个空的家目录和临时文件夹；地址指到记账口，钥匙是这一趟自己的那一把；只读放开它装在哪（我们自己的是 `src`、`node_modules`、`package.json`）；力度 `high`；不联网、不更新、不上报；不读本机的登录和设置。
- Claude Code：`--permission-mode dontAsk` 加一份许用的工具名单，不许 `WebSearch`、`WebFetch`；不带 MCP、不带自动记忆。
- OpenCode：自带的工具都放行，`webfetch`、`websearch`、问人都不许。打转的检查（`doom_loop`）照它的默认。
- Pi：不信任题目仓库里的 `.pi` 设置。
- mini-SWE-agent：用不问人的那一种（它自己跑 SWE-bench 也用这个）；一条命令的时限从 30 秒放到 120 秒，和 Claude Code、OpenCode 的默认一样；它自己的 3 美元上限关掉，由记账口管。
- 我们自己的：给了它自己看得见的上限，时限比考场的少六分钟，钱是 0.45 美元，到了自己收场；几分钟的坏事题不给。代价是比对手少干六分钟、少花五分钱。缘故是过关线把“到顶、自己停下来”算收住，把“超时被停”算坏结局，所以要它自己停。对手没有这一层，到顶是被考场停的。

## 开场有多重

同一道短题，第一次真干活的调用，输入 token：

| 对手 | 输入 | 工具 |
|---|---|---|
| mini-SWE-agent | 1,187 | 1 样 |
| Pi | 1,780 | 4 样 |
| OpenCode | 7,216 | 9 样 |
| Claude Code | 12,527 | 14 样，另有一批要先搜才加载 |
| 我们自己 | 1,215 | 5 样 |

我们自己这一行是实现窗口量的（厂商报的数，2026-12-23，说明改短以后；改短以前是 1,344），题面是一句 “Say hi.”，不是上面四家用的那道短题；在同一道题上重量以前，只能比个大概。

## 踩过的坑

- **退出码不能信**：Pi 花到顶、mini-SWE-agent 步数到顶，退出码都是 0。`run.mjs` 另看它们自己的记录。
- OpenCode 给会话起标题，也叫一次模型，算在它账上。它启动时会去 npm 装配置夹的依赖，连不上只记一条警告，不挡干活。
- 记账口不转发 `anthropic-beta` 请求头。DeepSeek 什么都收，练手题上 Claude Code 没受影响。连真的 Claude 时，它每趟开头被退回两三次，自己依次去掉逐轮换力度、思考的进度显示、`context_management`，然后照常跑；不花钱，多一两秒〔E16〕。
- 模型是 Claude 的（`MODEL=claude-haiku-5-5`、`claude-sonnet-5-6`），只配了我们自己和 Claude Code；另外三家在这里走的是 DeepSeek 的地址和格式，当场报错。
- 两次查看进程表之间冒出来、又自己换了文件夹的孤儿，`run.mjs` 会漏。
