// Reads the words in scans and photos with Tesseract, and puts them behind a scan so that it can be searched.
import { Problem, getPdfTools, getReader } from './engine.js';
import { loadPdf, savePdf } from './pictures.js';

const DOTS = 9_000_000; // enough for an A4 page at 300 dots an inch
const HINDI = /\p{Script=Devanagari}/u;
const REACH = 0.72; // how far capital letters reach above the line, as a part of the letter size

/* ── Reading one page ── */
// Gives the lines of a picture: [{ text, height, first, from, to, words: [{ text, from, to }] }], with points in the picture's dots.
function recognize(reader, pnm, languages, turned, width, height) {
  const { engine } = reader, api = new engine.TessBaseAPI();
  try {
    if (api.Init(null, languages, 1)) throw new Error('Tesseract did not start');
    api.SetVariable('tessedit_pageseg_mode', '3');
    api.SetVariable('user_defined_dpi', '300');
    api.SetVariable('thresholding_method', '2'); // copes with shadows on a photo
    engine.FS.writeFile('/input', pnm);
    api.SetImageFile(1, 0);
    api.Recognize(null);
    const place = turned ? ([x, y]) => [width - x, height - y] : (p) => p;
    const lines = [];
    let sure = 0, letters = 0, doubtful = 0;
    for (const block of JSON.parse(api.GetJSONText(0)).blocks ?? []) for (const paragraph of block.paragraphs ?? []) {
      let first = true;
      for (const line of paragraph.lines ?? []) {
        const { x0, y0, x1, y1 } = line.baseline, long = Math.hypot(x1 - x0, y1 - y0) || 1, along = [(x1 - x0) / long, (y1 - y0) / long];
        // Where a point of the picture falls on the line that the words stand on.
        const drop = (x, y) => { const d = (x - x0) * along[0] + (y - y0) * along[1]; return [x0 + d * along[0], y0 + d * along[1]]; };
        const words = [];
        for (const { text, confidence, bbox } of line.words) {
          for (const c of text) if (/[\p{L}\p{N}]/u.test(c)) { letters++; sure += confidence; if (confidence < 60) doubtful++; }
          // Table lines and specks go. A doubtful word stays, because a missing amount is worse than a wrong one.
          if (!/[\p{L}\p{N}]/u.test(text) && (confidence < 25 || /^([_~=\-–—[\]\\]{2,}|[[\]_~\\])$/.test(text))) continue;
          if (confidence < 25 && line.confidence < 50) continue;
          const ends = [[bbox.x0, bbox.y0], [bbox.x1, bbox.y1]].map(([x, y]) => drop(x, y));
          if ((ends[1][0] - ends[0][0]) * along[0] + (ends[1][1] - ends[0][1]) * along[1] < 0) ends.reverse();
          words.push({ text, from: place(ends[0]), to: place(ends[1]), start: ends[0][0] * along[0] + ends[0][1] * along[1], end: ends[1][0] * along[0] + ends[1][1] * along[1] });
        }
        // An upright stroke is the full stop of Hindi. In other places it is a line of a table.
        for (let i = words.length - 1; i >= 0; i--) if (words[i].text === '|') { if (i && HINDI.test(words[i - 1].text)) words[i].text = '।'; else words.splice(i, 1); }
        if (words[0]?.text === '*' || words[0]?.text === '¢') words[0].text = '•';
        if (!words.some((w) => /[\p{L}\p{N}]/u.test(w.text))) continue;
        const { rowHeight, ascenders, descenders } = line.rowAttributes;
        const height = Math.min(rowHeight, (rowHeight - ascenders - descenders) * 2.2);
        const join = (list) => list.map((w) => w.text).join(' ').replace(/ ।/g, '।');
        // Wide gaps split a line into the cells of a table, or into columns.
        const cells = [];
        for (const word of words) {
          if (cells.length && word.start - cells.at(-1).end < height * 1.8) { cells.at(-1).words.push(word); cells.at(-1).end = word.end; }
          else cells.push({ words: [word], start: word.start, end: word.end });
        }
        lines.push({ words, first, height, text: join(words), cells: cells.map((c) => ({ text: join(c.words), start: c.start, end: c.end })) });
        first = false;
      }
    }
    return { lines, sure: letters ? sure / letters : 0, letters, doubt: letters ? doubtful / letters : 1 };
  } finally {
    api.End();
    engine.destroy(api);
  }
}

