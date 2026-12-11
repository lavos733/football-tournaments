// Выгрузка матчей и результатов бота в Universal (игры проекта).
// Функция сама входит в API Universal (POST /auth/login), берёт accessToken и с ним вызывает остальные ручки:
//   1) POST /references/{app_matches}/sync — Universal сразу перечитывает match-schedule (счёт, статусы);
//   2) для каждой строки расписания без игры — POST /matches {entryId}: создаёт игру.
// Статус игр не меняется: Universal не пускает scheduled → complete напрямую, а через «в эфире» —
// это запуск опроса источников; статусы ведёт оператор.
//
// Секреты (Supabase → Edge Functions → Secrets):
//   UNIVERSAL_EMAIL, UNIVERSAL_PASSWORD — учётка Universal, от которой работает бот;
//   UNIVERSAL_API        — необязательно, по умолчанию https://universal-api.dev.vsporte.ru/api/v1;
//   UNIVERSAL_PROJECT_ID — необязательно, по умолчанию проект «тестовая лига футбол».
//
// Вызов: GET/POST без тела (так же его дёргает match-webhook после событий матча).
// Развернуть: npx supabase functions deploy universal-sync --no-verify-jwt
const headers = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }
const API = (Deno.env.get('UNIVERSAL_API') ?? 'https://universal-api.dev.vsporte.ru/api/v1').replace(/\/$/, '')
const PROJECT = Deno.env.get('UNIVERSAL_PROJECT_ID') ?? '2f8fca6e-bd6b-4688-be7d-7c338a5d172f'
const REFERENCE_SLUG = 'app_matches'

// Токен живёт, пока жив экземпляр функции; за минуту до истечения берём новый.
let token: { value: string; until: number } | null = null

async function login(): Promise<string> {
  const email = Deno.env.get('UNIVERSAL_EMAIL')
  const password = Deno.env.get('UNIVERSAL_PASSWORD')
  if (!email || !password) throw new Error('UNIVERSAL_EMAIL / UNIVERSAL_PASSWORD не заданы')
  const res = await fetch(`${API}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  })
  if (!res.ok) throw new Error(`Universal login: ${res.status} ${(await res.text()).slice(0, 200)}`)
  const t = await res.json() as { accessToken: string; expiresIn: number }
  token = { value: t.accessToken, until: Date.now() + (t.expiresIn - 60) * 1000 }
  return t.accessToken
}

async function api<T = unknown>(method: string, path: string, body?: unknown, retry = true): Promise<T> {
  const tok = token && token.until > Date.now() ? token.value : await login()
  const res = await fetch(`${API}/projects/${PROJECT}${path}`, {
    method,
    headers: { Authorization: `Bearer ${tok}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (res.status === 401 && retry) {
    token = null
    return api(method, path, body, false)
  }
  const text = await res.text()
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 300)}`)
  return (text ? JSON.parse(text) : null) as T
}

interface Row { entryId: string; matchId: string | null }

async function allRows(): Promise<Row[]> {
  const out: Row[] = []
  for (let page = 1; ; page++) {
    const p = await api<{ items: Row[]; total: number }>('GET', `/schedule/rows?page=${page}&page_size=1000`)
    out.push(...p.items)
    if (p.items.length === 0 || out.length >= p.total) return out
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers })
  try {
    // 1. Свежие данные из бота
    const refs = await api<{ id: string; slug: string }[]>('GET', '/references')
    const ref = refs.find((r) => r.slug === REFERENCE_SLUG)
    if (!ref) throw new Error(`в проекте нет справочника ${REFERENCE_SLUG}`)
    await api('POST', `/references/${ref.id}/sync`)

    // 2. Игры для строк расписания, у которых их ещё нет
    const rows = await allRows()
    let created = 0
    const errors: string[] = []
    for (const r of rows.filter((r) => !r.matchId)) {
      try {
        await api('POST', '/matches', { entryId: r.entryId })
        created++
      } catch (e) {
        errors.push(e instanceof Error ? e.message : String(e))
      }
    }
    return new Response(JSON.stringify({ ok: errors.length === 0, rows: rows.length, created, errors }), { headers })
  } catch (e) {
    console.error(e)
    return new Response(JSON.stringify({ error: e instanceof Error ? e.message : String(e) }), { status: 500, headers })
  }
})
