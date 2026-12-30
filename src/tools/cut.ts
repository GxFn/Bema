// 结果太长，留头四成、尾六成，切在行界上（契约 C4）。

/** 不把一个字切成两半：切口落在一对代理码中间，往里退一格 */
const headOf = (text: string, most: number) => {
  const head = text.slice(0, most), line = head.lastIndexOf('\n') + 1;
  return line > most / 2 ? head.slice(0, line) : head.replace(/[\ud800-\udbff]$/, '');
};
const tailOf = (text: string, most: number) => {
  const tail = most > 0 ? text.slice(-most) : '', line = tail.indexOf('\n') + 1;
  return line > 0 && line < most / 2 ? tail.slice(line) : tail.replace(/^[\udc00-\udfff]/, '');
};
/** 没超的一个字不动。没有整个读进来的，给它的开头、结尾各一段和总长 */
export const cut = (limit: number, where: string, head: string, tail = head, total = head.length): string => {
  if (total <= limit) return head;
  const room = limit - where.length - 60;
  // 连在哪都写不下的，只留开头：出错的，开头写着 Error（契约 E2）
  if (room < 20) { const note = `\n[${total} characters in all, cut here]`, left = limit - note.length; return left < 10 ? headOf(head, Math.max(0, limit)) : `${headOf(head, left).replace(/\n$/, '')}${note}`; }
  const first = headOf(head, Math.floor(room * 0.4)), last = tailOf(tail, Math.floor(room * 0.6));
  return `${first}${first.endsWith('\n') ? '' : '\n'}[${total - first.length - last.length} characters left out here. ${where}]\n${last}`;
};
