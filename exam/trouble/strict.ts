// Messages 格式的规矩。DeepSeek 对不合规矩的请求很宽，Claude 会回 400，所以由假厂商照 Claude 的来查。
// 一个假厂商开一个。每收一次请求叫 check，交回毛病的清单，空的就是合规矩；连同一个 sent，答出去的那条回复交给它记着。
import { createHash } from 'node:crypto';
import { Ajv2020 } from 'ajv/dist/2020.js';

type Block = { type: string; [field: string]: any };
type Message = { role: string; content: string | Block[] };

/** 去掉缓存标记再比：标记可以挪，别的一个字不许动 */
const bare = (value: any): any => Array.isArray(value) ? value.map(bare) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'cache_control').map(([key, one]) => [key, bare(one)])) : value;
const print = (value: any) => createHash('sha256').update(JSON.stringify(bare(value)) ?? '').digest('base64');
const blocks = (message: Message | undefined): Block[] => typeof message?.content === 'string' ? [{ type: 'text', text: message.content }] : message?.content ?? [];
const thinks = (block: Block) => block.type === 'thinking' || block.type === 'redacted_thinking';

/** 一次请求里有什么，只留指纹。一块一块地记：接口会把连着的两条同一方的消息并成一条，所以在最后一条后面加一块，也是只往后加 */
interface Talk { system: string; tools: string; how: string; effort: string; said: string[] }
/** Claude 只查前两样和说过的话。how 它不管，是我们自己不许改：一改，缓存就白存了。力度另数：接着跑时许变一次（契约 H7） */
const names = { system: '开场白', tools: '工具表', how: '思考、tool_choice 或者 output_config 里力度以外的' };
/** 答某条回复的时候看到的是 before，现在它前面是 now：改了哪里。没改交回 null */
const changed = (before: Talk, now: Talk): string | null => {
  const at = before.said.findIndex((block, i) => block !== now.said[i]);
  if (at >= 0 || now.said.length !== before.said.length) return `同一章里改了说过的第 ${(at < 0 ? Math.min(now.said.length, before.said.length) : at) + 1} 块`;
  const keys = (['system', 'tools', 'how'] as const).filter((key) => before[key] !== now[key]);
  return keys.length ? `同一章里改了${keys.map((key) => names[key]).join('、')}` : null;
};
const nameless = /[^a-zA-Z0-9_-]/;
/** 一条回复送回来，思考带得对不对：对的交回 null。每一块思考管着它前面的一切，同一条里排在它前面的也算；思考只许从后面成段地不带，不许从中间挖〔E2〕。
 *  所以从头比到头一处和发出去时不一样的地方：那一处是思考，就是丢了、改了、挪了；从那一处起还带着思考，Claude 一样退回 */
const kept = (was: Block[], now: Block[]): string | null => {
  const at = was.findIndex((block, i) => print(block) !== print(now[i]));
  if (at >= 0 && thinks(was[at]!)) return '的思考和它发出去的不一样';
  return now.slice(at < 0 ? was.length : at).some(thinks) ? '里有块和发出去的不一样，后面还带着思考' : null;
};
/** 参数表合不合 JSON Schema 2020-12：接口的说明里写的是这一版。$schema 先拿掉再查，写着别的版本的这个校验器不认 */
const meta = new Ajv2020({ validateFormats: false, logger: false });
const field = /^[a-zA-Z0-9_.-]{1,64}$/;

