// Результаты и расписание тура для внешних систем (титр «Результаты тура» в Universal).
// GET ?match=<id матча> — тур этого матча;  GET ?tournament=<id турнира>&tour=<номер> — напрямую.
//
// Ответ: tournament {id, name}, tour (номер), title ("2 ТУР"), rows — матчи тура по порядку:
//   date    — "10.12" (у идущего матча "LIVE")
//   center  — счёт "2 - 0" у сыгранного и идущего матча, иначе расчётное время "18:30"
//   host / guest — {name (заглавными), color '#rrggbb', argb '#ffrrggbb' — готово для color-поля Universal}
//   state   — scheduled | live | finished;  live — 1 у идущего матча, иначе 0 (видимость подсветки в Rive)
// Точного времени матча в приложении нет: время расчётное, как в match-schedule —
// создание турнира + порядковый номер матча × (длительность + 1 мин), по Москве.
//
// Развернуть: npx supabase functions deploy tour-results --no-verify-jwt
import { createClient } from 'jsr:@supabase/supabase-js@2'

const headers = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers })

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
})

const TZ = 'Europe/Moscow'
const fmtDate = new Intl.DateTimeFormat('ru-RU', { timeZone: TZ, day: '2-digit', month: '2-digit' })
const fmtTime = new Intl.DateTimeFormat('ru-RU', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false })

interface Team { id: string; name: string; color: string | null }
interface MatchRow {
  id: string; home_team_id: string; away_team_id: string; home_score: number | null; away_score: number | null
  status: string; matchday: number; position: number
}

const side = (t: Team | undefined) => {
  const color = /^#[0-9a-f]{6}$/i.test(t?.color ?? '') ? t!.color!.toLowerCase() : ''
  return { name: (t?.name ?? '').toUpperCase(), color, argb: color ? '#ff' + color.slice(1) : '' }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers })
  try {
    const url = new URL(req.url)
    let tournamentId = url.searchParams.get('tournament')
    let tour = Number(url.searchParams.get('tour')) || null
    const matchId = url.searchParams.get('match')
    if (matchId) {
      const { data, error } = await admin.from('matches').select('tournament_id, matchday').eq('id', matchId).maybeSingle()
      if (error) throw error
      if (!data) return json({ error: 'матч не найден' }, 404)
      tournamentId = data.tournament_id
      tour ??= data.matchday
    }
    if (!tournamentId) return json({ error: 'нужен ?match= или ?tournament=' }, 400)

    const [{ data: t, error: te }, { data: teams, error: e1 }, { data: matches, error: e2 }] = await Promise.all([
      admin.from('tournaments').select('id, name, created_at, match_minutes').eq('id', tournamentId).maybeSingle(),
      admin.from('tournament_teams').select('id, name, color').eq('tournament_id', tournamentId),
      admin.from('matches')
        .select('id, home_team_id, away_team_id, home_score, away_score, status, matchday, position')
        .eq('tournament_id', tournamentId),
    ])
    if (te || e1 || e2) throw te ?? e1 ?? e2
    if (!t) return json({ error: 'турнир не найден' }, 404)

    const all = ((matches ?? []) as MatchRow[]).sort((a, b) => a.matchday - b.matchday || a.position - b.position)
    // без номера тура — первый тур, где есть несыгранные матчи, иначе последний
    tour ??= all.find((m) => m.status !== 'finished')?.matchday ?? all.at(-1)?.matchday ?? 1
    const team = new Map(((teams ?? []) as Team[]).map((x) => [x.id, x]))
    const step = ((t.match_minutes ?? 10) + 1) * 60_000
    const start = new Date(t.created_at).getTime()

    const rows = all.flatMap((m, i) => {
      if (m.matchday !== tour) return []
      const when = new Date(start + i * step)
      const played = m.status !== 'scheduled'
      return [{
        matchId: m.id,
        state: m.status,
        date: m.status === 'live' ? 'LIVE' : fmtDate.format(when),
        center: played ? `${m.home_score ?? 0} - ${m.away_score ?? 0}` : fmtTime.format(when),
        live: m.status === 'live' ? 1 : 0,
        host: side(team.get(m.home_team_id)),
        guest: side(team.get(m.away_team_id)),
      }]
    })

    return json({ tournament: { id: t.id, name: t.name }, tour, title: `${tour} ТУР`, rows })
  } catch (e) {
    console.error(e)
    return json({ error: e instanceof Error ? e.message : String(e) }, 500)
  }
})
