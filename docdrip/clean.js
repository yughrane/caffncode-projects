// Removes what a file says about the person who made it: names, places, devices and dates of making.
// The visible contents stay as they are, and pictures are not compressed again.
import { zip, unzip } from './zip.js';
import { Problem, getPdfTools } from './engine.js';
import { loadPdf } from './pictures.js';

const ascii = (bytes, at, length) => String.fromCharCode(...bytes.subarray(at, at + length));
const join = (parts) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
};

/* ── Which way up: the one camera detail that a photo needs ── */
function readTurn(tiff) {
  try {
    const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.length), little = view.getUint16(0) === 0x4949;
    const start = view.getUint32(4, little);
    for (let i = 0; i < view.getUint16(start, little); i++) {
      const at = start + 2 + i * 12;
      if (view.getUint16(at, little) === 0x112) { const turn = view.getUint16(at + 8, little); return turn >= 1 && turn <= 8 ? turn : 1; }
    }
  } catch { /* a broken note says nothing */ }
  return 1;
}
const writeTurn = (turn) => new Uint8Array([0x49, 0x49, 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 1, 3, 0, 1, 0, 0, 0, turn, 0, 0, 0, 0, 0, 0, 0]);
const EXIF = [0x45, 0x78, 0x69, 0x66, 0, 0];
const withoutPrefix = (bytes) => (ascii(bytes, 0, 4) === 'Exif' ? bytes.subarray(6) : bytes);

/* ── Pictures ── */
export function cleanJpeg(bytes, keepTurn = true) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Problem('This picture looks damaged, or is not the kind its name says.');
  const parts = [];
  let turn = 1, at = 2, first = 0;
  while (at < bytes.length) {
    if (bytes[at] !== 0xff) throw new Problem('This picture looks damaged.');
    while (bytes[at + 1] === 0xff) at++;
    const kind = bytes[at + 1];
    if (kind === 0xd9 || kind === undefined) break; // the end; cameras hide more pictures and videos after it
    let end = at + 2 + ((bytes[at + 2] << 8) | bytes[at + 3]);
    const name = ascii(bytes, at + 4, 11);
    let keep = true;
    if (kind === 0xda) while (end < bytes.length && !(bytes[end] === 0xff && bytes[end + 1] !== 0 && bytes[end + 1] !== 0xff && !(bytes[end + 1] >= 0xd0 && bytes[end + 1] <= 0xd7))) end++;
    else if (kind === 0xe1 && name.startsWith('Exif')) { turn = readTurn(bytes.subarray(at + 10, end)); keep = false; }
    else if (kind === 0xe0) keep = name.startsWith('JFIF');
    else if (kind === 0xe2) keep = name === 'ICC_PROFILE'; // colours
    else if (kind === 0xee) keep = name.startsWith('Adobe'); // colours
    else if ((kind >= 0xe1 && kind <= 0xef) || kind === 0xfe) keep = false;
    if (keep) { parts.push(bytes.subarray(at, end)); if (kind === 0xe0) first = parts.length; }
    at = end;
  }
  if (turn > 1 && keepTurn) parts.splice(first, 0, new Uint8Array([0xff, 0xe1, 0, 34, ...EXIF, ...writeTurn(turn)]));
  return { bytes: join([new Uint8Array([0xff, 0xd8]), ...parts, new Uint8Array([0xff, 0xd9])]), turn };
}

const PNG_KEEP = ['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'cICP', 'sBIT', 'bKGD', 'pHYs', 'acTL', 'fcTL', 'fdAT'];
function cleanPng(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length), parts = [bytes.subarray(0, 8)];
  if (ascii(bytes, 1, 3) !== 'PNG') throw new Problem('This picture looks damaged, or is not the kind its name says.');
  for (let at = 8; at + 12 <= bytes.length;) {
    const end = at + 12 + view.getUint32(at), name = ascii(bytes, at + 4, 4);
    if (PNG_KEEP.includes(name)) parts.push(bytes.subarray(at, end));
    if (name === 'IEND') break;
    at = end;
  }
  return join(parts);
}

function cleanWebp(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length), parts = [];
  if (ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WEBP') throw new Problem('This picture looks damaged, or is not the kind its name says.');
  let turn = 1;
  for (let at = 12; at + 8 <= bytes.length;) {
    const size = view.getUint32(at + 4, true), end = at + 8 + size + (size & 1), name = ascii(bytes, at, 4);
    if (name === 'EXIF') turn = readTurn(withoutPrefix(bytes.subarray(at + 8, at + 8 + size)));
    else if (['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ANIM', 'ANMF', 'ICCP'].includes(name)) parts.push(bytes.slice(at, end));
    at = end;
  }
  const main = parts.find((part) => ascii(part, 0, 4) === 'VP8X');
  if (main) main[8] &= ~0x0c; // it no longer has camera notes
  if (main && turn > 1) { main[8] |= 0x08; parts.push(new Uint8Array([0x45, 0x58, 0x49, 0x46, 26, 0, 0, 0, ...writeTurn(turn)])); }
  const body = join(parts), head = new Uint8Array(12);
  head.set(bytes.subarray(0, 12));
  new DataView(head.buffer).setUint32(4, body.length + 4, true);
  return join([head, body]);
}
const PICTURES = { jpg: (bytes) => cleanJpeg(bytes).bytes, png: cleanPng, webp: cleanWebp };
const TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', odt: 'application/vnd.oasis.opendocument.text' };

