// Converts documents on the visitor's device. Pandoc reads and writes every format except PDF:
// Typst writes PDFs, and PDF.js reads the text out of them.
import { zip } from './zip.js';
import { Problem, forget, getPandoc, getPdf, getOffice, getTypst, officeSize, openPdf, prepare, runOffice } from './engine.js';
import { cleanFile, cleanJpeg } from './clean.js';
import { changePdf, countPages, joinPdf, pdfToPictures, pictureTo } from './pictures.js';
import { NEWER, PICTURES } from './formats.js';
import { makeSearchable, readPage, untangle } from './scans.js';
import { toSlides } from './slides.js';
import { findTables, readCsv, saveTables, writeCsv } from './tables.js';

/* ── Reading ── */
const words = (text) => text.split(/[^\S\u00a0]+/).filter(Boolean).flatMap((word, i) => (i ? [{ t: 'Space' }, { t: 'Str', c: word }] : [{ t: 'Str', c: word }]));

function decode(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('windows-1252').decode(bytes); }
}
// Plain text: a blank line starts a paragraph, and the other line breaks stay.
const readText = (text) => text.replace(/\r\n?/g, '\n').split(/\n\s*\n/).filter((p) => p.trim()).map((p) => ({
  t: 'Para', c: p.replace(/^\n+|\s+$/g, '').split('\n').flatMap((line, i) => (i ? [{ t: 'LineBreak' }, ...words(line)] : words(line))),
}));

// The words of a page that has no letters of its own, only a picture of them. Gives null if it has letters.
async function readScan(page, pages, report) {
  const items = (await page.getTextContent()).items;
  const letters = items.reduce((sum, { str = '' }) => sum + str.replace(/[^\p{L}\p{N}]/gu, '').length, 0);
  // Scanners sometimes print a page number or a date on the scan, so a few letters on a big picture don't count.
  if (letters > 40 || (letters && !(await mostlyPicture(page)))) return null;
  report({ page: page.pageNumber, pages });
  return readPage(page, report);
}
async function mostlyPicture(page) {
  const { OPS } = await getPdf(), { fnArray, argsArray } = await page.getOperatorList(), { width, height } = page.getViewport({ scale: 1 });
  // How much one unit of the drawing covers changes as the page draws. A picture is one unit by one.
  let unit = 1, covered = 0;
  const kept = [];
  fnArray.forEach((op, i) => {
    if (op === OPS.save) kept.push(unit);
    else if (op === OPS.restore) unit = kept.pop() ?? 1;
    else if (op === OPS.transform) { const [a, b, c, d] = argsArray[i]; unit *= Math.abs(a * d - b * c); }
    else if ([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject].includes(op)) covered += unit;
  });
  return covered > width * height * 0.5;
}

function tableOf(rows) {
  const none = ['', [], []], row = (cells) => [none, cells.map((text) => [none, { t: 'AlignDefault' }, 1, 1, [{ t: 'Plain', c: words(text) }]])];
  return { t: 'Table', c: [none, [null, []], rows[0].map(() => [{ t: 'AlignDefault' }, { t: 'ColWidthDefault' }]), [none, [row(rows[0])]], [[none, 0, [], rows.slice(1).map(row)]], [none, []]] };
}