export const openRules = () => {
  const replies = new Map<string, Block[][]>(); // 工具调用的号 → 带过它的那几条回复，发出去时的样子。模型会把用过的号再用一次，外壳得改名（契约 D5），对得上其中一条就行
  const made = new Map<string, Talk[]>();       // 一条回复的头一块思考 → 答它的时候看到的是什么。后面的思考可以不带，头一块在就认得出；几个会话的思考碰巧一样，对得上其中一次就行
  return {
    check: (body: any): { wrong: string[]; sent: (content: Block[]) => void } => {
      const wrong: string[] = [];
      const messages: Message[] = body.messages ?? [];
      if (messages[0]?.role !== 'user') wrong.push('第一条不是用户的话');
      if (messages.at(-1)?.role === 'assistant') wrong.push('以模型的话结尾');
      if (!body.max_tokens) wrong.push('没写 max_tokens');

      messages.forEach((message, at) => {
        const content = blocks(message);
        if (content.length === 0) wrong.push(`第 ${at} 条是空的`);
        if (content.some((block) => block.type === 'text' && !String(block.text ?? '').trim())) wrong.push(`第 ${at} 条里有空的文字块`);
        if (content.some((block) => thinks(block) && block.cache_control)) wrong.push(`第 ${at} 条的思考块上放了缓存标记`);
        const calls = content.filter((block) => block.type === 'tool_use');
        const back = blocks(messages[at + 1]).filter((block) => block.type === 'tool_result').map((block) => block.tool_use_id);
        if (message.role === 'assistant') {
          for (const call of calls) {
            const times = back.filter((id) => id === call.id).length;
            if (times !== 1) wrong.push(`调用 ${call.id} 有 ${times} 条结果，该恰好一条，紧跟在后面`);
            if (typeof call.input !== 'object' || call.input === null || Array.isArray(call.input)) wrong.push(`调用 ${call.id} 的参数不是对象`);
            if (!call.id || nameless.test(call.id)) wrong.push(`调用号不合规矩：${call.id}`);
            if (!call.name || call.name.length > 128 || nameless.test(call.name)) wrong.push(`调用 ${call.id} 的工具名不合规矩：${call.name}`);   // 推断：和工具表里的一样查
          }
          if (new Set(calls.map((call) => call.id)).size !== calls.length) wrong.push(`第 ${at} 条里调用重号`);
          const faults = (calls.map((call) => replies.get(call.id)).find(Boolean) ?? []).map((was) => kept(was, content));
          if (faults.length > 0 && !faults.includes(null)) wrong.push(`第 ${at} 条${faults[0]}`);
        } else {
          const results = content.findLastIndex((block) => block.type === 'tool_result'), other = content.findIndex((block) => block.type !== 'tool_result');
          if (results >= 0 && other >= 0 && other < results) wrong.push(`第 ${at} 条里，别的话排在了工具结果前面`);
          const asked = new Set(blocks(messages[at - 1]).filter((block) => block.type === 'tool_use').map((block) => block.id));
          for (const block of content) if (block.type === 'tool_result' && !asked.has(block.tool_use_id)) wrong.push(`结果 ${block.tool_use_id} 找不到它的调用`);
        }
      });

      const tools: any[] = body.tools ?? [];
      if (new Set(tools.map((tool) => tool.name)).size !== tools.length) wrong.push('工具重名');
      for (const tool of tools) {
        if (!tool.name || tool.name.length > 128 || nameless.test(tool.name)) wrong.push(`工具名不合规矩：${tool.name}`);
        const { $schema: _, ...schema } = tool.input_schema ?? {};
        if (schema.type !== 'object') wrong.push(`${tool.name} 的参数表顶层不是对象`);
        // 下面三条照公开的报错记录〔E2〕，没有对着真的接口试过：顶层不许 anyOf、oneOf、allOf；顶层的属性名只许字母、数字、下划线、点、横线，最长 64；参数表要合 JSON Schema 2020-12。哪一条不合，退回的都是整个请求
        if (['anyOf', 'oneOf', 'allOf'].some((word) => word in schema)) wrong.push(`${tool.name} 的参数表顶层有 anyOf、oneOf 或者 allOf`);
        const odd = Object.keys(schema.properties ?? {}).filter((name) => !field.test(name));
        if (odd.length > 0) wrong.push(`${tool.name} 的属性名不合规矩：${odd.join('、')}`);
        if (!meta.validateSchema(schema)) wrong.push(`${tool.name} 的参数表不合 JSON Schema 2020-12：${meta.errorsText()}`);
      }

      const marks = JSON.stringify(body).split('"cache_control"').length - 1;
      if (marks > 4) wrong.push(`放了 ${marks} 个缓存标记，最多四个`);

      let torn = false;
      JSON.stringify(body, (_, value) => { torn ||= typeof value === 'string' && !value.isWellFormed(); return value; });
      if (torn) wrong.push('有落单的半个字：不是合法的 JSON 文本');

      // 每一条带思考的回复，都拿它自己答的时候看到的来比。上一次请求是什么样不管：问了没人答成的那句话，换掉也行
      const { effort, ...output } = body.output_config ?? {};
      const now: Talk = { system: print(body.system), tools: print(body.tools), how: print([body.thinking, output, body.tool_choice]), effort: String(effort), said: [] };
      const changes = new Set<string>();
      // 这一章里力度变过几次。哪一次是接着跑，这里看不出，只数次数。一条回复对得上几次请求的，算变得最少的那一种
      let efforts: string[] | undefined, turns = 0;
      const seen = (these: string[]) => { const same = efforts?.filter((one) => these.includes(one)); if (same?.length === 0) turns++; efforts = same?.length ? same : these; };
      for (const message of messages) {
        const content = blocks(message), first = content.find(thinks);
        const asked = message.role === 'assistant' && first && made.get(print(first)), fit = asked && asked.filter((one) => !changed(one, now));
        if (fit && fit.length > 0) seen(fit.map((one) => one.effort)); else if (asked) changes.add(changed(asked[0]!, now)!);
        now.said.push(...content.map((block) => print([message.role, block])));
      }
      seen([now.effort]);
      wrong.push(...changes);
      if (turns > 1) wrong.push(`同一章里力度改了 ${turns} 次，只许一次`);

      const sent = (content: Block[]) => {
        const first = content.find(thinks);
        if (first) made.set(print(first), [...made.get(print(first)) ?? [], now]);
        for (const block of content) if (block.type === 'tool_use') replies.set(block.id, [...replies.get(block.id) ?? [], content]);
      };
      return { wrong, sent };
    },
  };
};

/** 缓存标记放对了没有：开场白的最后一块，最后一条用户消息的最后一块，恰好两个 */
export const marked = (body: any): boolean => {
  const last = (value: any) => Array.isArray(value) ? value.at(-1) : undefined;
  return Boolean(last(body.system)?.cache_control) && Boolean(last(body.messages?.at(-1)?.content)?.cache_control) && JSON.stringify(body).split('"cache_control"').length === 3;
};
