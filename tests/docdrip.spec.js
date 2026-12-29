// DocDrip runs from a small local server, with the headers it has online, because its workers need a real address.
import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { PDFDocument, PDFName } from '../docdrip/engine/1/pdf-tools.js';
import { unzip } from '../docdrip/zip.js';

const root = fileURLToPath(new URL('../docdrip/', import.meta.url));
const TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', txt: 'text/plain', woff2: 'font/woff2' };
const DOT = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGM8UWHDwMDAxMDAwMDAAAAShgGAk/JDYAAAAABJRU5ErkJggg==';
const NOTES = `# Trip notes\n\nSome **bold** words and नमस्ते.\n\n- first\n- second\n\n| Item | Qty |\n|------|----:|\n| Bean | 3 |\n\n![A dot](data:image/png;base64,${DOT})\n`;
// Small files made for these tests. Each hides the word Secret in its details.
const sample = (name) => fileURLToPath(new URL(`files/${name}`, import.meta.url));
const md = (text = NOTES, name = 'trip-notes.md') => ({ name, mimeType: 'text/markdown', buffer: Buffer.from(text) });

test.describe.configure({ timeout: 90_000 });

let server, address, requests;
test.beforeAll(async () => {
  const { headers: rules } = JSON.parse(await readFile(root + 'vercel.json', 'utf8'));
  server = createServer(async (request, response) => {
    const path = new URL(request.url, 'http://x').pathname;
    requests.push({ method: request.method, path });
    for (const rule of rules) if (new RegExp(`^${rule.source}$`).test(path)) for (const h of rule.headers) response.setHeader(h.key, h.value);
    try {
      const body = await readFile(root + (path === '/' ? 'index.html' : path.slice(1)));
      response.setHeader('Content-Type', TYPES[path === '/' ? 'html' : path.split('.').pop()] || 'application/octet-stream');
      response.end(body);
    } catch { response.writeHead(404).end(); }
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  address = `http://127.0.0.1:${server.address().port}/`;
});
test.beforeEach(() => { requests = []; });
test.afterAll(() => server.close());

async function open(page) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(address);
  return errors;
}
async function save(page, link) {
  const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
  return { name: download.suggestedFilename(), data: await readFile(await download.path()) };
}
// Converts one document on a page that is open, and gives back the saved file and the note beside it.
async function convert(page, file, to, pages) {
  await page.locator('#file').setInputFiles(file);
  await page.locator('#files select').selectOption({ label: to });
  if (pages) await page.locator('.pages').fill(pages);
  await page.getByRole('button', { name: 'Convert it' }).click();
  await expect(page.locator('#total')).toHaveText(/Order ready|Nothing was converted/, { timeout: 60_000 });
  const note = await page.locator('#files small').textContent();
  const link = page.locator('a.save');
  const saved = await link.count() ? await save(page, link) : null;
  await page.getByRole('button', { name: 'New order' }).click();
  return { note, ...saved };
}

test('converts Markdown to every other format, and each one back', async ({ page }) => {
  const errors = await open(page);
  for (const [to, ext, start] of [['Word', 'docx', 'PK'], ['OpenDocument', 'odt', 'PK'], ['EPUB', 'epub', 'PK'], ['Rich text', 'rtf', '{\\rtf'], ['Web page', 'html', '<!DOCTYPE html>'], ['PDF', 'pdf', '%PDF-']]) {
    const made = await convert(page, md(), to);
    expect(made.name).toBe(`trip-notes.${ext}`);
    expect(made.data.subarray(0, start.length).toString()).toBe(start);
    const back = await convert(page, { name: made.name, mimeType: '', buffer: made.data }, 'Plain text');
    const text = back.data.toString();
    for (const word of ['Trip notes', 'bold words', 'नमस्ते', 'second', 'Bean']) expect(text, `${ext} back to text`).toContain(word);
  }
  expect(errors).toEqual([]);
});

test('keeps pictures: inside a web page, and zipped beside Markdown', async ({ page }) => {
  await open(page);
  const html = await convert(page, md(), 'Web page');
  expect(html.data.toString()).toContain('data:image/png;base64,');
  const zipped = await convert(page, { name: 'notes.html', mimeType: '', buffer: html.data }, 'Markdown');
  expect(zipped.name).toBe('notes.zip');
  expect(zipped.data.includes(Buffer.from(DOT, 'base64'))).toBe(true);
  expect(zipped.data.toString('latin1')).toContain('notes.md');
});

test('nothing leaves the device, and the browser would block it', async ({ page }) => {
  await open(page);
  await page.route(/example\.com/, () => { throw new Error('asked another site'); });
  const made = await convert(page, md('# Hi\n\n![far](https://example.com/spy.png)\n'), 'PDF');
  expect(made.note).toContain('1 picture could not be included');
  expect(requests.length).toBeGreaterThan(5);
  expect(requests.filter((r) => r.method !== 'GET')).toEqual([]);
  expect(requests.filter((r) => /notes/.test(r.path))).toEqual([]);
  expect(await page.evaluate(() => fetch('https://example.com/').then(() => 'sent', () => 'blocked'))).toBe('blocked');
  // Workers follow the header of their own file, so check there as well.
  const worker = page.workers().find((w) => w.url().endsWith('/worker.js'));
  expect(await worker.evaluate(() => fetch('https://example.com/').then(() => 'sent', () => 'blocked'))).toBe('blocked');
});

test('works with no connection once it is ready', async ({ page, context }) => {
  await open(page);
  await page.getByRole('button', { name: /Get ready for offline/ }).click();
  await expect(page.locator('#offline-text')).toContainText('Ready.', { timeout: 60_000 });
  await context.setOffline(true);
  requests = [];
  await page.reload();
  const pdf = await convert(page, md(), 'PDF');
  expect(pdf.data.subarray(0, 5).toString()).toBe('%PDF-');
  const word = await convert(page, { name: 'a.pdf', mimeType: '', buffer: pdf.data }, 'Word');
  expect(word.data.subarray(0, 2).toString()).toBe('PK');
  expect(word.note).toContain('Text only');
  // The browser itself still looks for a newer service worker, which this offline switch doesn't cover.
  expect(requests.filter((r) => r.path !== '/sw.js')).toEqual([]);
});

test('explains files it cannot use, and carries on with the rest', async ({ page }) => {
  await open(page);
  const file = (name, text) => ({ name, mimeType: '', buffer: Buffer.from(text) });
  await page.locator('#file').setInputFiles([file('song.mp3', 'x'), file('none.txt', ''), file('broken.docx', 'not a zip'), file('broken.pdf', 'nope'), md(), md()]);
  await expect(page.locator('#problem')).toHaveText("DocDrip can't read song.mp3. none.txt is empty.");
  await expect(page.locator('#files li')).toHaveCount(4);
  await page.getByRole('button', { name: 'Convert them' }).click();
  await expect(page.locator('#total')).toHaveText('2 of 4 files ready', { timeout: 60_000 });
  await expect(page.locator('#files li').nth(0)).toContainText('This file looks damaged');
  await expect(page.locator('#files li').nth(1)).toContainText('This PDF looks damaged');
  await expect(page.locator('#files b').nth(3)).toHaveText('trip-notes (2).pdf'); // two files never share a name
  const zip = await save(page, page.getByRole('button', { name: 'Save all' }));
  expect(zip.name).toBe('docdrip.zip');
  expect(zip.data.toString('latin1').match(/%PDF-/g)).toHaveLength(2);
});

test('says when a PDF cannot show the letters in a document', async ({ page }) => {
  await open(page);
  expect((await convert(page, md('Hello مرحبا'), 'PDF')).note).toContain('such as “م”');
  expect((await convert(page, md('Hello नमस्ते, naïve Ελλάδα'), 'PDF')).note).toBe('Was trip-notes.md');
});

test('leaves out a damaged picture and keeps the rest of the PDF', async ({ page }) => {
  await open(page);
  const damaged = DOT.replace('GM8UWHD', 'GM8UWHX');
  const made = await convert(page, md(`${NOTES}\n![Bad](data:image/png;base64,${damaged})\n`), 'PDF');
  expect(made.note).toBe('1 picture could not be included.');
  expect(made.data.toString('latin1')).toMatch(/\/Subtype ?\/Image/);
});

test('can be stopped, and used again', async ({ page }) => {
  await open(page);
  await page.locator('#file').setInputFiles([md(), md()]);
  await page.getByRole('button', { name: 'Convert them' }).click();
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.locator('#total')).toHaveText('Nothing was converted');
  await page.getByRole('button', { name: 'New order' }).click();
  expect((await convert(page, md(), 'Word')).name).toBe('trip-notes.docx');
});

