import { useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { Avatar, ErrorBox, Field, Loading, Page, Section, Sheet, TeamBadge } from '../components/ui'
import { WinProbBar } from '../components/WinProbBar'
import { useAuth } from '../lib/auth'
import { POS_SHORT, fullName } from '../lib/format'
import { useQuery } from '../lib/hooks'
import { loadRatings, teamAverage } from '../lib/ratingData'
import { q, supabase } from '../lib/supabase'
import { beepFinal, beepReturn } from '../lib/sound'
import { SUSPENSION_SECONDS, elapsedSeconds, suspensions, type Suspension } from '../lib/suspensions'
import { confirmAction, guardClosing, haptic } from '../lib/telegram'
import { toast, toastError } from '../lib/toast'
import type { Match, MatchEvent, MatchGkChange, MatchGoalkeeper, MatchStatus, MatchSub, Player, RosterEntry, Tournament, TournamentTeam } from '../lib/types'

type Entry = RosterEntry & { player: Player }

/** «в створ», «заблокирован», «в каркас» — это ещё и удар (так же считает база) */
const COUNTS_AS_SHOT = new Set(['shots_on_target', 'shots_blocked', 'shots_woodwork'])

const TEAM_STATS = [
  ['shots', 'Удары'],
  ['shots_on_target', 'В створ'],
  ['shots_blocked', 'Заблокировано'],
  ['shots_woodwork', 'В каркас'],
  ['corners', 'Угловые'],
  ['fouls', 'Фолы'],
] as const
type TeamStatKey = (typeof TEAM_STATS)[number][0]
type TeamStatRow = { team_id: string } & Record<TeamStatKey, number>
type EventKind = 'goal' | 'yellow' | 'red'

export const MATCH_STATUS_LABEL: Record<MatchStatus, string> = {
  scheduled: 'Не начался',
  live: 'Идёт',
  finished: 'Завершён',
}

/** Тайм-код события: сколько прошло с начала матча, «м:сс» */
function eventTime(sec: number) {
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`
}

export default function MatchPage() {
  const { id, matchId } = useParams()
  const { userId } = useAuth()
  const [adding, setAdding] = useState<{ kind: EventKind; teamId: string; second: number | null } | null>(null)
  const [editing, setEditing] = useState<MatchEvent | null>(null)
  // замена вратаря: время фиксируется в момент нажатия кнопки
  const [changingGk, setChangingGk] = useState<{ teamId: string; second: number | null } | null>(null)
  // замена полевого: сначала кто уходит (out), потом кто выходит; время — в момент нажатия кнопки
  const [subbing, setSubbing] = useState<{ teamId: string; second: number | null; out: string | null } | null>(null)
  const [busy, setBusy] = useState(false)

  const { data, loading, error, reload } = useQuery(async () => {
    const sent = Date.now()
    const [m, t, judges, teams, roster, events, gks, absences, schedule, serverNow, tournamentGks, gkChanges, bench, subs, teamStats] = await Promise.all([
      q(supabase.from('matches').select('*').eq('id', matchId!).single()),
      q(supabase.from('tournaments').select('*').eq('id', id!).single()),
      q(supabase.from('tournament_judges').select('profile_id').eq('tournament_id', id!)),
      q(supabase.from('tournament_teams').select('*').eq('tournament_id', id!)),
      q(supabase.from('roster_entries').select('*, player:players(*)').eq('tournament_id', id!)),
      q(supabase.from('match_events').select('*').eq('match_id', matchId!).order('created_at')),
      q(supabase.from('match_goalkeepers').select('*').eq('match_id', matchId!)),
      q(supabase.from('match_absences').select('player_id').eq('match_id', matchId!)),
      q(supabase.from('matches').select('id, status, home_team_id, away_team_id').eq('tournament_id', id!).order('matchday').order('position')),
      q(supabase.rpc('server_now')).catch(() => null),
      // вратари всех матчей турнира — чтобы при нескольких вратарях в составе взять того, кто стоял в прошлый раз
      q(
        supabase
          .from('match_goalkeepers')
          .select('match_id, team_id, player_id, match:matches!inner(tournament_id)')
          .eq('match.tournament_id', id!),
      ),
      // до миграции 013 таблицы нет — страница работает без замен
      q(supabase.from('match_gk_changes').select('*').eq('match_id', matchId!).order('created_at')).catch(() => []),
      // до миграции 018 таблиц нет — страница работает без запасных и замен полевых
      q(supabase.from('match_bench').select('player_id').eq('match_id', matchId!)).catch(() => []),
      q(supabase.from('match_subs').select('*').eq('match_id', matchId!).order('created_at')).catch(() => []),
      // до миграции 027 таблицы нет — без командной статистики
      q(supabase.from('match_team_stats').select('*').eq('match_id', matchId!)).catch(() => []),
    ])
    // насколько часы телефона расходятся с сервером
    const clockSkew = serverNow ? new Date(serverNow as string).getTime() - (sent + Date.now()) / 2 : 0
    return {
      m: m as Match,
      t: t as Tournament,
      judges: (judges as { profile_id: string }[]).map((j) => j.profile_id),
      teams: teams as TournamentTeam[],
      // номер — постоянный номер игрока из его карточки
      roster: (roster as Entry[]).map((r) => ({ ...r, number: r.player.number })),
      events: events as MatchEvent[],
      gks: gks as MatchGoalkeeper[],
      absent: new Set((absences as { player_id: string }[]).map((a) => a.player_id)),
      schedule: schedule as Pick<Match, 'id' | 'status' | 'home_team_id' | 'away_team_id'>[],
      tournamentGks: tournamentGks as unknown as MatchGoalkeeper[],
      gkChanges: gkChanges as MatchGkChange[],
      bench: new Set((bench as { player_id: string }[]).map((b) => b.player_id)),
      subs: subs as MatchSub[],
      teamStats: teamStats as TeamStatRow[],
      clockSkew,
    }
    // зрители видят счёт и таймер без перезахода: идущий матч — чаще, остальные матчи турнира — реже
  }, [id, matchId], { refreshMs: (d) => (d.m.status === 'live' ? 5_000 : d.t.status === 'active' ? 15_000 : undefined) })

  // рейтинги для шансов на победу: грузим один раз (и заново, когда матч завершён — он попадает в историю)
  const ratingsQ = useQuery(() => loadRatings(), [matchId, data?.m.status === 'finished'])

  // судья ведёт матч: случайный свайп вниз не должен закрыть приложение
  const judging =
    data?.m.status === 'live' && data.t.status === 'active' && (data.t.created_by === userId || data.judges.includes(userId!))
  useEffect(() => (judging ? guardClosing() : undefined), [judging])

  const back = `/tournaments/${id}`
  if (loading && !data) return <Page title="Матч" back={back}><Loading /></Page>
  if (error || !data) return <Page title="Матч" back={back}><ErrorBox text={error ?? 'Не найдено'} onRetry={reload} /></Page>

  const { m, t, events, gks, absent, gkChanges, bench, subs } = data
  const home = data.teams.find((x) => x.id === m.home_team_id)!
  const away = data.teams.find((x) => x.id === m.away_team_id)!
  const canEdit = t.status === 'active' && (t.created_by === userId || data.judges.includes(userId!))
  // события добавляются и удаляются только в идущем матче; завершённый сначала открывают «Исправить результат»
  const canAddEvents = canEdit && m.status === 'live'
  // автора и ассиста можно поправить и в завершённом матче — счёт от этого не меняется
  const canFixEvents = canEdit && m.status !== 'scheduled'

  const rosterOf = (teamId: string) =>
    data.roster
      .filter((r) => r.tournament_team_id === teamId)
      .sort((a, b) => (a.number ?? 999) - (b.number ?? 999) || fullName(a.player).localeCompare(fullName(b.player), 'ru'))
  const homeRoster = rosterOf(home.id)
  const awayRoster = rosterOf(away.id)
  const played = (r: Entry[]) => r.filter((e) => !absent.has(e.player_id))
  /** Кто сейчас на поле: стартовый состав (игравшие без запасных) с учётом замен */
  const onPitch = (teamId: string): Set<string> => {
    const on = new Set(played(rosterOf(teamId)).filter((r) => !bench.has(r.player_id)).map((r) => r.player_id))
    for (const s of subs.filter((x) => x.team_id === teamId)) {
      on.delete(s.player_out)
      on.add(s.player_in)
    }
    return on
  }
  const entryById = new Map(data.roster.map((r) => [r.player_id, r]))
  const nameOf = (pid: string | null) => {
    if (!pid) return 'Автор неизвестен'
    const e = entryById.get(pid)
    return e ? fullName(e.player) : '—'
  }

  /**
   * Вратарь по умолчанию: игрок с позицией «Вратарь» из сыгравших. Если таких несколько — тот,
   * кто стоял в воротах в последнем матче команды, иначе первый по номеру. Нет вратаря — null, выбрать вручную.
   */
  const suggestedKeeper = (teamId: string, list: Entry[]): string | null => {
    const keepers = list.filter((r) => r.player.position === 'GK')
    if (keepers.length <= 1) return keepers[0]?.player_id ?? null
    const order = new Map(data.schedule.map((x, i) => [x.id, i]))
    const last = data.tournamentGks
      .filter((g) => g.team_id === teamId && g.match_id !== m.id && keepers.some((k) => k.player_id === g.player_id))
      .sort((a, b) => (order.get(b.match_id) ?? -1) - (order.get(a.match_id) ?? -1))[0]
    return last?.player_id ?? keepers[0]!.player_id
  }
  const sides = [
    { team: home, list: played(homeRoster) },
    { team: away, list: played(awayRoster) },
  ].map((x) => {
    const set = gks.find((g) => g.team_id === x.team.id)?.player_id ?? null
    // до начала матча вратарь по позиции виден сразу, а сохраняется при старте
    const suggested = !set && m.status === 'scheduled' ? suggestedKeeper(x.team.id, x.list) : null
    return { ...x, keeper: set ?? suggested, suggested: Boolean(suggested) }
  })
  const missingKeeper = sides.filter((x) => !x.keeper)

  // разница средних рейтингов (хозяева − гости): завершённый матч — как было перед ним, иначе — текущие рейтинги сыгравших
  const winDiff = (() => {
    const ratings = ratingsQ.data?.ratings
    if (!ratings) return null
    if (m.status === 'finished') {
      for (const [list, sign] of [[homeRoster, 1], [awayRoster, -1]] as const) {
        for (const r of list) {
          const c = ratings.get(r.player_id)?.history.find((h) => h.match_id === m.id)
          if (c) return sign * (c.team_avg - c.opp_avg)
        }
      }
      return null
    }
    const h = teamAverage(ratings, sides[0]!.list.map((r) => r.player_id))
    const a = teamAverage(ratings, sides[1]!.list.map((r) => r.player_id))
    return h != null && a != null ? h - a : null
  })()
  // кто играл предыдущий матч по расписанию — у того к концу меньше сил
  const prevMatch = data.schedule[data.schedule.findIndex((x) => x.id === m.id) - 1]
  const playedPrev = (teamId: string) => Boolean(prevMatch && (prevMatch.home_team_id === teamId || prevMatch.away_team_id === teamId))
  const fatigue = ((playedPrev(home.id) ? 1 : 0) - (playedPrev(away.id) ? 1 : 0)) as 1 | 0 | -1
  // удаления после красных: отсчёт под таймером и меньшинство в шансах на победу
  const susp = suspensions(events)
  const suspWindows = susp.map((x) => ({ home: x.team_id === home.id, start: x.start, end: x.end }))
  const goalTimes = events.filter((e) => e.type === 'goal' || e.type === 'own_goal')
  const timedGoals = goalTimes.every((e) => e.match_second != null)
    ? goalTimes.map((e) => ({ sec: e.match_second!, home: e.team_id === home.id }))
    : null

  /**
   * Сколько секунд прошло с начала матча прямо сейчас — по тому же таймеру, что на экране.
   * Фиксируется в момент нажатия «Гол»/карточки, а не после выбора игроков.
   */
  const elapsedNow = (): number | null => {
    if (m.timer_left == null) return null
    const left = m.timer_since
      ? Math.max(0, m.timer_left - Math.floor((Date.now() + data.clockSkew - new Date(m.timer_since).getTime()) / 1000))
      : m.timer_left
    return Math.max(0, t.match_minutes * 60 - left)
  }

  async function run(action: () => Promise<unknown>) {
    setBusy(true)
    try {
      await action()
      haptic('success')
    } catch (e) {
      toastError(e)
    } finally {
      setBusy(false)
      reload()
    }
  }

  const setStatus = (status: MatchStatus) => {
    const starting = status === 'live' && m.status === 'scheduled'
    // начать матч можно только с вратарями у обеих команд
    if (starting && missingKeeper.length > 0) {
      haptic('error')
      toast(`Выберите вратаря: ${missingKeeper.map((x) => x.team.name).join(', ')}`)
      return
    }
    return run(async () => {
      if (starting) {
        for (const x of sides) {
          if (x.suggested && x.keeper) {
            await q(supabase.from('match_goalkeepers').upsert({ match_id: m.id, team_id: x.team.id, player_id: x.keeper }))
          }
        }
      }
      await q(supabase.rpc('set_match_status', { p_match: m.id, p_status: status }))
    })
  }

  const timer = (action: 'pause' | 'resume' | 'adjust', delta = 0) =>
    run(() => q(supabase.rpc('match_timer', { p_match: m.id, p_action: action, p_delta: delta })))

  /** Кто стоит в воротах сейчас: последний вышедший на замену, иначе стартовый */
  const currentKeeper = (teamId: string): string | null => {
    const changes = gkChanges.filter((c) => c.team_id === teamId)
    return changes[changes.length - 1]?.player_id ?? gks.find((g) => g.team_id === teamId)?.player_id ?? null
  }

  const addGkChange = (teamId: string, playerId: string, second: number | null) =>
    run(() => q(supabase.from('match_gk_changes').insert({ match_id: m.id, team_id: teamId, player_id: playerId, match_second: second })))

  const removeGkChange = (c: MatchGkChange) =>
    run(async () => {
      if (!(await confirmAction('Удалить замену вратаря?'))) return
      await q(supabase.from('match_gk_changes').delete().eq('id', c.id))
    })

  const removeEvent = (ev: MatchEvent) =>
    run(async () => {
      if (!(await confirmAction('Удалить событие?'))) return
      await q(supabase.from('match_events').delete().eq('id', ev.id))
    })

  const setGoalkeeper = (teamId: string, playerId: string) =>
    run(() =>
      playerId
        ? q(supabase.from('match_goalkeepers').upsert({ match_id: m.id, team_id: teamId, player_id: playerId }))
        : q(supabase.from('match_goalkeepers').delete().eq('match_id', m.id).eq('team_id', teamId)),
    )

  /** Статус в составе по кругу: в старте → запас → не играл → в старте */
  const cycleLineup = (playerId: string) =>
    run(async () => {
      if (absent.has(playerId)) await q(supabase.from('match_absences').delete().eq('match_id', m.id).eq('player_id', playerId))
      else if (bench.has(playerId)) {
        await q(supabase.from('match_bench').delete().eq('match_id', m.id).eq('player_id', playerId))
        await q(supabase.from('match_absences').insert({ match_id: m.id, player_id: playerId }))
      } else await q(supabase.from('match_bench').insert({ match_id: m.id, player_id: playerId }))
    })

  /** Замена: если уходит тот, кто стоит в воротах, вышедший встаёт в ворота */
  const addSub = (teamId: string, out: string, inn: string, second: number | null) =>
    run(async () => {
      await q(supabase.from('match_subs').insert({ match_id: m.id, team_id: teamId, player_out: out, player_in: inn, match_second: second }))
      if (currentKeeper(teamId) === out)
        await q(supabase.from('match_gk_changes').insert({ match_id: m.id, team_id: teamId, player_id: inn, match_second: second }))
    })

  const removeSub = (s: MatchSub) =>
    run(async () => {
      if (!(await confirmAction('Удалить замену?'))) return
      await q(supabase.from('match_subs').delete().eq('id', s.id))
    })

  // лента: события и замены вратаря в порядке записи; счёт по ходу матча
  let h = 0
  let a = 0
  const keeperNow = new Map(gks.map((g) => [g.team_id, g.player_id]))
  const timeline = [
    ...events.map((ev) => ({ at: ev.created_at, ev, gk: null, sub: null })),
    ...gkChanges.map((c) => ({ at: c.created_at, ev: null, gk: c, sub: null })),
    ...subs.map((s) => ({ at: s.created_at, ev: null, gk: null, sub: s })),
  ]
    .sort((x, y) => x.at.localeCompare(y.at))
    .map((item) => {
      if (item.sub) return { key: item.sub.id, sub: item.sub, gk: null, prev: null, ev: null, score: '' }
      if (item.gk) {
        const prev = keeperNow.get(item.gk.team_id) ?? null
        keeperNow.set(item.gk.team_id, item.gk.player_id)
        return { key: item.gk.id, sub: null, gk: item.gk, prev, ev: null, score: '' }
      }
      const ev = item.ev!
      if (ev.type === 'goal' || ev.type === 'own_goal') {
        if (ev.team_id === home.id) h++
        else a++
      }
      return { key: ev.id, ev, sub: null, gk: null, prev: null, score: `${h}:${a}` }
    })

  const played_ = m.status !== 'scheduled'
  // следующий по расписанию несыгранный матч
  const next = m.status === 'finished' ? data.schedule.find((x) => x.status !== 'finished' && x.id !== m.id) : undefined

  return (
    <Page title={`Тур ${m.matchday}`} back={back}>
      <div className={`scoreboard card status-bg-${m.status}`}>
        <div className="sb-team">
          <TeamBadge color={home.color} size={40} />
          <span>{home.name}</span>
        </div>
        <div className="sb-center">
          <div className="sb-score">{played_ ? `${m.home_score ?? 0} : ${m.away_score ?? 0}` : '– : –'}</div>
          <div className={`sb-status sb-status-${m.status}`}>{MATCH_STATUS_LABEL[m.status]}</div>
        </div>
        <div className="sb-team">
          <TeamBadge color={away.color} size={40} />
          <span>{away.name}</span>
        </div>
      </div>

      {m.status !== 'scheduled' && m.timer_left != null && (
        <MatchTimer
          left={m.timer_left}
          since={m.timer_since}
          clockSkew={data.clockSkew}
          controls={canEdit && m.status === 'live'}
          busy={busy}
          onAction={timer}
        />
      )}

      {m.status === 'live' && susp.length > 0 && (
        <SuspensionList
          items={susp}
          nameOf={nameOf}
          teamOf={(teamId) => (teamId === home.id ? home : away)}
          matchSeconds={t.match_minutes * 60}
          timerLeft={m.timer_left}
          timerSince={m.timer_since}
          clockSkew={data.clockSkew}
          judge={canEdit}
        />
      )}

      {canAddEvents && (
        <div className="event-buttons">
          {[home, away].map((team) => (
            <div key={team.id} className="event-col">
              <div className="event-col-title">
                <TeamBadge color={team.color} /> {team.name}
              </div>
              <div className="event-col-btns">
                <button className="btn btn-secondary btn-sm" onClick={() => setAdding({ kind: 'goal', teamId: team.id, second: elapsedNow() })}>
                  ⚽ Гол
                </button>
                <button className="btn btn-secondary btn-sm" onClick={() => setAdding({ kind: 'yellow', teamId: team.id, second: elapsedNow() })}>
                  🟨
                </button>
                <button className="btn btn-secondary btn-sm" onClick={() => setAdding({ kind: 'red', teamId: team.id, second: elapsedNow() })}>
                  🟥
                </button>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => setChangingGk({ teamId: team.id, second: elapsedNow() })}
                  aria-label="Замена вратаря"
                >
                  🧤
                </button>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => setSubbing({ teamId: team.id, second: elapsedNow(), out: null })}
                  aria-label="Замена игрока"
                >
                  🔄
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {m.status !== 'scheduled' && (
        <TeamStats
          matchId={m.id}
          home={home}
          away={away}
          rows={data.teamStats}
          editable={canAddEvents}
          onError={reload}
        />
      )}

      {canEdit && (
        <div className="match-actions">
          {m.status === 'scheduled' && (
            <button className="btn btn-primary btn-block" disabled={busy} onClick={() => setStatus('live')}>
              ▶ Начать матч
            </button>
          )}
          {m.status === 'live' && (
            <button className="btn btn-primary btn-block" disabled={busy} onClick={() => setStatus('finished')}>
              Завершить матч
            </button>
          )}
          {m.status === 'finished' && (
            <button className="btn btn-secondary btn-block" disabled={busy} onClick={() => setStatus('live')}>
              Исправить результат
            </button>
          )}
          <UniversalSyncButton matchId={m.id} />
          {m.status === 'live' && events.length === 0 && (
            <button className="btn btn-ghost btn-block" disabled={busy} onClick={() => setStatus('scheduled')}>
              Отменить начало
            </button>
          )}
        </div>
      )}

      {next && (
        <Link to={`/tournaments/${id}/matches/${next.id}`} replace className="btn btn-primary btn-block">
          Следующий матч →
        </Link>
      )}

      {winDiff != null && (
        <WinProbBar
          home={home}
          away={away}
          diff={winDiff}
          fatigue={fatigue}
          status={m.status}
          lead={(m.home_score ?? 0) - (m.away_score ?? 0)}
          goals={timedGoals}
          windows={suspWindows}
          matchSeconds={t.match_minutes * 60}
          timerLeft={m.timer_left}
          timerSince={m.timer_since}
          clockSkew={data.clockSkew}
        />
      )}

      {played_ && (
        <Section title="События">
          {timeline.length === 0 ? (
            <div className="card state">Пока без событий</div>
          ) : (
            <div className="list card">
              {timeline.map(({ key, ev, gk, sub, prev, score }) => {
                if (sub) {
                  return (
                    <div key={key} className={`event ${sub.team_id === home.id ? 'event-home' : 'event-away'}`}>
                      {sub.match_second != null && <span className="event-time">{eventTime(sub.match_second)}</span>}
                      <span className="event-icon">🔄</span>
                      <div className="event-main">
                        <div className="event-title">{nameOf(sub.player_in)}</div>
                        <div className="event-sub">вышел вместо: {nameOf(sub.player_out)}</div>
                      </div>
                      {canAddEvents && (
                        <button className="icon-btn" onClick={() => removeSub(sub)} aria-label="Удалить замену">
                          ✕
                        </button>
                      )}
                    </div>
                  )
                }
                if (gk) {
                  return (
                    <div key={key} className={`event ${gk.team_id === home.id ? 'event-home' : 'event-away'}`}>
                      {gk.match_second != null && <span className="event-time">{eventTime(gk.match_second)}</span>}
                      <span className="event-icon">🧤</span>
                      <div className="event-main">
                        <div className="event-title">{nameOf(gk.player_id)}</div>
                        <div className="event-sub">встал в ворота{prev ? ` вместо: ${nameOf(prev)}` : ''}</div>
                      </div>
                      {canAddEvents && (
                        <button className="icon-btn" onClick={() => removeGkChange(gk)} aria-label="Удалить замену вратаря">
                          ✕
                        </button>
                      )}
                    </div>
                  )
                }
                ev = ev!
                const isHome = ev.team_id === home.id
                const isGoal = ev.type === 'goal' || ev.type === 'own_goal'
                return (
                  <div key={key} className={`event ${isHome ? 'event-home' : 'event-away'}`}>
                    {ev.match_second != null && <span className="event-time">{eventTime(ev.match_second)}</span>}
                    <span className="event-icon">{isGoal ? '⚽' : ev.type === 'yellow' ? '🟨' : '🟥'}</span>
                    <div className="event-main">
                      <div className="event-title">
                        {nameOf(ev.player_id)}
                        {ev.type === 'own_goal' && <span className="muted"> (автогол)</span>}
                      </div>
                      {ev.assist_player_id && <div className="event-sub">пас: {nameOf(ev.assist_player_id)}</div>}
                    </div>
                    {isGoal && <span className="event-score">{score}</span>}
                    {canFixEvents && (
                      <button className="icon-btn" onClick={() => setEditing(ev)} aria-label="Изменить событие">
                        ✎
                      </button>
                    )}
                    {canAddEvents && (
                      <button className="icon-btn" onClick={() => removeEvent(ev)} aria-label="Удалить событие">
                        ✕
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </Section>
      )}

      <Section title="Вратари">
        <div className="card gk-grid">
          {sides.map(({ team, list, keeper, suggested }) => {
            return (
              <label key={team.id} className="field">
                <span className="field-label">
                  <TeamBadge color={team.color} size={10} /> {team.name}
                </span>
                {canEdit ? (
                  <select value={keeper ?? ''} onChange={(e) => setGoalkeeper(team.id, e.target.value)} disabled={busy}>
                    <option value="">— не указан —</option>
                    {list.map((r) => (
                      <option key={r.player_id} value={r.player_id}>
                        {fullName(r.player)}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span>{keeper ? nameOf(keeper) : '—'}</span>
                )}
                {canEdit && m.status === 'scheduled' && (suggested || !keeper) && (
                  <span className={`field-hint ${keeper ? '' : 'gk-missing'}`}>
                    {suggested ? 'По позиции «Вратарь»' : 'Нет вратаря в составе — выберите перед началом'}
                  </span>
                )}
                {gkChanges.some((c) => c.team_id === team.id) && (
                  <span className="field-hint">
                    Выше — вратарь с начала матча. Сейчас в воротах: <b>{nameOf(currentKeeper(team.id))}</b>
                  </span>
                )}
              </label>
            )
          })}
        </div>
      </Section>

      <Section title="Составы">
        {canEdit && <p className="muted small">По умолчанию вся заявка в старте. Нажмите на статус, чтобы отметить запасного или того, кто не играл.</p>}
        <div className="lineups">
          {[
            { team: home, list: homeRoster },
            { team: away, list: awayRoster },
          ].map(({ team, list }) => {
            const pitchNow = onPitch(team.id)
            return (
            <div key={team.id} className="card lineup">
              <div className="lineup-head">
                <TeamBadge color={team.color} /> {team.name}
              </div>
              {list.map((r) => {
                const isAbsent = absent.has(r.player_id)
                const isBench = !isAbsent && bench.has(r.player_id)
                const status = isAbsent ? 'не играл' : isBench ? 'запас' : 'старт'
                const now = m.status === 'live' && !isAbsent && subs.some((s) => s.team_id === team.id) ? (pitchNow.has(r.player_id) ? '🟢' : '') : ''
                return (
                  <div key={r.player_id} className={`lineup-row ${isAbsent ? 'absent' : ''} ${isBench ? 'bench' : ''}`}>
                    <span className="lineup-num">{r.number ?? '–'}</span>
                    <span className="lineup-name">
                      {now && <span title="Сейчас на поле">{now} </span>}
                      {fullName(r.player)}
                    </span>
                    {canEdit ? (
                      <button type="button" className={`lineup-status lineup-status-${isAbsent ? 'absent' : isBench ? 'bench' : 'start'}`} onClick={() => cycleLineup(r.player_id)} disabled={busy}>
                        {status}
                      </button>
                    ) : (
                      isBench && <span className="muted small">запас</span>
                    )}
                  </div>
                )
              })}
              {canEdit && (() => {
                const starters = played(list).filter((r) => !bench.has(r.player_id)).length
                return starters > t.format ? (
                  <div className="lineup-warn">В старте {starters}, а по формату {t.format} — отметьте запасных</div>
                ) : null
              })()}
            </div>
            )
          })}
        </div>
      </Section>

      {subbing && (
        <Sheet open title="Замена игрока" onClose={() => setSubbing(null)}>
          {(() => {
            const team = subbing.teamId === home.id ? home : away
            const on = onPitch(team.id)
            const squad = played(team.id === home.id ? homeRoster : awayRoster)
            const keeper = currentKeeper(team.id)
            const list = subbing.out ? squad.filter((r) => !on.has(r.player_id)) : squad.filter((r) => on.has(r.player_id))
            return (
              <>
                <p className="muted small">
                  {team.name}
                  {subbing.second != null && ` · ${eventTime(subbing.second)}`} ·{' '}
                  {subbing.out ? (
                    <>
                      уходит {nameOf(subbing.out)}
                      {subbing.out === keeper && ' (вратарь — вышедший встанет в ворота)'}. Кто выходит?
                    </>
                  ) : (
                    'кто уходит с поля?'
                  )}
                </p>
                {list.length === 0 ? (
                  <p className="muted">{subbing.out ? 'На скамейке никого. Отметьте запасных в блоке «Составы».' : 'На поле никого не осталось.'}</p>
                ) : (
                  <div className="list">
                    {list.map((r) => (
                      <button
                        key={r.player_id}
                        type="button"
                        className="row"
                        onClick={() => {
                          if (!subbing.out) return setSubbing({ ...subbing, out: r.player_id })
                          const { teamId, second, out } = subbing
                          setSubbing(null)
                          addSub(teamId, out, r.player_id, second)
                        }}
                      >
                        <Avatar src={r.player.photo_url} name={fullName(r.player)} size={32} />
                        <div className="row-main">
                          <div className="row-title">{fullName(r.player)}</div>
                          <div className="row-sub">
                            {[r.player.position && POS_SHORT[r.player.position], r.player_id === keeper && 'в воротах'].filter(Boolean).join(' · ')}
                          </div>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
                {subbing.out && (
                  <button className="btn btn-ghost btn-block" onClick={() => setSubbing({ ...subbing, out: null })}>
                    ← Выбрать другого
                  </button>
                )}
              </>
            )
          })()}
        </Sheet>
      )}

      {adding && (
        <EventSheet
          kind={adding.kind}
          team={adding.teamId === home.id ? home : away}
          own={played(adding.teamId === home.id ? homeRoster : awayRoster)}
          opponent={played(adding.teamId === home.id ? awayRoster : homeRoster)}
          onClose={() => setAdding(null)}
          onSubmit={async (ev) => {
            setAdding(null)
            const row = { match_id: m.id, match_second: adding.second, ...ev }
            // вторая жёлтая игроку в матче — сразу и красная: удаление на 2 минуты
            const secondYellow = ev.type === 'yellow' && ev.player_id != null && events.some((e) => e.type === 'yellow' && e.player_id === ev.player_id)
            await run(() => q(supabase.from('match_events').insert(secondYellow ? [row, { ...row, type: 'red' }] : row)))
            if (secondYellow) toast(`Вторая жёлтая — ${nameOf(ev.player_id)} удалён на 2 минуты`)
            else if (ev.type === 'red') toast(`${nameOf(ev.player_id)} удалён на 2 минуты`)
          }}
        />
      )}
      {editing && (
        <EditEventSheet
          event={editing}
          own={editing.team_id === home.id ? homeRoster : awayRoster}
          opponent={editing.team_id === home.id ? awayRoster : homeRoster}
          onClose={() => setEditing(null)}
          onSubmit={async (patch) => {
            setEditing(null)
            await run(() => q(supabase.from('match_events').update(patch).eq('id', editing.id)))
          }}
        />
      )}
      {changingGk && (
        <Sheet open title="Замена вратаря" onClose={() => setChangingGk(null)}>
          {(() => {
            const team = changingGk.teamId === home.id ? home : away
            const current = currentKeeper(team.id)
            const list = played(team.id === home.id ? homeRoster : awayRoster).filter((r) => r.player_id !== current)
            return (
              <>
                <p className="muted small">
                  {team.name}
                  {changingGk.second != null && ` · ${eventTime(changingGk.second)}`} · сейчас в воротах: {current ? nameOf(current) : 'не указан'}.
                  Кто встаёт в ворота?
                </p>
                <div className="list">
                  {list.map((r) => (
                    <button
                      key={r.player_id}
                      type="button"
                      className="row"
                      onClick={() => {
                        const { teamId, second } = changingGk
                        setChangingGk(null)
                        addGkChange(teamId, r.player_id, second)
                      }}
                    >
                      <Avatar src={r.player.photo_url} name={fullName(r.player)} size={32} />
                      <div className="row-main">
                        <div className="row-title">{fullName(r.player)}</div>
                        {r.player.position && <div className="row-sub">{POS_SHORT[r.player.position]}</div>}
                      </div>
                    </button>
                  ))}
                </div>
              </>
            )
          })()}
        </Sheet>
      )}
    </Page>
  )
}

function formatClock(sec: number) {
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`
}

/** Обратный отсчёт матча. Состояние на сервере, здесь только считаем остаток по часам. */
function MatchTimer({
  left,
  since,
  clockSkew,
  controls,
  busy,
  onAction,
}: {
  left: number
  since: string | null
  clockSkew: number
  controls: boolean
  busy: boolean
  onAction(action: 'pause' | 'resume' | 'adjust', delta?: number): void
}) {
  const running = since != null
  const calc = () => (running ? Math.max(0, left - Math.floor((Date.now() + clockSkew - new Date(since).getTime()) / 1000)) : left)
  const [now, setNow] = useState(calc)
  const prev = useRef(now)

  useEffect(() => {
    setNow(calc())
    if (!running) return
    const t = setInterval(() => setNow(calc()), 250)
    return () => clearInterval(t)
  }, [left, since, clockSkew])

  // время вышло — один раз вибрация, а у судьи ещё и звук: телефон может лежать на скамейке
  useEffect(() => {
    if (prev.current > 0 && now === 0 && running) {
      haptic('warning')
      if (controls) beepFinal()
    }
    prev.current = now
  }, [now])

  const over = now === 0
  return (
    <div className={`card match-timer ${over ? 'match-timer-over' : ''}`}>
      <div className="mt-clock">{formatClock(now)}</div>
      <div className="mt-state">{over ? 'Время вышло' : running ? 'Идёт' : 'Пауза'}</div>
      {controls && (
        <div className="mt-controls">
          <button className="btn btn-secondary btn-sm" disabled={busy || now === 0} onClick={() => onAction('adjust', -10)}>
            −10 с
          </button>
          {running ? (
            <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => onAction('pause')}>
              ❚❚ Пауза
            </button>
          ) : (
            <button className="btn btn-primary btn-sm" disabled={busy || now === 0} onClick={() => onAction('resume')}>
              ▶ Продолжить
            </button>
          )}
          <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => onAction('adjust', 10)}>
            +10 с
          </button>
        </div>
      )}
    </div>
  )
}

