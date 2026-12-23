import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { startStorage } from './storage.js';
import { openSite } from './site.js';

let storage;
test.beforeAll(async () => { storage = await startStorage(); });
test.afterAll(() => storage.stop());

async function openClipDrop(page) {
  await page.exposeFunction('callDatabase', (name, args) => storage.rpc[name](args));
  await page.addInitScript(() => {
    window.supabase = { createClient: () => ({ rpc: async (name, args) => ({ data: await window.callDatabase(name, args) }) }) };
  });
  return openSite(page, '/clipdrop/', {
    async api(request, url) {
      if (url.hostname.includes('jsdelivr')) return { contentType: 'text/javascript', body: '' };
      if (!url.hostname.endsWith('workers.dev')) return null;
      const res = await storage.call(request.method(), url.pathname, {
        body: request.postDataBuffer() ?? undefined,
        token: await request.headerValue('x-host-token'),
        headers: { 'content-type': (await request.headerValue('content-type')) || '' },
      });
      return { status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()) };
    },
  });
}

test('a host shares files, a guest downloads them, and closing deletes the room', async ({ page, browser }) => {
  const host = await openClipDrop(page);
  await page.evaluate(() => { state.expiry = 'close'; state.maxSize = '10mb'; return createRoom(); });
  await expect(page.locator('#screen-room')).toHaveClass(/active/);
  await expect(page.locator('#size-pill')).toHaveText('Max 10 MB');
  const code = await page.locator('#display-code').textContent();
  expect(storage.rpc.clipdrop_get_room({ p_code: code })).toMatchObject({ max_size: '10mb', expiry: 'close' });

  const hostileName = "x');alert(1);('.txt";
  await page.evaluate((name) => handleFiles([
    new File(['hello'], name, { type: 'text/plain' }), new File(['two'], 'two.txt', { type: 'text/plain' }),
  ]), hostileName);
  await expect(page.locator('#host-file-list')).toContainText('ready ✓');
  await expect.poll(() => page.evaluate(() => state.files.filter((f) => f.status === 'ready').length)).toBe(2);

  const guestPage = await (await browser.newContext()).newPage();
  const guest = await openClipDrop(guestPage);
  await guestPage.locator('#quick-code').fill(code);
  await guestPage.evaluate(() => quickJoin());
  const files = guestPage.locator('#guest-file-list .file-item');
  await expect(files).toHaveCount(2);
  const [download] = await Promise.all([
    guestPage.waitForEvent('download'),
    files.filter({ hasText: 'alert(1)' }).locator('[title="Download"]').click(),
  ]);
  expect(await readFile(await download.path(), 'utf8')).toBe('hello');

  await page.locator('#host-file-list .file-item', { hasText: 'two.txt' }).locator('[title="Remove"]').click();
  await expect(page.locator('#host-file-list .file-item')).toHaveCount(1);

  await page.evaluate(() => closeRoom());
  await expect.poll(() => storage.keys(storage.rooms)).toEqual([]);
  expect(storage.rpc.clipdrop_get_room({ p_code: code })).toBeNull();
  expect([...host.alerts, ...host.errors, ...guest.alerts, ...guest.errors]).toEqual([]);
  await guestPage.context().close();
});

test('a wrong code is explained', async ({ page }) => {
  await openClipDrop(page);
  await page.evaluate(() => fetchAndJoin('ABCD-EFGH'));
  await expect(page.locator('#join-error')).toContainText('not found or expired');
});