test('can be stopped before the converter has started', async ({ page }) => {
  await page.addInitScript(() => { navigator.serviceWorker.register = () => new Promise(() => {}); }); // a slow first visit
  await open(page);
  await page.locator('#file').setInputFiles([md(), md()]);
  await page.getByRole('button', { name: 'Convert them' }).click();
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.locator('#total')).toHaveText('Nothing was converted');
});

test('knows the real size of each engine file, and credits CaffnCode', async ({ page }) => {
  const sizes = [...(await readFile(root + 'engine.js', 'utf8')).matchAll(/'([\w.-]+)': (\d+)/g)];
  expect(sizes).toHaveLength(26);
  for (const [, name, size] of sizes) expect((await stat(`${root}engine/1/${name}`)).size, name).toBe(+size);
  await open(page);
  await expect(page.locator('footer .cc-credit')).toHaveAttribute('href', 'https://verification.caffncode.com/?site=docdrip.caffncode.com');
  await expect(page.locator('footer .cc-credit')).toHaveAttribute('referrerpolicy', 'origin');
});

/* ── Pictures and PDF tools ── */
// The size of a picture, and the colour of one dot, read by the browser.
const look = (page, data, x, y) => page.evaluate(async ([text, x, y]) => {
  const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(text), (c) => c.charCodeAt(0))]));
  const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
  context.drawImage(bitmap, 0, 0);
  const [r, g, b] = context.getImageData(x, y, 1, 1).data;
  return { size: [bitmap.width, bitmap.height], red: r > 200 && g < 60 && b < 60 };
}, [data.toString('base64'), x, y]);
const unpack = async (data) => unzip(new Blob([data]));
const pagesOf = async (data) => (await PDFDocument.load(data)).getPages().map((p) => [...Object.values(p.getSize()).map(Math.round), p.getRotation().angle]);