/**
 * Идущие удаления под таймером: обратный отсчёт по матчевому времени (на паузе стоит).
 * Когда удаление кончилось (время вышло или команда пропустила) — вибрация, у судьи ещё и сигнал.
 */
function SuspensionList({
  items,
  nameOf,
  teamOf,
  matchSeconds,
  timerLeft,
  timerSince,
  clockSkew,
  judge,
}: {
  items: Suspension[]
  nameOf(pid: string | null): string
  teamOf(teamId: string): TournamentTeam
  matchSeconds: number
  timerLeft: number | null
  timerSince: string | null
  clockSkew: number
  judge: boolean
}) {
  const calc = () => elapsedSeconds(timerLeft, timerSince, clockSkew, matchSeconds)
  const [now, setNow] = useState(calc)
  useEffect(() => {
    setNow(calc())
    if (!timerSince) return
    const t = setInterval(() => setNow(calc()), 250)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timerLeft, timerSince, clockSkew, matchSeconds])

  const active = now == null ? [] : items.filter((x) => x.start <= now && now < x.end)
  // кто только что вернулся — сравниваем с прошлым состоянием
  const prev = useRef<Set<string> | null>(null)
  useEffect(() => {
    const ids = new Set(active.map((x) => x.event_id))
    if (prev.current) {
      for (const id of prev.current) {
        if (ids.has(id)) continue
        const s = items.find((x) => x.event_id === id)
        if (!s) continue
        haptic('warning')
        if (judge) beepReturn()
        toast(`${nameOf(s.player_id)} может вернуться на поле${s.endedByGoal ? ' — команда пропустила' : ''}`)
      }
    }
    prev.current = ids
  })

  if (active.length === 0) return null
  return (
    <div className="card suspensions">
      {active.map((x) => {
        const left = Math.max(0, x.start + SUSPENSION_SECONDS - now!)
        const team = teamOf(x.team_id)
        return (
          <div key={x.event_id} className="suspension">
            <span className="suspension-who">
              🟥 <b>{nameOf(x.player_id)}</b> <TeamBadge color={team.color} /> {team.name}
            </span>
            <span className="suspension-clock">{formatClock(left)}</span>
          </div>
        )
      })}
      <div className="muted small">Удаление: команда в меньшинстве 2 минуты или до пропущенного гола</div>
    </div>
  )
}

