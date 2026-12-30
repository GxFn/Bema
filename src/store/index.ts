// 数据夹：一个 SQLite 库，同一台机器上几个进程可以一起用（契约 A）。会话里发生的每件事追加一行，别的都从它算出来。
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync, type SQLTagStore } from 'node:sqlite';
import { clock } from '../native.ts';
import { UsageError, type Entry, type Fact, type Named, type Note, type Tokens, type ToolSpec } from '../types.ts';
import { holdLock, isHeld, pidOf } from './lock.ts';
import { rank } from './notes.ts';

const VERSION = 3;
const fixed = (name: string, when: string) => `create trigger ${name} ${when} begin select raise(abort, '流水只追加，写下的不改（${name}）'); end;`;
const SCHEMA = `
create table sessions (
  id text primary key, parent text, grp text, at integer not null,
  spec text not null,      -- 开会话时定下的一切
  opening text,            -- 开场白、工具表、放进去的记忆。拼好以后补一次
  holder text,             -- 哪把锁在跑它，空着就是没在跑
  beat integer,            -- 在跑的时候隔一会儿记一次，那只睡着就不走的钟：被强杀了，才知道最后一条流水以后又跑了多久
  lost integer not null default 0   -- 几次强杀，流水里看不出的那几段一共多少毫秒
) strict;
create index sessions_parent on sessions (parent);
${fixed('sessions_fixed', 'before update of id, parent, grp, at, spec on sessions')}
${fixed('sessions_opened', 'before update of opening on sessions when old.opening is not null')}
${fixed('sessions_kept', 'before delete on sessions')}
create table entries (
  id integer primary key autoincrement, session text not null references sessions (id), at integer not null,
  awake integer not null,  -- 机器睡着就不走的那只钟，算跑了多久用它
  kind text not null, data text not null
) strict;
create index entries_session on entries (session, id);
${fixed('entries_fixed', 'before update on entries')}
${fixed('entries_kept', 'before delete on entries')}
create table calls (
  id integer primary key autoincrement, session text not null references sessions (id), root text not null, grp text, at integer not null, holder text not null,
  model text not null, purpose text not null,
  likely real not null, worst real not null,   -- 占了多少：会话那一层照多半要花的，一批那一层照最坏的
  settled integer, usd real, estimated integer, input integer, cache_read integer, cache_write integer, output integer, error text
) strict;
create index calls_root on calls (root);
create index calls_group on calls (grp);
create index calls_open on calls (holder) where settled is null;
${fixed('calls_fixed', 'before update on calls when old.settled is not null')}
${fixed('calls_kept', 'before delete on calls')}
create table groups (     -- 一批的上限：改一次记一行，从几改到几，最后一行就是眼下的（契约 G1）。entry：改的时候流水写到第几条，分先后靠它，不靠会往回拨的钟
  id integer primary key autoincrement, grp text not null, entry integer not null, session text not null references sessions (id), was real, usd real not null
) strict;
create index groups_grp on groups (grp);
${fixed('groups_fixed', 'before update on groups')}
${fixed('groups_kept', 'before delete on groups')}
create table inbox (id integer primary key autoincrement, session text not null references sessions (id), at integer not null, kind text not null, text text not null) strict;
create table processes (
  pid integer not null, started real not null, session text not null, holder text not null, job integer not null, call text not null, command text not null,   -- holder 空着：停完了，只等告诉模型
  exited integer not null default 0,   -- 1：命令自己怎么样了，告诉过模型了，只剩还没走的；2：还没走的也不用再说
  met text,                -- 去停的时候看见的：running、left、none。留着，好告诉模型
  primary key (pid, started, session)     -- 听日志的那个，几个会话共用
) strict;
create table notes (
  id integer primary key autoincrement, at integer not null, text text not null, whenof text not null, scope text not null, session text,
  used integer not null default 0, helped integer not null default 0, wrong integer not null default 0,
  unique (scope, text)     -- 一字不差的就是同一条：错过的那条，再记一遍也不会活过来
) strict;
pragma user_version = ${VERSION};
`;

export interface Opening { system: string; tools: ToolSpec[]; notes: number[]; lent: Named[] }
export interface Row { id: string; parent: string | null; group: string | null; at: number; spec: any; opening: Opening | null; holder: string | null }
interface Spent { usd: number; estimated: boolean; tokens: Tokens; error?: string }
interface Left { pid: number; started: number; session: string; job: number; call: string; command: string; exited: number; met: string | null }

