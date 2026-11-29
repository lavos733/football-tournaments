import { computeStandings } from './standings'
import type { Match, PlayerTournamentStats, Tournament, TournamentTeam } from './types'

/**
 * Очки серии за место команды игрока в турнире: последнее место — 1 очко, каждое место выше — +1.
 * 3 команды: 3/2/1, 4 команды: 4/3/2/1.
 */
export const placePoints = (place: number, teams: number) => Math.max(0, teams - place + 1)

export interface SeriesPointsRow {
  player_id: string
  points: number
  /** сколько завершённых турниров серии сыграл */
  tournaments: number
  /** сколько раз занял каждое место (индекс 0 — первое) */
  places: number[]
}

export interface FinalPlace {
  place: number
  /** команд в турнире */
  teams: number
}

/**
 * Место каждой команды в завершённых турнирах (teamId → место и число команд).
 * 1-е место — сохранённый победитель турнира, остальные — по итоговой таблице.
 */
export function finalPlaces(tournaments: Tournament[], teams: TournamentTeam[], matches: Match[]): Map<string, FinalPlace> {
  const places = new Map<string, FinalPlace>()
  for (const t of tournaments) {
    if (t.status !== 'finished') continue
    const order = computeStandings(
      teams.filter((x) => x.tournament_id === t.id),
      matches.filter((m) => m.tournament_id === t.id),
    ).map((r) => r.team.id)
    if (t.winner_team_id && order[0] !== t.winner_team_id) {
      order.splice(order.indexOf(t.winner_team_id), 1)
      order.unshift(t.winner_team_id)
    }
    order.forEach((teamId, i) => places.set(teamId, { place: i + 1, teams: order.length }))
  }
  return places
}

/** Очки серии по игрокам: учитываются только завершённые турниры. */
export function seriesPoints(stats: PlayerTournamentStats[], places: Map<string, FinalPlace>): SeriesPointsRow[] {
  const by = new Map<string, SeriesPointsRow>()
  for (const s of stats) {
    if (s.tournament_status !== 'finished') continue
    const row = by.get(s.player_id) ?? { player_id: s.player_id, points: 0, tournaments: 0, places: [] }
    const fp = places.get(s.team_id)
    row.tournaments++
    if (fp) {
      row.points += placePoints(fp.place, fp.teams)
      while (row.places.length < fp.place) row.places.push(0)
      row.places[fp.place - 1]!++
    }
    by.set(s.player_id, row)
  }
  return [...by.values()]
}
