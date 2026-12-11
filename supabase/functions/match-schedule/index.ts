// Расписание матчей для внешних систем (Universal подтягивает его в справочник матчей сам).
// GET → { matches: [...] } — матчи турниров-черновиков, идущих и завершённых за последние 14 дней.
//
// Поля матча:
//   gameId        — id матча в приложении (по нему match-feed и вебхук находят матч)
//   date          — ориентировочное время: создание турнира + порядковый номер матча × (длительность + 1 мин);
//                   точного времени матча в приложении нет, поле нужно для сортировки и подписи
//   hostTeamName / guestTeamName, hostColor / guestColor (цвет формы, #rrggbb — по нему подбирается логотип)
//   venue         — название турнира;  tour — номер тура;  circle — круг;  state — scheduled | live | finished
//   hostScore / guestScore — счёт (null, пока матч не начался);  score — «3 : 2» или пусто у несыгранного
//
// Развернуть: npx supabase functions deploy match-schedule --no-verify-jwt
import { createClient } from 'jsr:@supabase/supabase-js@2'

const headers = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }
const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
})

const RECENT_DAYS = 14

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers })
  try {
    const since = new Date(Date.now() - RECENT_DAYS * 86_400_000).toISOString()
    const { data: tournaments, error } = await admin
      .from('tournaments')
      .select('id, name, status, created_at, match_minutes')
      .or(`status.in.(draft,active),created_at.gte.${since}`)
    if (error) throw error
    const ids = (tournaments ?? []).map((t) => t.id)
    if (ids.length === 0) return new Response(JSON.stringify({ matches: [] }), { headers })

    const [{ data: teams }, { data: matches }] = await Promise.all([
      admin.from('tournament_teams').select('id, name, color').in('tournament_id', ids),
      admin.from('matches').select('*').in('tournament_id', ids),
    ])
    const team = new Map((teams ?? []).map((t) => [t.id, t]))

    const out = []
    for (const t of tournaments ?? []) {
      const ms = (matches ?? [])
        .filter((m) => m.tournament_id === t.id)
        .sort((a, b) => a.matchday - b.matchday || a.position - b.position)
      const step = ((t.match_minutes ?? 10) + 1) * 60_000
      ms.forEach((m, i) => {
        const h = team.get(m.home_team_id)
        const g = team.get(m.away_team_id)
        const played = m.status !== 'scheduled'
        out.push({
          gameId: m.id,
          date: new Date(new Date(t.created_at).getTime() + i * step).toISOString(),
          hostTeamName: h?.name ?? '',
          guestTeamName: g?.name ?? '',
          hostColor: (h?.color ?? '').toLowerCase(),
          guestColor: (g?.color ?? '').toLowerCase(),
          venue: t.name,
          tournamentId: t.id,
          tour: m.matchday,
          circle: m.circle,
          state: m.status,
          hostScore: played ? (m.home_score ?? 0) : null,
          guestScore: played ? (m.away_score ?? 0) : null,
          score: played ? `${m.home_score ?? 0} : ${m.away_score ?? 0}` : '',
        })
      })
    }
    return new Response(JSON.stringify({ matches: out }), { headers })
  } catch (e) {
    console.error(e)
    return new Response(JSON.stringify({ error: e instanceof Error ? e.message : String(e) }), { status: 500, headers })
  }
})
