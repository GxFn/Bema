#!/bin/zsh
# 考场的围栏：第三方代码和被考的 Agent 都在里面跑。只写得了这一趟的文件夹，只连得上点名的口，读不到家目录和别人的临时文件。
# 用法：exam/fence.sh <这一趟的文件夹> [--read <文件夹>]… [--write <文件夹>]… [--port <本机口>]… [--serve] [--online] -- <命令…>
#   --read    多放开一个只读的文件夹或者文件（工具装在哪）
#   --write   多放开一个能写的文件夹（副本不在这一趟的文件夹里时用）
#   --port    连得上这个本机口（记账口）
#   --serve   能在临时口上起服务并连它（要起本机服务的测试用）；开场就有人在听的口照样连不上
#   --online  能上网，只在装依赖时用
set -e
root=$(cd "$1" && pwd -P); shift
reads="" writes="" ports="" net=""
while [[ "$1" != "--" ]]; do
  case "$1" in
    --read) [[ -e "$2" ]] || { echo "没有 $2" >&2; exit 66; }; reads+=" (subpath \"${2:A}\")"; shift 2;;
    --write) p=$(cd "$2" && pwd -P); reads+=" (subpath \"$p\")"; writes+=" (subpath \"$p\")"; shift 2;;
    --port) ports+="(allow network-outbound (remote tcp \"localhost:$2\"))"; shift 2;;
    --serve)
      net+="(allow network-bind network-inbound (local ip \"localhost:*\"))(allow network-outbound (remote tcp \"localhost:*\"))"
      # 本机别的程序、能出外网的代理，都在这里头
      for port in ${(uf)"$(/usr/sbin/lsof -nP -iTCP -sTCP:LISTEN -Fn | sed -n 's/^n.*://p')"}; do net+="(deny network-outbound (remote tcp \"localhost:$port\"))"; done
      shift;;
    --online) net+="(allow network*)"; shift;;
    *) echo "不认得 $1" >&2; exit 64;;
  esac
done
shift
home=$(cd ~ && pwd -P)
mkdir -p "$root/home" "$root/tmp"
# /usr/bin/git 是个壳，每次先去家目录找 Xcode；在围栏里找不到，又慢又报错。直接用它背后的那一个
PATH="$(dirname "$(/usr/bin/xcrun -f git)"):$PATH"
# 后写的规则盖过先写的，所以点名的口放在最后。信号发不到围栏外，0 号（问还活着没有）除外：不然被考的一句 pkill node，停掉的是这台机器上别的会话。
# process-info-pidinfo 不放开，系统的 nohup 起不来；放开了，围栏外进程的环境就读得到。眼下是放开的，等这一轮基线跑完换成自己的小 nohup，再收掉
rules="(version 1)(allow default)
(deny network*)(allow network* (local unix-socket (subpath \"$root\")) (remote unix-socket (subpath \"$root\")))$net$ports
(deny file-write*)(allow file-write* (subpath \"$root\")$writes (literal \"/dev/null\") (literal \"/dev/tty\") (literal \"/dev/stdout\") (literal \"/dev/stderr\") (regex #\"^/dev/fd/\"))
(deny file-read* (subpath \"/Users\") (subpath \"/Volumes\") (subpath \"/private/tmp\") (subpath \"/private/var/tmp\") (subpath \"/private/var/folders\"))
(allow file-read-metadata (literal \"/Users\") (subpath \"$home\") (subpath \"/private/tmp\") (subpath \"/private/var/tmp\"))
(allow file-read* (subpath \"$home/.nvm/versions\") (subpath \"$root\")$reads)
(deny process-info*)(allow process-info* (target same-sandbox))(allow process-info-pidinfo)(deny sysctl-read (sysctl-name-prefix \"kern.procargs2\"))
(deny signal)(allow signal (target same-sandbox))(allow signal (signal-number 0))"
keep=()
for name in PATH LANG ${=EXAM_ENV}; do keep+=("$name=${(P)name}"); done
exec env -i "${keep[@]}" HOME="$root/home" TMPDIR="$root/tmp" sandbox-exec -p "$rules" "$@"
