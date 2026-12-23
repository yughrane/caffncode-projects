// clipdrop-r2: file storage for ClipDrop rooms, profile photos and large mail attachments.
//
//   GET    /rooms/{code}/{file}   anyone who knows the room code, until the room expires
//   PUT    /rooms/{code}/{file}   the room's host (X-Host-Token)
//   DELETE /rooms/{code}[/{file}] the room's host, or a signed-in admin
//   PUT    /admins/{user}/{file}  that signed-in user, or an admin; never overwrites
//   DELETE /admins/{user}        an admin: removes that person's photos
//   POST   /mail-attachments      a signed-in user with a mailbox; returns { url }
//   GET    /mail-attachments/...  anyone with the unguessable link, for 7 days
//
// Expired files stop being served at once and are deleted by the hourly cron.

const MB = 1024 * 1024;
const DAY = 24 * 60 * 60 * 1000;
const ROOM_CODE = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/;
const IMAGE = /^image\/(png|jpeg|webp|gif)$/;
// Anything else is sent as a download, so an uploaded page can never run here.
const INLINE = /^(image\/(png|jpeg|webp|gif)|application\/pdf|text\/plain|video\/[\w.+-]+|audio\/[\w.+-]+)$/;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, PUT, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Host-Token, X-File-Name',
  'Access-Control-Max-Age': '3600',
};

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

function decode(value) {
  try { return decodeURIComponent(value); } catch { throw new HttpError(400, 'Invalid file name'); }
}

const contentType = (request) =>
  (request.headers.get('content-type') || 'application/octet-stream').split(';')[0].trim().toLowerCase();

function checkSize(request, max) {
  const size = Number(request.headers.get('content-length'));
  if (!Number.isInteger(size) || size <= 0) throw new HttpError(411, 'File size is required');
  if (size > max) throw new HttpError(413, `File is larger than ${Math.floor(max / MB)} MB`);
  return size;
}