/** Правка уже записанного события: автор гола и ассистент, автор автогола, игрок с карточкой. */
function EditEventSheet({
  event,
  own,
  opponent,
  onClose,
  onSubmit,
}: {
  event: MatchEvent
  own: Entry[]
  opponent: Entry[]
  onClose(): void
  onSubmit(patch: Pick<MatchEvent, 'player_id' | 'assist_player_id'>): void
}) {
  const [player, setPlayer] = useState(event.player_id ?? '')
  const [assist, setAssist] = useState(event.assist_player_id ?? '')
  const isGoal = event.type === 'goal'
  // автогол забивает игрок соперника, остальное — игрок своей команды
  const authors = event.type === 'own_goal' ? opponent : own
  const label = event.type === 'goal' ? 'Автор гола' : event.type === 'own_goal' ? 'Автор автогола' : 'Игрок'
  const title = event.type === 'goal' ? 'Гол' : event.type === 'own_goal' ? 'Автогол' : event.type === 'yellow' ? 'Жёлтая карточка' : 'Красная карточка'
  const option = (r: Entry) => (
    <option key={r.player_id} value={r.player_id}>
      {r.number != null ? `${r.number}. ` : ''}
      {fullName(r.player)}
    </option>
  )

  return (
    <Sheet open title={`Изменить · ${title}`} onClose={onClose}>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault()
          onSubmit({ player_id: player || null, assist_player_id: isGoal && assist && assist !== player ? assist : null })
        }}
      >
        <Field label={label}>
          <select value={player} onChange={(e) => setPlayer(e.target.value)} required={!isGoal}>
            {isGoal ? <option value="">Автор неизвестен</option> : !player && <option value="">— выберите —</option>}
            {authors.map(option)}
          </select>
        </Field>
        {isGoal && (
          <Field label="Пас">
            <select value={assist === player ? '' : assist} onChange={(e) => setAssist(e.target.value)}>
              <option value="">Без ассиста</option>
              {own.filter((r) => r.player_id !== player).map(option)}
            </select>
          </Field>
        )}
        <button className="btn btn-primary btn-block">Сохранить</button>
      </form>
    </Sheet>
  )
}