async function readPdf(bytes, report) {
  const pdf = await openPdf(bytes, report);
  const lines = [];
  let scanned = false;
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    let line = null;
    const seen = await readScan(page, pdf.numPages, report);
    if (seen?.length) {
      scanned = true;
      for (const { text, height, first, rows, words: [{ from }] } of untangle(seen)) lines.push({ text, height, first, rows, y: from[1], page: n });
      page.cleanup();
      continue;
    }
    for (const item of (await page.getTextContent()).items) {
      if (item.str === undefined) continue;
      const y = item.transform[5], height = item.height || Math.abs(item.transform[3]);
      if (item.str.trim() && (!line || Math.abs(y - line.y) > Math.max(height, line.height) * 0.5)) lines.push((line = { text: '', y, height, page: n }));
      // Word's symbol fonts put bullets at private letters.
      if (line) { line.text += item.str.replace(/[\uf000-\uf0ff]/g, '•'); if (item.str.trim()) line.height = Math.max(line.height, height); }
    }
    page.cleanup();
  }
  await pdf.loadingTask.destroy();
  if (!lines.length) throw new Problem('DocDrip found no words in this file.');

  // Body text is the size that most letters have. Clearly larger lines are headings.
  const count = new Map();
  for (const l of lines) count.set(Math.round(l.height), (count.get(Math.round(l.height)) || 0) + l.text.length);
  const body = [...count].sort((a, b) => b[1] - a[1])[0][0] || 1;
  const blocks = [];
  let last = null;
  for (const l of lines) {
    if (l.rows) { blocks.push(tableOf(l.rows)); last = null; continue; }
    const level = l.height > body * 1.6 ? 1 : l.height > body * 1.2 ? 2 : 0;
    const gap = last ? last.y - l.y : 0;
    const listed = /^\s*([•▪◦‣–]|\d+[.)])\s/.test(l.text);
    const starts = !last || level !== last.level || (l.first !== undefined ? l.first || listed : gap > l.height * 1.9 || gap < 0 || listed);
    // A paragraph can run on over a page break.
    const runsOn = last && l.page !== last.page && !level && !last.level && !/[.!?:”"]\s*$/.test(last.text);
    if (starts && !runsOn) blocks.push({ level, text: l.text });
    else {
      const b = blocks.at(-1);
      b.text = /\p{L}-\s*$/u.test(b.text) && /^\s*\p{Ll}/u.test(l.text) ? b.text.replace(/-\s*$/, '') + l.text.trimStart() : `${b.text} ${l.text}`;
    }
    last = { ...l, level };
  }
  return { scanned, blocks: blocks.map((b) => (b.t ? b : b.level ? { t: 'Header', c: [b.level, ['', [], []], words(b.text)] } : { t: 'Para', c: words(b.text) })) };
}

// Pandoc's own names, where they differ from DocDrip's.
const READERS = { md: 'markdown+lists_without_preceding_blankline+autolink_bare_uris', tsv: 'csv' };
const PACKED = ['docx', 'odt', 'epub', 'rtf', 'xlsx', 'pptx'];
const REFERENCES = ['bibtex', 'ris', 'csljson', 'endnotexml'];

// Some endings are shared by different kinds of file, so these look inside.
function lookInside(from, text) {
  if (from === 'xml') {
    const root = text.replace(/<\?.*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>[]*(\[[\s\S]*?\])?[^>]*>/g, '').match(/<([\w:.-]+)([^>]*)/) ?? [];
    const name = root[1]?.split(':').pop();
    if (name === 'FictionBook') return 'fb2';
    if (name === 'opml' || name === 'html') return name;
    if (name === 'xml' && /<records>/.test(text)) return 'endnotexml';
    if (/docbook/i.test(root[2]) || /<!DOCTYPE[^>]*docbook/i.test(text)) return 'docbook';
    if (name === 'article') return /<(front|article-meta|journal-meta)\b/.test(text) ? 'jats' : 'docbook';
    if (name === 'book') return /<(book-meta|book-body)\b/.test(text) ? 'bits' : 'docbook';
    if (name === 'chapter' || name === 'section') return 'docbook';
    throw new Problem('This XML file is not a kind of document that DocDrip knows.');
  }
  if (from === 'json') {
    let data = null;
    try { data = JSON.parse(text); } catch { /* explained below */ }
    if (data?.nbformat) return 'ipynb';
    if (Array.isArray(data) && data.length && data.every((item) => item?.type && item.id !== undefined)) return 'csljson';
    throw new Problem('This JSON file is not a notebook or a list of references, which are the kinds DocDrip knows.');
  }
  if (from === 'man' || from === 'mdoc') {
    if (/^\.\s*(Dd|Sh)\b/m.test(text)) return 'mdoc';
    if (/^\.\s*(TH|SH)\b/m.test(text)) return 'man';
    throw new Problem('This file is not a manual page, which is what the end of its name says.');
  }
  return from;
}
const VERSION = [1, 23, 1];

