// Вебхук событий матча: база (миграция 024) присылает сюда каждое изменение, функция превращает его
// в понятный JSON и отправляет POST во внешнее приложение.
//
// Секреты (Supabase → Edge Functions → Secrets):
//   MATCH_WEBHOOK_URL            — куда слать; пока не задан, ничего не отправляется;
//   MATCH_WEBHOOK_SIGNING_SECRET — необязательно: им подписывается тело запроса (HMAC-SHA256).
//
// Заголовки запроса:
//   X-Webhook-Event     — тип события, например goal.created
//   X-Webhook-Id        — уникальный id доставки (при повторе тот же)
//   X-Webhook-Timestamp — unix-время отправки, секунды
//   X-Webhook-Signature — sha256=<hex HMAC от "<timestamp>.<тело>">
//
// Развернуть: npx supabase functions deploy match-webhook --no-verify-jwt
import { createClient } from 'jsr:@supabase/supabase-js@2'

type Row = Record<string, unknown> & { id?: string; match_id?: string }
interface Incoming {
  table: 'matches' | 'match_events' | 'match_gk_changes' | 'match_subs' | 'match_team_stats'
  op: 'INSERT' | 'UPDATE' | 'DELETE'
  record: Row | null
  old_record: Row | null
  at: string
}

const ok = (body: unknown = { ok: true }) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
})

let dbSecret: string | null = null
async function secretFromDb(): Promise<string | null> {
  if (dbSecret) return dbSecret
  const { data } = await admin.rpc('match_webhook_secret')
  dbSecret = (data as string | null) ?? null
  return dbSecret
}

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let x = 0
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return x === 0
}

async function hmacHex(secret: string, text: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text))
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** Тип события для получателя */
function eventType(p: Incoming): string | null {
  const rec = p.record ?? {}
  const old = p.old_record ?? {}
  if (p.table === 'matches') {
    if (rec.status !== old.status) {
      if (rec.status === 'live' && old.status === 'scheduled') return 'match.started'
      if (rec.status === 'finished') return 'match.finished'
      if (rec.status === 'live' && old.status === 'finished') return 'match.reopened'
      if (rec.status === 'scheduled') return 'match.reset'
      return null
    }
    if (rec.timer_since == null && old.timer_since != null) return 'match.paused'
    if (rec.timer_since != null && old.timer_since == null) return 'match.resumed'
    return 'match.clock_adjusted'
  }
  const op = p.op === 'INSERT' ? 'created' : p.op === 'UPDATE' ? 'updated' : 'deleted'
  if (p.table === 'match_events') {
    const kind = (p.record ?? p.old_record)?.type
    const name = kind === 'yellow' ? 'yellow_card' : kind === 'red' ? 'red_card' : String(kind)
    return `${name}.${op}`
  }
  if (p.table === 'match_gk_changes') return `goalkeeper_change.${op}`
  if (p.table === 'match_subs') return `substitution.${op}`
  if (p.table === 'match_team_stats') return 'team_stats.updated'
  return null
}

async function buildPayload(p: Incoming, type: string) {
  const row = (p.record ?? p.old_record)!
  const matchId = (p.table === 'matches' ? row.id : row.match_id) as string

  const { data: m } = await admin.from('matches').select('*').eq('id', matchId).maybeSingle()
  if (!m) return null // матч удалён вместе с турниром — сообщать некому и не о чем

  const [{ data: t }, { data: teams }] = await Promise.all([
    admin.from('tournaments').select('id, name, match_minutes').eq('id', m.tournament_id).single(),
    admin.from('tournament_teams').select('id, name, color').in('id', [m.home_team_id, m.away_team_id]),
  ])
  const team = (id: unknown) => {
    const x = teams?.find((tt) => tt.id === id)
    return x ? { id: x.id, name: x.name, color: x.color } : null
  }

  const playerIds = ['player_id', 'assist_player_id', 'player_out', 'player_in'].map((k) => row[k]).filter((v): v is string => typeof v === 'string')
  const { data: players } = playerIds.length
    ? await admin.from('players').select('id, first_name, last_name').in('id', playerIds)
    : { data: [] as { id: string; first_name: string; last_name: string | null }[] }
  const player = (id: unknown) => {
    const x = players?.find((pp) => pp.id === id)
    return x ? { id: x.id, name: `${x.first_name} ${x.last_name ?? ''}`.trim() } : null
  }

  const total = (t?.match_minutes ?? 10) * 60
  const running = m.timer_since != null
  const left =
    m.timer_left == null ? null : Math.max(0, m.timer_left - (running ? Math.floor((Date.now() - new Date(m.timer_since).getTime()) / 1000) : 0))

  const payload: Record<string, unknown> = {
    type,
    occurred_at: p.at,
    tournament: t ? { id: t.id, name: t.name } : { id: m.tournament_id },
    match: {
      id: m.id,
      circle: m.circle,
      matchday: m.matchday,
      position: m.position,
      status: m.status,
      duration_seconds: total,
      clock: { running, seconds_left: left, elapsed_seconds: left == null ? null : Math.max(0, total - left) },
      home: { ...team(m.home_team_id), score: m.home_score ?? 0 },
      away: { ...team(m.away_team_id), score: m.away_score ?? 0 },
    },
  }

  if (p.table === 'match_events') {
    payload.event = {
      id: row.id,
      kind: row.type, // goal | own_goal | yellow | red
      second: row.match_second ?? null,
      team: team(row.team_id), // кому засчитан гол / чья карточка
      player: player(row.player_id),
      assist: player(row.assist_player_id),
    }
    if (p.op === 'UPDATE' && p.old_record) {
      payload.previous = {
        player: player(p.old_record.player_id) ?? (p.old_record.player_id ? { id: p.old_record.player_id } : null),
        assist: player(p.old_record.assist_player_id) ?? (p.old_record.assist_player_id ? { id: p.old_record.assist_player_id } : null),
        second: p.old_record.match_second ?? null,
      }
    }
  } else if (p.table === 'match_gk_changes') {
    payload.goalkeeper_change = { id: row.id, second: row.match_second ?? null, team: team(row.team_id), player: player(row.player_id) }
  } else if (p.table === 'match_team_stats') {
    // какой показатель изменился и на сколько
    const stat = (r: Record<string, unknown> | null) => ({
      shots: Number(r?.shots ?? 0),
      shotsOnTarget: Number(r?.shots_on_target ?? 0),
      corners: Number(r?.corners ?? 0),
      offsides: Number(r?.offsides ?? 0),
      fouls: Number(r?.fouls ?? 0),
      shotsBlocked: Number(r?.shots_blocked ?? 0),
      shotsWoodwork: Number(r?.shots_woodwork ?? 0),
    })
    const now = stat(row)
    const before = stat(p.old_record ?? null)
    payload.team_stats = {
      team: team(row.team_id),
      side: row.team_id === m.home_team_id ? 'host' : 'guest',
      values: now,
      changed: Object.fromEntries(Object.entries(now).filter(([k, v]) => v !== before[k as keyof typeof before]).map(([k, v]) => [k, v - before[k as keyof typeof before]])),
    }
  } else if (p.table === 'match_subs') {
    payload.substitution = {
      id: row.id,
      second: row.match_second ?? null,
      team: team(row.team_id),
      player_out: player(row.player_out),
      player_in: player(row.player_in),
    }
  }
  return payload
}