async function rpc(env, name, args) {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { apikey: env.SUPABASE_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  if (!res.ok) throw new HttpError(502, 'Room service unavailable');
  return res.json();
}

// The caller's profile, read with their own session. Null when signed out.
async function getProfile(request, env) {
  const auth = request.headers.get('authorization') || '';
  if (!/^Bearer \S+$/i.test(auth)) return null;
  const headers = { apikey: env.SUPABASE_KEY, Authorization: auth };
  const userRes = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, { headers });
  if (!userRes.ok) return null;
  const user = await userRes.json();
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/profiles?id=eq.${user.id}&select=username,role,mailbox`, { headers });
  if (!res.ok) throw new HttpError(502, 'Account service unavailable');
  return (await res.json())[0] || null;
}

const isAdmin = (profile) => profile?.role === 'admin' || profile?.role === 'super_admin';

async function requireProfile(request, env) {
  const profile = await getProfile(request, env);
  if (!profile) throw new HttpError(401, 'Sign in required');
  return profile;
}

async function serve(bucket, key) {
  const object = await bucket.get(key);
  const expiresAt = Number(object?.customMetadata?.expiresAt);
  if (!object || !(expiresAt > Date.now())) throw new HttpError(404, 'File not found or expired');
  const type = object.httpMetadata?.contentType || 'application/octet-stream';
  const name = key.split('/').pop();
  return new Response(object.body, {
    headers: {
      ...CORS,
      'Content-Type': type,
      'Content-Length': String(object.size),
      'Content-Disposition': `${INLINE.test(type) ? 'inline' : 'attachment'}; filename*=UTF-8''${name}`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
      etag: object.httpEtag,
    },
  });
}

async function deletePrefix(bucket, prefix) {
  let cursor;
  do {
    const page = await bucket.list({ prefix, cursor });
    if (page.objects.length) await bucket.delete(page.objects.map((o) => o.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

async function handleRoom(request, env, code, file) {
  if (!ROOM_CODE.test(code)) throw new HttpError(404, 'Room not found');
  const name = file && decode(file);
  if (name && (name.length > 255 || /[/\\\u0000-\u001f]/.test(name))) throw new HttpError(400, 'Invalid file name');
  // encodeURIComponent leaves ' alone, but it would end the filename in Content-Disposition.
  const key = name && `rooms/${code}/${encodeURIComponent(name).replace(/'/g, '%27')}`;
  const token = request.headers.get('x-host-token') || '';

  if (request.method === 'GET' && key) return serve(env.CLIPDROP, key);

  if (request.method === 'PUT' && key) {
    const room = token && await rpc(env, 'clipdrop_host_room', { p_code: code, p_token: token });
    if (!room) throw new HttpError(403, 'Only the room host can add files');
    if (room.file_count >= 100) throw new HttpError(409, 'This room already has 100 files');
    const size = checkSize(request, room.max_bytes);
    const type = contentType(request);
    await env.CLIPDROP.put(key, request.body, {
      httpMetadata: { contentType: type },
      customMetadata: { expiresAt: String(Date.parse(room.expires_at)) },
    });
    const saved = await rpc(env, 'clipdrop_add_file', { p_code: code, p_token: token, p_name: name, p_size: size, p_type: type });
    if (!saved) {
      await env.CLIPDROP.delete(key);
      throw new HttpError(409, 'Room expired or full');
    }
    return json({ success: true });
  }

  if (request.method === 'DELETE') {
    const asHost = token && await rpc(env, name ? 'clipdrop_remove_file' : 'clipdrop_close_room',
      { p_code: code, p_token: token, ...(name && { p_name: name }) });
    if (!asHost && !isAdmin(await getProfile(request, env))) {
      throw new HttpError(403, 'Only the room host can delete files');
    }
    if (key) await env.CLIPDROP.delete(key);
    else await deletePrefix(env.CLIPDROP, `rooms/${code}/`);
    return json({ success: true });
  }
  throw new HttpError(405, 'Method not allowed');
}

async function handlePhoto(request, env, owner, file) {
  if (request.method !== 'PUT') throw new HttpError(405, 'Method not allowed');
  const profile = await requireProfile(request, env);
  const own = String(profile.username || '').toLowerCase().replace(/[^a-z0-9._-]/g, '');
  if (!isAdmin(profile) && (!own || owner !== own)) throw new HttpError(403, 'You can only change your own photo');
  if (!/^[a-z0-9._-]+$/.test(owner) || !/^[\w.-]+$/.test(file)) throw new HttpError(400, 'Invalid file name');
  const type = contentType(request);
  if (!IMAGE.test(type)) throw new HttpError(415, 'Photos must be PNG, JPEG, WebP or GIF');
  checkSize(request, 10 * MB);
  const saved = await env.ASSETS.put(`admins/${owner}/${file}`, request.body, {
    httpMetadata: { contentType: type },
    onlyIf: new Headers({ 'If-None-Match': '*' }),
  });
  if (!saved) throw new HttpError(409, 'A photo with this name already exists');
  return json({ success: true });
}

// Called when an account is deleted, because photos are public to anyone with their address.
async function deletePhotos(request, env, owner) {
  if (request.method !== 'DELETE') throw new HttpError(405, 'Method not allowed');
  if (!isAdmin(await requireProfile(request, env))) throw new HttpError(403, 'Admins only');
  if (!/^[a-z0-9._-]+$/.test(owner)) throw new HttpError(400, 'Invalid username');
  await deletePrefix(env.ASSETS, `admins/${owner}/`);
  return json({ success: true });
}

async function handleAttachment(request, env, url) {
  const profile = await requireProfile(request, env);
  if (!profile.mailbox && !isAdmin(profile)) throw new HttpError(403, 'No mailbox assigned');
  checkSize(request, 25 * MB);
  const name = decode(request.headers.get('x-file-name') || '').replace(/[^a-zA-Z0-9._-]/g, '_').slice(-120) || 'attachment';
  const key = `mail-attachments/${crypto.randomUUID()}/${name}`;
  await env.CLIPDROP.put(key, request.body, {
    httpMetadata: { contentType: contentType(request) },
    customMetadata: { expiresAt: String(Date.now() + 7 * DAY) },
  });
  return json({ success: true, url: `${url.origin}/${key}` });
}

async function route(request, env) {
  const url = new URL(request.url);
  const [area, a, b, ...rest] = url.pathname.slice(1).split('/');
  if (rest.length) throw new HttpError(404, 'Not found');
  if (area === 'rooms' && a) return handleRoom(request, env, decode(a), b);
  if (area === 'admins' && a && b) return handlePhoto(request, env, a, b);
  if (area === 'admins' && a && b === undefined) return deletePhotos(request, env, a);
  if (area === 'mail-attachments') {
    if (request.method === 'POST' && !a) return handleAttachment(request, env, url);
    if (request.method === 'GET' && a && b) return serve(env.CLIPDROP, `mail-attachments/${a}/${b}`);
  }
  throw new HttpError(404, 'Not found');
}

// Files saved before expiry was recorded have no expiresAt. Rooms never last longer than a day.
export function isExpired(object, now) {
  const expiresAt = Number(object.customMetadata?.expiresAt);
  return expiresAt ? expiresAt <= now : object.uploaded.getTime() + DAY <= now;
}

async function deleteExpired(env, now) {
  // The old worker put .jpg and .png room files in the public assets bucket.
  for (const [bucket, prefix] of [[env.CLIPDROP, 'rooms/'], [env.CLIPDROP, 'mail-attachments/'], [env.ASSETS, 'rooms/']]) {
    let cursor;
    do {
      const page = await bucket.list({ prefix, cursor, include: ['customMetadata'] });
      const keys = page.objects.filter((o) => isExpired(o, now)).map((o) => o.key);
      if (keys.length) await bucket.delete(keys);
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  }
  await rpc(env, 'clipdrop_purge_expired', {});
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });
    try {
      return await route(request, env);
    } catch (err) {
      if (!(err instanceof HttpError)) console.error(err);
      return json({ success: false, error: err instanceof HttpError ? err.message : 'Something went wrong' }, err.status || 500);
    }
  },
  async scheduled(event, env) {
    await deleteExpired(env, event.scheduledTime);
  },
};
