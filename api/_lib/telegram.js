
async function notify(htmlText) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;

  if (!token || !chatId) {
    console.warn('Telegram не настроен');
    return { ok: false };
  }

  try {
    const res = await fetch(
      `https://api.telegram.org/bot${token}/sendMessage`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text: htmlText,
          parse_mode: 'HTML',
          disable_web_page_preview: true
        }),
        signal: AbortSignal.timeout(8000)
      }
    );

    if (!res.ok) {
      console.error('Telegram error:', res.status, await res.text());
      return { ok: false };
    }

    return { ok: true };
  } catch (e) {
    console.error('Telegram request failed:', e.message);
    return { ok: false };
  }
}

module.exports = { notify };
