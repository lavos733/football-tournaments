// Состояние матча для внешних систем (графика Universal и т. п.): GET ?match=<id матча>.
// Universal получает хук от match-webhook и сразу перезапрашивает этот адрес.
// Данные те же, что и так открыты в приложении всем (счёт, события, составы), поэтому ключ не нужен.
//
// Ответ:
//   matchId, status (scheduled | live | finished), tournament {id, name}
//   host / guest — {id, name, color}
//   score — {host, guest}
//   clock — {running, secondsLeft, elapsed, duration}
//   markers.items — события по времени: type (goal | own_goal | yellow | red | sub | gk_change),
//                   team (host | guest), игрок, ассистент, кто вышел (+ их номера), second, minute, caption
//   rosters — {host: [...], guest: [...]}: playerId, name, firstName, lastName, number (свой номер игрока), position, photo,
//             starter (в стартовом составе), gk (сейчас в воротах); отсутствующие на матче не попадают;
//             stats {matches, goals, assists, yellow, red, mvp} — карьера игрока в лиге (для титра «Профайл»)
//   teamStats — {host: {...}, guest: {...}}: shots, shotsOnTarget, corners, offsides, fouls,
//               shotsBlocked (заблокированные), shotsWoodwork (в каркас ворот) — с миграции 029
//               (судья ведёт кнопками «+ / −» без игрока; по умолчанию 0),
//               yellow, red — карточки команды, посчитанные из событий матча
//
// Номер игрока: постоянный номер из карточки игрока (players.number), если его нет — номер в составе турнира.
//
// Развернуть: npx supabase functions deploy match-feed --no-verify-jwt
import { createClient } from 'jsr:@supabase/supabase-js@2'

const headers = {
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
  'Cache-Control': 'no-store',
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers })

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
})

const CAPTION: Record<string, string> = {
  goal: 'Гол',
  own_goal: 'Автогол',
  yellow: 'Жёлтая карточка',
  red: 'Красная карточка',
  sub: 'Замена',
  gk_change: 'Смена вратаря',
}