export class Store {
  readonly home: string;
  readonly lock: string;
  private readonly db: DatabaseSync;
  private readonly sql: SQLTagStore;
  private readonly locks: string;
  private readonly release: () => void;
  /** 这个进程里真在跑的会话、真在路上的调用。库写不进去过，留在库里的占着不算数（契约 A8、G4） */
  readonly ours = new Set<string>();
  private readonly flight = new Set<number>();

  /** make：没有就建。只看不跑的不建：夹名打错了，别悄悄多出一个空的来 */
  constructor(home: string, make: boolean) {
    this.home = home;
    this.locks = join(home, 'locks');
    const file = join(home, 'bema.sqlite');
    if (!make && !existsSync(file)) throw new UsageError(`${home} 里没有会话`);
    try {
      mkdirSync(this.locks, { recursive: true, mode: 0o700 });
      // 不用 WAL：宿主把数据夹拷一份，别的进程再开关一次，以后写的就进了一个已经删掉的文件，别人再也看不到
      this.db = new DatabaseSync(file, { timeout: 30_000 });
      this.db.exec('pragma secure_delete = on');   // 送来的话收走就删，里面可能有钥匙：字也从文件里抹掉（契约 B8）
      this.sql = this.db.createTagStore();
      this.tx(() => {
        const { user_version: found } = this.db.prepare('pragma user_version').get() as { user_version: number };
        if (found === 0) { chmodSync(file, 0o600); this.db.exec(SCHEMA); }   // 里面是说过的话和命令的输出：同一台机器上别的使用者读不到
        else if (found !== VERSION) throw new Error(`它是别的版本写的（${found}，这里要 ${VERSION}），换一个`);
      });
      ({ id: this.lock, release: this.release } = holdLock(this.locks));
    } catch (error) { throw new UsageError(`数据夹 ${home} 打不开：${((error as Error).cause as Error ?? error).message}`); }
  }

  close() { if (this.db.isOpen) { this.db.close(); this.release(); } }

  /** 一个事务里做完。已经在里面的，并进去 */
  tx<T>(work: () => T): T {
    if (this.db.isTransaction) return work();
    try {
      this.db.exec('begin immediate');
      const done = work();
      this.db.exec('commit');
      return done;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('rollback');
      if ((error as { code?: string }).code !== 'ERR_SQLITE_ERROR') throw error;
      throw new Error(`数据夹 ${this.home} 写不进去，是满了、没了，还是挪走了？${(error as Error).message}`, { cause: error });   // 契约 A8
    }
  }

  // ---- 会话 ----

  create(row: Pick<Row, 'id' | 'parent' | 'group' | 'spec'>) {
    this.sql.run`insert into sessions (id, parent, grp, at, spec) values (${row.id}, ${row.parent}, ${row.group}, ${Date.now()}, ${JSON.stringify(row.spec)})`;
  }
  session(id: string): Row | null {
    const row = this.sql.get`select id, parent, grp as "group", at, spec, opening, holder from sessions where id = ${id}` as any;
    return row ? { ...row, spec: JSON.parse(row.spec), opening: row.opening && JSON.parse(row.opening) } : null;
  }
  /** 已经有的、和它只差大小写的会话号：文件名不分大小写，全文会写到一个夹里 */
  twin(id: string) { return this.sql.get`select id from sessions where id = ${id} collate nocase and id <> ${id}`?.id as string | undefined; }
  sessions(since = 0, group: string | null = null): string[] {
    return this.sql.all`select id from sessions where at >= ${since} and (${group} is null or grp = ${group}) order by at, id`.map((row) => row.id as string);
  }
  seal(id: string, opening: Opening) { this.sql.run`update sessions set opening = ${JSON.stringify(opening)} where id = ${id}`; }