type NewEvent = Pick<MatchEvent, 'type' | 'team_id' | 'player_id' | 'assist_player_id'>

/** Пошаговый ввод события: гол → автор → ассист; карточка → игрок. */
function EventSheet({
  kind,
  team,
  own,
  opponent,
  onClose,
  onSubmit,
}: {
  kind: EventKind
  team: TournamentTeam
  own: Entry[]
  opponent: Entry[]
  onClose(): void
  onSubmit(ev: NewEvent): void
}) {
  const [scorer, setScorer] = useState<string | null | undefined>(undefined)

  const title = kind === 'goal' ? (scorer === undefined ? `Гол · ${team.name}` : 'Кто отдал пас?') : `${kind === 'yellow' ? 'Жёлтая' : 'Красная'} карточка · ${team.name}`

  const playerRow = (r: Entry, onClick: () => void) => (
    <button key={r.player_id} className="row" onClick={onClick}>
      <span className="number">{r.number ?? '–'}</span>
      <Avatar src={r.player.photo_url} name={fullName(r.player)} size={32} />
      <div className="row-main">
        <div className="row-title">{fullName(r.player)}</div>
      </div>
    </button>
  )

  return (
    <Sheet open title={title} onClose={onClose}>
      {kind !== 'goal' && (
        <div className="list">
          {own.map((r) =>
            playerRow(r, () => onSubmit({ type: kind, team_id: team.id, player_id: r.player_id, assist_player_id: null })),
          )}
        </div>
      )}

      {kind === 'goal' && scorer === undefined && (
        <>
          <div className="list">
            {own.map((r) => playerRow(r, () => setScorer(r.player_id)))}
            <button className="row" onClick={() => onSubmit({ type: 'goal', team_id: team.id, player_id: null, assist_player_id: null })}>
              <div className="row-main">
                <div className="row-title">Автор неизвестен</div>
              </div>
            </button>
          </div>
          {opponent.length > 0 && (
            <>
              <div className="section-head">
                <span>Автогол игрока соперника</span>
              </div>
              <div className="list">
                {opponent.map((r) =>
                  playerRow(r, () => onSubmit({ type: 'own_goal', team_id: team.id, player_id: r.player_id, assist_player_id: null })),
                )}
              </div>
            </>
          )}
        </>
      )}

      {kind === 'goal' && scorer !== undefined && (
        <div className="list">
          <button className="row" onClick={() => onSubmit({ type: 'goal', team_id: team.id, player_id: scorer, assist_player_id: null })}>
            <div className="row-main">
              <div className="row-title">Без ассиста</div>
            </div>
          </button>
          {own
            .filter((r) => r.player_id !== scorer)
            .map((r) => playerRow(r, () => onSubmit({ type: 'goal', team_id: team.id, player_id: scorer, assist_player_id: r.player_id })))}
        </div>
      )}
    </Sheet>
  )
}

