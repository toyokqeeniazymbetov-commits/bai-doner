
// Авторизация администратора: логин и пароль берутся из переменных окружения
// (ADMIN_USERNAME, ADMIN_PASSWORD), сессия — подписанная HttpOnly-cookie.
const crypto = require('crypto');

const COOKIE = 'bd_admin';
const TTL_SECONDS = 12 * 3600;

function secret() {
  const s = process.env.ADMIN_SESSION_SECRET;
  if (!s || s.length < 32) {
    throw new Error('ADMIN_SESSION_SECRET не задан (нужно минимум 32 символа)');
  }
  return s;
}

function sign(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', secret()).update(body).digest('base64url');
  return body + '.' + sig;
}

function verify(token) {
  if (!token || typeof token !== 'string') return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;

  const expected = crypto.createHmac('sha256', secret()).update(body).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);

  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  let payload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString());
  } catch {
    return null;
  }

  if (!payload.exp || payload.exp < Date.now() / 1000) return null;
  return payload;
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a ?? '')).digest();
  const hb = crypto.createHash('sha256').update(String(b ?? '')).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function checkCredentials(user, pass) {
  const u = process.env.ADMIN_USERNAME;
  const p = process.env.ADMIN_PASSWORD;

  if (!u || !p) {
    throw new Error('ADMIN_USERNAME / ADMIN_PASSWORD не заданы');
  }

  return safeEqual(user, u) && safeEqual(pass, p);
}

function parseCookies(req) {
  const out = {};
  String(req.headers.cookie || '').split(';').forEach((part) => {
    const i = part.indexOf('=');
    if (i > 0) {
      out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    }
  });
  return out;
}

function getSession(req) {
  return verify(parseCookies(req)[COOKIE]);
}

function setSessionCookie(res) {
  const token = sign({
    u: 'admin',
    exp: Math.floor(Date.now() / 1000) + TTL_SECONDS
  });

  res.setHeader(
    'Set-Cookie',
    `${COOKIE}=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${TTL_SECONDS}`
  );
}

function clearSessionCookie(res) {
  res.setHeader(
    'Set-Cookie',
    `${COOKIE}=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0`
  );
}

module.exports = {
  sign,
  verify,
  checkCredentials,
  getSession,
  setSessionCookie,
  clearSessionCookie
};