test('turns every kind of picture into a PDF, and into JPG or PNG the right way up', async ({ page }) => {
  const errors = await open(page);
  // The photo lies on its side with a note to turn it, so its red corner ends up at the top right.
  const photo = await convert(page, sample('photo.jpg'), 'PDF');
  expect(await pagesOf(photo.data)).toEqual([[842, 526, 90]]);
  expect(photo.data.toString('latin1')).not.toContain('Secret');
  expect(await look(page, (await convert(page, sample('photo.jpg'), 'PNG')).data, 190, 10)).toEqual({ size: [200, 320], red: true });
  const heic = await convert(page, sample('photo.heic'), 'JPG');
  expect(heic.name).toBe('photo.jpg');
  expect(await look(page, heic.data, 10, 10)).toEqual({ size: [320, 200], red: true });
  expect(await pagesOf((await convert(page, sample('two.tiff'), 'PDF')).data)).toHaveLength(2);
  expect((await unpack((await convert(page, sample('two.tiff'), 'PNG')).data)).map((f) => f.name)).toEqual(['two-1.png', 'two-2.png']);
  const svg = { name: 'drawing.svg', mimeType: '', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="red"/></svg>') };
  expect((await look(page, (await convert(page, svg, 'PNG')).data, 50, 50)).red).toBe(true);
  expect(await pagesOf((await convert(page, svg, 'PDF')).data)).toHaveLength(1);
  expect((await convert(page, { name: 'bad.jpg', mimeType: '', buffer: Buffer.from('nope') }, 'PDF')).note).toContain('This picture looks damaged');
  expect(errors).toEqual([]);
});

test('saves PDF pages as pictures, with standard fonts and JPEG 2000 scans', async ({ page }) => {
  await open(page);
  const files = await unpack((await convert(page, sample('pages.pdf'), 'Pictures (PNG)')).data);
  expect(files.map((f) => f.name)).toEqual(['pages-1.png', 'pages-2.png', 'pages-3.png', 'pages-4.png']);
  const first = Buffer.from(await files[0].bytes());
  expect(await look(page, first, 160, 700)).toEqual({ size: [1190, 1684], red: true });
  // "Page number 1" is drawn with a font that the PDF doesn't carry.
  const ink = await page.evaluate(async (text) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(text), (c) => c.charCodeAt(0))]));
    const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
    context.drawImage(bitmap, 0, 0);
    return context.getImageData(140, 220, 560, 70).data.filter((v, i) => i % 4 === 0 && v < 100).length;
  }, first.toString('base64'));
  expect(ink).toBeGreaterThan(2000);
  const scan = await convert(page, sample('scan.pdf'), 'Pictures (JPG)');
  expect(scan.name).toBe('scan.jpg');
  expect((await look(page, scan.data, 20, 20)).red).toBe(true);
});

