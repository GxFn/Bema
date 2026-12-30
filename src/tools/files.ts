// 读、改、写文件（契约 E5 到 E10）。比对和落盘在一次同步的调用里做完，中间插不进别的。
import { isUtf8 } from 'node:buffer';
import type { Stats } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { REMOVED, type Tool } from '../types.ts';
import { list, load, replace, statOf, type Place } from '../place/index.ts';
import { benchOf, hashOf, seenOf, touch } from './bench.ts';

const LINES = 2000, BYTES = 50 * 1024, WIDE = 2000, HUGE = 64 * 1024 * 1024, NEAR = 4000;
const path = { type: 'string', minLength: 1 };
const tool = (name: string, description: string, properties: Record<string, unknown>, required: string[]) => ({ name, description, input: { type: 'object', required, additionalProperties: false, properties: { path, ...properties } } });
const count = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;

const regular = (place: Place, file: string, given: string): Stats => {
  const stat = statOf(file);
  if (!stat) { const like = similar(place, file); throw new Error(`there is no file ${given}.${like.length ? ` Closest names: ${like.join(', ')}` : ''}`); }
  if (!stat.isFile()) throw new Error(`${given} is ${stat.isDirectory() ? 'a directory' : 'not a regular file'}`);
  if (stat.size > HUGE) throw new Error(`${given} is ${stat.size} bytes, too big for this tool. Use shell`);
  return stat;
};
const binary = (data: Buffer) => data.subarray(0, 8000).includes(0);
/** 从 at 起，不超过 most 个字的那一段到哪里为止。不切在一个字中间；坏的字节，一个算一个字 */
const reach = (data: Buffer, at: number, end: number, most: number) => {
  for (let taken = 0; at < end;) {
    const lead = data[at]!, size = lead < 0xc2 || lead > 0xf4 ? 1 : lead < 0xe0 ? 2 : lead < 0xf0 ? 3 : 4;
    const whole = at + size <= end && data.subarray(at + 1, at + size).every((byte) => (byte & 0xc0) === 0x80);
    taken += whole && size === 4 ? 2 : 1;
    if (taken > most) break;
    at += whole ? size : 1;
  }
  return at;
};
const quoted = (file: string) => `'${file.replaceAll("'", `'\\''`)}'`;

/** 两段字有多像：相邻两个字的重合，0 到 1 */
const pairs = (text: string) => { const found = new Map<string, number>(); for (let i = 0; i < text.length - 1; i++) { const pair = text.slice(i, i + 2); found.set(pair, (found.get(pair) ?? 0) + 1); } return found; };
const alike = (one: string, other: string, known = pairs(one)) => {
  if (one === other) return 1;
  let both = 0;
  for (const [pair, times] of pairs(other)) both += Math.min(times, known.get(pair) ?? 0);
  return 2 * both / Math.max(1, one.length + other.length - 2);
};
/** 没有这个文件：工作目录里名字最像的三个 */
const similar = (place: Place, file: string): string[] => {
  const wanted = relative(place.cwd, file), names: string[] = [], queue = [place.cwd];
  for (let dir = queue.shift(); dir !== undefined && names.length < 20_000; dir = queue.shift()) {
    if (place.hides(dir)) continue;
    let entries; try { entries = list(dir); } catch { continue; }
    for (const entry of entries) {
      if (entry.isDirectory()) { if (!/^(\.git|node_modules)$/.test(entry.name)) queue.push(join(dir, entry.name)); } else names.push(relative(place.cwd, join(dir, entry.name)));
    }
  }
  const [name, whole] = [basename(wanted).toLowerCase(), wanted.toLowerCase()];
  return names.map((one) => ({ one, score: alike(name, basename(one).toLowerCase()) * 2 + alike(whole, one.toLowerCase()) })).filter(({ score }) => score > 1).sort((a, b) => b.score - a.score).slice(0, 3).map(({ one }) => one);
};

export const read: Tool = {
  ...tool('read', 'Read a text file, or list a directory. At most 2,000 lines or 50 KB at a time; the end of the result says where to go on.', {
    from: { type: 'integer', minimum: 1, description: 'First line, 1 if not given.' }, lines: { type: 'integer', minimum: 1, description: 'How many lines.' },
  }, ['path']),
  readOnly: true, repeatable: true, limit: 65_000,
  run(input: { path: string; from?: number; lines?: number }, context) {
    const bench = benchOf(context), file = bench.place.toRead(input.path, 'read'), from = input.from ?? 1, most = Math.min(input.lines ?? LINES, LINES);
    if (statOf(file)?.isDirectory()) {
      const names = list(file).map((entry) => entry.name + (entry.isDirectory() ? '/' : '')).sort();
      let to = from - 1;
      for (let taken = 0; to < Math.min(names.length, from - 1 + most) && (taken += Buffer.byteLength(names[to]!) + 1) <= BYTES + 1;) to++;
      const shown = names.slice(from - 1, to);
      if (from > 1 && shown.length === 0) throw new Error(`${input.path} has only ${names.length} entries`);
      return `${shown.join('\n')}\n[${names.length} in all${to < names.length ? `, ${from}-${to} shown. Go on with from: ${to + 1}` : ''}]`;
    }
    const { size } = regular(bench.place, file, input.path), data = load(file), shown: string[] = [];
    let line = 0, last = 0, taken = 0, crlf = false;
    if (!binary(data)) for (let at = 0; at < data.length;) {
      const next = data.indexOf(10, at), end = next < 0 ? data.length : next;
      line++;
      if (line >= from && line < from + most && (last === 0 || last === line - 1)) {
        let stop = reach(data, at, end, WIDE);
        // 先抹，再看结尾像不像半把钥匙：反过来，正好截在一把的末尾、它头尾又是同一个字的，会被当成下一把的开头退掉一个字，前面的就认不出来了
        if (stop < end) { const text = bench.scrub.redact(data.toString('utf8', at, stop)); stop -= Buffer.byteLength(text.slice(text.length - bench.scrub.held(text))); }
        if (last === 0 || taken + stop - at <= BYTES) {
          last = line;
          taken += stop - at + 1;
          crlf ||= data[end - 1] === 13;
          shown.push(data.toString('utf8', at, stop).replace(/\r$/, ''));
          if (stop < end) shown.push(`[line ${line} is ${end - at} bytes long and cut here. For more: tail -c +${stop + 1} ${quoted(file)} | head -c ${WIDE}]`);
        }
      }
      at = end + 1;
    }
    if (line > 0 && last === 0) throw new Error(`${input.path} has only ${count(line, 'line')}`);
    if (line === 0 && size > 0) return `[binary file, ${size} bytes]`;
    const text = shown.join('\n'), whole = isUtf8(data);
    // 给出去的不是原样，不算读过（契约 E7）：它照着看到的写回去，文件就坏了
    if (whole && bench.scrub.redact(text) === text) touch(bench, file, hashOf(data), true);
    if (size === 0) return '[empty file]';
    const notes = [last < line ? `lines ${from}-${last} of ${line}. Go on with from: ${last + 1}` : from > 1 ? `lines ${from}-${last} of ${line}, end of file` : `end of file, ${count(line, 'line')}`, ...(whole ? [] : ['not valid UTF-8: what cannot be decoded is shown as \ufffd']), ...(crlf ? ['lines end in CRLF'] : []), ...(last === line && data.at(-1) !== 10 ? ['no newline at the end'] : [])];
    return `${text}\n[${notes.join('; ')}]`;
  },
};

/** 不管行尾空白、换行符、弯直引号、横线、特殊空格的差别。from：每一行原来从哪起；kept：去掉行尾以后从哪起。几十兆的也要找，一个字一个字地记，地方不够 */
const loose = (text: string) => {
  const same = text.replace(/[‘’‚‛′]/g, "'").replace(/[“”„‟″]/g, '"').replace(/[‐‑‒–—―−]/g, '-').replace(/[\u00a0\u2002-\u200a\u202f\u205f\u3000]/g, ' '), lines = same.split('\n'), from: number[] = [], kept: number[] = [];
  let at = 0, now = 0;
  for (const [i, line] of lines.entries()) {
    const bare = lines[i] = line.trimEnd();
    from.push(at);
    kept.push(now);
    at += line.length + 1;
    now += bare.length + 1;
  }
  /** 去掉以后的第几个字，原来在哪。换行还是那个换行 */
  const was = (spot: number) => {
    let low = 0, high = kept.length - 1;
    while (low < high) { const mid = (low + high + 1) >> 1; if (kept[mid]! <= spot) low = mid; else high = mid - 1; }
    const into = spot - kept[low]!;
    return low + 1 < kept.length && into === kept[low + 1]! - kept[low]! - 1 ? from[low + 1]! - 1 : from[low]! + into;
  };
  return { text: lines.join('\n'), was };
};
const places = (text: string, wanted: string, step: number) => { const found: number[] = []; if (wanted) for (let at = text.indexOf(wanted); at >= 0; at = text.indexOf(wanted, at + step)) found.push(at); return found; };
/** 头尾没改的整行不碰，只换中间那几行（契约 E6）：松着找到的，上下文行和文件里的不一定一字不差。
 *  停在行尾的，连着后面的空白和换行，两边都当成整行来比：在一行后面加几行的，那一行不算改过 */
const narrow = (text: string, { from, to }: { from: number; to: number }, old: string, fresh: string) => {
  const rest = /[^\S\r\n]*\r?\n/y;
  rest.lastIndex = to;
  const ends = rest.test(text), split = (all: string) => `${all}${ends ? '\n' : ''}`.split(/(?<=\n)/), was = split(old), now = split(fresh);
  let head = 0, tail = 0;
  while (head < was.length && head < now.length && was[head] === now[head]) head++;
  while (tail < Math.min(was.length, now.length) - head && was.at(-1 - tail) === now.at(-1 - tail)) tail++;
  const after = (n: number) => { let at = from; while (n-- > 0) at = text.indexOf('\n', at) + 1; return at; };
  const changed = now.slice(head, now.length - tail).join('');
  // 最后一行自己改了的，只换找到的那一截，后面的空白和换行还是原来的
  if (ends && tail === 0 && head < was.length && head < now.length) return { from: after(head), to, fresh: changed.slice(0, -1) };
  return { from: after(head), to: ends || tail > 0 ? after(was.length - tail) : to, fresh: changed };
};
const lineAt = (text: string, at: number) => { let line = 1; for (let i = text.indexOf('\n'); i >= 0 && i < at; i = text.indexOf('\n', i + 1)) line++; return line; };
/** 找不到时，最像的那几行，照原文给。先拿最长的那一行去比，只有最像的二十处才整段比 */
const closest = (text: string, wanted: string) => {
  const lines = text.split(/\r?\n/), asked = wanted.replace(/^\n+|\n+$/g, '').split('\n'), want = asked.slice(0, 12).map((line) => line.trim()), known = want.map(pairs);
  if (lines.length > 20_000) return ' There are too many lines to look for the closest ones';
  const key = want.reduce((best, line, i) => line.length > want[best]!.length ? i : best, 0);
  // 长过四倍的，再像也不到四成，不去数：一行可能有几兆
  const like = (i: number, k: number) => { const line = lines[i + k]?.trim() ?? ''; return line.length > 4 * want[k]!.length ? 0 : alike(want[k]!, line, known[k]); };
  const near = lines.map((_, i) => ({ i, score: like(i, key) })).sort((a, b) => b.score - a.score).slice(0, 20);
  const [{ i: at, score }] = near.map(({ i }) => ({ i, score: want.reduce((sum, _, k) => sum + like(i, k), 0) })).sort((a, b) => b.score - a.score) as [{ i: number; score: number }];
  if (score / want.length < 0.4) return '';
  const found = lines.slice(at, at + asked.length).join('\n'), given = found.slice(0, NEAR);
  return ` The closest is at line ${at + 1}:\n${given}${given === found ? '' : `\n[cut here: read from line ${at + given.split('\n').length} for the rest]`}`;
};

export const edit: Tool = {
  ...tool('edit', 'Replace text in a file. Each `old` must be exactly what is in the file, indentation included, and must occur exactly once, or set `all`. Several edits are applied together, or none of them.', {
    edits: { type: 'array', minItems: 1, items: { type: 'object', required: ['old', 'new'], additionalProperties: false, properties: { old: { type: 'string' }, new: { type: 'string' }, all: { type: 'boolean', description: 'Replace every occurrence.' } } } },
  }, ['path', 'edits']),
  run({ path, edits }: { path: string; edits: { old: string; new: string; all?: boolean }[] }, context) {
    const bench = benchOf(context), file = bench.place.toWrite(path, 'edit'), { mode } = regular(bench.place, file, path), data = load(file);
    let text: string;
    try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data); } catch { throw new Error(`${path} is not valid UTF-8, so it was not changed. Use shell to change it in the encoding it is in`); }
    // 最后一行没有换行的，先补上，写的时候再去掉：每一行都一样地比
    const eol = /\r?\n/.exec(text)?.[0] ?? '\n', whole = text.endsWith('\n') ? text : text + eol;
    let bent: ReturnType<typeof loose> | undefined;
    const spots = edits.flatMap(({ old, new: fresh, all }, i) => {
      const which = edits.length > 1 ? `edit ${i + 1}: ` : '', none = '. Nothing was changed';
      if (old === '') throw new Error(`${which}\`old\` is empty${none}. To create or rewrite a file, use write`);
      if (old === fresh) throw new Error(`${which}\`old\` and \`new\` are the same${none}`);
      // 只许有一处的，叠着的也数出来
      const find = (within: string, wanted: string) => places(within, wanted, all ? wanted.length : 1);
      let found = find(text, old).map((from) => ({ from, to: from + old.length }));
      if (found.length === 0) {
        const { text: flat, was } = bent ??= loose(whole), span = (wanted: string) => (from: number) => ({ from: was(from), to: was(from + wanted.length - 1) + 1 });
        // old 最后那半行的尾部空白先留着找；找不到，再当成行尾空白去掉，那就得正好停在行尾
        const kept = loose(`${old}|`).text.slice(0, -1), bare = loose(old).text;
        found = find(flat, kept).map(span(kept));
        if (found.length === 0) found = find(flat, bare).filter((from) => (flat[from + bare.length] ?? '\n') === '\n').map(span(bare));
      }
      if (found.length === 0) {
        const why = old.includes(REMOVED) ? ` ${REMOVED} stands for a key that is never shown: leave it out of \`old\`.` : '';
        throw new Error(`${which}\`old\` is not in ${path}${none}.${why}${closest(bench.scrub.redact(text), old)}`);
      }
      if (found.length > 1 && !all) throw new Error(`${which}\`old\` occurs ${found.length} times in ${path}, at lines ${found.slice(0, 10).map(({ from }) => lineAt(text, from)).join(', ')}${none}. Add the lines around it, or set \`all\``);
      let line = -1;   // 眼下这一处，那一行的换行在哪。只往前走：一行几兆、换上万处的，回回从头找就没有完
      return found.map((spot) => {
        if (whole[spot.from] === '\n' && whole[spot.from - 1] === '\r') spot.from--;   // 它看不见 \r：从换行找起的，把前半个也带上
        if (line < spot.from) line = whole.indexOf('\n', spot.from);
        const part = narrow(whole, spot, old, fresh);
        // 换行跟着那个地方原来的走
        return { from: spot.from, to: Math.max(spot.to, part.to), part: whole[line - 1] === '\r' ? { ...part, fresh: part.fresh.replace(/(?<!\r)\n/g, '\r\n') } : part };
      });
    }).sort((a, b) => a.from - b.from);
    for (const [i, spot] of spots.entries()) if (i > 0 && spot.from < spots[i - 1]!.to) throw new Error(`two edits touch the same text near line ${lineAt(text, spot.from)}. Nothing was changed. Make them one edit`);
    let after = '', at = 0, line = 1;
    const grow = (piece: string) => { after += piece; for (let i = piece.indexOf('\n'); i >= 0; i = piece.indexOf('\n', i + 1)) line++; return line; };
    const lines = spots.map(({ part }) => { const here = grow(whole.slice(at, part.from)); grow(part.fresh); at = part.to; return here; });
    after += whole.slice(at);
    // 补上的那个换行去掉。最后一行自己也改了的，去掉的是现在那一行的
    if (whole !== text) after = at < whole.length ? after.slice(0, -eol.length) : after.replace(/\r?\n$/, '');
    if (after === text) throw new Error('these edits change nothing');
    replace(file, after, mode);
    touch(bench, file, hashOf(Buffer.from(after)));
    return `Edited ${path} at line${lines.length > 1 ? 's' : ''} ${lines.slice(0, 20).join(', ')}${lines.length > 20 ? ` and ${lines.length - 20} more places` : ''}.`;
  },
};

export const write: Tool = {
  ...tool('write', 'Create a file, or replace a whole file that you have read. Missing directories are created. To change a part of a file, use edit.', { content: { type: 'string' } }, ['path', 'content']),
  run({ path, content }: { path: string; content: string }, context) {
    const bench = benchOf(context), file = bench.place.toWrite(path, 'write'), old = statOf(file);
    if (old) {
      regular(bench.place, file, path);
      if (seenOf(bench, file) !== hashOf(load(file))) throw new Error(`${path} exists, and you have not read it as it is now. Read it first, then write. If read cannot show it as it is (binary, not UTF-8, a key left out), use edit, or delete it first`);
    }
    replace(file, content, old?.mode);
    touch(bench, file, hashOf(Buffer.from(content)));
    const size = `${path}, ${Buffer.byteLength(content)} bytes`, name = basename(file);
    return old ? `Replaced ${size} instead of ${old.size}.${name === basename(path) ? '' : ` That is ${name} on disk.`}` : `Created ${size}.`;
  },
};
