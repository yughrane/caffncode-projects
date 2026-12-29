// Pictures to PDF and back, and changes to the pages of a PDF.
import { zip } from './zip.js';
import { Problem, getHeic, getPdfTools, getTiff, getTypst, openPdf } from './engine.js';
import { cleanJpeg } from './clean.js';

const TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp', avif: 'image/avif', heic: 'image/heic' };
const DAMAGED = 'This picture looks damaged, or is a kind that this browser cannot read.';
const SMALLER = 'Made smaller, because this browser cannot hold it at full size.';
const PIXELS = 16_000_000; // what an iPhone's canvas can hold

/* ── Reading pictures ── */
// Draws at full size if the browser can. Safari gives an empty canvas instead of an error, so look at one dot.
function paint(width, height, draw, white) {
  for (const scale of [1, Math.min(1, Math.sqrt(PIXELS / (width * height)))]) {
    const canvas = new OffscreenCanvas(Math.max(1, Math.floor(width * scale)), Math.max(1, Math.floor(height * scale)));
    const context = canvas.getContext('2d');
    if (!context) continue;
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    if (!context.getImageData(0, 0, 1, 1).data[3]) continue;
    if (!white) context.clearRect(0, 0, canvas.width, canvas.height);
    context.scale(canvas.width / width, canvas.height / height);
    draw(context);
    return { canvas, smaller: scale < 1 };
  }
  throw new Problem('This picture is too big for this device.');
}
function paintDots(data, width, height, white) {
  const dots = new OffscreenCanvas(width, height);
  dots.getContext('2d').putImageData(new ImageData(data, width, height), 0, 0);
  return paint(width, height, (context) => context.drawImage(dots, 0, 0), white);
}

// Every picture in the file: a TIFF can hold many, the others give one.
async function readPictures(file, from, white, report) {
  if (from === 'tiff') {
    const tiff = await getTiff(report), bytes = await file.arrayBuffer(), out = [];
    try {
      for (const page of tiff.decode(bytes)) {
        tiff.decodeImage(bytes, page);
        if (page.width && page.height) out.push(paintDots(new Uint8ClampedArray(tiff.toRGBA8(page)), page.width, page.height, white));
      }
    } catch (e) { if (e instanceof Problem) throw e; console.warn(e); }
    if (!out.length) throw new Problem(DAMAGED);
    return out;
  }
  let bitmap = null;
  try { bitmap = await createImageBitmap(new Blob([file], { type: TYPES[from] })); } catch { /* most browsers can't read HEIC by themselves */ }
  if (bitmap) {
    const made = paint(bitmap.width, bitmap.height, (context) => context.drawImage(bitmap, 0, 0), white);
    bitmap.close();
    return [made];
  }
  if (from !== 'heic') throw new Problem(DAMAGED);
  const engine = await getHeic(report);
  const image = new engine.HeifDecoder().decode(new Uint8Array(await file.arrayBuffer()))[0];
  if (!image) throw new Problem(DAMAGED);
  const width = image.get_width(), height = image.get_height();
  const shown = await new Promise((done) => image.display({ data: new Uint8ClampedArray(width * height * 4), width, height }, done));
  image.free();
  if (!shown) throw new Problem(DAMAGED);
  return [paintDots(shown.data, width, height, white)];
}
const toBlob = (canvas, to) => canvas.convertToBlob({ type: TYPES[to], quality: 0.92 });

// SVG drawings are lines, not dots, so Typst makes them a PDF page of the same size.
async function drawingToPdf(file, report) {
  const typst = await getTypst(report);
  typst.reset();
  typst.reset_shadow();
  typst.map_shadow('/drawing.svg', new Uint8Array(await file.arrayBuffer()));
  typst.add_source('/main.typ', '#set page(width: auto, height: auto, margin: 0pt)\n#image("/drawing.svg")');
  let made;
  try { made = typst.compile('/main.typ', undefined, 'pdf', 2).result; } catch (e) { console.warn(e); }
  if (!made) throw new Problem(DAMAGED);
  return made;
}

/* ── PDF pages ── */
export async function loadPdf(bytes, report) {
  const { PDFDocument, EncryptedPDFError } = await getPdfTools(report);
  try {
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
    pdf.getPageCount();
    return pdf;
  } catch (e) {
    throw new Problem(e instanceof EncryptedPDFError ? 'This PDF is protected, so it cannot be changed. Save a copy without protection first.' : 'This PDF looks damaged, so it could not be read.');
  }
}
export const countPages = async (file, report) => (await loadPdf(await file.arrayBuffer(), report)).getPageCount();
const newPdf = async (report) => (await getPdfTools(report)).PDFDocument.create({ updateMetadata: false });
export const savePdf = async (pdf) => new Blob([await pdf.save({ updateFieldAppearances: false })], { type: 'application/pdf' });
const hasForm = (pdf) => pdf.catalog.getAcroForm()?.dict.lookup(pdf.context.obj('Fields'))?.size?.() > 0;
const FORM = 'Its form fields can no longer be filled in.';

async function copyPages(into, bytes, pages, report) {
  const pdf = await loadPdf(bytes, report);
  for (const page of await into.copyPages(pdf, pages ?? pdf.getPageIndices())) into.addPage(page);
  return hasForm(pdf);
}