test('splits, picks and turns the pages of a PDF', async ({ page }) => {
  await open(page);
  const words = async (data) => (await convert(page, { name: 'x.pdf', mimeType: '', buffer: Buffer.from(data) }, 'Plain text')).data.toString().match(/Page number \d/g);
  const split = await unpack((await convert(page, sample('pages.pdf'), 'One PDF per page')).data);
  expect(split.map((f) => f.name)).toEqual(['pages-1.pdf', 'pages-2.pdf', 'pages-3.pdf', 'pages-4.pdf']);
  expect(await words(await split[2].bytes())).toEqual(['Page number 3']);
  const picked = await convert(page, sample('pages.pdf'), 'Only some pages', '4, 2-1');
  expect(picked.name).toBe('pages-pages.pdf');
  expect(picked.note).toBe('Its form fields can no longer be filled in.');
  expect(await words(picked.data)).toEqual(['Page number 4', 'Page number 2', 'Page number 1']);
  for (const [to, angle] of [['Turned right', 90], ['Upside down', 180], ['Turned left', 270]]) {
    expect((await pagesOf((await convert(page, sample('pages.pdf'), to)).data)).map((p) => p[2])).toEqual(Array(4).fill(angle));
  }
  // Page numbers that make no sense are caught before anything starts.
  await page.locator('#file').setInputFiles(sample('pages.pdf'));
  await page.locator('#files select').selectOption({ label: 'Only some pages' });
  await expect(page.locator('.which')).toContainText('of 4');
  for (const [text, message] of [['', 'Which pages of pages.pdf?'], ['2-9', 'pages.pdf has 4 pages, so there is no page 9.'], ['one', '“one” in the pages of pages.pdf is not a page number.'], ['0', '“0” in the pages']]) {
    await page.locator('.pages').fill(text);
    await page.getByRole('button', { name: 'Convert it' }).click();
    await expect(page.locator('#problem')).toContainText(message);
  }
});

test('joins files of different kinds into one PDF, in the order chosen', async ({ page }) => {
  await open(page);
  await page.locator('#file').setInputFiles([sample('pages.pdf'), sample('locked.pdf'), sample('photo.heic')]);
  await page.locator('#file').setInputFiles([md()]);
  await page.getByLabel('Join them into one PDF, in this order').check();
  await page.getByRole('button', { name: 'Move photo.heic up' }).click();
  await page.getByRole('button', { name: 'Move photo.heic up' }).click();
  await expect(page.locator('#files b')).toHaveText(['photo.heic', 'pages.pdf', 'locked.pdf', 'trip-notes.md']);
  // A file that can't be used is named, and the order stays so that it can be taken out.
  await page.getByRole('button', { name: 'Join them' }).click();
  await expect(page.locator('#problem')).toHaveText('locked.pdf: This PDF is protected, so it cannot be changed. Save a copy without protection first.', { timeout: 30_000 });
  await page.getByRole('button', { name: 'Remove locked.pdf' }).click();
  await page.getByRole('button', { name: 'Join them' }).click();
  await expect(page.locator('#total')).toHaveText('Order ready', { timeout: 60_000 });
  await expect(page.locator('#files small')).toHaveText('3 files, 6 pages. Form fields can no longer be filled in.');
  const joined = await save(page, page.locator('a.save'));
  expect(joined.name).toBe('photo-joined.pdf');
  expect(await pagesOf(joined.data)).toEqual([[842, 526, 0], ...Array(4).fill([595, 842, 0]), [595, 842, 0]]);
});

