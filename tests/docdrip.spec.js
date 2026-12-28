// DocDrip runs from a small local server, with the headers it has online, because its workers need a real address.
import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../docdrip/', import.meta.url));
const TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', txt: 'text/plain', woff2: 'font/woff2' };
const DOT = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGM8UWHDwMDAxMDAwMDAAAAShgGAk/JDYAAAAABJRU5ErkJggg==';
const NOTES = `# Trip notes\n\nSome **bold** words and नमस्ते.\n\n- first\n- second\n\n| Item | Qty |\n|------|----:|\n| Bean | 3 |\n\n![A dot](data:image/png;base64,${DOT})\n`;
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
async function convert(page, file, to) {
  await page.locator('#file').setInputFiles(file);
  await page.locator('#files select').selectOption({ label: to });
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
  await page.locator('#file').setInputFiles([file('old.doc', 'x'), file('song.mp3', 'x'), file('none.txt', ''), file('broken.docx', 'not a zip'), file('broken.pdf', 'nope'), md(), md()]);
  await expect(page.locator('#problem')).toHaveText("old.doc is an old Word file. Open it in Word and save it as .docx first. DocDrip can't read song.mp3. none.txt is empty.");
  await expect(page.locator('#files li')).toHaveCount(4);
  await page.getByRole('button', { name: 'Convert them' }).click();
  await expect(page.locator('#total')).toHaveText('2 of 4 documents ready', { timeout: 60_000 });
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
  const sizes = [...(await readFile(root + 'worker.js', 'utf8')).matchAll(/'([\w.-]+)': (\d+)/g)];
  expect(sizes).toHaveLength(14);
  for (const [, name, size] of sizes) expect((await stat(`${root}engine/1/${name}`)).size, name).toBe(+size);
  await open(page);
  await expect(page.locator('footer .cc-credit')).toHaveAttribute('href', 'https://verification.caffncode.com/?site=docdrip.caffncode.com');
  await expect(page.locator('footer .cc-credit')).toHaveAttribute('referrerpolicy', 'origin');
});