async function deliver(url: string, signing: string | undefined, id: string, type: string, body: string): Promise<string> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    const ts = String(Math.floor(Date.now() / 1000))
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': 'football-tournaments-webhook/1',
      'X-Webhook-Event': type,
      'X-Webhook-Id': id,
      'X-Webhook-Timestamp': ts,
    }
    if (signing) headers['X-Webhook-Signature'] = `sha256=${await hmacHex(signing, `${ts}.${body}`)}`
    try {
      const res = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(5000) })
      await res.body?.cancel()
      if (res.ok) return `delivered (${res.status})`
      if (res.status < 500 && res.status !== 429) return `rejected (${res.status})` // ошибка получателя — повтор не поможет
      console.warn(`match-webhook: ${type} → ${res.status}, attempt ${attempt}`)
    } catch (e) {
      console.warn(`match-webhook: ${type} → ${e instanceof Error ? e.message : e}, attempt ${attempt}`)
    }
    if (attempt === 1) await new Promise((r) => setTimeout(r, 1000))
  }
  return 'failed'
}

// После любого события матча → universal-sync?match=<id>: Universal сразу перечитывает фид этой игры
// (статистика, составы, события) — даже у игры, которую оператор не перевёл в «в эфире».
// Начало, конец и смена счёта дополнительно обновляют справочник матчей и создают недостающие игры (full).
// Идёт в фоне и не задерживает ответ вебхука.
const UNIVERSAL_SYNC_EVENTS = /^(match\.(started|finished|reopened|reset)|(own_)?goal\.)/
function syncUniversal(type: string, matchId: string | undefined) {
  const q = new URLSearchParams()
  if (matchId) q.set('match', matchId)
  if (UNIVERSAL_SYNC_EVENTS.test(type)) q.set('full', '1')
  const job = fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/universal-sync?${q}`, { method: 'POST', signal: AbortSignal.timeout(60_000) })
    .then(async (r) => console.log(`match-webhook: universal-sync after ${type} → ${r.status} ${(await r.text()).slice(0, 200)}`))
    .catch((e) => console.warn(`match-webhook: universal-sync after ${type} → ${e instanceof Error ? e.message : e}`))
  // @ts-ignore EdgeRuntime есть в Supabase Edge Functions
  globalThis.EdgeRuntime?.waitUntil?.(job)
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('method not allowed', { status: 405 })
  try {
    const expected = await secretFromDb()
    const got = req.headers.get('x-webhook-secret') ?? ''
    if (!expected || !sameText(got, expected)) return new Response('forbidden', { status: 403 })

    const p = (await req.json()) as Incoming
    const type = eventType(p)
    if (!type) return ok({ skipped: 'not interesting' })

    const row = (p.record ?? p.old_record ?? {}) as Row
    syncUniversal(type, (p.table === 'matches' ? row.id : row.match_id) as string | undefined)

    const url = Deno.env.get('MATCH_WEBHOOK_URL')
    const payload = await buildPayload(p, type)
    if (!payload) return ok({ skipped: 'match gone' })

    const id = crypto.randomUUID()
    const body = JSON.stringify({ id, ...payload })
    if (!url) {
      console.log(`match-webhook: ${type} (MATCH_WEBHOOK_URL not set)`)
      return ok({ skipped: 'no url', payload: JSON.parse(body) })
    }
    const result = await deliver(url, Deno.env.get('MATCH_WEBHOOK_SIGNING_SECRET'), id, type, body)
    console.log(`match-webhook: ${type} ${result}`)
    return ok({ result })
  } catch (e) {
    console.error(e)
    return ok({ error: e instanceof Error ? e.message : String(e) })
  }
})