test('takes the hidden details out and leaves the contents', async ({ page }) => {
  await open(page);
  const clean = async (name) => {
    expect((await readFile(sample(name))).length).toBeGreaterThan(0);
    return convert(page, sample(name), 'No hidden details');
  };
  for (const name of ['photo.jpg', 'photo.png', 'photo.webp']) {
    expect((await readFile(sample(name))).toString('latin1'), name).toContain('Secret');
    const made = await clean(name);
    expect(made.name).toBe(name.replace('.', '-clean.'));
    expect(made.data.toString('latin1'), name).not.toContain('Secret');
    // It still looks the same, and is as much turned as before.
    const at = name === 'photo.jpg' ? [190, 10] : [10, 10], before = await look(page, await readFile(sample(name)), ...at);
    expect(before.red).toBe(true);
    expect(await look(page, made.data, ...at), name).toEqual(before);
  }

  const pdf = await clean('pages.pdf');
  expect(pdf.note).toBe('Hidden details removed. Comments are still there, without names.');
  const doc = await PDFDocument.load(pdf.data, { updateMetadata: false });
  expect(doc.context.trailerInfo.Info).toBeUndefined();
  expect(doc.catalog.get(PDFName.of('Metadata'))).toBeUndefined();
  expect(doc.getForm().getTextField('fullname').getText()).toBe('hello');
  const everything = doc.context.enumerateIndirectObjects().map(([, o]) => o.toString() + (o.contents ? Buffer.from(o.contents).toString('latin1') : '')).join('\n');
  expect(everything).not.toContain('Secret');
  expect(everything).toContain('note text');

  for (const name of ['report.docx', 'report.odt']) {
    const all = async (data) => Buffer.concat(await Promise.all((await unpack(data)).map(async (f) => Buffer.from(await f.bytes())))).toString('latin1');
    expect(await all(await readFile(sample(name))), name).toContain('Secret');
    const made = await clean(name);
    expect(made.note).toBe('Hidden details removed. Comments and tracked changes are still there, without names.');
    const text = await all(made.data);
    expect(text, name).not.toContain('Secret');
    expect(text, name).toContain('a remark');
    expect((await convert(page, { name, mimeType: '', buffer: made.data }, 'Plain text')).data.toString()).toContain('Hello from Word');
  }
});

const typed = (name, text) => ({ name, mimeType: '', buffer: Buffer.from(text) });
const inside = async (data) => Object.fromEntries(await Promise.all((await unzip(new Blob([data]))).map(async (e) => [e.name, new TextDecoder().decode(await e.bytes())])));

