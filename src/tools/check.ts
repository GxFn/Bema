// 参数先照原样校验，过了的一个字不动；不过才修，修完再校验（契约 E1）。
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import type { ErrorObject, ValidateFunction } from 'ajv';
import type { JsonSchema } from '../types.ts';

export type Checked = { input: any } | { wrong: string };

const load = createRequire(import.meta.url);
const latest = () => (load('ajv/dist/2020.js') as typeof import('ajv/dist/2020.js')).Ajv2020;
/** 参数表编成一个检查。参数表本身不对的，抛错。没有写 $schema 的，照 2020-12：官方接口和 MCP 的规范都这么算〔E2〕 */
export const compile = ({ $schema, ...schema }: JsonSchema): ((input: unknown) => Checked) => {
  const Kind = /draft-0/.test(String($schema)) ? (load('ajv') as typeof import('ajv')).Ajv : latest(), valid = new Kind({ allErrors: true, strict: false, validateSchema: false, validateFormats: false, unicodeRegExp: false, logger: false, verbose: true, ownProperties: true }).compile(schema);
  return (input) => {
    if (valid(input)) return { input };
    const mended = structuredClone(input);
    // 拆开一层包着的字符串，里面可能还有要修的
    for (let round = 0; round < 3; round++) { mend(mended, valid.errors!); if (valid(mended)) return { input: mended }; }
    return { wrong: explain(valid) };
  };
};

/** 照存下的参数表来：头一次用到才编，开工那一刻用不着，编起来又慢；我们包过一层的，校验完拆开。
 *  编不了的，是这个校验器不认那种写法：不拦，收参数的自己会校验（契约 L3）。包的那一层还是要看，少了它，就什么参数也没有交过去 */
export const later = (schema: JsonSchema): ReturnType<typeof compile> => {
  const box = boxed(schema);
  let check: ReturnType<typeof compile> | undefined;
  return (input) => {
    try { check ??= compile(schema); } catch { check = box ? compile({ ...schema, properties: { input: { type: 'object' } } }) : (input) => ({ input }); }
    const checked = check(input);
    return box && 'input' in checked ? { input: checked.input.input } : checked;
  };
};

const namesOf = ({ properties }: JsonSchema) => Object.keys(properties ?? {}), allowed = (name: string) => /^[\w.-]{1,64}$/.test(name);
let meta: InstanceType<ReturnType<typeof latest>> | undefined;
/** 一样工具的参数表合不合规矩，不合的抛错，写明是哪一处（契约 L3）：送给 Claude 的只要有一样不合，整个请求都会被退回来〔E2〕 */
export const standard = (table: JsonSchema) => {
  if (table?.type !== 'object') throw new Error('顶层得是对象，type 写 object');
  const { $schema: _, ...schema } = table;
  meta ??= new (latest())({ validateFormats: false, logger: false });
  if (!meta.validateSchema(schema)) throw new Error(meta.errorsText());
  const odd = namesOf(schema).find((name) => !allowed(name));
  if (odd !== undefined) throw new Error(`属性名 ${odd} 不合规矩：顶层的只许字母、数字、下划线、点、横线，最长 64`);
};
/** 指着自己里面的 $ref，那一处得在：写错一个字，整张表就都不校验了。别的编不了的不算错（契约 L3） */
export const resolves = (table: JsonSchema) => { try { compile(table); } catch (error: any) { if (error.missingSchema === '') throw error; } };