  private busy(id: string, holder: string | null): holder is string { return holder !== null && (holder === this.lock ? this.ours.has(id) : isHeld(this.locks, holder)); }
  /** 占住位子。有别人在跑的，说出是谁（A6）。交回上一次是不是断在半路 */
  take(id: string): boolean {
    return this.tx(() => {
      const { holder, beat } = this.sql.get`select holder, beat from sessions where id = ${id}` as { holder: string | null; beat: number | null };
      if (this.busy(id, holder)) throw new UsageError(`会话 ${id} 正在跑，在进程 ${pidOf(holder)} 里`);
      // 位子没有还的，是断在半路：最后一条流水以后跑的那一段，补进去
      const { last } = this.sql.get`select awake as last from entries where session = ${id} or session in (select id from sessions where parent = ${id}) order by id desc limit 1` as { last: number } | undefined ?? { last: Infinity };
      this.sql.run`update sessions set holder = ${this.lock}, beat = null, lost = lost + ${holder === null || beat === null ? 0 : Math.max(0, beat - last)} where id = ${id}`;
      this.sql.run`delete from inbox where session = ${id} and kind = 'stop'`;   // 上一次没来得及看的叫停，不算数
      return holder !== null;
    });
  }
  free(id: string) { this.ours.delete(id); this.sql.run`update sessions set holder = null where id = ${id} and holder = ${this.lock}`; }
  /** 还在跑 */
  beat(id: string) { this.sql.run`update sessions set beat = ${Math.round(clock.awake())} where id = ${id} and holder = ${this.lock}`; }
  /** 跑到一半，主人没了的 */
  dropped(): string[] { return this.sql.all`select id, holder from sessions where holder is not null`.filter(({ id, holder }) => !this.busy(id as string, holder as string)).map(({ id }) => id as string); }
  /** 现在有没有人在跑它 */
  runs(id: string) { return this.busy(id, this.sql.get`select holder from sessions where id = ${id}`!.holder as string | null); }
  alive(lock: string) { return lock === this.lock || isHeld(this.locks, lock); }

  // ---- 流水 ----

  /** brief：不要工具的结果和各章的开头。库里大半是它们，列会话用不着 */
  entries(session: string, brief = false): Entry[] {
    return this.sql.all`select id, session, at, data from entries where session = ${session} and not (${brief ? 1 : 0} and kind in ('result', 'chapter')) order by id`.map(({ data, ...row }) => ({ ...row, ...JSON.parse(data as string) }));
  }
  add(session: string, fact: Fact): Entry {
    const at = Date.now();
    const id = this.tx(() => this.sql.run`insert into entries (session, at, awake, kind, data) values (${session}, ${at}, ${Math.round(clock.awake())}, ${fact.kind}, ${JSON.stringify(fact)})`.lastInsertRowid);
    return { id: Number(id), session, at, ...fact };
  }

  // ---- 叫模型：先写一行，收到以后补一次 ----

