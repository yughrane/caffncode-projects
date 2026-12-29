// Downloads the converters once, keeps them, and starts each one when a file needs it.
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
  'pdf-data.gz.bin': 1566776, 'pdf-tools.js': 614304,
  'tiff.js': 85593, 'heic.js': 133768, 'heic.wasm.gz.bin': 491219,
  'reader.js': 148825, 'reader.wasm.gz.bin': 1058113, 'eng.traineddata.gz.bin': 2944699, 'hin.traineddata.gz.bin': 1388845,
  'office.js': 414601, 'office.wasm.gz.bin': 48600040, 'office.data.gz.bin': 8169894,
};
const all = Object.keys(SIZES).slice(0, -3); // without the optional part
const PARTS = { pandoc: all.slice(0, 2), typst: all.slice(2, 12), pdf: all.slice(12, 14), pdfData: all.slice(14, 15), pdfTools: all.slice(15, 16), tiff: all.slice(16, 17), heic: all.slice(17, 19), reader: all.slice(19) };
const HINDI = all.filter((name) => /Devanagari/.test(name)), OFFICE = [...Object.keys(SIZES).slice(-3), ...HINDI];
const FONTS = PARTS.typst.filter((name) => /\.[ot]tf\./.test(name));

export class Problem extends Error {} // a message meant for the visitor

/* ── The engine's files ── */
const openCache = () => caches.open(CACHE).catch(() => null);

