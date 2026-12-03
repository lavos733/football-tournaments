// Напоминание от бота: «найди себя в игроках и нажми „Это я“».
// Приложение вызывает функцию при каждом входе из Telegram; решает сервер:
//   пишем, только если человек не привязан к игроку и не отправил заявку «Это я»,
//   не чаще раза в 3 дня и не больше 3 раз всего (profiles.link_reminded_at / link_reminders, миграция 023).
// Секреты: TELEGRAM_BOT_TOKEN; TELEGRAM_APP_URL — необязательно (ссылка на мини-приложение для кнопки).
// Развернуть: npx supabase functions deploy link-reminder --no-verify-jwt
import { createClient } from 'jsr:@supabase/supabase-js@2'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { ...cors, 'Content-Type': 'application/json' } })

const INTERVAL_MS = 3 * 24 * 60 * 60 * 1000
const MAX_REMINDERS = 3
const DEFAULT_APP_URL = 'https://lavos733.github.io/football-tournaments/'

const TEXT =
  '👋 Привет! Ты заходишь в приложение турниров, но пока не привязан к своему игроку.\n\n' +
  'Открой раздел «Игроки», найди себя и нажми «Это я» — после подтверждения голы, рейтинг и награды будут в твоём профиле.\n\n' +
  'Если себя не нашёл — создай игрока и тоже нажми «Это я».'

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    const token = Deno.env.get('TELEGRAM_BOT_TOKEN')
    if (!token) return json({ sent: false, reason: 'no bot token' })

    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
      auth: { persistSession: false, autoRefreshToken: false },
    })

    // кто вызвал — по токену сессии
    const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
    const { data: auth } = await admin.auth.getUser(jwt)
    const userId = auth.user?.id
    if (!userId) return json({ sent: false, reason: 'not signed in' })

    const { data: profile, error } = await admin
      .from('profiles')
      .select('telegram_id, link_reminded_at, link_reminders')
      .eq('id', userId)
      .maybeSingle()
    if (error) return json({ sent: false, reason: error.message }) // до миграции 023 колонок нет
    if (!profile?.telegram_id) return json({ sent: false, reason: 'no telegram' })
    if (profile.link_reminders >= MAX_REMINDERS) return json({ sent: false, reason: 'limit' })
    if (profile.link_reminded_at && Date.now() - new Date(profile.link_reminded_at).getTime() < INTERVAL_MS) {
      return json({ sent: false, reason: 'too soon' })
    }

    const [{ count: linked }, { count: pending }] = await Promise.all([
      admin.from('players').select('id', { count: 'exact', head: true }).eq('linked_profile_id', userId),
      admin.from('player_claims').select('id', { count: 'exact', head: true }).eq('profile_id', userId).eq('status', 'pending'),
    ])
    if (linked) return json({ sent: false, reason: 'linked' })
    if (pending) return json({ sent: false, reason: 'claim pending' })

    const appUrl = Deno.env.get('TELEGRAM_APP_URL') || DEFAULT_APP_URL
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: profile.telegram_id,
        text: TEXT,
        reply_markup: { inline_keyboard: [[{ text: '👤 Найти себя в игроках', web_app: { url: appUrl } }]] },
      }),
    })
    const sent = (await res.json()) as { ok: boolean; description?: string }

    // попытку считаем и при ошибке (например, человек не запускал бота) — чтобы не стучаться каждый вход
    await admin
      .from('profiles')
      .update({ link_reminded_at: new Date().toISOString(), link_reminders: profile.link_reminders + 1 })
      .eq('id', userId)

    return json({ sent: sent.ok, reason: sent.ok ? undefined : sent.description })
  } catch (e) {
    console.error(e)
    return json({ sent: false, reason: e instanceof Error ? e.message : String(e) })
  }
})
