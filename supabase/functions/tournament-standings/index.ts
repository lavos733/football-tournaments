// Турнирная таблица для внешних систем (титр «Турнирная таблица» в Universal).
// GET ?match=<id матча> — таблица турнира этого матча;  GET ?tournament=<id турнира> — напрямую.
// Считается так же, как в приложении (src/lib/standings.ts): 3 очка за победу, 1 за ничью;
// порядок: очки → разница мячей → личные встречи → забитые → название. В зачёт — только завершённые матчи.
//
// Ответ: tournament {id, name}, rows — по местам:
//   pos, teamId, name, color (#rrggbb), played, won, drawn, lost, gf, ga, gd, points, goals ("gf-ga")
//
// Развернуть: npx supabase functions deploy tournament-standings --no-verify-jwt
import { createClient } from 'jsr:@supabase/supabase-js@2'

const headers = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers })

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
})

interface Team { id: string; name: string; color: string | null }
interface MatchRow {
  home_team_id: string; away_team_id: string; home_score: number | null; away_score: number | null
  status: string; matchday: number; position: number
}
interface Row { team: Team; played: number; won: number; drawn: number; lost: number; gf: number; ga: number; gd: number; points: number }

function compute(teams: Team[], matches: MatchRow[]): Row[] {
  const played = matches
    .filter((m) => m.status === 'finished' && m.home_score !== null && m.away_score !== null)
    .sort((a, b) => a.matchday - b.matchday || a.position - b.position)
  const rows = new Map<string, Row>(teams.map((team) => [team.id, { team, played: 0, won: 0, drawn: 0, lost: 0, gf: 0, ga: 0, gd: 0, points: 0 }]))
  const apply = (r: Row, s: number, c: number) => {
    r.played++; r.gf += s; r.ga += c; r.gd = r.gf - r.ga
    if (s > c) { r.won++; r.points += 3 } else if (s === c) { r.drawn++; r.points += 1 } else r.lost++
  }
  for (const m of played) {
    const h = rows.get(m.home_team_id), a = rows.get(m.away_team_id)
    if (!h || !a) continue
    apply(h, m.home_score!, m.away_score!); apply(a, m.away_score!, m.home_score!)
  }
  const sorted = [...rows.values()].sort((a, b) => b.points - a.points || b.gd - a.gd)
  const out: Row[] = []
  for (let i = 0; i < sorted.length; ) {
    let j = i + 1
    while (j < sorted.length && sorted[j].points === sorted[i].points && sorted[j].gd === sorted[i].gd) j++
    const group = sorted.slice(i, j)
    if (group.length > 1) {
      const ids = new Set(group.map((r) => r.team.id))
      const h2h = new Map(group.map((r) => [r.team.id, 0]))
      for (const m of played) {
        if (!ids.has(m.home_team_id) || !ids.has(m.away_team_id)) continue
        const [hp, ap] = m.home_score! > m.away_score! ? [3, 0] : m.home_score! < m.away_score! ? [0, 3] : [1, 1]
        h2h.set(m.home_team_id, h2h.get(m.home_team_id)! + hp)
        h2h.set(m.away_team_id, h2h.get(m.away_team_id)! + ap)
      }
      group.sort((a, b) => h2h.get(b.team.id)! - h2h.get(a.team.id)! || b.gf - a.gf || a.team.name.localeCompare(b.team.name, 'ru'))
    }
    out.push(...group)
    i = j
  }
  return out
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers })
  try {
    const url = new URL(req.url)
    let tournamentId = url.searchParams.get('tournament')
    const matchId = url.searchParams.get('match')
    if (!tournamentId && matchId) {
      const { data, error } = await admin.from('matches').select('tournament_id').eq('id', matchId).maybeSingle()
      if (error) throw error
      tournamentId = data?.tournament_id ?? null
    }
    if (!tournamentId) return json({ error: 'нужен ?match= или ?tournament=' }, 400)

    const [{ data: t, error: te }, { data: teams, error: e1 }, { data: matches, error: e2 }] = await Promise.all([
      admin.from('tournaments').select('id, name').eq('id', tournamentId).maybeSingle(),
      admin.from('tournament_teams').select('id, name, color').eq('tournament_id', tournamentId),
      admin.from('matches').select('home_team_id, away_team_id, home_score, away_score, status, matchday, position').eq('tournament_id', tournamentId),
    ])
    if (te || e1 || e2) throw te ?? e1 ?? e2
    if (!t) return json({ error: 'турнир не найден' }, 404)

    const rows = compute((teams ?? []) as Team[], (matches ?? []) as MatchRow[]).map((r, i) => ({
      pos: i + 1,
      teamId: r.team.id,
      name: r.team.name,
      color: (r.team.color ?? '').toLowerCase(),
      played: r.played, won: r.won, drawn: r.drawn, lost: r.lost,
      gf: r.gf, ga: r.ga, gd: r.gd, points: r.points,
      goals: `${r.gf}-${r.ga}`,
    }))
    return json({ tournament: { id: t.id, name: t.name }, rows })
  } catch (e) {
    console.error(e)
    return json({ error: e instanceof Error ? e.message : String(e) }, 500)
  }
})
