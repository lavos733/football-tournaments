// Отправка рецензии турнира в чат команды от имени бота.
// Вызывает организатор или судья турнира (или администратор); текст приходит из приложения.
// Секреты (Supabase → Edge Functions → Secrets):
//   TELEGRAM_BOT_TOKEN — тот же бот, что и для входа;
//   TELEGRAM_CHAT_ID   — id группы. Пока не задан, функция в ответе перечисляет группы, где бот видел сообщения;
//   TELEGRAM_APP_URL   — необязательно: ссылка на мини-приложение для кнопки «Открыть турнир».
import { createClient } from 'jsr:@supabase/supabase-js@2'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

// ошибки — тоже со статусом 200 и полем error: так приложение покажет понятный текст, а не «non-2xx status code»
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { ...cors, 'Content-Type': 'application/json' } })

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
/** Разметка рецензии (**заголовок**) → HTML для Telegram */
const toHtml = (text: string) => esc(text).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')

async function tg(token: string, method: string, body?: unknown) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  })
  return (await res.json()) as { ok: boolean; description?: string; result?: unknown }
}

/** Группы, где бот видел сообщения за последние сутки — чтобы узнать TELEGRAM_CHAT_ID */
async function knownGroups(token: string): Promise<string> {
  const r = await tg(token, 'getUpdates', { allowed_updates: ['message', 'my_chat_member'] })
  if (!r.ok) return ''
  const chats = new Map<number, string>()
  for (const u of (r.result ?? []) as { message?: { chat: Chat }; my_chat_member?: { chat: Chat } }[]) {
    const chat = u.message?.chat ?? u.my_chat_member?.chat
    if (chat && (chat.type === 'group' || chat.type === 'supergroup')) chats.set(chat.id, chat.title ?? '')
  }
  return [...chats].map(([id, title]) => `«${title}» — ${id}`).join('; ')
}
type Chat = { id: number; type: string; title?: string }

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })

  try {
    const token = Deno.env.get('TELEGRAM_BOT_TOKEN')
    if (!token) return json({ error: 'На сервере не задан TELEGRAM_BOT_TOKEN' })

    const { tournament_id, text } = (await req.json()) as { tournament_id?: string; text?: string }
    if (!tournament_id || typeof text !== 'string' || !text.trim()) return json({ error: 'Нет текста рецензии' })
    if (text.length > 4000) return json({ error: 'Рецензия длиннее 4000 знаков — Telegram её не примет' })

    // права проверяем от имени вызвавшего пользователя
    // ключ — тот же публичный, с которым пришло приложение (у проекта новые ключи sb_publishable_)
    const apiKey = req.headers.get('apikey') ?? Deno.env.get('SUPABASE_ANON_KEY') ?? ''
    const user = createClient(Deno.env.get('SUPABASE_URL')!, apiKey, {
      global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const [{ data: editor }, { data: admin }] = await Promise.all([
      user.rpc('is_tournament_editor', { p_tournament: tournament_id }),
      user.rpc('is_admin'),
    ])
    if (!editor && !admin) return json({ error: 'Отправить рецензию может организатор или судья турнира' })

    const chatId = Deno.env.get('TELEGRAM_CHAT_ID')
    if (!chatId) {
      const groups = await knownGroups(token)
      return json({
        error: groups
          ? `Не задан TELEGRAM_CHAT_ID. Бот видит группы: ${groups}`
          : 'Не задан TELEGRAM_CHAT_ID. Добавьте бота в группу, напишите там любое сообщение и попробуйте ещё раз — здесь появится id группы.',
      })
    }

    const appUrl = Deno.env.get('TELEGRAM_APP_URL')
    const sent = await tg(token, 'sendMessage', {
      chat_id: chatId,
      text: toHtml(text),
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      ...(appUrl ? { reply_markup: { inline_keyboard: [[{ text: '⚽ Открыть турнир', url: appUrl }]] } } : {}),
    })
    if (!sent.ok) return json({ error: `Telegram не принял сообщение: ${sent.description ?? 'неизвестная ошибка'}` })

    const service = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    await service.from('tournaments').update({ review_sent_at: new Date().toISOString() }).eq('id', tournament_id)
    return json({ ok: true })
  } catch (e) {
    console.error(e)
    return json({ error: e instanceof Error ? e.message : String(e) })
  }
})
