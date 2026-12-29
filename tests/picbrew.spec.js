// PicBrew runs from a small local server, with the headers it has online.
import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../picbrew/', import.meta.url));
const TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', woff2: 'font/woff2' };
const sample = (name) => fileURLToPath(new URL(`files/${name}`, import.meta.url));

let server, address, requests;
test.beforeAll(async () => {
  const { headers: rules } = JSON.parse(await readFile(root + 'vercel.json', 'utf8'));
  server = createServer(async (request, response) => {
    const path = new URL(request.url, 'http://x').pathname;
    requests.push({ method: request.method, path });
    for (const h of rules[0].headers) response.setHeader(h.key, h.value);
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

async function open(page, file) {
  const errors = [], outside = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('request', (r) => { if (!r.url().startsWith(address) && !r.url().startsWith('blob:')) outside.push(r.url()); });
  await page.goto(address);
  if (file) { await page.locator('#file').setInputFiles(file); await expect(page.locator('#editor')).toBeVisible(); }
  return { errors, outside };
}
const press = (page, name) => page.locator('#editor').getByRole('button', { name, exact: true }).click();
async function save(page) {
  const [download] = await Promise.all([page.waitForEvent('download'), press(page, 'Save picture')]);
  return { name: download.suggestedFilename(), data: await readFile(await download.path()) };
}
// The size of a picture and the colours at some places in it, each given as a part of its width and height.
const look = (page, data, ...places) => page.evaluate(async ([bytes, spots]) => {
  const image = await createImageBitmap(new Blob([new Uint8Array(bytes)]));
  const c = new OffscreenCanvas(image.width, image.height), x = c.getContext('2d');
  x.drawImage(image, 0, 0);
  return { size: [image.width, image.height], colours: spots.map(([a, b]) => [...x.getImageData(Math.floor(a * image.width), Math.floor(b * image.height), 1, 1).data]) };
}, [[...data], places]);
// A PNG with four plain quarters: red, green, blue and white.
async function quarters(page, w = 400, h = 200) {
  const bytes = await page.evaluate(async ([W, H]) => {
    const c = new OffscreenCanvas(W, H), x = c.getContext('2d');
    ['#f00', '#0f0', '#00f', '#fff'].forEach((colour, i) => { x.fillStyle = colour; x.fillRect((i % 2) * W / 2, (i >> 1) * H / 2, W / 2, H / 2); });
    return [...new Uint8Array(await (await c.convertToBlob()).arrayBuffer())];
  }, [w, h]);
  return { name: 'quarters.png', mimeType: 'image/png', buffer: Buffer.from(bytes) };
}
const RED = [255, 0, 0, 255], GREEN = [0, 255, 0, 255], BLUE = [0, 0, 255, 255], WHITE = [255, 255, 255, 255], INK = [44, 26, 14, 255];
const CORNERS = [[0.2, 0.2], [0.8, 0.2], [0.2, 0.8], [0.8, 0.8]];
async function drag(page, [ax, ay], [bx, by]) {
  await page.locator('#view').scrollIntoViewIfNeeded();
  const r = await page.locator('#view').boundingBox();
  await page.mouse.move(r.x + ax * r.width, r.y + ay * r.height);
  await page.mouse.down();
  await page.mouse.move(r.x + bx * r.width, r.y + by * r.height, { steps: 5 });
  await page.mouse.up();
}

test('sends nothing anywhere, and saves without the photo’s hidden details', async ({ page }) => {
  const seen = await open(page, sample('photo.jpg'));
  expect((await readFile(sample('photo.jpg'))).includes('Secret')).toBe(true);
  const made = await save(page);
  expect(made.name).toBe('photo-edited.jpg');
  expect(made.data.includes('Secret')).toBe(false);
  expect(made.data.includes('Exif')).toBe(false);
  expect(requests.filter((r) => r.method !== 'GET' || /photo/.test(r.path))).toEqual([]);
  expect(seen).toEqual({ errors: [], outside: [] });
});

test('turns, mirrors and flips, also after cropping', async ({ page }) => {
  await open(page);
  await page.locator('#file').setInputFiles(await quarters(page));
  const now = async () => { const l = await look(page, (await save(page)).data, ...CORNERS); return [l.size, ...l.colours]; };
  expect(await now()).toEqual([[400, 200], RED, GREEN, BLUE, WHITE]);
  await press(page, 'Turn');
  await press(page, 'Turn right');
  expect(await now()).toEqual([[200, 400], BLUE, RED, WHITE, GREEN]);
  await press(page, 'Mirror');
  expect(await now()).toEqual([[200, 400], RED, BLUE, GREEN, WHITE]);
  await press(page, 'Turn right');
  expect(await now()).toEqual([[400, 200], GREEN, RED, WHITE, BLUE]);
  await press(page, 'Flip');
  expect(await now()).toEqual([[400, 200], WHITE, BLUE, GREEN, RED]);
  await press(page, 'Start over');

  await press(page, 'Crop');
  await press(page, 'Square');
  expect(await now()).toEqual([[200, 200], RED, GREEN, BLUE, WHITE]);
  await page.locator('#crop').focus();
  for (let i = 0; i < 30; i++) await page.keyboard.press('ArrowLeft');
  expect(await now()).toEqual([[200, 200], RED, RED, BLUE, BLUE]);
  await press(page, 'Turn');
  await press(page, 'Turn left');
  expect(await now()).toEqual([[200, 200], RED, BLUE, RED, BLUE]);
  await press(page, 'Mirror');
  expect(await now()).toEqual([[200, 200], BLUE, RED, BLUE, RED]);
});

test('drags the crop corners, and keeps the shape that was picked', async ({ page }) => {
  await open(page);
  await page.locator('#file').setInputFiles(await quarters(page));
  await drag(page, [0.999, 0.999], [0.5, 0.5]);
  expect(Math.abs(await page.locator('#width').inputValue() - 200)).toBeLessThan(6);
  expect(Math.abs(await page.locator('#height').inputValue() - 100)).toBeLessThan(6);
  await press(page, '16:9');
  await drag(page, [0.9, 0.9], [0.6, 0.4]);
  const [w, h] = [+await page.locator('#width').inputValue(), +await page.locator('#height').inputValue()];
  expect(Math.abs(w / h - 16 / 9)).toBeLessThan(0.03);
});

test('hides things for good, in blocks or solid, where they were dragged on a turned picture', async ({ page }) => {
  await open(page);
  await page.locator('#file').setInputFiles(await quarters(page));
  await press(page, 'Turn');
  await press(page, 'Turn right');
  await press(page, 'Hide');
  await press(page, 'Solid');
  await drag(page, [0.05, 0.05], [0.4, 0.4]);
  await press(page, 'Blocks');
  await drag(page, [0.3, 0.6], [0.9, 0.9]); // over white and green
  const { colours } = await look(page, (await save(page)).data, [0.2, 0.2], [0.45, 0.45], [0.33, 0.8], [0.88, 0.8]);
  expect(colours[0]).toEqual(INK);
  expect(colours[1]).toEqual(BLUE);
  expect(colours[2]).toEqual(WHITE);
  expect(colours[3]).toEqual(GREEN);
  await page.locator('#undo').click();
  await page.locator('#undo').click();
  expect((await look(page, (await save(page)).data, [0.2, 0.2])).colours[0]).toEqual(BLUE);
});

test('draws and writes in the ink that was picked, and words can be moved and removed', async ({ page }) => {
  await open(page);
  await page.locator('#file').setInputFiles(await quarters(page, 800, 400));
  await press(page, 'Draw');
  await press(page, 'Yellow');
  await drag(page, [0.1, 0.2], [0.4, 0.2]);
  await press(page, 'Text');
  await press(page, 'Add text');
  await page.locator('#words').fill('MMMM');
  await press(page, 'Background');
  await press(page, 'Espresso');
  const middle = async () => (await look(page, (await save(page)).data, [0.25, 0.2], [0.5, 0.42], [0.8, 0.67])).colours;
  let c = await middle();
  expect(c[0]).toEqual([246, 201, 69, 255]);
  expect(c[1]).toEqual([253, 246, 240, 255]); // the background behind the words
  await drag(page, [0.5, 0.5], [0.8, 0.75]);
  c = await middle();
  expect(c[1]).not.toEqual([253, 246, 240, 255]);
  expect(c[2]).toEqual([253, 246, 240, 255]);
  await press(page, 'Remove');
  expect((await middle())[2]).toEqual(WHITE);
});

test('changes colours, size and file type', async ({ page }) => {
  await open(page);
  await page.locator('#file').setInputFiles(await quarters(page));
  await press(page, 'Colour');
  await press(page, 'Decaf');
  await page.locator('#width').fill('100');
  await expect(page.locator('#height')).toHaveValue('50');
  const grey = await look(page, (await save(page)).data, ...CORNERS);
  expect(grey.size).toEqual([100, 50]);
  for (const [r, g, b] of grey.colours) expect([g, b]).toEqual([r, r]);
  await press(page, 'JPG');
  const jpg = await save(page);
  expect([jpg.name, jpg.data[0], jpg.data[1]]).toEqual(['quarters-edited.jpg', 0xff, 0xd8]);
  await press(page, 'WebP');
  expect((await save(page)).data.subarray(8, 12).toString()).toBe('WEBP');
});

test('asks before it drops unsaved changes, and explains files it can’t open', async ({ page }) => {
  await open(page);
  await page.locator('#file').setInputFiles({ name: 'IMG_1.HEIC', mimeType: 'image/heic', buffer: await readFile(sample('photo.heic')) });
  await expect(page.locator('#say a')).toHaveAttribute('href', 'https://docdrip.caffncode.com/');
  await page.locator('#file').setInputFiles({ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
  await expect(page.locator('#say')).toContainText('can’t open that file');
  await page.getByRole('button', { name: 'Try a sample picture' }).click();
  await expect(page.locator('#width')).toHaveValue('1600');
  await press(page, '16:9');
  let asked = '';
  page.once('dialog', (d) => { asked = d.message(); d.dismiss(); });
  await page.locator('#file').setInputFiles(sample('photo.png'));
  await expect.poll(() => asked).toContain('aren’t saved');
  await expect(page.locator('#width')).toHaveValue('1600');
});

test('works offline after the first visit, and fits a phone', async ({ page, context }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const { errors } = await open(page);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await context.setOffline(true);
  await page.reload();
  await page.getByRole('button', { name: 'Try a sample picture' }).click();
  for (const tool of ['Crop', 'Turn', 'Colour', 'Draw', 'Text', 'Hide']) {
    await press(page, tool);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), tool).toBe(0);
  }
  expect(errors).toEqual([]);
});

test('greets people from DocDrip, and credits CaffnCode', async ({ page }) => {
  await page.goto(`${address}#from-docdrip`);
  await expect(page.locator('#say')).toContainText('Choose your photo again');
  await expect(page.locator('footer .cc-credit')).toHaveAttribute('href', 'https://verification.caffncode.com/?site=picbrew.caffncode.com');
});