interface Marker {
  sourceId: string
  type: string
  team: 'host' | 'guest'
  playerId: string
  playerName: string
  assistId: string
  assistName: string
  playerInId: string
  playerInName: string
  playerNumber: number | null
  assistNumber: number | null
  playerInNumber: number | null
  second: number | null
  minute: number | null
  caption: string
  playerHost: string
  playerGuest: string
  assistHost: string
  assistGuest: string
  playerInHost: string
  playerInGuest: string
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers })
  const id = new URL(req.url).searchParams.get('match') ?? ''
  if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: 'match: нужен id матча' }, 400)

  try {
    const { data: m } = await admin.from('matches').select('*').eq('id', id).maybeSingle()
    if (!m) return json({ error: 'матч не найден' }, 404)

    const [{ data: t }, { data: teams }, { data: events }, { data: gk }, { data: subs }, { data: roster }, { data: keepers }, { data: absences }, { data: bench }] = await Promise.all([
      admin.from('tournaments').select('id, name, match_minutes').eq('id', m.tournament_id).single(),
      admin.from('tournament_teams').select('id, name, color').in('id', [m.home_team_id, m.away_team_id]),
      admin.from('match_events').select('*').eq('match_id', id),
      admin.from('match_gk_changes').select('*').eq('match_id', id),
      admin.from('match_subs').select('*').eq('match_id', id),
      admin
        .from('roster_entries')
        .select('player_id, tournament_team_id, number')
        .eq('tournament_id', m.tournament_id)
        .in('tournament_team_id', [m.home_team_id, m.away_team_id]),
      admin.from('match_goalkeepers').select('team_id, player_id').eq('match_id', id),
      admin.from('match_absences').select('player_id').eq('match_id', id),
      admin.from('match_bench').select('player_id').eq('match_id', id),
    ])
    const absent = new Set((absences ?? []).map((a) => a.player_id as string))
    const benched = new Set((bench ?? []).map((b) => b.player_id as string))
    /** Вратарь команды сейчас: последняя смена вратаря, иначе вратарь на начало матча */
    const keeperOf = (teamId: string): string | null => {
      const changes = (gk ?? []).filter((g) => g.team_id === teamId).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
      return changes.length ? changes[changes.length - 1].player_id : (keepers ?? []).find((k) => k.team_id === teamId)?.player_id ?? null
    }

    const ids = new Set<string>((roster ?? []).map((r) => r.player_id))
    for (const e of events ?? []) [e.player_id, e.assist_player_id].forEach((x) => x && ids.add(x))
    for (const g of gk ?? []) ids.add(g.player_id)
    for (const s of subs ?? []) [s.player_out, s.player_in].forEach((x) => ids.add(x))
    const { data: players } = ids.size ? await admin.from('players').select('id, first_name, last_name, number, position, photo_url').in('id', [...ids]) : { data: [] }
    // статистика за всю карьеру в лиге (как на странице игрока) — для титра «Профайл»
    const rosterIds = [...new Set((roster ?? []).map((r) => r.player_id))]
    const { data: careers } = rosterIds.length
      ? await admin.from('player_stats').select('player_id, matches, goals, assists, yellow_cards, red_cards, mvp').in('player_id', rosterIds)
      : { data: [] }
    const stats = (pid: string) => {
      const c = careers?.find((x) => x.player_id === pid)
      return {
        matches: c?.matches ?? 0,
        goals: c?.goals ?? 0,
        assists: c?.assists ?? 0,
        yellow: c?.yellow_cards ?? 0,
        red: c?.red_cards ?? 0,
        mvp: c?.mvp ?? 0,
      }
    }
    const name = (pid: string | null) => {
      const p = players?.find((x) => x.id === pid)
      return p ? `${p.first_name} ${p.last_name ?? ''}`.trim() : ''
    }
    // номер игрока — тот, что он поставил себе сам (players.number); номер в составе турнира — запасной вариант
    const rosterNo = new Map((roster ?? []).map((r) => [r.player_id, r.number as number | null]))
    const number = (pid: string | null): number | null => {
      if (!pid) return null
      return players?.find((x) => x.id === pid)?.number ?? rosterNo.get(pid) ?? null
    }
    const side = (teamId: string): 'host' | 'guest' => (teamId === m.home_team_id ? 'host' : 'guest')
    const team = (teamId: string) => {
      const x = teams?.find((tt) => tt.id === teamId)
      return { id: teamId, name: x?.name ?? '', color: x?.color ?? '' }
    }

    const marker = (o: { id: string; type: string; team: string; player: string | null; assist?: string | null; playerIn?: string | null; second: number | null; at: string }) => {
      const s = side(o.team)
      const pn = name(o.player)
      const an = name(o.assist ?? null)
      const inn = name(o.playerIn ?? null)
      const mk: Marker & { at: string } = {
        sourceId: o.id,
        type: o.type,
        team: s,
        playerId: o.player ?? '',
        playerName: pn,
        assistId: o.assist ?? '',
        assistName: an,
        playerInId: o.playerIn ?? '',
        playerInName: inn,
        playerNumber: number(o.player),
        assistNumber: number(o.assist ?? null),
        playerInNumber: number(o.playerIn ?? null),
        second: o.second,
        minute: o.second == null ? null : Math.floor(o.second / 60) + 1,
        caption: CAPTION[o.type] ?? o.type,
        playerHost: s === 'host' ? pn : '',
        playerGuest: s === 'guest' ? pn : '',
        assistHost: s === 'host' ? an : '',
        assistGuest: s === 'guest' ? an : '',
        playerInHost: s === 'host' ? inn : '',
        playerInGuest: s === 'guest' ? inn : '',
        at: o.at,
      }
      return mk
    }

    const items = [
      // автогол записан за команду, которой засчитан гол; автор — игрок соперника
      ...(events ?? []).map((e) =>
        marker({ id: e.id, type: e.type, team: e.team_id, player: e.player_id, assist: e.assist_player_id, second: e.match_second, at: e.created_at }),
      ),
      // замена полевого: player — кто ушёл, playerIn — кто вышел
      ...(subs ?? []).map((s) =>
        marker({ id: s.id, type: 'sub', team: s.team_id, player: s.player_out, playerIn: s.player_in, second: s.match_second, at: s.created_at }),
      ),
      // смена вратаря: player — кто встал в ворота
      ...(gk ?? []).map((g) => marker({ id: g.id, type: 'gk_change', team: g.team_id, player: g.player_id, second: g.match_second, at: g.created_at })),
    ]
      .sort((a, b) => (a.second ?? 1e9) - (b.second ?? 1e9) || a.at.localeCompare(b.at))
      .map(({ at: _at, ...rest }) => rest)

    // состав на матч: без отсутствующих; starter — в стартовом составе (не в запасе), gk — сейчас в воротах
    const squad = (teamId: string) =>
      (roster ?? [])
        .filter((r) => r.tournament_team_id === teamId && !absent.has(r.player_id))
        .map((r) => {
          const p = players?.find((x) => x.id === r.player_id)
          return {
            starter: !benched.has(r.player_id),
            gk: keeperOf(teamId) === r.player_id,
            playerId: r.player_id,
            name: name(r.player_id),
            firstName: p?.first_name ?? '',
            lastName: p?.last_name ?? '',
            number: number(r.player_id),
            position: p?.position ?? null,
            photo: p?.photo_url ?? null,
            stats: stats(r.player_id),
          }
        })
        .sort((a, b) => (a.number ?? 999) - (b.number ?? 999) || a.name.localeCompare(b.name, 'ru'))

    const duration = (t?.match_minutes ?? 10) * 60
    const running = m.timer_since != null
    const secondsLeft =
      m.timer_left == null ? (m.status === 'scheduled' ? duration : 0) : Math.max(0, m.timer_left - (running ? Math.floor((Date.now() - new Date(m.timer_since).getTime()) / 1000) : 0))

    // командная статистика: до миграции 027 таблицы нет — тогда просто нули
    const { data: tstats } = await admin.from('match_team_stats').select('*').eq('match_id', id)
    const teamStat = (teamId: string) => {
      const r = tstats?.find((x) => x.team_id === teamId)
      const cards = (kind: string) => (events ?? []).filter((e) => e.team_id === teamId && e.type === kind).length
      return {
        shots: r?.shots ?? 0,
        shotsOnTarget: r?.shots_on_target ?? 0,
        corners: r?.corners ?? 0,
        offsides: r?.offsides ?? 0,
        fouls: r?.fouls ?? 0,
        shotsBlocked: r?.shots_blocked ?? 0,
        shotsWoodwork: r?.shots_woodwork ?? 0,
        yellow: cards('yellow'),
        red: cards('red'),
      }
    }

    return json({
      matchId: m.id,
      status: m.status,
      tournament: { id: m.tournament_id, name: t?.name ?? '' },
      host: team(m.home_team_id),
      guest: team(m.away_team_id),
      score: { host: m.home_score ?? 0, guest: m.away_score ?? 0 },
      clock: { running, secondsLeft, elapsed: Math.max(0, duration - secondsLeft), duration },
      markers: { items },
      rosters: { host: squad(m.home_team_id), guest: squad(m.away_team_id) },
      teamStats: { host: teamStat(m.home_team_id), guest: teamStat(m.away_team_id) },
      updatedAt: new Date().toISOString(),
    })
  } catch (e) {
    console.error(e)
    return json({ error: e instanceof Error ? e.message : String(e) }, 500)
  }
})
