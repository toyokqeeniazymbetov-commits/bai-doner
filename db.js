// Доступ к Supabase. Используется ТОЛЬКО на сервере: service_role ключ
// лежит в переменных окружения Vercel и никогда не попадает в браузер.

function cfg() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY не заданы');
  return { url: url.replace(/\/+$/, ''), key };
}

// Старые ключи service_role — это JWT (начинаются с "eyJ"): их передаём и как apikey,
// и как Bearer. Новые "secret"-ключи (sb_secret_...) — не JWT, им нужен только apikey.
function authHeaders(key) {
  const h = { apikey: key };
  if (key.startsWith('eyJ')) h.Authorization = 'Bearer ' + key;
  return h;
}

async function rest(path, { method = 'GET', body, prefer } = {}) {
  const { url, key } = cfg();
  const headers = authHeaders(key);
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (prefer) headers.Prefer = prefer;
  const res = await fetch(`${url}/rest/v1/${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10000),
  });
  const text = await res.text();
  let data = null;
  if (text) { try { data = JSON.parse(text); } catch { data = text; } }
  if (!res.ok) {
    const err = new Error('DB ' + res.status + ': ' + ((data && data.message) || text));
    err.status = res.status;
    throw err;
  }
  return data;
}

const select = (path) => rest(path);
const insert = (table, row) => rest(table, { method: 'POST', body: row, prefer: 'return=representation' });
const update = (pathWithFilter, patch) =>
  rest(pathWithFilter, { method: 'PATCH', body: patch, prefer: 'return=representation' });
const remove = (pathWithFilter) => rest(pathWithFilter, { method: 'DELETE', prefer: 'return=minimal' });

const PHOTO_BUCKET = 'photos';

function photoPrefix() {
  return `${cfg().url}/storage/v1/object/public/${PHOTO_BUCKET}/`;
}

async function uploadPhoto(buffer, contentType, fileName) {
  const { url, key } = cfg();
  const res = await fetch(`${url}/storage/v1/object/${PHOTO_BUCKET}/${fileName}`, {
    method: 'POST',
    headers: {
      ...authHeaders(key),
      'Content-Type': contentType,
      'x-upsert': 'true',
    },
    body: buffer,
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error('Storage ' + res.status + ': ' + (await res.text()));
  return photoPrefix() + fileName;
}

module.exports = { select, insert, update, remove, uploadPhoto, photoPrefix };
