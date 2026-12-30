// 配置：厂商、模型、路由都是数据（契约 J1）。钥匙只有这个文件夹里的代码拿得到（契约 B8）。
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { Ajv, type ErrorObject } from 'ajv';
import { REMOVED, SECRET, UsageError, type Config, type Line, type Price, type Scrub, type Tokens } from '../types.ts';

const count = { type: 'integer', minimum: 1 }, money = { type: 'number', minimum: 0 }, text = { type: 'string', minLength: 1 };
const wait = { type: 'number', minimum: 0, maximum: 1_000_000 };   // 秒。再大，定时器就数不了了
const strict = (properties: Record<string, unknown>, ...required: string[]) => ({ type: 'object', properties, required, additionalProperties: false });
const map = (of: unknown) => ({ type: 'object', additionalProperties: of });
// 这张表是自己写的，不拿元模式去查它：每次开工少等几十毫秒
const valid = new Ajv({ allErrors: true, meta: false, validateSchema: false }).compile<Config>(strict({
  keys: text,
  vendors: map(strict({ url: text, key: text }, 'url', 'key')),
  models: map(strict({
    vendor: text, as: text, window: count, maxOutput: count, compactAt: count,
    usd: { type: 'array', minItems: 1, items: strict({ upTo: count, input: money, cacheRead: money, cacheWrite: money, output: money }, 'input', 'cacheRead', 'cacheWrite', 'output') },
  }, 'vendor', 'window', 'maxOutput', 'compactAt')),
  routes: map({ type: 'array', minItems: 1, items: strict({ model: text, effort: { enum: ['low', 'medium', 'high', 'xhigh', 'max'] } }, 'model', 'effort') }),
  patience: strict({ busy: wait, offline: wait, switchAfter: wait, silence: { type: 'number', minimum: 1, maximum: 300 } }),   // 静得再久，Node 的 fetch 自己先断了
  hide: { type: 'array', items: text },
}, 'vendors', 'models', 'routes'));

function raise(why: string): never { throw new UsageError(why); }

const inJson = (text: string) => JSON.stringify(text).slice(1, -1);
/** 抹这几把。太短的不抹：本机的假厂商常拿 none 一类的字当钥匙，抹了会把正常的输出弄花。带引号、反斜杠的，写成了 JSON 也认得，再套一层也认得：外来的一段字本来就是 JSON，我们写回去又套了一层。长的先抹：短的要是它的开头，先抹了就剩半截 */
const scrubOf = (keys: string[]): Scrub => {
  const all = [...new Set(keys.flatMap((key) => key.length >= 8 ? [key, inJson(key), inJson(inJson(key))] : []))].sort((a, b) => b.length - a.length);
  return {
    redact: (text) => all.reduce((left, key) => left.replaceAll(key, REMOVED), text),
    held: (text) => Math.max(0, ...all.map((key) => { let n = Math.min(key.length - 1, text.length); while (n > 0 && !text.endsWith(key.slice(0, n))) n--; return n; })),
  };
};

export type Model = Config['models'][string];
export interface Setup extends Scrub {
  model(name: string): Model;
  route(name: string): Line[];
  /** 往哪发、用哪把钥匙，没有钥匙的抛用法错；发给厂商的名字，它答的也得是这个（契约 J1、B7） */
  access(model: string): { url: string; key: string; name: string };
  patience: Required<NonNullable<Config['patience']>>;
  file: string | null;      // 配置从哪个文件读来
  keyFile: string | null;
  hide: string[];   // 使用者再藏的（契约 F3）
}

const KINDS: Record<string, string> = { integer: '一个整数', number: '一个数', string: '一段字', object: '一个对象', array: '一个数组' };
const explain = ({ keyword, instancePath, params, message }: ErrorObject) => {
  const what = keyword === 'required' ? `少了 ${params.missingProperty}` : keyword === 'additionalProperties' ? `不认得 ${params.additionalProperty}` : keyword === 'type' ? `要${KINDS[params.type]}`
    : keyword === 'enum' ? `只能是 ${params.allowedValues.join('、')}` : keyword === 'minLength' || keyword === 'minItems' ? '不能是空的' : params.comparison ? `要 ${params.comparison} ${params.limit}` : message;
  return `${instancePath.slice(1).replaceAll('/', '.') || '顶层'} ${what}`;
};
/** 名字是使用者写的：不能查到对象自带的 constructor 那一类上去 */
const pick = <T>(table: Record<string, T>, name: string): T | undefined => Object.hasOwn(table, name) ? table[name] : undefined;

/** 以 ~ 开头的展开。有 ~ 才问家在哪：HOME 没有设的，系统也可能查不到（契约 F5） */
export const home = (path: string) => path.replace(/^~(?=\/|$)/, () => {
  try { return homedir(); } catch { return raise(`找不到家目录，不知道 ${path} 在哪：HOME 没有设，系统也查不到当前用户。设好 HOME 再跑；或者写 --home <夹>，配置里的路也不用 ~ 开头`); }
});