const pageOf = async (file, from, report) => new Uint8Array(await (await pictureTo(file, from, 'pdf', report)).blob.arrayBuffer());

// Every document becomes Pandoc's own tree first, so one set of rules covers all formats.
async function read(file, from, report) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (from === 'pdf' || PICTURES.includes(from)) {
    // A picture becomes a page first, so photos and scans are read in the same way.
    const { blocks, scanned } = await readPdf(from === 'pdf' ? bytes : await pageOf(file, from, report), report);
    return { doc: { 'pandoc-api-version': VERSION, meta: {}, blocks }, media: {}, scanned };
  }
  if (from === 'txt') return { doc: { 'pandoc-api-version': VERSION, meta: {}, blocks: readText(decode(bytes)) }, media: {} };
  const engine = await getPandoc(report);
  let content = file;
  if (!PACKED.includes(from)) {
    content = decode(bytes);
    from = lookInside(from, content);
    if (from === 'csv' || from === 'tsv') content = writeCsv(readCsv(content, from === 'tsv'));
  }
  const input = `in.${from}`;
  const out = await engine.convert({ from: READERS[from] ?? from, to: 'json', citeproc: REFERENCES.includes(from), 'input-files': [input], 'extract-media': 'media' }, null, { [input]: content });
  if (!out.stdout) throw new Problem('This file looks damaged, or is not the kind its name says.');
  // Short names without folders, which Pandoc and Typst both find again.
  const media = {}, renamed = new Map();
  for (const [path, blob] of Object.entries(out.mediaFiles)) {
    const name = `picture-${renamed.size + 1}${path.match(/\.\w+$/)?.[0].toLowerCase() ?? ''}`;
    renamed.set(path, name);
    media[name] = blob;
    // Word and LibreOffice ignore the camera's note on which way up a photo is, so Typst must not see it.
    if ((from === 'docx' || from === 'odt') && /\.jpe?g$/.test(name)) {
      try { media[name] = new Blob([cleanJpeg(new Uint8Array(await blob.arrayBuffer()), false).bytes]); } catch { /* keep it as it is */ }
    }
  }
  const doc = JSON.parse(out.stdout, (key, node) => {
    if (node?.t === 'Image') node.c[2][0] = renamed.get(node.c[2][0].replace(/^\.\//, '')) ?? node.c[2][0];
    return node;
  });
  if (REFERENCES.includes(from)) doc.meta = {}; // the list itself is in the text now
  return { doc, media };
}

/* ── Writing ── */
const PDF_PICTURES = /\.(png|jpe?g|gif|svg|webp)$/i;
const PDF_LETTERS = /[^\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Devanagari}\p{Script=Common}\p{Script=Inherited}]|\p{Emoji_Presentation}/u;

// Swaps pictures that cannot be used for their description, and finds letters that the PDF fonts lack.
function tidy(doc, usable) {
  let lost = 0, letter = null;
  const walk = (node) => {
    if (Array.isArray(node)) return node.map(walk);
    if (!node || typeof node !== 'object') return node;
    if (node.t === 'Image' && !usable(node.c[2][0])) { lost++; return { t: 'Span', c: [['', [], []], walk(node.c[1])] }; }
    if (node.t === 'Span' && node.c[0][1].includes('placeholder')) { lost++; return { t: 'Span', c: [['', [], []], walk(node.c[1])] }; } // Pandoc puts these where it found no picture
    if ((node.t === 'Str' || node.t === 'Code' || node.t === 'CodeBlock') && !letter) letter = JSON.stringify(node.c).match(PDF_LETTERS)?.[0] ?? null;
    return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, walk(value)]));
  };
  return { doc: { ...doc, meta: walk(doc.meta), blocks: walk(doc.blocks) }, lost, letter };
}

