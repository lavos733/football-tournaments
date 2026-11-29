// Шансы команд на каждое место в турнире: несыгранные матчи разыгрываются тысячи раз по модели
// шансов матча (winProb), итоговая таблица — по тем же правилам, что и настоящая (standings).
// Счёт идущего матча и оставшееся время учитываются; сыгранные матчи — как есть.
// Случайность с фиксированным зерном: при тех же данных цифры не прыгают между обновлениями.

import { computeStandings } from './standings'
import type { Match, TournamentTeam } from './types'
import { expectedRemainingGoals, winProbability, type Fatigue } from './winProb'

const SIMULATIONS = 4000

function rng(seed: string) {
  let a = 2166136261
  for (let i = 0; i < seed.length; i++) a = Math.imul(a ^ seed.charCodeAt(i), 16777619)
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function poissonSample(mu: number, rand: () => number): number {
  const l = Math.exp(-mu)
  let k = 0
  let p = rand()
  while (p > l && k < 15) {
    k++
    p *= rand()
  }
  return k
}

export interface OddsInput {
  teams: TournamentTeam[]
  /** матчи турнира в порядке расписания */
  matches: Match[]
  /** средний рейтинг состава команды; null — неизвестен (считаем равным) */
  rating: (teamId: string) => number | null
  matchSeconds: number
  /** «start» — как будто ни один матч не сыгран; «now» — с учётом сыгранного и идущего */
  mode: 'start' | 'now'
  /** текущее время, мс — для таймера идущего матча */
  now?: number
}

/** teamId → вероятность занять каждое место (индекс 0 — первое) */
export function tournamentOdds({ teams, matches, rating, matchSeconds, mode, now = Date.now() }: OddsInput): Map<string, number[]> | null {
  if (teams.length < 2 || matches.length === 0) return null
  const rand = rng(`${teams.map((t) => t.id).join()}:${mode}`)
  const r = (id: string) => rating(id)
  const known = teams.map((t) => r(t.id)).filter((x): x is number => x != null)
  const mean = known.length ? known.reduce((s, x) => s + x, 0) / known.length : 0
  const strength = (id: string) => r(id) ?? mean

  // для каждого несыгранного матча — шансы исходов и ожидаемые голы до конца (считаются один раз)
  const plan = matches.map((m, i) => {
    const prev = matches[i - 1]
    const played = (id: string) => Boolean(prev && (prev.home_team_id === id || prev.away_team_id === id))
    const fatigue = ((played(m.home_team_id) ? 1 : 0) - (played(m.away_team_id) ? 1 : 0)) as Fatigue
    const diff = strength(m.home_team_id) - strength(m.away_team_id)
    if (mode === 'now' && m.status === 'finished' && m.home_score != null && m.away_score != null) return { m, fixed: true as const }
    let lead = 0
    let elapsed = 0
    if (mode === 'now' && m.status === 'live') {
      lead = (m.home_score ?? 0) - (m.away_score ?? 0)
      const left = m.timer_left == null ? matchSeconds : m.timer_since ? m.timer_left - (now - new Date(m.timer_since).getTime()) / 1000 : m.timer_left
      elapsed = Math.min(matchSeconds, Math.max(0, matchSeconds - left))
    }
    const p = winProbability(diff, lead, elapsed, matchSeconds, fatigue)
    const [muH, muA] = expectedRemainingGoals(diff, elapsed, matchSeconds, fatigue)
    const base = mode === 'now' && m.status === 'live' ? [m.home_score ?? 0, m.away_score ?? 0] : [0, 0]
    return { m, fixed: false as const, p, muH, muA, base, lead }
  })

  const counts = new Map(teams.map((t) => [t.id, new Array<number>(teams.length).fill(0)]))
  for (let s = 0; s < SIMULATIONS; s++) {
    const sim: Match[] = plan.map((x) => {
      if (x.fixed) return x.m
      // исход — по модели матча, счёт — по пуассоновским голам, согласованным с исходом
      const u = rand()
      const outcome = u < x.p.home ? 1 : u < x.p.home + x.p.draw ? 0 : -1
      let h = 0
      let a = 0
      let ok = false
      for (let tries = 0; tries < 30 && !ok; tries++) {
        h = poissonSample(x.muH, rand)
        a = poissonSample(x.muA, rand)
        ok = Math.sign(x.lead + h - a) === outcome
      }
      if (!ok) {
        // редкий исход — минимальный счёт, который к нему приводит
        h = outcome === 1 ? Math.max(0, 1 - x.lead) : outcome === 0 ? Math.max(0, -x.lead) : 0
        a = outcome === -1 ? Math.max(0, 1 + x.lead) : outcome === 0 ? Math.max(0, x.lead) : 0
      }
      return { ...x.m, status: 'finished', home_score: x.base[0]! + h, away_score: x.base[1]! + a }
    })
    computeStandings(teams, sim).forEach((row, place) => counts.get(row.team.id)![place]!++)
  }
  return new Map([...counts].map(([id, c]) => [id, c.map((n) => n / SIMULATIONS)]))
}