test('reads wikis, code, publishing files and reference lists', async ({ page }) => {
  const errors = await open(page);
  for (const [name, text, ...found] of [
    ['a.tex', '\\title{Paper}\\author{Ann}\\begin{document}\\maketitle\\section{One}Some \\textbf{bold}.\\end{document}', 'Paper', 'Ann', 'Some bold.'],
    ['a.rst', 'One\n===\n\n* second', 'One', '- second'],
    ['a.org', '* One\n/slanted/', 'One', 'slanted'],
    ['a.adoc', '== One\n\n*bold*', 'One', 'bold'],
    ['a.typ', '= One\n*bold*', 'One', 'bold'],
    ['a.wiki', "== One ==\n'''bold'''", 'One', 'bold'],
    ['a.ipynb', JSON.stringify({ nbformat: 4, nbformat_minor: 5, metadata: {}, cells: [{ cell_type: 'markdown', id: 'a', metadata: {}, source: ['# One'] }] }), 'One'],
    ['a.xml', '<article xmlns="http://docbook.org/ns/docbook"><title>One</title><para>words</para></article>', 'One', 'words'],
    ['a.opml', '<opml version="2.0"><body><outline text="One"/></body></opml>', 'One'],
    ['a.1', '.TH A 1\n.SH NAME\none \\- a tool', 'NAME', 'a tool'],
    ['a.bib', '@book{k,author={Knuth, Donald},title={The Art},year={1968}}', 'Knuth, Donald. 1968. The Art.'],
    ['a.json', '[{"id":"a","type":"book","title":"The Art","author":[{"family":"Knuth"}]}]', 'Knuth', 'The Art'],
  ]) {
    const made = await convert(page, typed(name, text), 'Plain text');
    for (const word of found) expect(made.data?.toString() ?? made.note, name).toContain(word);
  }
  for (const [name, text, why] of [['b.json', '{"a":1}', 'JSON'], ['b.xml', '<a/>', 'XML'], ['report.2', 'second go', 'manual page']]) expect((await convert(page, typed(name, text), 'PDF')).note).toContain(why);
  expect(errors).toEqual([]);
});

test('writes wikis, code and publishing files', async ({ page }) => {
  await open(page);
  for (const [to, name, sign] of [['LaTeX', 'a.tex', '\\section{One}'], ['Typst', 'a.typ', '= One'], ['reStructuredText', 'a.rst', '**bold**'], ['MediaWiki', 'a.wiki', "'''bold'''"], ['Jira', 'a.txt', '*bold*'], ['Man page', 'a.1', '.SH One'], ['Jupyter notebook', 'a.ipynb', '"nbformat"'], ['DocBook', 'a.xml', '<title>One</title>'], ['FictionBook', 'a.fb2', '<FictionBook']]) {
    const made = await convert(page, md('# One\n\n**bold**\n', 'a.md'), to);
    expect(made.name).toBe(name);
    expect(made.data.toString(), to).toContain(sign);
  }
});

test('turns CSV into Excel and back, and keeps codes and long numbers as text', async ({ page }) => {
  await open(page);
  const made = await convert(page, typed('prices.csv', '"Name; first";Code;Price\n"a  b ""q""";007;3.5\nनमस्ते;12345678901234567890;-2\nshort'), 'Excel (tables only)');
  expect(made.name).toBe('prices.xlsx');
  const sheet = (await inside(made.data))['xl/worksheets/sheet1.xml'];
  expect(sheet).toContain('<v>3.5</v>');
  expect(sheet).toContain('>007</t>');
  const back = await convert(page, typed(made.name, made.data), 'CSV (tables only)');
  expect(back.data.toString()).toBe('\ufeffName; first,Code,Price\r\n"a b ""q""",007,3.5\r\nनमस्ते,12345678901234567890,-2\r\nshort,,\r\n');
  const two = await convert(page, md('# North\n\n| a |\n|---|\n| 1 |\n\n# South\n\n| b |\n|---|\n| 2 |\n'), 'CSV (tables only)');
  expect(Object.keys(await inside(two.data))).toEqual(['North.csv', 'South.csv']);
  expect((await convert(page, md('no tables'), 'Excel (tables only)')).note).toContain('no tables');
});

test('spreads long documents over slides, and reads them back', async ({ page }) => {
  await open(page);
  const made = await convert(page, md(`# Trip\n\n${'A sentence about beans. '.repeat(100)}\n\n| a |\n|---|\n${'| cell |\n'.repeat(30)}\n![A dot](data:image/png;base64,${DOT})\n`), 'PowerPoint');
  const parts = await inside(made.data);
  const slides = Object.entries(parts).filter(([name]) => /^ppt\/slides\/slide\d+\.xml$/.test(name)).map(([, text]) => text);
  expect(slides.length).toBeGreaterThan(7);
  for (const slide of slides) expect(slide.replace(/<[^>]+>/g, '').length).toBeLessThan(800);
  expect(Object.keys(parts).some((name) => name.startsWith('ppt/media/'))).toBe(true);
  const back = (await convert(page, typed('a.pptx', made.data), 'Plain text')).data.toString();
  expect(back.replace(/\s+/g, ' ').match(/A sentence about beans\./g)).toHaveLength(100);
  expect(back.match(/cell/g)).toHaveLength(30);
});