// Downloads what is missing and keeps it. Returns the files that the browser refused to keep.
async function download(names, report) {
  const cache = await openCache(), loose = new Map(), missing = [];
  for (const name of names) if (!(await cache?.match(ENGINE + name))) missing.push(name);
  const total = missing.reduce((sum, name) => sum + SIZES[name], 0);
  let loaded = 0, told = 0;
  for (const name of missing) {
    let blob, headers;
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
      // The kept copy has the same security rules as the original. LibreOffice's threads don't start without them.
      headers = new Headers(response.headers);
      for (const name of ['Content-Encoding', 'Content-Length']) headers.delete(name);
      headers.set('Content-Type', blob.type);
    } catch {
      throw new Problem('The converter did not finish downloading. Check your connection and try again.');
    }
    try { await cache.put(ENGINE + name, new Response(blob, { headers })); } catch { loose.set(name, blob); }
  }
  if (total) report({ loaded: total, total });
  return loose;
}
const kept = async (name, loose) => loose.get(name) || (await (await openCache()).match(ENGINE + name)).blob();
async function unpack(name, loose) {
  const blob = await kept(name, loose);
  return new Uint8Array(await new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}

let pandoc, typst, pdfjs, pdfData, pdfTools, tiff, heic, reader;
// After a crash the engine's memory can't be trusted, so the next file starts a new one.
export function forget() { pandoc = typst = heic = reader = null; }
export async function prepare(report) { return !(await download(all, report)).size; }
// One of the engine's scripts that needs nothing else.
async function script(part, report) {
  await download(PARTS[part], report);
  return import(ENGINE + PARTS[part][0]);
}
export async function getPandoc(report) {
  if (pandoc) return pandoc;
  const loose = await download(PARTS.pandoc, report);
  const { createPandocInstance } = await import(ENGINE + 'pandoc.js');
  return (pandoc = await createPandocInstance(await unpack('pandoc.wasm.gz.bin', loose)));
}
export async function getTypst(report) {
  if (typst) return typst;
  const loose = await download(PARTS.typst, report);
  const { default: init, TypstCompilerBuilder } = await import(ENGINE + 'typst.js');
  await init({ module_or_path: await unpack('typst.wasm.gz.bin', loose) });
  const builder = new TypstCompilerBuilder();
  builder.set_dummy_access_model();
  for (const font of FONTS) await builder.add_raw_font(await unpack(font, loose));
  return (typst = await builder.build());
}
export async function getPdf(report) {
  if (pdfjs) return pdfjs;
  await download(PARTS.pdf, report);
  self.pdfjsWorker = await import(ENGINE + 'pdf.worker.js'); // run it here, not in a worker of its own
  return (pdfjs = await import(ENGINE + 'pdf.js'));
}

// What PDF.js asks for while it draws: letter tables, the standard fonts, and readers for scanned pictures.
async function pdfFile(name, report) {
  if (!pdfData) {
    const bytes = await unpack('pdf-data.gz.bin', await download(PARTS.pdfData, report));
    const start = 4 + new DataView(bytes.buffer).getUint32(0, true);
    pdfData = { bytes, start, list: JSON.parse(new TextDecoder().decode(bytes.subarray(4, start))) };
  }
  const [at, length] = pdfData.list[name];
  return pdfData.bytes.slice(pdfData.start + at, pdfData.start + at + length);
}
// Opens a PDF to read or draw it. PDF.js expects a page around it, so it gets a worker's own canvas instead.
export async function openPdf(bytes, report) {
  const { getDocument } = await getPdf(report);
  try {
    return await getDocument({
      data: bytes, useSystemFonts: false, disableFontFace: true, isEvalSupported: false, useWorkerFetch: false,
      cMapUrl: '/', cMapPacked: true, standardFontDataUrl: '/', wasmUrl: '/',
      BinaryDataFactory: class { fetch({ filename }) { return pdfFile(filename, report); } },
      CanvasFactory: class {
        create(width, height) { const canvas = new OffscreenCanvas(width, height); return { canvas, context: canvas.getContext('2d', { willReadFrequently: true }) }; }
        reset(made, width, height) { made.canvas.width = width; made.canvas.height = height; }
        destroy(made) { made.canvas.width = made.canvas.height = 0; made.canvas = made.context = null; }
        getNoAlphaContext(canvas) { return canvas.getContext('2d', { alpha: false, willReadFrequently: true }); }
      },
      FilterFactory: class {
        addFilter() { return 'none'; } addHCMFilter() { return 'none'; } addAlphaFilter() { return 'none'; }
        addLuminosityFilter() { return 'none'; } addHighlightHCMFilter() { return 'none'; } addKnockoutFilter() { return 'none'; }
        destroy() {}
      },
    }).promise;
  } catch (e) {
    throw new Problem(e?.name === 'PasswordException' ? 'This PDF has a password. Save a copy without one first.' : 'This PDF looks damaged, so it could not be read.');
  }
}
export const getPdfTools = async (report) => (pdfTools ??= await script('pdfTools', report));
export const getTiff = async (report) => (tiff ??= (await script('tiff', report)).default);
export async function getHeic(report) {
  if (heic) return heic;
  const loose = await download(PARTS.heic, report);
  const { default: start } = await import(ENGINE + 'heic.js');
  const engine = start({ wasmBinary: await unpack('heic.wasm.gz.bin', loose) });
  await engine.ready;
  return (heic = engine);
}
// Tesseract, which reads the words in pictures, with English and Hindi.
export async function getReader(report) {
  if (reader) return reader;
  const loose = await download(PARTS.reader, report);
  const { default: start } = await import(ENGINE + 'reader.js');
  const engine = await start({ wasmBinary: await unpack('reader.wasm.gz.bin', loose), print() {}, printErr() {} });
  for (const language of ['eng', 'hin']) engine.FS.writeFile(`${language}.traineddata`, await unpack(`${language}.traineddata.gz.bin`, loose));
  return (reader = { engine, font: engine.FS.readFile('/pdf.ttf') });
}

// LibreOffice, which reads old Office files. It is big, so the page asks first.
let office = null; // what the browser refused to keep, for this visit
export async function officeSize() {
  const cache = await openCache(), here = await Promise.all(OFFICE.map(async (name) => office || (await cache?.match(ENGINE + name))));
  return OFFICE.reduce((sum, name, i) => sum + (here[i] ? 0 : SIZES[name]), 0);
}
export async function getOffice(report) { office = new Map([...(office ?? []), ...(await download(OFFICE.filter((name) => !office?.has(name)), report))]); }
export async function runOffice(file, from, to, report) {
  await getOffice(report);
  const [, wasm, data, ...fonts] = await Promise.all(OFFICE.map((name) => kept(name, office)));
  const worker = new Worker('old-office.js');
  const made = await new Promise((done) => {
    const late = setTimeout(() => done({ error: 'Too slow' }), 180000);
    worker.onmessage = ({ data }) => { clearTimeout(late); done(data); };
    worker.onerror = (e) => { e.preventDefault(); clearTimeout(late); done({ error: e.message }); };
    worker.postMessage({ engine: ENGINE + 'office.js', wasm, data, fonts: fonts.map((blob, i) => [HINDI[i].replace('.gz.bin', ''), blob]), file, from, to });
  });
  worker.terminate();
  if (made.unread) throw new Problem('This file could not be opened. It may be damaged, or have a password.');
  if (!made.blob) { console.warn(made.error); throw new Problem('This file could not be converted. It may be too big for this device, so try a computer.'); }
  return made.blob;
}
