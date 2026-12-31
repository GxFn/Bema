// 先占后花（契约 G）：叫模型之前占住钱，占不下就不叫。会话那一层照多半要花的占，一批那一层照最坏的。
import { setTimeout as sleep } from 'node:timers/promises';
import { sizeOf } from '../context/index.ts';
import type { Cause, Price } from '../types.ts';
import { tierOf, type Model } from '../vendor/index.ts';
import type { Live } from './live.ts';
import type { End } from './next.ts';

/** 最大输出再小也不小于它，最后一次就用它（契约 D8、G3） */
const leastOf = ({ maxOutput }: Model) => Math.min(8000, maxOutput);
const UNSEEN = 1000;                // 带着工具，厂商自己会加一段看不见的说明，Claude 的文档写着 285 到 675 个 token。它报过一次输入，就算在里面了
const FREE: Price = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };

/** 估的长度（契约 C8）：上一次送过的和它答的，多少 token；从那以后新添的，多少字节 */
export interface Size { sent: number; said: number; fresh: number }
export const lengthOf = ({ sent, said, fresh }: Size) => sent + said + Math.ceil(fresh / 2);

/** 这一次要花多少，美元。likely：上次送过的按缓存读，它答的和新添的按没进缓存；worst：真的长度够得着的几档里，全按最贵的（契约 G2） */
const costOf = (model: Model, size: Size) => {
  const { sent, said, fresh } = size, input = lengthOf(size), most = sent + said + fresh + (sent > 0 ? 0 : UNSEEN), { usd = [FREE] } = model;
  const tier = tierOf(model, input) ?? FREE, dear = Math.max(tier.input, tier.cacheWrite);
  const may = usd.filter((_, i) => i === 0 || usd[i - 1]!.upTo! < most), top = (of: (tier: Price) => number) => Math.max(...may.map(of));
  return {
    tokens: { input: input - sent, cacheRead: sent, cacheWrite: 0 }, dear: dear / 1e6, out: tier.output / 1e6, topOut: top(({ output }) => output) / 1e6,
    likely: (sent * tier.cacheRead + (input - sent) * dear) / 1e6, worst: most * top(({ input, cacheRead, cacheWrite }) => Math.max(input, cacheRead, cacheWrite)) / 1e6,
    again: (input * tier.cacheRead + leastOf(model) * tier.output) / 1e6,   // 照眼下的长度多答一次
  };
};
/** 剩下的钱够几个 token。不要钱的，剩下的正好是零也够 */
const buys = (left: number, price: number) => price > 0 ? left / price : left < 0 ? -Infinity : Infinity;
/** 会话那一层，除了这一次的输入，还够输出多少 token。不是最后一次的，得给每一个在跑的留着它的最后一次：上限是整棵树的。
 *  这次的输出，最后一次要当没进缓存的再读一遍。held：在路上的占着多少 */