  /** tokens：估的，进程要是没了，就照这个和占住的钱结清（契约 B6、G4） */
  openCall(call: { session: string; root: string; group: string | null; model: string; purpose: string; likely: number; worst: number; tokens: Tokens }): number {
    const id = Number(this.sql.run`insert into calls (session, root, grp, at, holder, model, purpose, likely, worst, input, cache_read, cache_write, output)
      values (${call.session}, ${call.root}, ${call.group}, ${Date.now()}, ${this.lock}, ${call.model}, ${call.purpose}, ${call.likely}, ${call.worst},
        ${call.tokens.input}, ${call.tokens.cacheRead}, ${call.tokens.cacheWrite}, ${call.tokens.output})`.lastInsertRowid);
    this.flight.add(id);
    return id;
  }
  /** 回来了，不管记不记得成 */
  landed(id: number) { this.flight.delete(id); }
  settle(id: number, { usd, estimated, tokens, error }: Spent) {
    this.sql.run`update calls set settled = ${Date.now()}, usd = ${usd}, estimated = ${estimated ? 1 : 0}, input = ${tokens.input}, cache_read = ${tokens.cacheRead},
      cache_write = ${tokens.cacheWrite}, output = ${tokens.output}, error = ${error ?? null} where id = ${id}`;
  }
  /** 不知道花了多少的，照占住的数结清（契约 B6）。别的进程抢先结清了的，照它的 */
  abandon(id: number, why: string) { this.sql.run`update calls set settled = ${Date.now()}, usd = likely, estimated = 1, error = ${why} where id = ${id} and settled is null`; }
  /** 主人没了的调用，谁碰到谁结清（契约 G4） */
  sweep() {
    for (const { id, holder } of this.sql.all`select id, holder from calls where settled is null` as { id: number; holder: string }[]) {
      if (!this.alive(holder)) this.abandon(id, '叫它的进程没了');
      else if (holder === this.lock && !this.flight.has(id)) this.abandon(id, '答回来了，没能记进库');
    }
  }
  /** 一个会话连它派出去的，一共花了多少。until：流水的第几条；哪个会话在它以后又接着跑过的，从那时起的不算 */
  spent(id: string, until = Infinity): { usd: number; tokens: Tokens } {
    const { usd, ...tokens } = this.sql.get`select total(usd) as usd, total(input) as input, total(cache_read) as "cacheRead", total(cache_write) as "cacheWrite", total(output) as output
      from calls where root = coalesce((select parent from sessions where id = ${id}), ${id}) and ${id} in (root, session) and settled is not null
        and not exists (select 1 from entries where entries.session = calls.session and entries.id > ${until} and entries.at <= calls.at)` as unknown as Tokens & { usd: number };
    return { usd, tokens };
  }
  /** 会话那一层，在路上的：占着多少，有几笔 */
  flying(root: string) { return this.sql.get`select total(likely) as usd, count(*) as calls from calls where root = ${root} and settled is null` as { usd: number; calls: number }; }
  /** 一批那一层：花掉的加上在路上的，和在路上的有几笔。花了多少是估的，照占住的最坏的算：厂商没报全，估的可能少得多（契约 G2） */
  takenBy(group: string) { return this.sql.get`select total(iif(settled is null or estimated, worst, usd)) as usd, count(*) filter (where settled is null) as flying, total(usd) as spent from calls where grp = ${group}` as { usd: number; flying: number; spent: number }; }
  /** 一批的上限，没有人写过就是不设。before：流水写到这一条的时候的 */
  capOf(group: string | null = null, before = Infinity) { return this.sql.get`select usd from groups where grp = ${group} and entry < ${before} order by id desc limit 1`?.usd as number | undefined; }
  setCap(group: string | null = null, session: string, usd?: number) {
    const was = this.capOf(group);
    if (usd !== undefined && usd !== was) this.sql.run`insert into groups (grp, entry, session, was, usd) values (${group}, (select coalesce(max(id), 0) from entries), ${session}, ${was ?? null}, ${usd})`;
  }
  /** 派出去的，眼下有几个在跑 */
  running(parent: string) { return (this.sql.get`select count(*) as n from sessions where parent = ${parent} and holder = ${this.lock}` as { n: number }).n; }
  /** 一共跑了多少毫秒：一段一段加起来，每一段从开跑，到它自己或者它派出去的留下的最后一条，被强杀的那几段到最后一次记着还在跑为止。没在跑的空档、机器睡着的时间不算。until：只算到流水的第几条；被强杀的那几段不看它，收着场的，它以后没有断掉的 */
  ran(id: string, until = Infinity) {
    return (this.sql.get`select total(awake - before) + (select lost from sessions where id = ${id}) as ms from (select awake, iif(kind = 'resume', awake, lag(awake, 1, awake) over (order by id)) as before
      from entries where id <= ${until} and (session = ${id} or session in (select id from sessions where parent = ${id})))` as { ms: number }).ms;
  }
  /** 答过几轮，连派出去的。until：只算到流水的第几条 */
  turns(id: string, until = Infinity) { return (this.sql.get`select count(*) as n from entries where kind = 'reply' and id <= ${until} and (session = ${id} or session in (select id from sessions where parent = ${id}))` as { n: number }).n; }
  cost(since = 0, group: string | null = null) {
    this.sweep();
    return this.sql.all`select session, grp as "group", model, count(*) as calls, total(usd) as usd, total(input) as input, total(cache_read) as "cacheRead", total(cache_write) as "cacheWrite", total(output) as output
      from calls where settled is not null and at >= ${since} and (${group} is null or grp = ${group}) group by session, model order by min(id)`
      .map(({ session, group, model, calls, usd, ...tokens }) => ({ session, group, model, calls, usd, tokens })) as unknown as { session: string; group: string | null; model: string; calls: number; usd: number; tokens: Tokens }[];
  }

  // ---- 信箱：插话和叫停 ----

  /** 会话没在跑，或者已经收场，交回 false。看它在不在和写进去，在同一个事务里（契约 H1）。mine：位子是自己刚占的，不用看 */
  post(session: string, kind: 'say' | 'stop', text = '', mine = false): boolean {
    if (kind === 'say' && !text.trim()) throw new UsageError('要说的话是空的');
    return this.tx(() => {
      const row = this.sql.get`select holder, (select kind from entries where session = sessions.id order by id desc limit 1) as last from sessions where id = ${session}` as { holder: string | null; last: string } | undefined;
      if (!mine && (!row || row.last === 'end' || !this.busy(session, row.holder))) return false;
      this.sql.run`insert into inbox (session, at, kind, text) values (${session}, ${Date.now()}, ${kind}, ${text})`;
      return true;
    });
  }
  waiting(session: string, kind: 'say' | 'stop') { return (this.sql.get`select count(*) as n from inbox where session = ${session} and kind = ${kind}` as { n: number }).n; }
  /** 取走插话。和记进流水在同一个事务里 */
  collect(session: string): string[] {
    const rows = this.sql.all`select id, text from inbox where session = ${session} and kind = 'say' order by id`;
    for (const { id } of rows) this.sql.run`delete from inbox where id = ${id}`;
    return rows.map(({ text }) => text as string);
  }

