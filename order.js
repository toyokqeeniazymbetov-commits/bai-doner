// Публичный API: приём заказа с сайта.
// Цены берутся из базы на сервере — подменить сумму в браузере нельзя.
// После сохранения заказа отправляется уведомление в Telegram.
const db = require('./_lib/db');
const tg = require('./_lib/telegram');
const { send, readBody, clientIp, rateLimit, escHtml } = require('./_lib/util');

const money = (n) => Number(n).toLocaleString('ru-RU') + ' ₸';

function normalizePhone(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.length === 11 && d[0] === '8') d = '7' + d.slice(1);
  if (d.length === 10) d = '7' + d;
  if (d.length < 11 || d.length > 15) return null;
  return '+' + d;
}

const fail = (res, status, error) => send(res, status, { ok: false, error });

module.exports = async (req, res) => {
  if (req.method !== 'POST') return fail(res, 405, 'Method not allowed');

  // Лимит мягкий: мобильные операторы часто выдают один IP многим абонентам.
  if (!rateLimit('order:' + clientIp(req), 15, 10 * 60 * 1000)) {
    return fail(res, 429, 'Слишком много заказов подряд. Попробуйте через несколько минут.');
  }

  const b = readBody(req);

  // Скрытое поле-ловушка для ботов: люди его не заполняют.
  if (b.website) return send(res, 200, { ok: true });

  const name = String(b.name || '').trim();
  const address = String(b.address || '').trim();
  const comment = String(b.comment || '').trim();
  const phone = normalizePhone(b.phone);
  const deliveryType = b.delivery === 'pickup' ? 'pickup' : b.delivery === 'delivery' ? 'delivery' : null;

  if (!name || name.length > 60) return fail(res, 400, 'Укажите имя (до 60 символов).');
  if (!phone) return fail(res, 400, 'Укажите корректный номер телефона.');
  if (!deliveryType) return fail(res, 400, 'Выберите доставку или самовывоз.');
  if (deliveryType === 'delivery' && (address.length < 5 || address.length > 200)) {
    return fail(res, 400, 'Укажите адрес доставки (улица, дом, квартира).');
  }
  if (comment.length > 300) return fail(res, 400, 'Комментарий слишком длинный (до 300 символов).');

  // Корзина: [{id, qty}] — только идентификаторы и количество.
  if (!Array.isArray(b.items) || b.items.length === 0 || b.items.length > 40) {
    return fail(res, 400, 'Корзина пуста.');
  }
  const qtyById = new Map();
  for (const it of b.items) {
    const id = Number(it && it.id);
    const qty = Number(it && it.qty);
    if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(qty) || qty < 1 || qty > 50) {
      return fail(res, 400, 'Некорректная корзина.');
    }
    qtyById.set(id, (qtyById.get(id) || 0) + qty);
  }

  try {
    const ids = [...qtyById.keys()];
    const [settingsRows, products] = await Promise.all([
      db.select('settings?id=eq.1&select=*'),
      db.select(`products?id=in.(${ids.join(',')})&select=id,name,price,available,categories(active)`),
    ]);
    const settings = settingsRows[0] || { delivery_enabled: true, pickup_enabled: true, delivery_fee: 0 };

    if (deliveryType === 'delivery' && !settings.delivery_enabled) {
      return fail(res, 400, 'Доставка сейчас недоступна. Выберите самовывоз.');
    }
    if (deliveryType === 'pickup' && !settings.pickup_enabled) {
      return fail(res, 400, 'Самовывоз сейчас недоступен. Выберите доставку.');
    }

    const byId = new Map(products.map((p) => [p.id, p]));
    const lines = [];
    let subtotal = 0;
    for (const [id, qty] of qtyById) {
      const p = byId.get(id);
      if (!p || !p.available || (p.categories && p.categories.active === false)) {
        return fail(res, 409, `Позиция «${p ? p.name : 'из корзины'}» сейчас недоступна. Обновите страницу и проверьте корзину.`);
      }
      lines.push({ id: p.id, name: p.name, price: p.price, qty });
      subtotal += p.price * qty;
    }

    const deliveryFee = deliveryType === 'delivery' ? Number(settings.delivery_fee) || 0 : 0;
    const total = subtotal + deliveryFee;

    const rows = await db.insert('orders', {
      customer_name: name,
      phone,
      delivery_type: deliveryType,
      address: deliveryType === 'delivery' ? address : '',
      comment,
      items: lines,
      subtotal,
      delivery_fee: deliveryFee,
      total,
      status: 'new',
      status_log: [{ status: 'new', at: new Date().toISOString() }],
    });
    const order = rows[0];

    const when = new Date().toLocaleString('ru-RU', { timeZone: 'Asia/Almaty', dateStyle: 'short', timeStyle: 'short' });
    const text = [
      `🆕 <b>Новый заказ №${order.id}</b>`,
      `🕒 ${escHtml(when)}`,
      '',
      `👤 ${escHtml(name)}`,
      `📞 ${escHtml(phone)}`,
      deliveryType === 'delivery' ? '🚚 <b>Доставка</b>' : '🏪 <b>Самовывоз</b>',
      deliveryType === 'delivery' ? `📍 ${escHtml(address)}` : null,
      '',
      '🍽 <b>Состав заказа:</b>',
      ...lines.map((l) => `• ${escHtml(l.name)} × ${l.qty} = ${money(l.price * l.qty)}`),
      '',
      deliveryFee > 0 ? `Доставка: ${money(deliveryFee)}` : null,
      `💰 <b>Итого: ${money(total)}</b>`,
      comment ? `\n💬 Комментарий: ${escHtml(comment)}` : null,
    ].filter((x) => x !== null).join('\n');

    // Заказ уже сохранён в базе. Если Telegram недоступен, клиент всё равно
    // получает успех, а заказ остаётся виден в админке.
    await tg.notify(text);

    return send(res, 200, { ok: true, orderId: order.id });
  } catch (e) {
    console.error('order error', e.message);
    return fail(res, 500, 'Не удалось оформить заказ. Попробуйте ещё раз или позвоните нам.');
  }
};
