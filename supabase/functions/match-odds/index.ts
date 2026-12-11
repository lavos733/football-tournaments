// Шансы на победу (П1 / Н / П2) в матче прямо сейчас — для внешней графики (Universal опрашивает раз в секунду).
// GET ?gameId=<id матча> → { home, draw, away, homeName, awayName, homeColor, awayColor, status, elapsed, … }
//   home / draw / away — проценты целыми числами, в сумме ровно 100 (как на странице матча в приложении);
//   homePct / drawPct / awayPct — подписи «43%» («<1%» / «>99%», пока исход не решён).
// Расчёт тот же, что в приложении (src/lib/winProb.ts): разница средних рейтингов составов, счёт, время по таймеру,
// усталость (второй матч подряд) и удаления после красных.
// Рейтинги считаются по всей истории лиги — это тяжело, поэтому они кэшируются в экземпляре функции и
// пересчитываются, только когда меняется число завершённых матчей (проверка не чаще раза в 30 с).
//
// Развернуть: npx supabase functions deploy match-odds --no-verify-jwt
import { createClient } from 'jsr:@supabase/supabase-js@2'
import { RATING_START, computeRatings, type PlayerRating } from '../../../src/lib/rating.ts'
import { winProbability, type Outcome } from '../../../src/lib/winProb.ts'

const headers = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }
const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
})

type Row = Record<string, any>
const SUSPENSION_SECONDS = 120

async function all(table: string, select: string, order: string[], filter?: (q: any) => any): Promise<Row[]> {
  const out: Row[] = []
  for (let from = 0; ; from += 1000) {
    let q = admin.from(table).select(select)
    if (filter) q = filter(q)
    for (const o of order) q = q.order(o)
    const { data, error } = await q.range(from, from + 999)
    if (error) throw error
    out.push(...(data ?? []))
    if ((data ?? []).length < 1000) return out
  }
}
const optional = (p: Promise<Row[]>) => p.catch(() => [] as Row[])

// ── рейтинги (кэш) ──
let ratingCache: { finished: number; ratings: Map<string, PlayerRating>; checkedAt: number } | null = null

async function ratings(): Promise<Map<string, PlayerRating>> {
  if (ratingCache && Date.now() - ratingCache.checkedAt < 30_000) return ratingCache.ratings
  const { count, error } = await admin.from('matches').select('id', { count: 'exact', head: true }).eq('status', 'finished')
  if (error) throw error
  if (ratingCache && ratingCache.finished === count) {
    ratingCache.checkedAt = Date.now()
    return ratingCache.ratings
  }
  const [players, tournaments, roster, matches, events, goalkeepers, absences, gkChanges, bench, subs] = await Promise.all([
    all('players', 'id, first_name, last_name, position', ['id']),
    all('tournaments', '*', ['id']),
    all('roster_entries', 'tournament_id, tournament_team_id, player_id', ['tournament_id', 'player_id']),
    all('matches', '*', ['id'], (q) => q.eq('status', 'finished')),
    all('match_events', '*', ['id']),
    all('match_goalkeepers', '*', ['match_id', 'team_id']),
    all('match_absences', 'match_id, player_id', ['match_id', 'player_id']),
    optional(all('match_gk_changes', '*', ['id'])),
    optional(all('match_bench', 'match_id, player_id', ['match_id', 'player_id'])),
    optional(all('match_subs', '*', ['id'])),
  ])
  const r = computeRatings({ players, tournaments, roster, matches, events, goalkeepers, gkChanges, absences, bench, subs } as any)
  ratingCache = { finished: count ?? 0, ratings: r, checkedAt: Date.now() }
  return r
}

/** Средний рейтинг состава — как teamAverage в приложении */
function teamAverage(r: Map<string, PlayerRating>, ids: string[]): number | null {
  if (ids.length === 0) return null
  const sum = ids.reduce((s, id) => s + (r.get(id)?.rating ?? RATING_START), 0)
  return Math.round((sum / ids.length) * 10) / 10
}

