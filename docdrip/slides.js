// Lays a document out for PowerPoint. Slides don't grow, so long parts carry on over more of them.
const ROOM = 520;  // letters that fit on a slide
const LINE = 60;   // letters in a line
const ROWS = 13;   // lines of table text on a slide

const weigh = (node) => (Array.isArray(node) ? node.reduce((sum, n) => sum + weigh(n), 0) : typeof node === 'string' ? node.length : node?.t === 'Space' || node?.t === 'SoftBreak' ? 1 : node?.t === 'LineBreak' ? LINE : node && typeof node === 'object' ? weigh(node.c) : 0);
const codeLine = (line) => Math.max(LINE, line.length);
const height = (block) => (block.t === 'CodeBlock' ? block.c[1].split('\n').reduce((sum, line) => sum + codeLine(line), 0) : (block.t === 'BulletList' ? block.c : block.t === 'OrderedList' ? block.c[1] : null)?.reduce((sum, item) => sum + item.reduce((s, b) => s + height(b), 0), 0) ?? Math.max(LINE, weigh(block.c) + LINE / 2));

// Cuts a list or a paragraph into parts that each fit.
function cut(block) {
  if (height(block) <= ROOM) return [block];
  const group = (items, size, full) => {
    const groups = [[]];
    let used = 0;
    for (const item of items) {
      if (used && full(used, item)) { groups.push([]); used = 0; }
      groups.at(-1).push(item);
      used += size(item);
    }
    return groups;
  };
  const itemSize = (item) => item.reduce((sum, b) => sum + height(b), 0);
  const listFull = (used, item) => used + itemSize(item) > ROOM;
  if (block.t === 'BulletList') return group(block.c, itemSize, listFull).map((c) => ({ t: 'BulletList', c }));
  if (block.t === 'OrderedList') {
    let n = block.c[0][0];
    return group(block.c[1], itemSize, listFull).map((items) => { const c = [[n, ...block.c[0].slice(1)], items]; n += items.length; return { t: 'OrderedList', c }; });
  }
  if (block.t === 'Para' || block.t === 'Plain') {
    let last = null;
    return group(block.c, (i) => weigh(i), (used, item) => {
      const sentence = last?.t === 'Str' && /[.!?।]["”’)]*$/.test(last.c);
      const full = item.t === 'Space' && (used > ROOM - LINE || (sentence && used > ROOM * 0.7));
      last = item;
      return full;
    }).map((c) => ({ t: block.t, c: c[0]?.t === 'Space' ? c.slice(1) : c }));
  }
  if (block.t === 'CodeBlock') return group(block.c[1].split('\n'), codeLine, (used, line) => used + codeLine(line) > ROOM).map((lines) => ({ t: 'CodeBlock', c: [block.c[0], lines.join('\n')] }));
  return [block];
}
function cutTable(table) {
  const [attr, caption, columns, head, bodies, foot] = table.c;
  const rows = bodies.flatMap((b) => [...b[2], ...b[3]]);
  // Merged cells can reach over a cut, so such a table stays whole.
  if (rows.some(([, cells]) => cells.some((cell) => cell[2] > 1))) return [table];
  const lines = ([, cells]) => Math.max(1, ...cells.map((cell) => Math.ceil(weigh(cell[4]) / (90 / columns.length))));
  const groups = [[]];
  let used = 0;
  for (const row of rows) {
    if (used && used + lines(row) > ROWS) { groups.push([]); used = 0; }
    groups.at(-1).push(row);
    used += lines(row);
  }
  if (groups.length === 1) return [table];
  const none = ['', [], []];
  return groups.map((part, i) => ({ t: 'Table', c: [attr, caption, columns, head, [[none, 0, [], part]], i === groups.length - 1 ? foot : [none, []]] }));
}
const holdsPicture = (node) => (Array.isArray(node) ? node.some(holdsPicture) : node?.t === 'Image' || (!!node && typeof node === 'object' && holdsPicture(node.c)));
// Pictures and tables each get a slide, so they are taken out of the text around them.
function loosen(block) {
  if (block.t === 'Div') return block.c[1].flatMap(loosen);
  if ((block.t === 'Para' || block.t === 'Plain') && block.c.length > 1 && block.c.some((i) => i.t === 'Image')) {
    const parts = [[]];
    for (const inline of block.c) { if (inline.t === 'Image') parts.push([inline], []); else parts.at(-1).push(inline); }
    return parts.filter((p) => p.some((i) => i.t !== 'Space' && i.t !== 'SoftBreak' && i.t !== 'LineBreak')).map((c) => ({ t: 'Para', c }));
  }
  return [block];
}

export function toSlides(blocks) {
  const out = [];
  let title = null, used = 0, empty = true;
  const start = () => {
    if (empty) return;
    out.push(title ? { t: 'Header', c: [1, ['', [], []], title] } : { t: 'HorizontalRule' });
    used = 0;
    empty = true;
  };
  for (const block of blocks.flatMap(loosen)) {
    if (block.t === 'HorizontalRule') { start(); continue; }
    if (block.t === 'Header') {
      title = block.c[2];
      out.push({ t: 'Header', c: [1, ['', [], []], title] });
      used = 0;
      empty = true;
      continue;
    }
    const alone = block.t === 'Table' || block.t === 'Figure' || holdsPicture(block.c);
    for (const part of block.t === 'Table' ? cutTable(block) : alone ? [block] : cut(block)) {
      const size = alone ? ROOM : height(part);
      if (used + size > ROOM) start();
      out.push(part);
      used += size;
      empty = false;
    }
  }
  return out;
}