export const loadConfig = (given: Config | string): Setup => {
  const file = typeof given === 'string' ? resolve(home(given)) : null;
  let config: unknown = given;
  if (file !== null) {
    try { config = JSON.parse(readFileSync(file, 'utf8')); } catch (error) { throw new UsageError(`配置文件 ${given} 读不出来：${(error as Error).message}`); }
  }
  if (!valid(config)) raise(`配置不对：${valid.errors!.map(explain).join('；')}`);
  const { vendors, models, routes, patience = {}, hide = [] } = config, loose = hide.find((path) => !/^(\/|~(\/|$))/.test(path));
  if (loose !== undefined) raise(`配置不对：hide 里要写绝对路径，或者 ~/ 开头的，写的是 ${loose}`);
  for (const [name, { url }] of Object.entries(vendors)) if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol)) raise(`配置不对：厂商 ${name} 的地址要是 http:// 或 https:// 开头的一个网址，写的是 ${url}`);
  for (const [name, { url }] of Object.entries(vendors)) if (new URL(url).username || new URL(url).password) raise(`配置不对：厂商 ${name} 的地址里带着用户名和密码，这样的地址 fetch 不收。钥匙写在 key 说的那个地方`);
  for (const [name, { vendor, usd = [] }] of Object.entries(models)) {
    if (!pick(vendors, vendor)) raise(`配置不对：模型 ${name} 的厂商 ${vendor} 没有写`);
    if (usd.slice(1).some(({ upTo = Infinity }, i) => !(upTo > (usd[i]!.upTo ?? Infinity)))) raise(`配置不对：模型 ${name} 的价，分档要从小到大，只有最后一档可以不写 upTo`);
  }
  for (const [name, lines] of Object.entries(routes)) for (const { model } of lines) if (!pick(models, model)) raise(`配置不对：路由 ${name} 用了没有写的模型 ${model}`);

  const keyFile = config.keys ? home(config.keys) : null;
  let filed: NodeJS.Dict<string> = {};
  if (keyFile && existsSync(keyFile)) try { filed = parseEnv(readFileSync(keyFile, 'utf8')); } catch (error) { raise(`钥匙文件 ${config.keys} 读不了：${(error as Error).message}`); }
  const keys = Object.fromEntries(Object.values(vendors).map(({ key }) => [key, process.env[key] || filed[key]]));
  return {
    // 要抹的：用着的，和钥匙文件里名字像钥匙的每一个。没有用到的、被环境变量盖住的旧值，命令不围的时候也读得到
    ...scrubOf([...Object.values(keys), ...Object.entries(filed).flatMap(([name, value]) => SECRET.test(name) ? [value] : [])].filter((key) => key !== undefined)),
    model: (name) => pick(models, name) ?? raise(`配置里没有模型 ${name}`),
    route: (name) => pick(routes, name) ?? raise(`配置里没有路由 ${name}`),
    access: (name) => {
      const { vendor, as = name } = models[name]!, { url, key } = vendors[vendor]!, none = `环境变量里没有，${keyFile ? `${config.keys} 里也没有` : '配置里也没有写 keys'}`;
      // 有人把钥匙本身写在了这里：不是平常那种全大写的名字，就不印出来
      const value = keys[key] || raise(/^[A-Z][A-Z0-9_]*$/.test(key) ? `没有找到钥匙 ${key}：${none}` : `没有找到厂商 ${vendor} 的钥匙：key 写的那个名字，${none}。那里写的是钥匙叫什么名字，例如 DEEPSEEK_API_KEY，不是钥匙本身`);
      if (!/^[\x21-\x7e]+$/.test(value)) raise(`钥匙 ${key} 里有放不进请求头的字：看看是不是多粘了引号、空格或者换行`);
      return { url, key: value, name: as };
    },
    patience: { busy: patience.busy ?? 1800, offline: patience.offline ?? 3600, switchAfter: patience.switchAfter ?? 120, silence: patience.silence ?? 300 },
    file, keyFile, hide: hide.map(home),
  };
};

/** 按整个输入的长短分档，算成美元。没有价的算零：设了钱的上限就不许用它（契约 G5） */
export const price = (model: Model, tokens: Tokens): number => {
  const tier = tierOf(model, tokens.input + tokens.cacheRead + tokens.cacheWrite);
  return tier ? (tokens.input * tier.input + tokens.cacheRead * tier.cacheRead + tokens.cacheWrite * tier.cacheWrite + tokens.output * tier.output) / 1e6 : 0;
};
export const tierOf = (model: Model, input: number): Price | undefined => model.usd?.find((tier) => tier.upTo === undefined || input <= tier.upTo) ?? model.usd?.at(-1);
