// Публичный API: меню и настройки для основного сайта.
// Отдаёт только публичные поля. Изменения из админки видны сразу (без кэша).
const db = require('./_lib/db');
const { send } = require('./_lib/util');

const DEFAULT_SETTINGS = {
  name: 'Bai Doner',
  phone: '',
  address: '',
  work_hours: '',
  delivery_enabled: true,
  pickup_enabled: true,
  delivery_fee: 0,
};

module.exports = async (req, res) => {
  if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });
  try {
    const [cats, products, settingsRows] = await Promise.all([
      db.select('categories?active=eq.true&select=id,name,emoji,sort_order&order=sort_order.asc,id.asc'),
      db.select('products?select=id,category_id,name,description,price,image_url,available,sort_order&order=sort_order.asc,id.asc'),
      db.select('settings?id=eq.1&select=name,phone,address,work_hours,delivery_enabled,pickup_enabled,delivery_fee'),
    ]);
    const activeIds = new Set(cats.map((c) => c.id));
    send(res, 200, {
      categories: cats,
      products: products.filter((p) => activeIds.has(p.category_id)),
      settings: settingsRows[0] || DEFAULT_SETTINGS,
    });
  } catch (e) {
    console.error('menu error', e.message);
    send(res, 500, { error: 'Не удалось загрузить меню' });
  }
};
