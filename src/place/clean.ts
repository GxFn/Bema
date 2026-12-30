// 命令吐出来的字节，变成干净的字（契约 E9、B8）：UTF-8 接着解，终端的控制符去掉，钥匙抹掉。切在两段中间的，尾巴留到下一段。
import { StringDecoder } from 'node:string_decoder';
import type { Scrub } from '../types.ts';

// 整个进程就这一条线，别的会话都在等：下面几样都只从头走到尾，不往回找。Node 自带的 stripVTControlCharacters 碰到一串没有完的 ESC ]，六十四 KB 要算好几秒
/** 终端的控制符，照标准（ECMA-48）的三种写法：带参数的；一长串的，到 BEL 或者 ST 为止；两三个字的 */
const CONTROL = /(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]|\x1b[\]PX^_][^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c)|\x1b[ -/]*[0-~]/g;
/** 结尾是半个控制符：后面还没来的才知道是什么 */
const TORN = /(?:\r|(?:\x1b\[|\x9b)[0-?]{0,300}[ -/]{0,9}|\x1b(?:[\]PX^_][^\x07\x1b\x9c]{0,300}\x1b?|[ -/]{0,9})?)$/;
/** 退格连同它退掉的那个字一起去掉：man 用“字、退格、字”当粗体。不退过行首 */
const erased = (text: string) => {
  const kept: string[] = [];
  for (const one of text) if (one !== '\b') kept.push(one); else if (kept.length > 0 && kept.at(-1) !== '\n') kept.pop();
  return kept.join('');
};
/** 前面留着的，接上新来的。退格只退得掉这里面的：交出去了的不往回改 */
const joined = (half: string, more: string) => {
  const out = half + more.replace(CONTROL, '').replace(/\r\n?/g, '\n');
  return (out.includes('\b') ? erased(out) : out).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, '');
};

/** 来一段交一段，只有结尾像半把钥匙的留着。不等了、交出去了的也记着：接上是整把钥匙的，余下的抹掉 */
export const cleaner = (scrub: Scrub) => {
  const decoder = new StringDecoder('utf8');
  let torn = '', half = '', gone = 0;   // gone：half 开头的几个字已经交出去了
  const out = (more: string, all = false): string => {
    // 先抹，再看结尾像不像半把钥匙：反过来，整把钥匙的最后一个字会被当成下一把的开头留住
    const text = scrub.redact(joined(half, more)), key = scrub.held(text);
    let from = 0;
    while (from < gone && text[from] === half[from]) from++;
    half = text.slice(text.length - key);
    const to = all ? text.length : Math.max(from, text.length - key);
    gone = Math.max(0, to - (text.length - key));
    return text.slice(from, to);
  };
  return {
    /** 又来了一段 */
    feed(chunk: Buffer) {
      const text = torn + decoder.write(chunk);
      torn = TORN.exec(text)?.[0] ?? '';
      return out(text.slice(0, text.length - torn.length));
    },
    /** 不等了，都交出来。后面还会来：切在两段中间的半个字、半个控制符接着留 */
    give: () => out('', true),
    /** 没有了 */
    end() { const text = torn + decoder.end(); torn = ''; return out(text, true); },
    /** 留着还没交的 */
    held: () => half.slice(gone),
  };
};