const roomIn = (live: Live, cost: ReturnType<typeof costOf>, last: boolean, held: number) => {
  const { store } = live.world, left = (live.limits.usd ?? Infinity) - store.spent(live.root).usd - held - cost.likely;
  return last ? buys(left, cost.out) : buys(left - peers(live) * cost.again, cost.out + cost.dear);
};
/** 同一份上限下面，眼下有几个在跑 */
const peers = ({ world: { store }, root }: Live) => Math.max(1, store.running(root));
/** 这一次叫不得，是哪样不够了（契约 D8）。held：在路上的占着多少，有几笔；不给就只看花掉的 */
export const lacks = (live: Live, { purpose, size, last }: { purpose: 'turn' | 'handover'; size: Size; last: boolean }, held = { usd: 0, calls: 0 }): 'turns' | 'usd' | null => {
  const { model } = live.line, { turns = Infinity } = live.limits;
  if (purpose === 'turn' && live.world.store.turns(live.root) + held.calls + 1 + (last ? 0 : peers(live)) > turns) return 'turns';
  return roomIn(live, costOf(model, size), last, held.usd) < leastOf(model) ? 'usd' : null;
};
/** 眼下到了顶的几样，不止一样的都写明：接着跑，哪一样都要给更高的（契约 D8、H7） */
export const topped = (live: Live, size: Size): Cause[] => {
  const spent = lacks(live, { purpose: 'turn', size, last: false }), poor = spent === 'turns' && lacks(live, { purpose: 'handover', size, last: false });   // 写交接的不占轮数，看得出钱够不够
  return [...live.time.signal.aborted ? ['minutes'] as const : [], ...spent ? [spent] : [], ...poor ? [poor] : []];
};
/** 钱和分钟的上限印给人看、说给模型听，最多四位小数（契约 G1）：常是算出来的，照原数印带着一长串尾巴 */
export const tidy = (cap: number) => Number(cap.toFixed(4));
/** 接着跑时还要添的，照这么多字节多算：人的话照一千个（契约 G3），引号、反斜杠、换行送出去要两个字节；程序自己的几句（写交接的、说用到八成的）几百个 */
const MORE = 2500;
/** 写给人看的：上限至少给到多少才走得动。照着给就真要走得动，所以往上进；也总比现在的高，不然不许接（契约 H7） */
const atLeast = (model: string, whose: string, usd: number, cap: number) => `用 ${model} 走一步，${whose}的上限至少要 $${(Math.ceil(Math.max(usd, cap + 1e-4) * 1e4) / 1e4).toFixed(4)}；现在的上限 $${tidy(cap)}`;
/** 会话那一层的。走一步，是叫这一次，还留得下最后一次：再少，lacks 就说不够。从头再开一个也得够。asked：没问成的那一问。不给，就是接着往下问 */
export const usdNeeded = (live: Live, asked?: Size) => {
  const { entries, opening: { system, tools }, limits: { usd }, line: { line, model } } = live, size = asked ?? sizeOf(entries, { system, tools });
  const step = (size: Size) => { const { likely, again, out, dear } = costOf(model, size); return likely + again + leastOf(model) * (out + dear); };
  return atLeast(line.model, '会话', Math.max(step(sizeOf(entries.slice(0, 1), { system, tools })), live.world.store.spent(live.root).usd + step({ ...size, fresh: size.fresh + MORE })), usd!);
};
/** 一批的钱不够了，没问成的是 size。占着的是照最坏的算的，和花掉的差得多，都写明 */
export const groupEnd = ({ world: { store }, group, line: { line, model } }: Live, size: Size): End => {
  const { usd, spent } = store.takenBy(group!), cap = store.capOf(group)!, { worst, topOut } = costOf(model, { ...size, fresh: size.fresh + MORE });
  if (!model.usd) return { ended: 'limit', cause: 'group', why: `这一批后来有了上限 $${tidy(cap)}，可是模型 ${line.model} 没有写价，算不出花了多少` };
  return { ended: 'limit', cause: 'group', why: `这一批的钱用到了上限：花了 $${spent.toFixed(4)}，没有报全的照最坏的算，合 $${usd.toFixed(4)}，剩下的不够再叫一次。${atLeast(line.model, '这一批', usd + worst + leastOf(model) * topOut, cap)}` };
};
/** 派活时，整棵树花到多少为止（契约 I2）：剩下的八成，也得给上级留够看完回报、再说最后一次的 */
export const shareOf = (live: Live, size: Size, share: number): number | undefined => {
  const { usd } = live.limits, { model } = live.line, used = live.world.store.spent(live.root).usd, { likely, out } = costOf(model, size);
  return usd && Math.max(used, Math.min(used + (usd - used) * share, usd - likely - leastOf(model) * out));
};

/** 占钱。占不下的交回是哪一层；占到一半被叫停的，交回 null。
 *  最后一次，自己开的会话占不下也给；派出去的不给，几个一起超，上级的上限就破了 */
export const hold = async (live: Live, question: { purpose: 'turn' | 'handover'; size: Size; last: boolean }, signal: AbortSignal): Promise<{ id: number; maxTokens: number } | 'session' | 'group' | null> => {
  const { store } = live.world, { line, model } = live.line, { purpose, size, last } = question, least = leastOf(model), always = last && live.id === live.root;
  while (!signal.aborted) {
    const held = store.tx(() => {
      store.sweep();
      const cost = costOf(model, size), cap = store.capOf(live.group);
      const ahead = store.flying(live.root);
      if (!always && lacks(live, question)) return 'session';
      if (!always && lacks(live, question, ahead)) return 'wait';   // 别人在路上的多半花不了占着的那么多
      // 剩得不多的，还没去叫的几个平分：先来的全占了，后来的只能干等
      let maxTokens = last ? least : Math.min(model.maxOutput, Math.max(least, Math.floor(roomIn(live, cost, last, ahead.usd) / Math.max(1, peers(live) - ahead.calls))));
      if (cap !== undefined) {
        if (!model.usd) return 'group';   // 开工的时候这一批还没有上限（契约 G5）
        const { usd, flying } = store.takenBy(live.group!), most = Math.floor(buys(cap - usd - cost.worst, cost.topOut));
        if (most < least) return flying > 0 ? 'wait' : 'group';
        maxTokens = Math.min(maxTokens, most);
      }
      const id = store.openCall({ session: live.id, root: live.root, group: live.group, model: line.model, purpose, likely: cost.likely + maxTokens * cost.out, worst: cost.worst + maxTokens * cost.topOut, tokens: { ...cost.tokens, output: maxTokens } });
      return { id, maxTokens };
    });
    if (held !== 'wait') return held;
    await pause(200, signal);   // 别人在路上的结清了再看
  }
  return null;
};
export const pause = (ms: number, signal: AbortSignal) => sleep(ms, undefined, { signal }).catch(() => {});
