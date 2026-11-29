import { useMemo, useState } from 'react'
import { computeStandings } from '../lib/standings'
import { tournamentOdds } from '../lib/tournamentOdds'
import type { Match, Tournament, TournamentTeam } from '../lib/types'
import { TeamBadge } from './ui'

const pct = (p: number) => {
  const v = Math.round(p * 100)
  return p > 0 && v === 0 ? '<1%' : p < 1 && v === 100 ? '>99%' : `${v}%`
}

/**
 * Шансы команд на первое (и любое) место. На старте — по рейтингу составов и расписанию,
 * по ходу турнира — с учётом сыгранных матчей и счёта идущего.
 */
export function TournamentOddsCard({
  t,
  teams,
  matches,
  rating,
}: {
  t: Tournament
  teams: TournamentTeam[]
  matches: Match[]
  rating: Map<string, number | null>
}) {
  const [open, setOpen] = useState<string | null>(null)
  const seconds = t.match_minutes * 60
  const r = (id: string) => rating.get(id) ?? null
  const isDraft = t.status === 'draft'
  const isFinished = t.status === 'finished'
  const started = !isDraft && matches.some((m) => m.status !== 'scheduled')

  const start = useMemo(
    () => tournamentOdds({ teams, matches, rating: r, matchSeconds: seconds, mode: 'start' }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [teams, matches, rating, seconds],
  )
  // по ходу турнира — пересчёт на каждом обновлении страницы (счёт и таймер идущего матча)
  const now = useMemo(
    () => (started && !isFinished ? tournamentOdds({ teams, matches, rating: r, matchSeconds: seconds, mode: 'now' }) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [teams, matches, rating, seconds, started, isFinished],
  )
  const finalPlace = useMemo(
    () => (isFinished ? new Map(computeStandings(teams, matches).map((row, i) => [row.team.id, i])) : null),
    [isFinished, teams, matches],
  )
  if (!start) return null

  const current = now ?? start
  const order = [...teams].sort((a, b) =>
    finalPlace ? finalPlace.get(a.id)! - finalPlace.get(b.id)! : current.get(b.id)![0]! - current.get(a.id)![0]!,
  )

  return (
    <div className="card odds">
      <div className="odds-head">
        <span className="odds-title">🏆 Шансы на первое место</span>
        <span className="muted small">{isDraft ? 'по текущим составам' : isFinished ? 'на старте → итог' : started ? 'на старте → сейчас' : 'на старте'}</span>
      </div>
      {order.map((team) => {
        const s = start.get(team.id)!
        const c = current.get(team.id)!
        const delta = c[0]! - s[0]!
        const expanded = open === team.id
        const dist = now ? c : s
        return (
          <div key={team.id} className="odds-team">
            <button type="button" className="odds-row" onClick={() => setOpen(expanded ? null : team.id)} aria-expanded={expanded}>
              <TeamBadge color={team.color} />
              <span className="odds-name">{team.name}</span>
              {finalPlace ? (
                <>
                  <span className="muted small">было {pct(s[0]!)}</span>
                  <span className="odds-value">{finalPlace.get(team.id)! + 1}-е место</span>
                </>
              ) : (
                <>
                  {now && Math.abs(delta) >= 0.005 && (
                    <span className={`odds-delta ${delta > 0 ? 'up' : 'down'}`}>
                      {delta > 0 ? '▲' : '▼'} {Math.round(Math.abs(delta) * 100)}
                    </span>
                  )}
                  <span className="odds-value">{pct(c[0]!)}</span>
                </>
              )}
              <span className={`odds-chevron ${expanded ? 'open' : ''}`}>›</span>
            </button>
            {expanded && (
              <div className="odds-places">
                <div className="muted small">{now ? 'Шансы на каждое место сейчас' : finalPlace ? 'Шансы на каждое место на старте' : 'Шансы на каждое место'}</div>
                {dist.map((p, place) => (
                  <div key={place} className="odds-place">
                    <span className="odds-place-label">{place + 1}-е</span>
                    <span className="odds-bar">
                      <span style={{ width: `${Math.round(p * 100)}%`, background: team.color }} />
                    </span>
                    <span className="odds-place-value">{pct(p)}</span>
                    {now && <span className="muted small odds-place-start">старт {pct(s[place]!)}</span>}
                  </div>
                ))}
              </div>
            )}
          </div>
        )
      })}
      <p className="muted small odds-note">
        {isFinished
          ? 'Шансы на старте — по рейтингу составов и расписанию (усталость от двух матчей подряд). Нажмите на команду, чтобы увидеть, какие шансы были на каждое место.'
          : 'Оставшиеся матчи разыгрываются тысячи раз с учётом рейтинга составов, усталости (два матча подряд) и счёта идущего матча. Нажмите на команду, чтобы увидеть шансы на любое место.'}
      </p>
    </div>
  )
}
