
// Доступ к Supabase только на сервере.

function cfg() {
  let url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !key) {
    throw new Error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY не заданы');
  }

  // Убираем лишний путь, если он случайно добавлен в настройках Vercel.
  url = url.trim().replace(/\/+$/, '');
  url = url.replace(/\/rest\/v1$/i, '');
  url = url.replace(/\/storage\/v1$/i, '');

  return { url, key };
}

function authHeaders(key) {
  const headers = { apikey: key };
  if (key.startsWith('eyJ')) {
    headers.Authorization = 'Bearer ' + key;
  }
  return headers;
}

async function rest(path, { method = 'GET', body, prefer } = {}) {
  const { url, key } = cfg();
  const headers = authHeaders(key);

  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (prefer) headers.Prefer = prefer;

  const cleanPath = String(path).replace(/^\/+/, '');

  const res = await fetch(`${url}/rest/v1/${cleanPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10000),
  });

  const responseText = await res.text();
  let data = null;

  if (responseText) {
    try {
      data = JSON.parse(responseText);
    } catch {
      data = responseText;
    }
  }

  if (!res.ok) {
    throw new Error(
      'DB ' + res.status + ': ' +
      ((data && data.message) || responseText)
    );
  }

  return data;
}

const select = (path) => rest(path);

const insert = (table, row) =>
  rest(table, {
    method: 'POST',
    body: row,
    prefer: 'return=representation',
  });

const update = (pathWithFilter, patch) =>
  rest(pathWithFilter, {
    method: 'PATCH',
    body: patch,
    prefer: 'return=representation',
  });

const remove = (pathWithFilter) =>
  rest(pathWithFilter, {
    method: 'DELETE',
    prefer: 'return=minimal',
  });

const PHOTO_BUCKET = 'photos';

function photoPrefix() {
  return `${cfg().url}/storage/v1/object/public/${PHOTO_BUCKET}/`;
}

async function uploadPhoto(buffer, contentType, fileName) {
  const { url, key } = cfg();

  const res = await fetch(
    `${url}/storage/v1/object/${PHOTO_BUCKET}/${fileName}`,
    {
      method: 'POST',
      headers: {
        ...authHeaders(key),
        'Content-Type': contentType,
        'x-upsert': 'true',
      },
      body: buffer,
      signal: AbortSignal.timeout(20000),
    }
  );

  if (!res.ok) {
    throw new Error('Storage ' + res.status + ': ' + await res.text());
  }

  return photoPrefix() + fileName;
}

module.exports = {
  select,
  insert,
  update,
  remove,
  uploadPhoto,
  photoPrefix,
};
