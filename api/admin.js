// Защищённый API админ-панели. Все действия, кроме login, требуют
// действительной сессии — проверка выполняется здесь, на сервере.
const crypto = require('crypto');
const db = require('./_lib/db');
const auth = require('./_lib/auth');
const { send, readBody, clientIp, rateLimit, sleep } = require('./_lib/util');

const STATUSES = ['new', 'accepted', 'preparing', 'delivering', 'done', 'rejected'];
const ACTIVE = ['new', 'accepted', 'preparing', 'delivering'];
const TZ_OFFSET = 5 * 3600 * 1000; // Алматы, UTC+5

const httpErr = (status, message) => Object.assign(new Error(message), { status, public: true });
const bad = (m) => httpErr(400, m);

const int = (v, min, max, label) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw bad(`${label}: некорректное значение`);
  return n;
};
const str = (v, max, label, required = false) => {
  const s = String(v ?? '').trim();
  if (required && !s) throw bad(`${label}: обязательное поле`);
  if (s.length > max) throw bad(`${label}: слишком длинное значение`);
  return s;
};
const dayKey = (ms) => new Date(ms + TZ_OFFSET).toISOString().slice(0, 10);

const actions = {
  // ---------- Сессия ----------
  async login({ body, req, res }) {
    if (!rateLimit('login:' + clientIp(req), 8, 15 * 60 * 1000)) {
      throw httpErr(429, 'Слишком много попыток входа. Подождите 15 минут.');
    }
    if (!auth.checkCredentials(body.username, body.password)) {
      await sleep(800);
      throw httpErr(401, 'Неверный логин или пароль');
    }
    auth.setSessionCookie(res);
    return { ok: true };
  },
  async logout({ res }) { auth.clearSessionCookie(res); return { ok: true }; },
  async me() { return { ok: true }; },

  // ---------- Статистика ----------
  async stats() {
    const since = new Date(Date.now() - 31 * 864e5).toISOString();
    const [rows, newOnes] = await Promise.all([
      db.select(`orders?created_at=gte.${encodeURIComponent(since)}&select=created_at,status,total,items&order=created_at.desc&limit=5000`),
      db.select('orders?status=eq.new&select=id&limit=500'),
    ]);
    const now = Date.now();
    const keyOf = (r) => dayKey(Date.parse(r.created_at));
    const lastDays = (n) => Array.from({ length: n }, (_, i) => dayKey(now - (n - 1 - i) * 864e5));
    const week = lastDays(7);
    const month = new Set(lastDays(30));
    const today = dayKey(now);

    const sum = (list) => ({
      orders: list.filter((r) => r.status !== 'rejected').length,
      revenue: list.filter((r) => r.status === 'done').reduce((s, r) => s + r.total, 0),
    });
    const inMonth = rows.filter((r) => month.has(keyOf(r)));

    const byStatus = {};
    STATUSES.forEach((s) => (byStatus[s] = 0));
    inMonth.forEach((r) => { byStatus[r.status] = (byStatus[r.status] || 0) + 1; });

    const topMap = new Map();
    inMonth.filter((r) => r.status !== 'rejected').forEach((r) =>
      (r.items || []).forEach((i) => topMap.set(i.name, (topMap.get(i.name) || 0) + i.qty)));

    return {
      newCount: newOnes.length,
      today: sum(rows.filter((r) => keyOf(r) === today)),
      week: sum(rows.filter((r) => week.includes(keyOf(r)))),
      month: sum(inMonth),
      byStatus,
      days: week.map((d) => ({ date: d, ...sum(rows.filter((r) => keyOf(r) === d)) })),
      top: [...topMap.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, qty]) => ({ name, qty })),
    };
  },

  // ---------- Категории ----------
  async cat_list() {
    return { categories: await db.select('categories?select=*&order=sort_order.asc,id.asc') };
  },
  async cat_save({ body }) {
    const row = {
      name: str(body.name, 60, 'Название', true),
      emoji: str(body.emoji || '🍽️', 8, 'Эмодзи') || '🍽️',
      active: body.active !== false,
    };
    if (body.id) {
      const id = int(body.id, 1, 1e12, 'ID');
      const r = await db.update(`categories?id=eq.${id}`, row);
      return { category: r[0] };
    }
    const all = await db.select('categories?select=sort_order&order=sort_order.desc&limit=1');
    row.sort_order = (all[0] ? all[0].sort_order : 0) + 1;
    const r = await db.insert('categories', row);
    return { category: r[0] };
  },
  async cat_move({ body }) {
    const id = int(body.id, 1, 1e12, 'ID');
    const dir = body.dir === 'up' ? -1 : 1;
    const list = await db.select('categories?select=id,sort_order&order=sort_order.asc,id.asc');
    const i = list.findIndex((c) => c.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= list.length) return { ok: true };
    // Перенумеровываем по порядку, чтобы не зависеть от одинаковых значений.
    const order = list.map((c) => c.id);
    [order[i], order[j]] = [order[j], order[i]];
    await Promise.all(order.map((cid, idx) => db.update(`categories?id=eq.${cid}`, { sort_order: idx + 1 })));
    return { ok: true };
  },
  async cat_delete({ body }) {
    const id = int(body.id, 1, 1e12, 'ID');
    const used = await db.select(`products?category_id=eq.${id}&select=id&limit=1`);
    if (used.length) throw bad('В категории есть товары. Сначала удалите их или перенесите в другую категорию.');
    await db.remove(`categories?id=eq.${id}`);
    return { ok: true };
  },

  // ---------- Товары ----------
  async prod_list() {
    return { products: await db.select('products?select=*&order=sort_order.asc,id.asc') };
  },
  async prod_save({ body }) {
    const photoStart = db.photoPrefix();
    let image = body.image_url ? String(body.image_url) : null;
    if (image && !image.startsWith(photoStart)) throw bad('Фото: недопустимая ссылка');
    const row = {
      category_id: int(body.category_id, 1, 1e12, 'Категория'),
      name: str(body.name, 80, 'Название', true),
      description: str(body.description, 300, 'Описание'),
      price: int(body.price, 0, 10000000, 'Цена'),
      available: body.available !== false,
      image_url: image,
    };
    if (body.id) {
      const id = int(body.id, 1, 1e12, 'ID');
      const r = await db.update(`products?id=eq.${id}`, row);
      return { product: r[0] };
    }
    const last = await db.select('products?select=sort_order&order=sort_order.desc&limit=1');
    row.sort_order = (last[0] ? last[0].sort_order : 0) + 1;
    const r = await db.insert('products', row);
    return { product: r[0] };
  },
  async prod_toggle({ body }) {
    const id = int(body.id, 1, 1e12, 'ID');
    const r = await db.update(`products?id=eq.${id}`, { available: body.available === true });
    return { product: r[0] };
  },
  async prod_delete({ body }) {
    await db.remove(`products?id=eq.${int(body.id, 1, 1e12, 'ID')}`);
    return { ok: true };
  },

  // ---------- Фото ----------
  async upload({ body }) {
    const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(body.dataUrl || ''));
    if (!m) throw bad('Загрузите фото в формате JPG, PNG или WebP');
    const buffer = Buffer.from(m[2], 'base64');
    if (buffer.length > 2 * 1024 * 1024) throw bad('Фото слишком большое (максимум 2 МБ)');
    const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
    const url = await db.uploadPhoto(buffer, 'image/' + m[1], `${crypto.randomUUID()}.${ext}`);
    return { url };
  },

  // ---------- Заказы ----------
  async orders_list({ body }) {
    const filter = body.filter;
    let q = 'orders?select=*&order=created_at.desc,id.desc&limit=100';
    if (filter === 'history') q += '&status=in.(done,rejected)';
    else if (filter !== 'all') q += `&status=in.(${ACTIVE.join(',')})`;
    const offset = Number.isInteger(body.offset) && body.offset > 0 ? body.offset : 0;
    if (offset) q += `&offset=${offset}`;
    return { orders: await db.select(q) };
  },
  async order_status({ body }) {
    const id = int(body.id, 1, 1e12, 'ID');
    if (!STATUSES.includes(body.status)) throw bad('Недопустимый статус');
    const found = await db.select(`orders?id=eq.${id}&select=status_log`);
    if (!found.length) throw httpErr(404, 'Заказ не найден');
    const log = Array.isArray(found[0].status_log) ? found[0].status_log : [];
    log.push({ status: body.status, at: new Date().toISOString() });
    const r = await db.update(`orders?id=eq.${id}`, {
      status: body.status,
      status_log: log,
      updated_at: new Date().toISOString(),
    });
    return { order: r[0] };
  },

  // ---------- Настройки ----------
  async settings_get() {
    const r = await db.select('settings?id=eq.1&select=*');
    return { settings: r[0] || null };
  },
  async settings_save({ body }) {
    const delivery = body.delivery_enabled === true;
    const pickup = body.pickup_enabled === true;
    if (!delivery && !pickup) throw bad('Включите хотя бы один способ получения: доставку или самовывоз');
    const row = {
      id: 1,
      name: str(body.name, 60, 'Название', true),
      phone: str(body.phone, 30, 'Телефон'),
      address: str(body.address, 200, 'Адрес'),
      work_hours: str(body.work_hours, 100, 'Время работы'),
      delivery_enabled: delivery,
      pickup_enabled: pickup,
      delivery_fee: int(body.delivery_fee || 0, 0, 1000000, 'Стоимость доставки'),
      updated_at: new Date().toISOString(),
    };
    const saved = await upsertSettings(row);
    return { settings: saved };
  },
};

