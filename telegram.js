// Отправка уведомлений в Telegram. Токен и chat id берутся только из
// переменных окружения TELEGRAM_BOT_TOKEN и TELEGRAM_CHAT_ID.

async function notify(htmlText) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) {
    console.warn('Telegram не настроен: нет TELEGRAM_BOT_TOKEN или TELEGRAM_CHAT_ID');
    return { ok: false, reason: 'not_configured' };
  }
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: htmlText,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      console.error('Telegram error', res.status, await res.text());
      return { ok: false, reason: 'telegram_error' };
    }
    return { ok: true };
  } catch (e) {
    console.error('Telegram request failed', e.message);
    return { ok: false, reason: 'network' };
  }
}

module.exports = { notify };
