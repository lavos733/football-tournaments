import { RATING_START, computeRatings, type PlayerRating } from './rating'
import type { League } from './review'
import { q, supabase } from './supabase'
import type { Match, MatchEvent, MatchGkChange, MatchGoalkeeper, MatchSub, Player, RosterEntry, Tournament, TournamentTeam } from './types'

export interface RatingsData {
  ratings: Map<string, PlayerRating>
  tournaments: Map<string, Pick<Tournament, 'id' | 'name'>>
  teams: Map<string, Pick<TournamentTeam, 'id' | 'name' | 'color'>>
}

/** Загружает историю всех завершённых матчей и пересчитывает рейтинги всех игроков. */
export async function loadRatings(): Promise<RatingsData> {
  const { tournaments, teams, ratings } = await loadLeague()
  return {
    ratings,
    tournaments: new Map(tournaments.map((t) => [t.id, t])),
    teams: new Map(teams.map((t) => [t.id, t])),
  }
}

/** Вся история лиги (турниры, составы, матчи, события) и рассчитанные рейтинги — для рейтинга и рецензий. */
export async function loadLeague(): Promise<League & { teams: TournamentTeam[] }> {
  const [players, tournaments, teams, roster, matches, events, goalkeepers, absences, gkChanges, bench, subs, teamStats] = await Promise.all([
    q<Pick<Player, 'id' | 'first_name' | 'last_name' | 'position'>[]>(supabase.from('players').select('id, first_name, last_name, position')),
    // «*»: поля наград (миграция 016) могут ещё отсутствовать — тогда награды просто не учитываются
    q<Tournament[]>(supabase.from('tournaments').select('*')),
    q<TournamentTeam[]>(supabase.from('tournament_teams').select('*')),
    q<Pick<RosterEntry, 'tournament_id' | 'tournament_team_id' | 'player_id'>[]>(
      supabase.from('roster_entries').select('tournament_id, tournament_team_id, player_id'),
    ),
    all<Match>((a, b) => supabase.from('matches').select('*').eq('status', 'finished').order('id').range(a, b)),
    all<MatchEvent>((a, b) => supabase.from('match_events').select('*').order('id').range(a, b)),
    all<MatchGoalkeeper>((a, b) => supabase.from('match_goalkeepers').select('*').order('match_id').order('team_id').range(a, b)),
    q<{ match_id: string; player_id: string }[]>(supabase.from('match_absences').select('match_id, player_id')),
    // до миграции 013 таблицы нет — считаем без замен вратаря
    all<MatchGkChange>((a, b) => supabase.from('match_gk_changes').select('*').order('id').range(a, b)).catch(() => []),
    // до миграции 018 таблиц нет — считаем без замен полевых
    all<{ match_id: string; player_id: string }>((a, b) => supabase.from('match_bench').select('match_id, player_id').order('match_id').range(a, b)).catch(() => []),
    all<MatchSub>((a, b) => supabase.from('match_subs').select('*').order('id').range(a, b)).catch(() => []),
    // командная статистика (миграции 027, 029) — для сейвов вратарей; только нужные столбцы
    all<{ match_id: string; team_id: string; shots: number; shots_on_target: number }>((a, b) =>
      supabase.from('match_team_stats').select('match_id, team_id, shots, shots_on_target').order('match_id').order('team_id').range(a, b),
    ).catch(() => []),
  ])
  return {
    players,
    tournaments,
    teams,
    roster,
    matches,
    events,
    ratings: computeRatings({ players, tournaments, roster, matches, events, goalkeepers, gkChanges, absences, bench, subs, teamStats }),
  }
}

/** Supabase отдаёт не больше 1000 строк за запрос — дочитываем страницами. */
async function all<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; ; from += 1000) {
    const rows = await q<T[]>(page(from, from + 999))
    out.push(...rows)
    if (rows.length < 1000) return out
  }
}

/** Средний рейтинг состава (по точным, неокруглённым значениям); null — состав пуст */
export function teamAverage(ratings: RatingsData['ratings'], playerIds: string[]): number | null {
  if (playerIds.length === 0) return null
  const sum = playerIds.reduce((s, id) => s + (ratings.get(id)?.rating ?? RATING_START), 0)
  return Math.round((sum / playerIds.length) * 10) / 10
}
