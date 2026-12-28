// Converts documents on the visitor's device. Pandoc reads and writes every format except PDF:
// Typst writes PDFs, and PDF.js reads the text out of them.
import { zip } from './zip.js';

const CACHE = 'docdrip-1'; // the same name as in sw.js
const ENGINE = new URL('engine/1/', self.location.href).href;
// Download sizes in bytes. A test checks them.
const SIZES = {
  'pandoc.js': 56355, 'pandoc.wasm.gz.bin': 16858163,
  'typst.js': 60082, 'typst.wasm.gz.bin': 10767645,
  'NotoSans-Regular.ttf.gz.bin': 314321, 'NotoSans-Bold.ttf.gz.bin': 321094, 'NotoSans-Italic.ttf.gz.bin': 324288, 'NotoSans-BoldItalic.ttf.gz.bin': 330058,
  'NotoSansDevanagari-Regular.ttf.gz.bin': 101760, 'NotoSansDevanagari-Bold.ttf.gz.bin': 105148,
  'DejaVuSansMono.ttf.gz.bin': 203057, 'NewCMMath-Regular.otf.gz.bin': 863150,
  'pdf.js': 537769, 'pdf.worker.js': 1327591,
};
const all = Object.keys(SIZES);
const PARTS = { pandoc: all.slice(0, 2), typst: all.slice(2, 12), pdf: all.slice(12) };
const FONTS = PARTS.typst.filter((name) => /\.[ot]tf\./.test(name));

class Problem extends Error {} // a message meant for the visitor

/* ── The engine's files ── */
const openCache = () => caches.open(CACHE).catch(() => null);

// Downloads what is missing and keeps it. Returns the files that the browser refused to keep.
async function download(names, report) {
  const cache = await openCache(), loose = new Map(), missing = [];
  for (const name of names) if (!(await cache?.match(ENGINE + name))) missing.push(name);
  const total = missing.reduce((sum, name) => sum + SIZES[name], 0);
  let loaded = 0, told = 0;
  for (const name of missing) {
    let blob;
    try {
      const response = await fetch(ENGINE + name);
      if (!response.ok) throw new Error();
      const chunks = [], reader = response.body.getReader();
      for (let step; !(step = await reader.read()).done;) {
        chunks.push(step.value);
        loaded += step.value.length;
        if (loaded - told > 250000) { told = loaded; report({ loaded: Math.min(loaded, total - 1), total }); }
      }
      blob = new Blob(chunks, { type: name.endsWith('.js') ? 'text/javascript' : 'application/octet-stream' });
    } catch {
      throw new Problem('The converter did not finish downloading. Check your connection and try again.');
    }
    try { await cache.put(ENGINE + name, new Response(blob)); } catch { loose.set(name, blob); }
  }
  if (total) report({ loaded: total, total });
  return loose;
}
async function unpack(name, loose) {
  const blob = loose.get(name) || await (await (await openCache()).match(ENGINE + name)).blob();
  return new Uint8Array(await new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}

let pandoc, typst, pdfjs;
async function getPandoc(report) {
  if (pandoc) return pandoc;
  const loose = await download(PARTS.pandoc, report);
  const { createPandocInstance } = await import(ENGINE + 'pandoc.js');
  return (pandoc = await createPandocInstance(await unpack('pandoc.wasm.gz.bin', loose)));
}
async function getTypst(report) {
  if (typst) return typst;
  const loose = await download(PARTS.typst, report);
  const { default: init, TypstCompilerBuilder } = await import(ENGINE + 'typst.js');
  await init({ module_or_path: await unpack('typst.wasm.gz.bin', loose) });
  const builder = new TypstCompilerBuilder();
  builder.set_dummy_access_model();
  for (const font of FONTS) await builder.add_raw_font(await unpack(font, loose));
  return (typst = await builder.build());
}
async function getPdf(report) {
  if (pdfjs) return pdfjs;
  await download(PARTS.pdf, report);
  self.pdfjsWorker = await import(ENGINE + 'pdf.worker.js'); // run it here, not in a worker of its own
  return (pdfjs = await import(ENGINE + 'pdf.js'));
}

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
  const { getDocument } = await getPdf(report);
  let pdf;
  try {
    pdf = await getDocument({ data: bytes, useSystemFonts: false, disableFontFace: true, isEvalSupported: false }).promise;
  } catch (e) {
    throw new Problem(e?.name === 'PasswordException' ? 'This PDF has a password. Save a copy without one first.' : 'This PDF looks damaged, so it could not be read.');
  }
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

async function convert({ file, from, to }, report) {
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
        const loose = await download(all, report);
        self.postMessage({ id: data.id, kept: !loose.size });
      } else self.postMessage({ id: data.id, ...(await convert(data, report)) });
    } catch (e) {
      // After a crash the engine's memory can't be trusted, so the next document starts a new one.
      if (!(e instanceof Problem)) { console.warn(e); pandoc = typst = null; }
      self.postMessage({ id: data.id, error: e instanceof Problem ? e.message : 'This document could not be converted. It may be damaged, or too big for this device.' });
    }
  });
};