/* ── PDF ── */
async function cleanPdf(bytes, report) {
  const { PDFName, PDFDict, PDFArray, PDFRef, PDFStream, PDFRawStream, PDFString } = await getPdfTools(report);
  const pdf = await loadPdf(bytes, report), { context } = pdf, name = (text) => PDFName.of(text);
  const info = context.trailerInfo;
  delete info.Info;
  delete info.ID;
  let names = false, attached = false;
  // Follow the document from its start. What nothing points to any more, such as deleted text, is left behind.
  const seen = new Set(), todo = [info.Root];
  while (todo.length) {
    let thing = todo.pop();
    if (thing instanceof PDFRef) {
      if (seen.has(thing)) continue;
      seen.add(thing);
      const ref = thing;
      thing = context.lookup(ref);
      if (thing instanceof PDFRawStream) {
        const filter = thing.dict.lookup(name('Filter'));
        if (filter === name('DCTDecode') || (filter instanceof PDFArray && filter.size() === 1 && filter.lookup(0) === name('DCTDecode'))) {
          try { thing = PDFRawStream.of(thing.dict, cleanJpeg(thing.contents).bytes); context.assign(ref, thing); } catch { /* leave a picture that can't be read */ }
        }
      }
    }
    if (thing instanceof PDFStream) thing = thing.dict;
    if (thing instanceof PDFDict) {
      for (const key of ['Metadata', 'PieceInfo', 'LastModified']) thing.delete(name(key));
      if (thing.has(name('EmbeddedFiles')) || thing.get(name('Subtype')) === name('FileAttachment')) attached = true;
      const kind = thing.get(name('Subtype'));
      // A comment names its writer in T. In a form field, T is the field's own name.
      if (thing.has(name('T')) && thing.has(name('Rect')) && kind !== name('Widget')) { thing.set(name('T'), PDFString.of('Author')); names = true; }
      todo.push(...thing.values());
    } else if (thing instanceof PDFArray) todo.push(...thing.asArray());
  }
  for (const [ref] of context.enumerateIndirectObjects()) if (!seen.has(ref)) context.delete(ref);
  return { bytes: await pdf.save({ updateFieldAppearances: false }), more: [names && 'Comments are still there, without names.', attached && 'It has attached files, which were not changed.'] };
}

/* ── Word and OpenDocument: a ZIP of small files ── */
async function cleanOffice(file, from) {
  let entries;
  try { entries = await unzip(file); } catch { throw new Problem('This file looks damaged, has a password, or is not the kind its name says.'); }
  let names = false;
  const drop = from === 'docx' ? /^docProps\// : /^Thumbnails\//;
  const out = [];
  for (const entry of entries) {
    if (drop.test(entry.name)) continue;
    const kind = entry.name.match(/\.(jpe?g|png|webp)$/i)?.[1].toLowerCase().replace('jpeg', 'jpg');
    const edit = (from === 'docx' ? /^(_rels\/\.rels|\[Content_Types\]\.xml|word\/[^/]*\.xml)$/ : /^(meta|content|styles|settings|META-INF\/manifest)\.xml$/).test(entry.name);
    if (kind) {
      try { out.push([entry.name, new Blob([PICTURES[kind](await entry.bytes())])]); } catch { out.push([entry.name, entry]); }
    } else if (edit) {
      const before = new TextDecoder().decode(await entry.bytes());
      const swap = (text, pattern, value) => text.replace(pattern, (...found) => { names = true; return typeof value === 'function' ? value(...found) : value; });
      let text = before;
      if (from === 'docx') {
        text = text.replace(/<Relationship\b[^>]*Target="\/?docProps\/[^>]*?\/>/g, '').replace(/<Override\b[^>]*PartName="\/docProps\/[^>]*?\/>/g, '')
          .replace(/<w:rsids>.*?<\/w:rsids>/s, '').replace(/<w15:presenceInfo\b[^>]*\/>/g, '');
        text = swap(text, /\b(w|w15):author=("[^"]*"|'[^']*')/g, (all, space) => `${space}:author="Author"`);
        text = text.replace(/\bw:initials=("[^"]*"|'[^']*')/g, 'w:initials="A"');
      } else {
        if (entry.name === 'meta.xml') text = text.replace(/(<office:meta\b[^>]*>).*(<\/office:meta>)/s, '$1$2');
        else text = swap(text, /(<dc:creator>)[^<]*(<\/dc:creator>)/g, (all, open, close) => `${open}Author${close}`);
        text = text.replace(/(<meta:creator-initials>)[^<]*/g, '$1A').replace(/<manifest:file-entry\b[^>]*full-path="Thumbnails\/[^>]*?\/>/g, '')
          .replace(/(<config:config-item\b[^>]*config:name="Printer(?:Name|Setup)"[^>]*>)[^<]*/g, '$1');
      }
      out.push([entry.name, text === before ? entry : new Blob([text])]);
    } else out.push([entry.name, entry]);
  }
  return { bytes: await zip(out, true), more: [names && 'Comments and tracked changes are still there, without names.'] };
}

export async function cleanFile(file, from, report) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const { bytes: made, more = [] } = from === 'pdf' ? await cleanPdf(bytes, report) : from in PICTURES ? { bytes: PICTURES[from](bytes) } : await cleanOffice(file, from);
  return { blob: new Blob([made], { type: TYPES[from] }), ext: from, suffix: '-clean', note: ['Hidden details removed.', ...more].filter(Boolean).join(' ') };
}