test('PDFs carry long tables on to the next page, and wide sheets get a wide page', async ({ page }) => {
  await open(page);
  const long = await convert(page, md(`| a |\n|---|\n${'| cell |\n'.repeat(150)}`), 'PDF');
  expect((await PDFDocument.load(long.data)).getPageCount()).toBeGreaterThan(2);
  const wide = await convert(page, typed('w.csv', Array(5).fill(Array(20).fill('some words').join(',')).join('\n')), 'PDF');
  const { width, height } = (await PDFDocument.load(wide.data)).getPage(0).getSize();
  expect(width).toBeGreaterThan(height);
});

test('sets one format for the whole order', async ({ page }) => {
  await open(page);
  const every = page.getByLabel('Turn all of them into');
  await page.locator('#file').setInputFiles([md(), typed('a.csv', 'a,b\n1,2')]);
  await every.selectOption({ label: 'Word' });
  expect(await page.locator('#files select').evaluateAll((all) => all.map((s) => s.value))).toEqual(['docx', 'docx']);
  await every.selectOption({ label: 'Markdown' }); // the Markdown file keeps its own choice
  expect(await page.locator('#files select').evaluateAll((all) => all.map((s) => s.value))).toEqual(['docx', 'md']);
  await page.locator('#file').setInputFiles([{ name: 'p.png', mimeType: 'image/png', buffer: Buffer.from(DOT, 'base64') }]);
  expect(await every.locator('option').allTextContents()).toEqual(['Choose', 'PDF', 'Word', 'Web page', 'EPUB', 'OpenDocument', 'Rich text', 'Plain text', 'Excel (tables only)', 'CSV (tables only)', 'Markdown']); // all that these three have in common
});

test('reads scans and photos: English, Hindi, tables, and pages on their side or upside down', async ({ page }) => {
  const errors = await open(page);
  const made = await convert(page, sample('scanned.pdf'), 'Plain text');
  expect(made.note).toBe('Read from a picture, so check names and numbers.');
  const text = made.data.toString().replace(/ +/g, ' ');
  for (const words of ['Rental agreement', 'between Asha Patil, the owner, and Ravi Kumar', 'Pay electricity and water bills on time.', 'Deposit 55,500', 'किराया समझौता', 'रुपये है, जो हर महीने की पाँच तारीख', 'the notice period is']) expect(text).toContain(words);
  for (const name of ['scan-side.jpg', 'scan-down.jpg']) expect((await convert(page, sample(name), 'Plain text')).data.toString(), name).toContain('between Asha Patil, the owner');
  const sheet = await convert(page, sample('scan-side.jpg'), 'CSV (tables only)');
  expect(sheet.data.toString()).toContain('Deposit,"55,500"');
  expect((await convert(page, { name: 'dot.png', mimeType: '', buffer: Buffer.from(DOT, 'base64') }, 'Word')).note).toContain('no words');
  expect(errors).toEqual([]);
});

test('makes a scan searchable, with the words where they stand', async ({ page }) => {
  await open(page);
  const made = await convert(page, sample('scan-side.jpg'), 'Searchable PDF');
  expect(made.name).toBe('scan-side-searchable.pdf');
  const text = await convert(page, typed('a.pdf', made.data), 'Plain text');
  expect(text.note).toContain('Text only'); // the words are in the file now, so nothing is read from the picture
  expect(text.data.toString()).toContain('Rental agreement');
  expect((await convert(page, typed('a.pdf', made.data), 'Searchable PDF')).note).toContain('searched already');
});