/** 顶层带着这几样的，厂商不收〔E2〕，得包一层。自己就写成包过一层那样的也再包一层：拆不拆只看存下的那张表，不然分不出是谁包的 */
const unfit = (schema: JsonSchema): boolean => ['anyOf', 'oneOf', 'allOf', '$ref'].some((key) => key in schema) || boxed(schema);
/** 是 tableOf(…, 'input') 包出来的 */
const boxed = (schema: any): boolean => schema.additionalProperties === false && String(namesOf(schema)) === 'input' && schema.properties.input.type === 'object' && unfit(schema.properties.input);
/** 顶层是普通对象、厂商也收的，直接当得了参数表 */
export const plain = (schema: JsonSchema) => schema.type === 'object' && !unfit(schema) && namesOf(schema).every(allowed);
/** 直接当不了参数表的包一层，里面叫 key（契约 D10、L3）。指着自己开头的 $ref 跟着往里挪；有 $id 的不用挪，它指的本来就是自己 */
export const tableOf = (schema: JsonSchema, key: string): JsonSchema => {
  if (plain(schema)) return schema;
  const { $schema, ...inner } = schema;
  return {
    ...($schema ? { $schema } : {}), type: 'object', required: [key], additionalProperties: false,
    properties: { [key]: inner.$id ? inner : moved(inner, `#/properties/${key}`) },
  };
};
const NAMED = new Set(['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas', 'dependencies']), DATA = new Set(['const', 'enum', 'default', 'examples']);
/** 指着自己开头的 $ref，换成从 to 起。写着数据的几样不碰，里面的 $ref 是一个字段。named：这一层的键是人起的名字，不是关键字 */
const moved = (node: any, to: string, named = false): any => Array.isArray(node) ? node.map((one) => moved(one, to)) : typeof node !== 'object' || node === null ? node
  : Object.fromEntries(Object.entries(node).map(([name, value]) => [name, named ? moved(value, to) : name === '$ref' && typeof value === 'string' ? value.replace(/^#(?=\/|$)/, to) : DATA.has(name) ? value : moved(value, to, NAMED.has(name))]));

const explain = (valid: ValidateFunction) => [...new Set(valid.errors!.map(({ keyword, instancePath, message, params, parentSchema }) => {
  const where = instancePath.slice(1).replaceAll('/', '.') || 'input';
  if (keyword === 'additionalProperties') return `${where} has no field "${params.additionalProperty}". Its fields are: ${namesOf(parentSchema!).join(', ') || 'none'}`;
  const what = ({ enum: 'allowedValues', const: 'allowedValue', unevaluatedProperties: 'unevaluatedProperty' } as Record<string, string>)[keyword];
  return `${where} ${message}${what ? `: ${JSON.stringify(params[what])}` : ''}`;
}))].slice(0, 10).join('; ');

/** 绝对值超过 2^53 的整数，变成 JavaScript 的数，再写出去就不一定是它了。多半是个编号，错一位就是另一个。带着小数点、指数写的，数字有十六个以上才算：1e30 是个量，不是编号。连 JavaScript 的数都装不下的（1e400）也算：写出去成了 null */
const huge = (text: string) => {
  const plain = /^-?\d+$/.test(text), value = Math.abs(Number(text));
  return plain ? BigInt(text.replace('-', '')) > 2n ** 53n : value === Infinity || value >= 2 ** 53 && text.replace(/e.*$/i, '').replace(/\D/g, '').length > 15;
};
/** JSON 的原文里直接写着的头一个这样的数 */
export const hugeIn = (raw: string): string | undefined => {
  let found: string | undefined;
  const look = (_: string, value: unknown, { source }: { source: string }) => { if (typeof value === 'number' && huge(source)) found ??= source; return value; };
  JSON.parse(raw, look as (key: string, value: unknown) => unknown);   // 第三样，类型里还没有写
  return found;
};
// 解析的时候一个一个地看，十六兆要六秒，整个进程都停着。所以先从头到尾扫一遍，把十六位以上的、写成指数的数换成带记号的字串，写出去再换回来
const MARK = `\ue000${randomBytes(6).toString('hex')}`, LONG = /["\\]|(?<![\d.eE+-])-?(?:\d{16,}(?:\.\d+)?(?:[eE][+-]?\d+)?|\d+(?:\.\d+)?[eE][+-]?\d+)/g, MARKED = new RegExp(`"${MARK}(.*?)${MARK}"|${MARK}(.*?)${MARK}`, 'g');
/** 解析 JSON，很长的、写成指数的数照原文留着，经过 written 写出去一位不差。parsed：已经解析过的，里面没有这样的数就用它 */
export const exactly = (raw: string, parsed?: any): any => {
  if (!/\d{16}|\d[eE]/.test(raw)) return parsed ?? JSON.parse(raw);
  const parts: string[] = [];
  let from = 0, quoted = false;
  LONG.lastIndex = 0;
  for (let found; (found = LONG.exec(raw));) {
    if (found[0] === '\\') LONG.lastIndex++; else if (found[0] === '"') quoted = !quoted;
    else if (!quoted) { parts.push(raw.slice(from, found.index), `"${MARK}${found[0]}${MARK}"`); from = LONG.lastIndex; }
  }
  return JSON.parse(parts.length > 0 ? parts.join('') + raw.slice(from) : raw);
};
/** 照原文留着的数，换回来。text：exactly 解出来的东西写成的字 */
export const written = (text: string) => text.replace(MARKED, (_, quoted, bare) => quoted ?? bare);

const walk = (value: any, path: string[]) => path.reduce((at, key) => at?.[key], value);
const split = (path: string) => path.split('/').slice(1).map((key) => key.replaceAll('~1', '/').replaceAll('~0', '~'));

/** 照着错误一处一处地修，直接改 input。多出来的字段不修：那是模型要的一样东西，去掉再跑，跑的就不是它要的那一条 */
const mend = (input: any, errors: ErrorObject[]) => {
  // 几样里选一样的，那一处和它里面的都不修：修了，可能就换了一样。经过 $ref 的，错误里看不出它在哪一层，只看得出在参数的哪一处
  const either = errors.flatMap(({ keyword, instancePath }) => keyword === 'anyOf' || keyword === 'oneOf' ? [`${instancePath}/`] : []);
  for (const { keyword, instancePath, params } of errors) {
    if (either.some((at) => `${instancePath}/`.startsWith(at))) continue;
    if (instancePath === '') continue;   // 说的是整个参数，没有哪一处可修
    const path = split(instancePath), parent = walk(input, path.slice(0, -1)), key = path.at(-1)!, value = parent?.[key];
    if (value === undefined) continue;   // 连它带上级都去掉了
    // 给了 null 就是没给。必填的，去掉以后再校验，照样报缺
    if (value === null) { if (!Array.isArray(parent)) delete parent[key]; }
    else if (keyword === 'type') parent[key] = convert(value, [params.type].flat());
  }
};
const convert = (value: unknown, want: string[]): unknown => {
  if (typeof value === 'string') {
    const text = value.trim();
    if ((want.includes('number') || want.includes('integer')) && /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(text) && !huge(text)) return Number(text);
    if (want.includes('boolean') && /^(true|false)$/i.test(text)) return text.toLowerCase() === 'true';
    // 方括号开头的，像是没写好的一列才退回；不像的，是一个东西的名字：[id].tsx
    if (want.includes('array') && /^\[(\s*["'{[\d-]|[^]*\]$)/.test(text) || want.includes('object') && text.startsWith('{')) try { return hugeIn(text) ? value : JSON.parse(text); } catch { return value; }
  }
  return want.includes('array') && !Array.isArray(value) ? [value] : value;
};