// loose: pictures stay separate files, so the result is zipped with them. bare: written without a title of its own.
const WRITERS = {
  docx: { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  odt: { type: 'application/vnd.oasis.opendocument.text' },
  epub: { type: 'application/epub+zip' },
  rtf: { type: 'application/rtf' },
  html: { type: 'text/html' },
  md: { to: 'gfm+footnotes', type: 'text/markdown', loose: true, bare: true },
  txt: { to: 'plain', bare: true },
  pptx: { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', note: 'A new slide starts at each heading.' },
  latex: { ext: 'tex', loose: true },
  typst: { ext: 'typ', loose: true },
  ipynb: { type: 'application/x-ipynb+json' },
  rst: { loose: true },
  asciidoc: { ext: 'adoc', loose: true },
  org: { loose: true },
  djot: { ext: 'dj', loose: true, bare: true },
  mediawiki: { ext: 'wiki', loose: true, bare: true },
  dokuwiki: { ext: 'txt', loose: true, bare: true },
  jira: { ext: 'txt', loose: true, bare: true },
  textile: { loose: true, bare: true },
  muse: { loose: true },
  t2t: { loose: true, bare: true },
  haddock: { ext: 'txt', loose: true, bare: true },
  man: { ext: '1' },
  docbook: { ext: 'xml', to: 'docbook5', type: 'application/xml', loose: true },
  jats: { ext: 'xml', type: 'application/xml', loose: true },
  opml: { type: 'text/x-opml', note: 'An outline: headings, with the text as notes.' },
  fb2: { type: 'application/x-fictionbook+xml' },
  fodt: { type: 'application/vnd.oasis.opendocument.text-flat-xml' },
};
const READ_NOTE = 'Read from a picture, so check names and numbers.';
const SOURCE_NOTES = {
  pdf: 'Text only, as it came from a PDF.',
  xlsx: 'Cell values only, without colours, charts or number formats.',
  pptx: 'Text, tables and pictures, without the slide design.',
};

// Typst keeps a table on one page unless told otherwise. A table that is too wide gets smaller letters, down to half size.
const TABLES = `#show figure.where(kind: table): set block(breakable: true)
#show figure.where(kind: table): it => layout(space => {
  let part = calc.max(0.5, calc.min(1, space.width / calc.max(1pt, measure(it).width)))
  set text(size: 1em * part)
  set table(inset: 6pt * part)
  it
})`;
// A wide sheet gets a wider page, as a table that runs into itself can't be read.
function sheetPage(doc) {
  const wide = Math.max(0, ...findTables(doc.blocks).map(({ rows }) => rows[0].reduce((sum, _, i) => sum + 14 + 6 * rows.reduce((most, r) => Math.max(most, Math.min(40, r[i].length)), 0), 0)));
  if (wide <= 440) return null;
  const width = Math.max(842, Math.round(wide * 0.6) + 100);
  return `width: ${width}pt, height: ${Math.round(width / Math.SQRT2)}pt`;
}
// The title, authors and summary as ordinary text, for kinds of file with no place for them.
function titleBlocks({ title, author, date, abstract }) {
  const inlines = (m) => (m?.t === 'MetaInlines' ? m.c : m?.t === 'MetaString' ? words(m.c) : m?.t === 'MetaBlocks' ? m.c.flatMap((b) => (b.t === 'Para' || b.t === 'Plain' ? b.c : [])) : []);
  const names = (author?.t === 'MetaList' ? author.c : [author]).map(inlines).filter((n) => n.length);
  const line = (c) => (c.length ? [{ t: 'Para', c }] : []);
  return [
    ...(inlines(title).length ? [{ t: 'Header', c: [1, ['', [], []], inlines(title)] }] : []),
    ...line(names.flatMap((n, i) => (i ? [{ t: 'Str', c: ',' }, { t: 'Space' }, ...n] : n))),
    ...line(inlines(date)),
    ...(abstract?.t === 'MetaBlocks' ? abstract.c : line(inlines(abstract))),
  ];
}

const CHANGES = ['split', 'pick', 'right', 'left', 'over'];

async function convert({ file, from, to, pages }, report) {
  if (to === 'clean') return cleanFile(file, from, report);
  if (to === 'search') return searchable(file, from, report);
  if (PICTURES.includes(from) && (to === 'pdf' || PICTURES.includes(to))) return pictureTo(file, from, to, report);
  if (from === 'pdf' && CHANGES.includes(to)) return changePdf(file, to, pages, report);
  if (from === 'pdf' && PICTURES.includes(to)) return pdfToPictures(file, to, report);
  return convertDocument(file, from, to, report);
}

async function searchable(file, from, report) {
  const bytes = from === 'pdf' ? new Uint8Array(await file.arrayBuffer()) : await pageOf(file, from, report);
  const { blob, found, total } = await makeSearchable(bytes.slice(), async () => {
    const pdf = await openPdf(bytes, report), pages = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      pages.push(await readScan(page, pdf.numPages, report));
      page.cleanup();
    }
    await pdf.loadingTask.destroy();
    return pages;
  }, report);
  return { blob, ext: 'pdf', suffix: '-searchable', note: `Looks the same, with words you can search and copy${total > 1 ? ` (read on ${found} of ${total} pages)` : ''}.` };
}

async function convertDocument(file, from, to, report) {
  if (NEWER[from]) {
    // LibreOffice keeps the design in these. Any other kind is made from the newer file, like every document.
    const straight = to === 'pdf' || to === NEWER[from] || (from === 'doc' && (to === 'odt' || to === 'rtf'));
    const blob = await runOffice(file, from, straight ? to : NEWER[from], report);
    if (straight) return { blob: new Blob([blob], { type: WRITERS[to]?.type ?? (to === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/pdf') }), ext: to };
    [file, from] = [new File([blob], file.name), NEWER[from]];
  }
  const sheet = to === 'csv' || to === 'xlsx';
  // A CSV that becomes a spreadsheet goes straight there, so that every space in it stays.
  if (sheet && (from === 'csv' || from === 'tsv')) {
    const rows = readCsv(decode(new Uint8Array(await file.arrayBuffer())), from === 'tsv');
    return saveTables(rows.length ? [{ name: file.name.replace(/\.[^.]+$/, ''), rows }] : [], to);
  }
  const source = await read(file, from, report);
  if (sheet) {
    const made = await saveTables(findTables(source.doc.blocks), to);
    return { ...made, note: [source.scanned && READ_NOTE, SOURCE_NOTES[from] ?? 'Tables only, without the rest of the document.', made.note].filter(Boolean).join(' ') };
  }
  const usable = (path) => Object.hasOwn(source.media, path) && (to !== 'pdf' || PDF_PICTURES.test(path));
  let { doc, lost, letter } = tidy(source.doc, usable);
  const engine = await getPandoc(report);
  const title = file.name.replace(/\.[^.]+$/, '');
  const explain = (...more) => [
    source.scanned ? READ_NOTE : SOURCE_NOTES[from],
    lost && (lost === 1 ? '1 picture could not be included.' : `${lost} pictures could not be included.`),
    ...more,
  ].filter(Boolean).join(' ');

  if (to === 'pdf') {
    const compiler = await getTypst(report);
    const print = (typst) => {
      compiler.add_source('/main.typ', typst);
      try { return compiler.compile('/main.typ', undefined, 'pdf', 2).result; } catch (e) { console.warn(e); return null; }
    };
    const size = ['xlsx', 'csv', 'tsv'].includes(from) && sheetPage(doc);
    const make = async () => {
      const { stdout } = await engine.convert({ from: 'json', to: 'typst', standalone: true, variables: { mainfont: 'Noto Sans', papersize: 'a4', 'header-includes': TABLES }, 'input-files': ['in.json'] }, null, { 'in.json': JSON.stringify(doc), ...source.media });
      return print(stdout.replace('justify: true', 'justify: false').replace('paper: paper,\n    margin: margin', (as) => (size ? `${size}, margin: 50pt` : as)));
    };
    compiler.reset();
    compiler.reset_shadow();
    for (const [path, blob] of Object.entries(source.media)) compiler.map_shadow('/' + path, new Uint8Array(await blob.arrayBuffer()));
    let result = await make();
    if (!result) {
      // One damaged picture spoils the whole PDF, so find it and try again without it.
      const good = new Set(Object.keys(source.media).filter((path) => PDF_PICTURES.test(path) && print(`#image(${JSON.stringify('/' + path)})`)));
      ({ doc, lost } = tidy(source.doc, (path) => good.has(path)));
      result = await make();
    }
    if (!result) throw new Problem('This document could not be made into a PDF. Try Word instead.');
    return { blob: new Blob([result], { type: 'application/pdf' }), ext: 'pdf', note: explain(letter && `PDFs from DocDrip can't show some characters in this document, such as “${letter}”. Try Word instead.`) };
  }

  const writer = WRITERS[to], ext = writer.ext ?? to, name = `out.${ext}`;
  if (to === 'epub' && !doc.meta.title) doc.meta.title = { t: 'MetaInlines', c: words(title) };
  // These kinds have no place for a title, so it goes on top. A web page's title is usually in its text already.
  if (writer.bare && from !== 'html' && from !== 'epub') doc.blocks.unshift(...titleBlocks(doc.meta));
  if (to === 'pptx') doc.blocks = toSlides(doc.blocks);
  const out = await engine.convert({
    from: 'json', to: writer.to ?? to, standalone: !writer.bare, 'embed-resources': to === 'html', wrap: 'none', 'slide-level': 1, 'html-math-method': { method: 'mathml' },
    variables: { pagetitle: title, ...(to === 'typst' && { 'header-includes': TABLES }) }, 'input-files': ['in.json'], 'output-file': name,
  }, null, { 'in.json': JSON.stringify(doc), ...source.media });
  const made = out.files[name];
  if (!made) throw new Problem('This document could not be converted. It may hold nothing but pictures.');
  const pictures = Object.entries(source.media);
  if (writer.loose && pictures.length) {
    return { blob: await zip([[`${title}.${ext}`, made], ...pictures]), ext: 'zip', note: explain('Zipped with its pictures.', writer.note) };
  }
  return { blob: new Blob([made], { type: writer.type ?? 'text/plain' }), ext, note: explain(writer.note) };
}

/* ── Requests from the page, one at a time ── */
let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  const report = (progress) => self.postMessage({ id: data.id, progress });
  queue = queue.then(async () => {
    try {
      if (data.type === 'prepare') {
        self.postMessage({ id: data.id, kept: await prepare(report) });
      } else if (data.type === 'office') { // how much is still to download, or the download itself
        if (data.get) await getOffice(report);
        self.postMessage({ id: data.id, size: await officeSize() });
      } else if (data.type === 'count') {
        self.postMessage({ id: data.id, pages: await countPages(data.file, report) });
      } else if (data.type === 'join') {
        const toPdf = async (file, from) => (await convertDocument(file, from, 'pdf', report)).blob;
        self.postMessage({ id: data.id, ...(await joinPdf(data.files, PICTURES, toPdf, report)) });
      } else self.postMessage({ id: data.id, ...(await convert(data, report)) });
    } catch (e) {
      if (!(e instanceof Problem)) { console.warn(e); forget(); }
      self.postMessage({ id: data.id, error: e instanceof Problem ? e.message : 'This file could not be converted. It may be damaged, or too big for this device.' });
    }
  });
};
