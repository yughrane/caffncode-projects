import { test, expect } from '@playwright/test';
import { startStorage } from './storage.js';

let storage;
test.beforeAll(async () => { storage = await startStorage(); });
test.afterAll(() => storage.stop());
test.describe.configure({ mode: 'default' });

const status = async (...args) => (await storage.call(...args)).status;
const newRoom = () => {
  const room = storage.rpc.clipdrop_create_room({ p_name: '', p_expiry: '30m', p_max_size: '10mb' });
  return { path: `/rooms/${room.room_code}`, code: room.room_code, token: room.host_token };
};
const files = (room) => storage.rpc.clipdrop_get_room({ p_code: room.code }).files.map((f) => f.fileName);

test.describe('room files', () => {
  test('only the host can add them', async () => {
    const room = newRoom();
    expect(await status('PUT', `${room.path}/a.txt`, { body: 'x' })).toBe(403);
    expect(await status('PUT', `${room.path}/a.txt`, { body: 'x', token: 'wrong' })).toBe(403);
    expect(await status('PUT', `${room.path}/a.txt`, { body: 'x', token: room.token })).toBe(200);
    expect(files(room)).toEqual(['a.txt']);
  });

  test('web pages are downloaded, never shown', async () => {
    const room = newRoom();
    await storage.call('PUT', `${room.path}/a.html`, { body: '<b>', token: room.token, headers: { 'content-type': 'text/html' } });
    const file = await storage.call('GET', `${room.path}/a.html`);
    expect(await file.text()).toBe('<b>');
    expect(file.headers.get('content-disposition')).toMatch(/^attachment/);
    expect(file.headers.get('x-content-type-options')).toBe('nosniff');
  });

  test('unusual names work', async () => {
    const room = newRoom();
    const path = `${room.path}/${encodeURIComponent("it's (1) 50% ü.jpg")}`;
    expect(await status('PUT', path, { body: 'x', token: room.token, headers: { 'content-type': 'image/jpeg' } })).toBe(200);
    const file = await storage.call('GET', path);
    expect(await file.text()).toBe('x');
    expect(file.headers.get('content-disposition')).toMatch(/^inline/);
    expect(await status('PUT', `${room.path}/${encodeURIComponent('../a')}`, { body: 'x', token: room.token })).toBe(400);
  });

  test('files over the room’s limit are refused', async () => {
    const room = newRoom();
    expect(await status('PUT', `${room.path}/big`, { body: Buffer.alloc(10 * 1048576 + 1), token: room.token })).toBe(413);
  });

  test('only the host or an admin can delete them', async () => {
    const room = newRoom();
    for (const name of ['a', 'b']) await storage.call('PUT', `${room.path}/${name}`, { body: 'x', token: room.token });
    expect(await status('DELETE', `${room.path}/a`)).toBe(403);
    expect(await status('DELETE', room.path, { as: 'bob' })).toBe(403);
    expect(await status('DELETE', `${room.path}/a`, { token: room.token })).toBe(200);
    expect(files(room)).toEqual(['b']);
    expect(await status('DELETE', room.path, { as: 'boss' })).toBe(200);
    expect(await status('GET', `${room.path}/b`)).toBe(404);
  });

  test('expired files stop at once and are deleted by the hourly cleanup', async () => {
    const DAY = 86_400_000;
    const save = (name, expiresAt) => storage.rooms.put(`rooms/TEST-TEST/${name}`, 'x', expiresAt && { customMetadata: { expiresAt: String(expiresAt) } });
    await save('expired', Date.now() - 1000);
    await save('live', Date.now() + 2 * DAY);
    await save('undated');
    const left = async () => (await storage.keys(storage.rooms)).filter((k) => k.includes('TEST-TEST')).map((k) => k.split('/').pop());
    expect(await status('GET', '/rooms/TEST-TEST/expired')).toBe(404);
    expect(await status('GET', '/rooms/TEST-TEST/live')).toBe(200);
    await storage.runHourlyCleanup();
    expect(await left()).toEqual(['live', 'undated']);
    await storage.runHourlyCleanup(new Date(Date.now() + DAY + 10_000));
    expect(await left()).toEqual(['live']);
  });
});

test('profile photos: your own only, never overwritten, deleted by admins', async () => {
  const image = { body: 'x', headers: { 'content-type': 'image/png' } };
  expect(await status('PUT', '/admins/bob/a.png', image)).toBe(401);
  expect(await status('PUT', '/admins/bob/a.png', { ...image, as: 'bob' })).toBe(200);
  expect(await status('PUT', '/admins/bob/a.png', { ...image, as: 'bob' })).toBe(409);
  expect(await status('PUT', '/admins/boss/a.png', { ...image, as: 'bob' })).toBe(403);
  expect(await status('PUT', '/admins/bobby/a.png', { ...image, as: 'boss' })).toBe(200);
  expect(await status('PUT', '/admins/bob/a.svg', { body: 'x', headers: { 'content-type': 'image/svg+xml' }, as: 'bob' })).toBe(415);
  await storage.assets.put('photo.jpg', 'x');

  expect(await status('DELETE', '/admins/bob')).toBe(401);
  expect(await status('DELETE', '/admins/bob', { as: 'bob' })).toBe(403);
  expect(await status('DELETE', '/admins/', { as: 'boss' })).toBe(404);
  expect(await status('DELETE', '/photo.jpg', { as: 'boss' })).toBe(404);
  expect(await status('DELETE', '/admins/bob', { as: 'boss' })).toBe(200);
  expect(await storage.keys(storage.assets)).toEqual(['admins/bobby/a.png', 'photo.jpg']);
});

test('mail attachments need a mailbox and get their own link', async () => {
  const file = { body: 'PDF', headers: { 'content-type': 'application/pdf', 'x-file-name': encodeURIComponent('my file.pdf') } };
  expect(await status('POST', '/mail-attachments', file)).toBe(401);
  expect(await status('POST', '/mail-attachments', { ...file, as: 'bob' })).toBe(403);
  const { url } = await (await storage.call('POST', '/mail-attachments', { ...file, as: 'boss' })).json();
  const saved = await storage.call('GET', new URL(url).pathname);
  expect(await saved.text()).toBe('PDF');
});
