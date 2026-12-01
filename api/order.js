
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

const fail = (res, status, error) =>
  send(res, status, { ok: false, error });

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    return fail(res, 405, 'Method not allowed');
  }

  if (!rateLimit('order:' + clientIp(req), 15, 600000)) {
    return fail(res, 429, 'Слишком много заказов. Попробуйте позже.');
  }

  const b = readBody(req);

  if (b.website) return send(res, 200, { ok: true });

  const name = String(b.name || '').trim();
  const address = String(b.address || '').trim();
  const comment = String(b.comment || '').trim();
  const phone = normalizePhone(b.phone);

  const deliveryType =
    b.delivery === 'pickup' ? 'pickup' :
    b.delivery === 'delivery' ? 'delivery' : null;

  if (!name || name.length > 60)
    return fail(res, 400, 'Укажите имя.');

  if (!phone)
    return fail(res, 400, 'Укажите правильный номер телефона.');

  if (!deliveryType)
    return fail(res, 400, 'Выберите доставку или самовывоз.');

  if (deliveryType === 'delivery' &&
      (address.length < 5 || address.length > 200)) {
    return fail(res, 400, 'Укажите адрес доставки.');
  }

  if (comment.length > 300)
    return fail(res, 400, 'Комментарий слишком длинный.');

  if (!Array.isArray(b.items) || !b.items.length || b.items.length > 40)
    return fail(res, 400, 'Корзина пуста.');

  const qtyById = new Map();

  for (const item of b.items) {
    const id = Number(item && item.id);
    const qty = Number(item && item.qty);

    if (!Number.isInteger(id) || id <= 0 ||
        !Number.isInteger(qty) || qty < 1 || qty > 50) {
      return fail(res, 400, 'Некорректная корзина.');
    }

    qtyById.set(id, (qtyById.get(id) || 0) + qty);
  }

  try {
    const ids = [...qtyById.keys()];

    const [settingsRows, products] = await Promise.all([
      db.select('settings?id=eq.1&select=*'),
      db.select(`products?id=in.(${ids.join(',')})&select=id,name,price,available`),
    ]);

    const settings = settingsRows[0] || {
      delivery_enabled: true,
      pickup_enabled: true,
      delivery_fee: 0
    };

    if (deliveryType === 'delivery' && !settings.delivery_enabled)
      return fail(res, 400, 'Доставка сейчас недоступна.');

    if (deliveryType === 'pickup' && !settings.pickup_enabled)
      return fail(res, 400, 'Самовывоз сейчас недоступен.');

    const byId = new Map(products.map(p => [Number(p.id), p]));
    const lines = [];
    let subtotal = 0;

    for (const [id, qty] of qtyById) {
      const product = byId.get(id);

      if (!product || !product.available) {
        return fail(res, 409, 'Некоторые товары недоступны. Обновите страницу.');
      }

      lines.push({
        id: product.id,
        name: product.name,
        price: Number(product.price),
        qty
      });

      subtotal += Number(product.price) * qty;
    }

    const deliveryFee =
      deliveryType === 'delivery' ? Number(settings.delivery_fee) || 0 : 0;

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
      status_log: [{
        status: 'new',
        at: new Date().toISOString()
      }]
    });

    const order = rows[0];

    if (order && tg && typeof tg.notify === 'function') {
      const message = [
        `🆕 <b>Новый заказ №${order.id}</b>`,
        `👤 ${escHtml(name)}`,
        `📞 ${escHtml(phone)}`,
        deliveryType === 'delivery' ? '🚚 Доставка' : '🏪 Самовывоз',
        deliveryType === 'delivery' ? `📍 ${escHtml(address)}` : null,
        '',
        '🍽 <b>Заказ:</b>',
        ...lines.map(p =>
          `• ${escHtml(p.name)} × ${p.qty} = ${money(p.price * p.qty)}`
        ),
        '',
        `💰 <b>Итого: ${money(total)}</b>`,
        comment ? `💬 ${escHtml(comment)}` : null
      ].filter(Boolean).join('\n');

      try {
        await tg.notify(message);
      } catch (telegramError) {
        console.error('Telegram error:', telegramError.message);
      }
    }

    return send(res, 200, {
      ok: true,
      orderId: order.id
    });

  } catch (error) {
    console.error('order error:', error.message);
    return fail(res, 500, 'Не удалось оформить заказ. Попробуйте ещё раз.');
  }
};
