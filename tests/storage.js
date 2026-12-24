// Runs the real storage worker on this computer, with a stand-in for Supabase.
import { Miniflare, Response, convertV4MiniflareOptions } from 'miniflare';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

const PEOPLE = {
  boss: { username: 'boss', role: 'super_admin', mailbox: 'boss@caffncode.com' },
  bob: { username: 'Bob', role: 'member', mailbox: null },
};
const MINUTES = { '10m': 10, '30m': 30, close: 1440 };

// The database functions themselves are tested in caffncode-admin.
function fakeDatabase() {
  const rooms = new Map();
  const live = (code) => {
    const room = rooms.get(code);
    return room && Date.parse(room.expires_at) > Date.now() ? room : null;
  };
  const hosted = (a) => {
    const room = live(a.p_code);
    return room && room.token === a.p_token ? room : null;
  };
  const rpc = {
    clipdrop_create_room(a) {
      const code = randomUUID().slice(0, 8).toUpperCase().replace(/^(.{4})/, '$1-');
      const room = {
        room_code: code, room_name: a.p_name, expiry: a.p_expiry, max_size: a.p_max_size, files: [], token: randomUUID(),
        expires_at: new Date(Date.now() + MINUTES[a.p_expiry] * 60_000).toISOString(),
      };
      rooms.set(code, room);
      return { room_code: code, host_token: room.token, expires_at: room.expires_at };
    },
    clipdrop_get_room(a) {
      const room = live(a.p_code);
      return room && { ...room, token: undefined };
    },
    clipdrop_host_room(a) {
      const room = hosted(a);
      return room && { expires_at: room.expires_at, file_count: room.files.length, max_bytes: room.space_left ?? parseInt(room.max_size, 10) * 1048576 };
    },
    clipdrop_add_file(a) {
      const room = hosted(a);
      if (!room) return false;
      room.files = [...room.files.filter((f) => f.fileName !== a.p_name), { fileName: a.p_name, fileSize: a.p_size, fileType: a.p_type }];
      return true;
    },
    clipdrop_remove_file(a) {
      const room = hosted(a);
      if (room) room.files = room.files.filter((f) => f.fileName !== a.p_name);
      return !!room;
    },
    clipdrop_close_room: (a) => !!hosted(a) && rooms.delete(a.p_code),
    clipdrop_purge_expired: () => 0,
  };
  return { rpc, setSpaceLeft: (code, bytes) => { rooms.get(code).space_left = bytes; } };
}

export async function startStorage() {
  const { rpc, setSpaceLeft } = fakeDatabase();
  const worker = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: readFileSync(new URL('../clipdrop/worker/worker.js', import.meta.url), 'utf8'),
    compatibilityDate: '2026-01-01',
    r2Buckets: ['CLIPDROP', 'ASSETS'],
    bindings: { SUPABASE_URL: 'https://supabase.test', SUPABASE_KEY: 'key' },
    // Every request the worker makes ends up here instead of on the internet.
    async outboundService(request) {
      const { pathname, searchParams } = new URL(request.url);
      const person = (request.headers.get('authorization') || '').replace('Bearer ', '');
      if (pathname === '/auth/v1/user') return Response.json({ id: person }, { status: PEOPLE[person] ? 200 : 401 });
      if (pathname === '/rest/v1/profiles') return Response.json([PEOPLE[searchParams.get('id').replace('eq.', '')]]);
      const name = pathname.replace('/rest/v1/rpc/', '');
      return Response.json(rpc[name](await request.json()));
    },
  }));
  const rooms = await worker.getR2Bucket('CLIPDROP');
  const assets = await worker.getR2Bucket('ASSETS');
  const keys = async (bucket) => (await bucket.list()).objects.map((o) => o.key);
  return {
    rpc, setSpaceLeft, rooms, assets, keys,
    call: (method, path, { as, token, body, headers = {} } = {}) => worker.dispatchFetch(`https://storage.test${path}`, {
      method, body, headers: {
        ...headers, ...(body && { 'content-length': String(Buffer.byteLength(body)) }), ...(as && { authorization: `Bearer ${as}` }), ...(token && { 'x-host-token': token }),
      },
    }),
    runHourlyCleanup: async (at = new Date()) => (await worker.getWorker()).scheduled({ cron: '17 * * * *', scheduledTime: at }),
    stop: () => worker.dispose(),
  };
}
