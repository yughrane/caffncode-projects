import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { startStorage } from './storage.js';
import { openSite } from './site.js';

let storage;
test.beforeAll(async () => { storage = await startStorage(); });
test.afterAll(() => storage.stop());

async function openClipDrop(page, hash = '') {
  return openSite(page, '/clipdrop/' + hash, {
    async api(request, url) {
      const [, rpc] = url.pathname.match(/^\/rest\/v1\/rpc\/(\w+)$/) || [];
      if (rpc) return { json: storage.rpc[rpc](request.postDataJSON()) ?? null };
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

test('says why when a limit is reached', async ({ page }) => {
  await openClipDrop(page);
  await page.evaluate(() => { state.maxSize = '10mb'; return createRoom(); });
  storage.setSpaceLeft(await page.locator('#display-code').textContent(), 0);
  await page.evaluate(() => handleFiles([new File(['hello'], 'a.txt', { type: 'text/plain' })]));
  await expect(page.locator('body')).toContainText('Not enough storage left for this file today');
  expect(await storage.keys(storage.rooms)).toEqual([]);

  await page.evaluate(() => {
    sb.rpc = async () => ({ data: null, error: { message: 'Too many rooms. Please try again in an hour.' } });
    return createRoom();
  });
  await expect(page.locator('#create-error')).toHaveText('⚠ Too many rooms. Please try again in an hour.');
});

test('a wrong code is explained', async ({ page }) => {
  await openClipDrop(page);
  await page.evaluate(() => fetchAndJoin('ABCD-EFGH'));
  await expect(page.locator('#join-error')).toContainText('not found or expired');
});

test('a room link opens the room, and its file list updates by itself', async ({ page, browser }) => {
  const host = await openClipDrop(page);
  await page.evaluate(() => createRoom());
  const code = await page.locator('#display-code').textContent();
  await expect(page.locator('#room-qr svg')).toBeVisible();
  // Share needs a browser that can open the phone's share menu.
  await expect(page.locator('#share-btn')).toBeVisible({ visible: await page.evaluate(() => !!navigator.share) });
  expect(await page.evaluate(() => roomLink(state.roomCode))).toBe(`https://site.test/clipdrop/#${code}`);

  const guestPage = await (await browser.newContext()).newPage();
  const guest = await openClipDrop(guestPage, `#${code.toLowerCase()}`);
  await expect(guestPage.locator('#guest-code')).toHaveText(code);
  await expect(guestPage.locator('#guest-empty')).toContainText('No files in this room yet');

  const files = guestPage.locator('#guest-file-list .file-item');
  await page.evaluate(() => handleFiles([new File(['hello'], 'late.txt', { type: 'text/plain' })]));
  await expect(files).toHaveText(/late\.txt/, { timeout: 10_000 });
  await expect(guestPage.locator('#toast')).toHaveText('📥 late.txt was added');

  // A lost connection keeps the list, and says so.
  await guestPage.evaluate(() => { window.realRpc = sb.rpc; sb.rpc = async () => ({ data: null, error: { message: 'offline' } }); return refreshGuestRoom(); });
  await expect(guestPage.locator('#guest-status')).toHaveText('Reconnecting…');
  await expect(files).toHaveCount(1);
  await guestPage.evaluate(() => { sb.rpc = window.realRpc; return refreshGuestRoom(); });
  await expect(guestPage.locator('#guest-status')).toHaveText('Connected');

  await page.locator('#host-file-list [title="Remove"]').click();
  await expect(files).toHaveCount(0, { timeout: 10_000 });

  await page.evaluate(() => { state.expiry = 'close'; closeRoom(); });
  await expect(guestPage.locator('#guest-empty')).toHaveText('This room has closed, and its files are gone.', { timeout: 10_000 });

  await guestPage.locator('#screen-guest .back-btn').click();
  await expect(guestPage.locator('#screen-landing')).toBeVisible();
  expect(new URL(guestPage.url()).hash).toBe('');
  expect([...host.alerts, ...host.errors, ...guest.alerts, ...guest.errors]).toEqual([]);
  await guestPage.context().close();
});

test('a link to a room that has ended says why', async ({ page }) => {
  await openClipDrop(page, '#ABCD-EFGH');
  await expect(page.locator('#join-error')).toBeVisible();
  await expect(page.locator('#join-error')).toContainText('not found or expired');
  await expect(page.locator('#join-code-input')).toHaveValue('ABCD-EFGH');
});