// Tesseract takes a picture as grey dots in reading order.
function greyDots(canvas) {
  const { width, height } = canvas, { data } = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, width, height);
  const head = new TextEncoder().encode(`P5\n${width} ${height}\n255\n`), pnm = new Uint8Array(head.length + width * height);
  pnm.set(head);
  for (let i = 0, at = head.length; i < data.length; i += 4) pnm[at++] = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
  return { pnm, start: head.length };
}

export async function readPicture(canvas, report) {
  const reader = await getReader(report), { width, height } = canvas, { pnm, start } = greyDots(canvas);
  const attempt = (languages, turned) => recognize(reader, pnm, languages, turned, width, height);
  // Hindi pages look like nonsense to the English reader, so then both languages are tried.
  const both = (turned) => {
    const english = attempt('eng', turned);
    if (english.doubt < 0.04 || english.letters < 3) return english;
    const mixed = attempt('eng+hin', turned);
    return mixed.sure > english.sure || (mixed.sure > english.sure - 4 && mixed.lines.some((l) => /\p{Script=Devanagari}{3}/u.test(l.text))) ? mixed : english;
  };
  let best = both(false);
  if (best.sure < 65 && best.letters > 8) { // it may be upside down
    pnm.subarray(start).reverse();
    const turned = both(true);
    if (turned.sure > best.sure + 10) best = turned;
  }
  return best.sure < 50 ? [] : best.lines;
}

// Finds tables, and columns that were read straight across. Gives lines again, with { rows } in the place of a table.
export function untangle(lines) {
  const out = [];
  for (let i = 0; i < lines.length;) {
    const count = lines[i].cells.length, group = [lines[i]];
    if (count > 1) {
      const spans = lines[i].cells.map((c) => ({ ...c }));
      for (let next; (next = lines[i + group.length])?.cells.length === count; group.push(next)) {
        // Every cell has to stand under the cells before it, and clear of the ones beside them.
        if (!next.cells.every((c, k) => c.start < spans[k].end && c.end > spans[k].start && (!k || c.start > spans[k - 1].end) && (k === count - 1 || c.end < spans[k + 1].start))) break;
        next.cells.forEach((c, k) => { spans[k].start = Math.min(spans[k].start, c.start); spans[k].end = Math.max(spans[k].end, c.end); });
      }
    }
    i += group.length;
    if (group.length < 2) { out.push(group[0]); continue; }
    const cells = group.flatMap((l) => l.cells), long = cells.filter((c) => c.text.split(' ').length > 4).length > cells.length / 2;
    if (!long) { out.push({ ...group[0], rows: group.map((l) => l.cells.map((c) => c.text)) }); continue; }
    // Long cells are columns of ordinary text. The left one can be longer than the others.
    const [left] = group[0].cells, rest = [];
    while (lines[i]?.cells.length === 1 && !lines[i].first && Math.abs(lines[i].cells[0].start - left.start) < lines[i].height * 2) rest.push(lines[i++]);
    for (let k = 0; k < count; k++) for (const [n, l] of [...group.map((g) => ({ ...g, text: g.cells[k].text })), ...(k ? [] : rest)].entries()) out.push({ ...l, first: n === 0 });
  }
  return out;
}

/* ── Pages of a PDF ── */
// Reads one page of an open PDF. Heights and places are in the PDF's own points.
export async function readPage(page, report) {
  const size = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: Math.min(300 / 72, Math.sqrt(DOTS / (size.width * size.height))) });
  const canvas = new OffscreenCanvas(Math.max(1, Math.floor(viewport.width)), Math.max(1, Math.floor(viewport.height)));
  const context = canvas.getContext('2d', { willReadFrequently: true });
  await page.render({ canvas: null, canvasContext: context, viewport }).promise;
  const lines = await readPicture(canvas, report);
  canvas.width = canvas.height = 0;
  const point = (p) => viewport.convertToPdfPoint(p[0], p[1]);
  return lines.map((line) => ({ ...line, height: line.height / viewport.scale, words: line.words.map((w) => ({ ...w, from: point(w.from), to: point(w.to) })) }));
}