/** Командная статистика без игроков: один тап — ±1. Значения сразу меняются на экране, сервер подтверждает. */
function TeamStats({
  matchId,
  home,
  away,
  rows,
  editable,
  onError,
}: {
  matchId: string
  home: TournamentTeam
  away: TournamentTeam
  rows: TeamStatRow[]
  editable: boolean
  onError(): void
}) {
  const fromServer = () => {
    const v: Record<string, number> = {}
    for (const r of rows) for (const [k] of TEAM_STATS) v[`${r.team_id}:${k}`] = r[k] ?? 0
    return v
  }
  const [vals, setVals] = useState<Record<string, number>>(fromServer)
  const inflight = useRef(0)
  // данные с сервера (опрос раз в 5 с) применяем, только когда нет неподтверждённых нажатий
  useEffect(() => {
    if (inflight.current === 0) setVals(fromServer())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows])

  const get = (teamId: string, k: TeamStatKey) => vals[`${teamId}:${k}`] ?? 0

  async function bump(teamId: string, k: TeamStatKey, delta: 1 | -1) {
    const key = `${teamId}:${k}`
    if (delta < 0 && get(teamId, k) <= 0) return
    const shotKey = `${teamId}:shots`
    setVals((v) => ({
      ...v,
      [key]: Math.max(0, (v[key] ?? 0) + delta),
      ...(COUNTS_AS_SHOT.has(k) ? { [shotKey]: Math.max(0, (v[shotKey] ?? 0) + delta) } : {}),
    }))
    inflight.current++
    try {
      await q(supabase.rpc('bump_team_stat', { p_match: matchId, p_team: teamId, p_stat: k, p_delta: delta }))
    } catch (e) {
      toastError(e)
      onError()
    } finally {
      inflight.current--
    }
  }

  if (!editable && Object.values(vals).every((x) => !x)) return null

  const cell = (team: TournamentTeam, k: TeamStatKey) => (
    <div className="tstat-cell">
      {editable && (
        <button className="tstat-btn" onClick={() => bump(team.id, k, -1)} disabled={get(team.id, k) <= 0} aria-label={`${team.name}: минус`}>
          −
        </button>
      )}
      <span className="tstat-val">{get(team.id, k)}</span>
      {editable && (
        <button className="tstat-btn plus" onClick={() => bump(team.id, k, 1)} aria-label={`${team.name}: плюс`}>
          +
        </button>
      )}
    </div>
  )

  return (
    <Section title="Статистика команд">
      <div className="card tstats">
        <div className="tstat-row tstat-head">
          <div className="tstat-team">
            <TeamBadge color={home.color} /> {home.name}
          </div>
          <span />
          <div className="tstat-team">
            <TeamBadge color={away.color} /> {away.name}
          </div>
        </div>
        {TEAM_STATS.map(([k, label]) => (
          <div key={k} className="tstat-row">
            {cell(home, k)}
            <span className="tstat-label">{label}</span>
            {cell(away, k)}
          </div>
        ))}
      </div>
    </Section>
  )
}

/** Отдать в Universal актуальные данные матча (составы, статистику): Universal перечитывает match-feed. */
function UniversalSyncButton({ matchId }: { matchId: string }) {
  const [busy, setBusy] = useState(false)
  async function sync() {
    setBusy(true)
    try {
      const { data, error } = await supabase.functions.invoke(`universal-sync?match=${matchId}`, { method: 'POST' })
      if (error) throw error
      if (data?.error) throw new Error(data.error)
      toast('Составы и статистика отправлены в Universal')
    } catch (e) {
      toastError(e)
    } finally {
      setBusy(false)
    }
  }
  return (
    <button className="btn btn-ghost btn-block" disabled={busy} onClick={sync}>
      {busy ? 'Отправляю…' : '📡 Обновить составы в Universal'}
    </button>
  )
}