const argb = (c?: string | null) => (/^#[0-9a-f]{6}$/i.test(c ?? '') ? `#ff${c!.slice(1)}` : '#ff888888').toLowerCase()

/** Проценты, в сумме ровно 100 (метод наибольшего остатка) — как на странице матча */
function percents(o: Outcome): Outcome {
  const keys = ['home', 'draw', 'away'] as const
  const raw = keys.map((k) => o[k] * 100)
  const out = raw.map(Math.floor)
  const order = raw.map((x, i) => [x - Math.floor(x), i] as const).sort((a, b) => b[0] - a[0])
  for (let k = 0; k < 100 - out.reduce((a, b) => a + b, 0); k++) out[order[k]![1]]!++
  return { home: out[0]!, draw: out[1]!, away: out[2]! }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers })
  try {
    const gameId = new URL(req.url).searchParams.get('gameId')
    if (!gameId) return new Response(JSON.stringify({ error: 'gameId обязателен' }), { status: 400, headers })

    const { data: m, error } = await admin.from('matches').select('*').eq('id', gameId).maybeSingle()
    if (error) throw error
    if (!m) return new Response(JSON.stringify({ error: 'матч не найден' }), { status: 404, headers })

    const [{ data: t }, { data: teams }, { data: roster }, { data: absences }, { data: events }, { data: schedule }, { data: now }, r] =
      await Promise.all([
        admin.from('tournaments').select('id, match_minutes').eq('id', m.tournament_id).single(),
        admin.from('tournament_teams').select('id, name, color').eq('tournament_id', m.tournament_id),
        admin.from('roster_entries').select('player_id, tournament_team_id').eq('tournament_id', m.tournament_id),
        admin.from('match_absences').select('player_id').eq('match_id', m.id),
        admin.from('match_events').select('id, type, team_id, match_second').eq('match_id', m.id),
        admin.from('matches').select('id, home_team_id, away_team_id').eq('tournament_id', m.tournament_id).order('matchday').order('position'),
        admin.rpc('server_now'),
        ratings(),
      ])
    const matchSeconds = (t?.match_minutes ?? 10) * 60
    const home = (teams ?? []).find((x) => x.id === m.home_team_id)
    const away = (teams ?? []).find((x) => x.id === m.away_team_id)
    const absent = new Set((absences ?? []).map((a) => a.player_id))
    const played = (teamId: string) => (roster ?? []).filter((e) => e.tournament_team_id === teamId && !absent.has(e.player_id)).map((e) => e.player_id)

    // разница рейтингов: завершённый матч — как было перед ним, иначе — текущие рейтинги сыгравших
    let diff: number | null = null
    if (m.status === 'finished') {
      for (const [ids, sign] of [[played(m.home_team_id), 1], [played(m.away_team_id), -1]] as const) {
        for (const id of ids) {
          const c = r.get(id)?.history.find((h) => h.match_id === m.id)
          if (c && diff == null) diff = sign * (c.team_avg - c.opp_avg)
        }
      }
    }
    if (diff == null) {
      const h = teamAverage(r, played(m.home_team_id))
      const a = teamAverage(r, played(m.away_team_id))
      diff = h != null && a != null ? h - a : 0
    }

    // усталость: кто играл предыдущий матч по расписанию
    const prev = (schedule ?? [])[(schedule ?? []).findIndex((x) => x.id === m.id) - 1]
    const playedPrev = (id: string) => Boolean(prev && (prev.home_team_id === id || prev.away_team_id === id))
    const fatigue = ((playedPrev(m.home_team_id) ? 1 : 0) - (playedPrev(m.away_team_id) ? 1 : 0)) as 1 | 0 | -1

    // время по серверному таймеру
    const nowMs = now ? new Date(now as string).getTime() : Date.now()
    const left = m.timer_left == null ? null
      : m.timer_since ? Math.max(0, m.timer_left - Math.floor((nowMs - new Date(m.timer_since).getTime()) / 1000)) : m.timer_left
    const elapsed = m.status === 'scheduled' || left == null ? 0 : Math.max(0, matchSeconds - left)

    // меньшинство после красной (2 минуты, досрочно — если пропустили)
    const evs = events ?? []
    const manDown = evs
      .filter((e) => e.type === 'red' && e.match_second != null)
      .map((e) => {
        const start = e.match_second as number
        const conceded = evs
          .filter((g) => (g.type === 'goal' || g.type === 'own_goal') && g.team_id !== e.team_id && g.match_second != null)
          .map((g) => g.match_second as number)
          .filter((s) => s >= start && s < start + SUSPENSION_SECONDS)
          .sort((a, b) => a - b)[0]
        return { home: e.team_id === m.home_team_id, start, end: conceded ?? start + SUSPENSION_SECONDS }
      })
      .find((w) => w.start <= elapsed && elapsed < w.end)

    const lead = (m.home_score ?? 0) - (m.away_score ?? 0)
    const raw = m.status === 'scheduled'
      ? winProbability(diff, 0, 0, matchSeconds, fatigue)
      : winProbability(diff, lead, elapsed, matchSeconds, fatigue, m.status === 'finished', manDown ? { side: manDown.home ? 1 : -1, until: manDown.end } : undefined)
    const p = percents(raw)
    const label = (k: keyof Outcome) => (p[k] === 0 && raw[k] > 0 ? '<1%' : p[k] === 100 && raw[k] < 1 ? '>99%' : `${p[k]}%`)

    return new Response(JSON.stringify({
      gameId: m.id,
      status: m.status,
      elapsed,
      homeName: home?.name ?? '',
      awayName: away?.name ?? '',
      // цвет формы в виде #aarrggbb — так его понимает Rive
      homeColor: argb(home?.color),
      awayColor: argb(away?.color),
      homeScore: m.home_score ?? 0,
      awayScore: m.away_score ?? 0,
      home: p.home,
      draw: p.draw,
      away: p.away,
      homePct: label('home'),
      drawPct: label('draw'),
      awayPct: label('away'),
      diff: Math.round(diff * 10) / 10,
      fatigue,
      manDown: manDown ? (manDown.home ? 'home' : 'away') : null,
    }), { headers })
  } catch (e) {
    console.error(e)
    return new Response(JSON.stringify({ error: e instanceof Error ? e.message : String(e) }), { status: 500, headers })
  }
})