  // ---- 记忆（契约 K） ----

  /** 记一条，已经有的交回原来那条 */
  note({ text, when, scope, session }: Pick<Note, 'text' | 'when' | 'scope' | 'session'>): Note {
    for (const [name, value] of Object.entries({ text, when, scope })) if (typeof value !== 'string' || !value.trim()) throw new UsageError(`记忆的 ${name} 是空的`);
    this.sql.run`insert into notes (at, text, whenof, scope, session) values (${Date.now()}, ${text}, ${when}, ${scope}, ${session ?? null}) on conflict do nothing`;
    return this.notes(scope).find((note) => note.text === text)!;
  }
  /** 这个范围里的，作废的也在内 */
  private notes(scope: string): Note[] {
    return this.sql.all`select id, at, text, whenof, scope, session, used, helped, wrong from notes where scope = ${scope}`.map(({ whenof, session, wrong, ...note }) => ({ ...note, when: whenof, ...(session === null ? {} : { session }), wrong: wrong === 1 }) as Note);
  }
  /** 连 general 一起找：跨项目用得上的放在那里 */
  find(query: string, scope: string, limit = 10): Note[] { return rank(query, [...new Set([scope, 'general'])].flatMap((one) => this.notes(one)).filter(({ wrong }) => !wrong)).slice(0, limit); }
  /** 成败由使用者的程序回填 */
  judge(id: number, what: 'used' | 'helped' | 'wrong') {
    if (this.sql.run`update notes set used = used + ${what === 'used' ? 1 : 0}, helped = helped + ${what === 'helped' ? 1 : 0}, wrong = max(wrong, ${what === 'wrong' ? 1 : 0}) where id = ${id}`.changes === 0) throw new UsageError(`没有第 ${id} 条记忆`);
  }

  // ---- 正在跑的命令 ----

  started({ pid, started, session, job, call, command }: Omit<Left, 'exited' | 'met'>) { this.sql.run`insert or replace into processes (pid, started, session, holder, job, call, command) values (${pid}, ${started}, ${session}, ${this.lock}, ${job}, ${call}, ${command})`; }
  /** 告诉过模型了，还有没走的。以前看见的不作数：去停的时候再看，只剩它留下的还值得说；whole：连留下的也不用说 */
  exited(session: string, pid: number, started: number, whole: boolean) { this.sql.run`update processes set exited = ${whole ? 2 : 1}, met = null where session = ${session} and pid = ${pid} and started = ${started}`; }
  gone(session: string, pid: number, started: number) { this.sql.run`delete from processes where session = ${session} and pid = ${pid} and started = ${started}`; }
  /** 主人没了的（契约 F7）。看过的也在内：看过、还没停完就断了的，下一个来清的接着停。停完了的不用再看 */
  left(): Left[] { return (this.sql.all`select * from processes where holder <> ''` as unknown as (Left & { holder: string })[]).filter(({ holder }) => !this.alive(holder)); }
  /** 去停以前看见的，头一个去看的说了算：几个人一起来清的，后到的看见的是别人停过的样子 */
  saw({ session, pid, started }: Pick<Left, 'session' | 'pid' | 'started'> & Partial<Left>, met: string) { this.sql.run`update processes set met = ${met} where session = ${session} and pid = ${pid} and started = ${started} and met is null and (exited = 0 or exited = 1 and ${met} = 'left')`; }
  /** 停完了。没什么好说的划掉；要告诉模型的留到接着跑的时候，不用再有人来看 */
  stopped(session: string, pid: number, started: number) {
    this.sql.run`delete from processes where session = ${session} and pid = ${pid} and started = ${started} and met is null`;
    this.sql.run`update processes set holder = '' where session = ${session} and pid = ${pid} and started = ${started}`;
  }
  /** 取走这个会话被清掉的。和告诉模型在同一个事务里 */
  lost(session: string): Left[] {
    const rows = this.sql.all`select * from processes where session = ${session} and met is not null order by job` as unknown as Left[];
    this.sql.run`delete from processes where session = ${session} and met is not null`;
    return rows;
  }
}