// One page for each picture, in the picture's own shape and as long as A4.
async function addPicture(pdf, file, from, report) {
  const { degrees } = await getPdfTools(report);
  if (from === 'svg') { await copyPages(pdf, await drawingToPdf(file, report), null, report); return false; }
  const place = (image, turn = 0) => {
    const scale = 841.89 / Math.max(image.width, image.height), size = [image.width * scale, image.height * scale];
    const page = pdf.addPage(size);
    page.drawImage(image, { x: 0, y: 0, width: size[0], height: size[1] });
    if (turn) page.setRotation(degrees(turn));
  };
  if (from === 'jpg') {
    // A photo goes in as it is, without its camera notes and without losing quality.
    try {
      const { bytes, turn } = cleanJpeg(new Uint8Array(await file.arrayBuffer()));
      const angle = { 1: 0, 3: 180, 6: 90, 8: 270 }[turn];
      if (angle !== undefined) { place(await pdf.embedJpg(bytes), angle); return false; }
    } catch { /* let the browser try to read it */ }
  }
  let smaller = false;
  const exact = from === 'png' || from === 'gif';
  for (const made of await readPictures(file, from, !exact, report)) {
    const bytes = await (await toBlob(made.canvas, exact ? 'png' : 'jpg')).arrayBuffer();
    place(exact ? await pdf.embedPng(bytes) : await pdf.embedJpg(bytes));
    smaller ||= made.smaller;
  }
  return smaller;
}

const numbered = (count, n) => String(n).padStart(String(count).length, '0');
// One file by itself, or several in a ZIP.
async function pack(file, blobs, ext, note = '') {
  if (blobs.length === 1) return { blob: blobs[0], ext, note };
  const stem = file.name.replace(/\.[^.]+$/, '');
  return { blob: await zip(blobs.map((blob, i) => [`${stem}-${numbered(blobs.length, i + 1)}.${ext}`, blob])), ext: 'zip', note };
}

export async function pictureTo(file, from, to, report) {
  if (to === 'pdf') {
    const pdf = await newPdf(report);
    const smaller = await addPicture(pdf, file, from, report);
    return { blob: await savePdf(pdf), ext: 'pdf', note: smaller ? SMALLER : '' };
  }
  if (from === 'svg') return pdfToPictures(new File([await drawingToPdf(file, report)], file.name), to, report);
  const made = await readPictures(file, from, to === 'jpg', report);
  return pack(file, await Promise.all(made.map(({ canvas }) => toBlob(canvas, to))), to, made.some((m) => m.smaller) ? SMALLER : '');
}

export async function pdfToPictures(file, to, report) {
  const pdf = await openPdf(new Uint8Array(await file.arrayBuffer()), report), blobs = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n), size = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: Math.min(2, Math.sqrt(PIXELS / (size.width * size.height))) });
    const canvas = new OffscreenCanvas(Math.max(1, Math.floor(viewport.width)), Math.max(1, Math.floor(viewport.height)));
    await page.render({ canvas: null, canvasContext: canvas.getContext('2d', { willReadFrequently: true }), viewport }).promise;
    blobs.push(await toBlob(canvas, to));
    canvas.width = canvas.height = 0;
    page.cleanup();
  }
  await pdf.loadingTask.destroy();
  return pack(file, blobs, to);
}

export async function changePdf(file, to, pages, report) {
  const bytes = await file.arrayBuffer();
  if (to === 'pick') {
    const pdf = await newPdf(report), form = await copyPages(pdf, bytes, pages, report);
    return { blob: await savePdf(pdf), ext: 'pdf', suffix: '-pages', note: form ? FORM : '' };
  }
  const pdf = await loadPdf(bytes, report);
  if (to === 'split') {
    const blobs = [];
    for (const n of pdf.getPageIndices()) {
      const one = await newPdf(report);
      one.addPage((await one.copyPages(pdf, [n]))[0]);
      blobs.push(await savePdf(one));
    }
    return { ...(await pack(file, blobs, 'pdf', hasForm(pdf) ? FORM : '')), suffix: '-pages' };
  }
  const { degrees } = await getPdfTools(report), angle = { right: 90, over: 180, left: 270 }[to];
  for (const page of pdf.getPages()) page.setRotation(degrees((((page.getRotation().angle + angle) % 360) + 360) % 360));
  return { blob: await savePdf(pdf), ext: 'pdf', suffix: '-turned', note: '' };
}

export async function joinPdf(files, kinds, toPdf, report) {
  const pdf = await newPdf(report), notes = new Set();
  for (const { file, from } of files) {
    try {
      if (kinds.includes(from)) { if (await addPicture(pdf, file, from, report)) notes.add('Some pictures were made smaller, because this browser cannot hold them at full size.'); }
      else if (await copyPages(pdf, await (from === 'pdf' ? file : await toPdf(file, from)).arrayBuffer(), null, report)) notes.add('Form fields can no longer be filled in.');
    } catch (e) {
      if (e instanceof Problem) throw new Problem(`${file.name}: ${e.message}`);
      throw e;
    }
  }
  return { blob: await savePdf(pdf), ext: 'pdf', suffix: '-joined', note: [`${files.length} files, ${pdf.getPageCount()} pages.`, ...notes].join(' ') };
}