test('asks before it gets the part for old Office files, and gets it only once', async ({ page }) => {
  const errors = await open(page), got = () => requests.filter((r) => r.path.includes('/engine/1/office')).length;
  await page.locator('#file').setInputFiles([{ name: 'letter.doc', mimeType: '', buffer: await readFile(sample('letter.doc')) }, md()]);
  await expect(page.locator('#extra-text')).toHaveText('To read letter.doc, DocDrip needs one more part. It is a 57 MB download, needed only once. Your files still stay on this device.');
  await expect(page.getByRole('button', { name: 'Convert' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Leave this file out' }).click();
  await expect(page.locator('#files li')).toHaveCount(1);
  await expect(page.locator('#extra')).toBeHidden();
  await page.getByRole('button', { name: 'Remove trip-notes.md' }).click();
  expect(got()).toBe(0);

  await page.locator('#file').setInputFiles(sample('letter.doc'));
  await page.getByRole('button', { name: 'Download it (57 MB)' }).click();
  await expect(page.getByRole('button', { name: 'Convert it' })).toBeVisible({ timeout: 60_000 });
  expect(got()).toBe(3);
  await page.getByRole('button', { name: 'Remove letter.doc' }).click();
  // Ready now, also after a new visit.
  await page.reload();
  const word = await convert(page, sample('letter.doc'), 'Word');
  expect([word.name, word.note]).toEqual(['letter.docx', 'Was letter.doc']);
  expect(Object.keys(await inside(word.data))).toContain('word/document.xml');
  const pdf = await convert(page, sample('letter.doc'), 'PDF');
  expect(pdf.data.subarray(0, 5).toString()).toBe('%PDF-');
  expect((await convert(page, sample('letter.doc'), 'Markdown')).data.toString()).toContain('**this is bold**');
  const sheet = await convert(page, sample('b.xls'), 'Excel');
  expect(Object.keys(await inside(sheet.data))).toContain('xl/workbook.xml');
  expect((await convert(page, sample('b.xls'), 'CSV')).data.toString()).toContain('Bean');
  const slides = await convert(page, sample('slides.ppt'), 'PowerPoint');
  expect(Object.keys(await inside(slides.data))).toContain('ppt/presentation.xml');
  expect((await convert(page, sample('slides.ppt'), 'PDF')).name).toBe('slides.pdf');
  expect((await convert(page, { name: 'bad.doc', mimeType: '', buffer: Buffer.from('\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1\0\0\0', 'latin1') }, 'PDF')).note).toMatch(/^This file could not be/);
  expect(errors).toEqual([]);
});

test('reads files that only have an old Office name, without the extra part', async ({ page }) => {
  await open(page);
  for (const [name, text, word] of [['bank.xls', '<html><body><table><tr><td>Date</td><td>Sum</td></tr><tr><td>1 May</td><td>250</td></tr></table></body></html>', '1 May,250'], ['list.xls', 'Date\tSum\n1 May\t250\n', '1 May,250']]) {
    expect((await convert(page, { name, mimeType: '', buffer: Buffer.from(text) }, 'CSV (tables only)')).data.toString(), name).toContain(word);
  }
  expect((await convert(page, { name: 'note.doc', mimeType: '', buffer: Buffer.from('{\\rtf1 Hello there}') }, 'Plain text')).data.toString()).toContain('Hello there');
  expect(requests.filter((r) => /engine.*office/.test(r.path))).toEqual([]);
});

test('points people with pictures to PicBrew', async ({ page }) => {
  const errors = await open(page);
  await page.locator('#file').setInputFiles(md());
  await expect(page.locator('#files li')).toHaveCount(1);
  await expect(page.locator('#picbrew')).toBeHidden();
  await page.locator('#file').setInputFiles(sample('photo.jpg'));
  await expect(page.locator('#picbrew')).toContainText('Looking for PicBrew?');
  await expect(page.getByRole('link', { name: 'Open PicBrew' })).toHaveAttribute('href', 'https://picbrew.caffncode.com/#from-docdrip');
  await page.getByRole('button', { name: 'Remove photo.jpg' }).click();
  await expect(page.locator('#picbrew')).toBeHidden();
  expect(errors).toEqual([]);
});