async function upsertSettings(row) {
  const exists = await db.select('settings?id=eq.1&select=id');
  if (exists.length) {
    const { id, ...patch } = row;
    return (await db.update('settings?id=eq.1', patch))[0];
  }
  return (await db.insert('settings', row))[0];
}

module.exports = async (req, res) => {
  try {
    if (req.method !== 'POST') throw httpErr(405, 'Method not allowed');

    // Защита от CSRF: нестандартный заголовок + проверка источника запроса.
    if (req.headers['x-requested-with'] !== 'bai-admin') throw httpErr(403, 'Forbidden');
    const origin = req.headers.origin;
    if (origin) {
      let host = '';
      try { host = new URL(origin).host; } catch { /* пустой host вызовет отказ */ }
      if (host !== req.headers.host) throw httpErr(403, 'Forbidden');
    }

    const body = readBody(req);
    const handler = Object.prototype.hasOwnProperty.call(actions, body.action) ? actions[body.action] : null;
    if (!handler) throw httpErr(404, 'Неизвестное действие');

    // Единственное действие без сессии — вход.
    if (body.action !== 'login' && !auth.getSession(req)) throw httpErr(401, 'Требуется вход');

    const result = await handler({ body, req, res });
    send(res, 200, result);
  } catch (e) {
    if (e.public) return send(res, e.status, { error: e.message });
    console.error('admin error', e.message);
    send(res, 500, { error: 'Ошибка сервера' });
  }
};