// The letters that go behind a scan are never drawn: every one is the same empty box, half as wide as it is high.
async function hiddenFont(pdf, report) {
  const { PDFName, PDFString } = await getPdfTools(report), { context } = pdf, { font } = await getReader(report);
  const file = context.register(context.flateStream(font, { Length1: font.length }));
  const same = new Uint8Array(131072).map((_, i) => i & 1); // every letter uses box 1
  const text = `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n${
    [0, 100, 200].map((from) => { const rows = Array.from({ length: Math.min(100, 256 - from) }, (_, i) => (from + i).toString(16).padStart(2, '0').toUpperCase()); return `${rows.length} beginbfrange\n${rows.map((h) => `<${h}00> <${h}FF> <${h}00>`).join('\n')}\nendbfrange\n`; }).join('')
  }endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend`;
  const name = PDFName.of('DocDripHidden');
  const descriptor = context.register(context.obj({ Type: 'FontDescriptor', FontName: name, Flags: 5, FontBBox: [0, 0, 500, 1000], ItalicAngle: 0, Ascent: 1000, Descent: -1, CapHeight: 1000, StemV: 80, FontFile2: file }));
  const letters = context.register(context.obj({
    Type: 'Font', Subtype: 'CIDFontType2', BaseFont: name, DW: 500, FontDescriptor: descriptor, CIDToGIDMap: context.register(context.flateStream(same)),
    CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: 0 },
  }));
  return context.register(context.obj({ Type: 'Font', Subtype: 'Type0', BaseFont: name, Encoding: 'Identity-H', DescendantFonts: [letters], ToUnicode: context.register(context.flateStream(text)) }));
}

// Leaves every page as it looks, and adds the words that were read where they stand.
export async function makeSearchable(bytes, readPages, report) {
  const pdf = await loadPdf(bytes, report);
  const tools = await getPdfTools(report), { PDFOperator: Op, PDFOperatorNames: Name, PDFNumber, PDFHexString } = tools;
  const pages = await readPages();
  const found = pages.filter((lines) => lines?.length).length;
  if (!found) throw new Problem(pages.some((lines) => lines === null) ? 'The text in this PDF can be searched already.' : 'DocDrip found no words in this file.');
  const font = await hiddenFont(pdf, report), n = (value) => PDFNumber.of(Math.round(value * 1000) / 1000);
  for (const [i, lines] of pages.entries()) {
    if (!lines?.length) continue;
    const page = pdf.getPage(i), key = page.node.newFontDictionary('DocDripHidden', font);
    const marks = [Op.of(Name.PushGraphicsState), Op.of(Name.BeginText), Op.of(Name.SetTextRenderingMode, [PDFNumber.of(3)]), Op.of(Name.SetFontAndSize, [key, PDFNumber.of(1)])];
    for (const { words, height } of lines) for (const { text, from, to } of words) {
      const wide = Math.hypot(to[0] - from[0], to[1] - from[1]);
      if (wide < 0.1) continue;
      const hex = Array.from({ length: text.length }, (_, k) => text.charCodeAt(k).toString(16).padStart(4, '0')).join('') + '0020';
      const across = [(to[0] - from[0]) / wide, (to[1] - from[1]) / wide], stretch = wide / (text.length * 0.5), tall = height * REACH;
      marks.push(Op.of(Name.SetTextMatrix, [n(across[0] * stretch), n(across[1] * stretch), n(-across[1] * tall), n(across[0] * tall), n(from[0]), n(from[1])]), Op.of(Name.ShowText, [PDFHexString.of(hex)]));
    }
    page.pushOperators(...marks, Op.of(Name.EndText), Op.of(Name.PopGraphicsState));
  }
  return { blob: await savePdf(pdf), found, total: pages.length };
}
