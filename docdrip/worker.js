// Converts documents on the visitor's device. Pandoc reads and writes every format except PDF:
// Typst writes PDFs, and PDF.js reads the text out of them.
import { zip } from './zip.js';
import { Problem, forget, getPandoc, getTypst, openPdf, prepare } from './engine.js';
import { cleanFile, cleanJpeg } from './clean.js';
import { changePdf, countPages, joinPdf, pdfToPictures, pictureTo } from './pictures.js';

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

async function readPdf(bytes, report) {
  const pdf = await openPdf(bytes, report);
  const lines = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    let line = null;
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
  if (!lines.length) throw new Problem('This PDF holds no text. It may be a scan, which DocDrip cannot read.');

  // Body text is the size that most letters have. Clearly larger lines are headings.
  const count = new Map();
  for (const l of lines) count.set(Math.round(l.height), (count.get(Math.round(l.height)) || 0) + l.text.length);
  const body = [...count].sort((a, b) => b[1] - a[1])[0][0] || 1;
  const blocks = [];
  let last = null;
  for (const l of lines) {
    const level = l.height > body * 1.6 ? 1 : l.height > body * 1.2 ? 2 : 0;
    const gap = last ? last.y - l.y : 0;
    const starts = !last || level !== last.level || gap > l.height * 1.9 || gap < 0 || /^\s*([•▪◦‣–]|\d+[.)])\s/.test(l.text);
    // A paragraph can run on over a page break.
    const runsOn = last && l.page !== last.page && !level && !last.level && !/[.!?:”"]\s*$/.test(last.text);
    if (starts && !runsOn) blocks.push({ level, text: l.text });
    else {
      const b = blocks.at(-1);
      b.text = /\p{L}-\s*$/u.test(b.text) && /^\s*\p{Ll}/u.test(l.text) ? b.text.replace(/-\s*$/, '') + l.text.trimStart() : `${b.text} ${l.text}`;
    }
    last = { ...l, level };
  }
  return blocks.map((b) => (b.level ? { t: 'Header', c: [b.level, ['', [], []], words(b.text)] } : { t: 'Para', c: words(b.text) }));
}

const READERS = { docx: 'docx', odt: 'odt', epub: 'epub', rtf: 'rtf', html: 'html', md: 'markdown+lists_without_preceding_blankline+autolink_bare_uris' };
const VERSION = [1, 23, 1];

// Every document becomes Pandoc's own tree first, so one set of rules covers all formats.
async function read(file, from, report) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (from === 'pdf') return { doc: { 'pandoc-api-version': VERSION, meta: {}, blocks: await readPdf(bytes, report) }, media: {} };
  if (from === 'txt') return { doc: { 'pandoc-api-version': VERSION, meta: {}, blocks: readText(decode(bytes)) }, media: {} };
  const engine = await getPandoc(report);
  const text = from === 'md' || from === 'html';
  const input = `in.${from}`;
  const out = await engine.convert({ from: READERS[from], to: 'json', 'input-files': [input], 'extract-media': 'media' }, null, { [input]: text ? decode(bytes) : file });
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
    if (node.t === 'Span' && node.c[0][1].includes('placeholder')) lost++; // Pandoc puts these where it found no picture
    if ((node.t === 'Str' || node.t === 'Code' || node.t === 'CodeBlock') && !letter) letter = JSON.stringify(node.c).match(PDF_LETTERS)?.[0] ?? null;
    return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, walk(value)]));
  };
  return { doc: { ...doc, meta: walk(doc.meta), blocks: walk(doc.blocks) }, lost, letter };
}

const WRITERS = {
  docx: { to: 'docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  odt: { to: 'odt', type: 'application/vnd.oasis.opendocument.text' },
  epub: { to: 'epub', type: 'application/epub+zip' },
  rtf: { to: 'rtf', type: 'application/rtf' },
  html: { to: 'html', type: 'text/html' },
  md: { to: 'gfm+footnotes', type: 'text/markdown' },
  txt: { to: 'plain', type: 'text/plain' },
};

const CHANGES = ['split', 'pick', 'right', 'left', 'over'];
const PICTURES = ['jpg', 'png', 'webp', 'gif', 'svg', 'heic', 'tiff', 'bmp', 'avif'];

async function convert({ file, from, to, pages }, report) {
  if (to === 'clean') return cleanFile(file, from, report);
  if (PICTURES.includes(from)) return pictureTo(file, from, to, report);
  if (from === 'pdf' && CHANGES.includes(to)) return changePdf(file, to, pages, report);
  if (from === 'pdf' && PICTURES.includes(to)) return pdfToPictures(file, to, report);
  return convertDocument(file, from, to, report);
}

async function convertDocument(file, from, to, report) {
  const source = await read(file, from, report);
  const usable = (path) => Object.hasOwn(source.media, path) && (to !== 'pdf' || PDF_PICTURES.test(path));
  let { doc, lost, letter } = tidy(source.doc, usable);
  const engine = await getPandoc(report);
  const title = file.name.replace(/\.[^.]+$/, '');
  const explain = (...more) => [
    from === 'pdf' && 'Text only, as it came from a PDF.',
    lost && (lost === 1 ? '1 picture could not be included.' : `${lost} pictures could not be included.`),
    ...more,
  ].filter(Boolean).join(' ');

  if (to === 'pdf') {
    const compiler = await getTypst(report);
    const print = (typst) => {
      compiler.add_source('/main.typ', typst);
      try { return compiler.compile('/main.typ', undefined, 'pdf', 2).result; } catch (e) { console.warn(e); return null; }
    };
    const make = async () => {
      const { stdout } = await engine.convert({ from: 'json', to: 'typst', standalone: true, variables: { mainfont: 'Noto Sans', papersize: 'a4' }, 'input-files': ['in.json'] }, null, { 'in.json': JSON.stringify(doc), ...source.media });
      return print(stdout.replace('justify: true', 'justify: false'));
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

  const writer = WRITERS[to], name = `out.${to}`;
  if (to === 'epub' && !doc.meta.title) doc.meta.title = { t: 'MetaInlines', c: words(title) };
  const out = await engine.convert({
    from: 'json', to: writer.to, standalone: to !== 'md' && to !== 'txt', 'embed-resources': to === 'html', wrap: 'none',
    variables: { pagetitle: title }, 'input-files': ['in.json'], 'output-file': name,
  }, null, { 'in.json': JSON.stringify(doc), ...source.media });
  const made = out.files[name];
  if (!made) throw new Problem('This document could not be converted. It may hold nothing but pictures.');
  const pictures = Object.entries(source.media);
  if (to === 'md' && pictures.length) {
    return { blob: await zip([[`${title}.md`, made], ...pictures]), ext: 'zip', note: explain('Zipped with its pictures.') };
  }
  return { blob: new Blob([made], { type: writer.type }), ext: to, note: explain() };
}

/* ── Requests from the page, one at a time ── */
let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  const report = (progress) => self.postMessage({ id: data.id, progress });
  queue = queue.then(async () => {
    try {
      if (data.type === 'prepare') {
        self.postMessage({ id: data.id, kept: await prepare(report) });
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
