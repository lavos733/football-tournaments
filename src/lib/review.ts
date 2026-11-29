// Автоматическая рецензия турнира: код находит факты (чемпион, герои, камбэки, сенсации, рейтинг,
// рекорды), а текст собирается из наборов фраз. Вариант фразы выбирается псевдослучайно от id турнира
// и номера варианта — у одного турнира текст стабилен, кнопка «Другой вариант» перебирает формулировки.
//
// Разметка текста: строка **так** — заголовок блока, «• » — пункт списка, пустая строка — новый абзац.

import type { PlayerRating, RatingChange } from './rating'
import { computeStandings } from './standings'
import { fullName, plural } from './format'
import { winProbability, type Fatigue } from './winProb'
import type { Match, MatchEvent, Player, RosterEntry, Tournament, TournamentTeam } from './types'

export interface League {
  players: Pick<Player, 'id' | 'first_name' | 'last_name'>[]
  tournaments: Tournament[]
  teams: TournamentTeam[]
  roster: Pick<RosterEntry, 'tournament_id' | 'tournament_team_id' | 'player_id'>[]
  matches: Match[]
  events: MatchEvent[]
  ratings: Map<string, PlayerRating>
}

// ---------------------------------------------------------------- случайность и слова

function hash(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return h >>> 0
}

function rng(seed: number) {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const num = (x: number, digits = 1) => x.toFixed(digits).replace('.', ',').replace(/,0$/, '')
const signed = (x: number) => (x >= 0 ? '+' : '−') + num(Math.abs(x))
const pct = (p: number) => `${Math.min(99, Math.max(1, Math.round(p * 100)))}%`
const goalsW = (n: number) => `${n} ${plural(n, 'гол', 'гола', 'голов')}`
const assistsW = (n: number) => `${n} ${plural(n, 'передача', 'передачи', 'передач')}`
const pointsW = (n: number) => `${n} ${plural(n, 'очко', 'очка', 'очков')}`
const matchesW = (n: number) => `${n} ${plural(n, 'матч', 'матча', 'матчей')}`
const timesW = (n: number) => `${n} ${plural(n, 'раз', 'раза', 'раз')}`
const ordinal = (n: number) => `${n}-й`
/** «2 гола и 1 передача», «3 гола», «без голов и передач» */
const gaW = (g: number, a: number) => (g && a ? `${goalsW(g)} и ${assistsW(a)}` : g ? goalsW(g) : a ? assistsW(a) : 'без голов и передач')
const listJoin = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} и ${xs[xs.length - 1]}`)

/** Сколько секунд до конца — по-человечески */
function beforeEnd(left: number): string {
  if (left <= 0) return 'на последней секунде'
  if (left < 60) return `за ${left} ${plural(left, 'секунду', 'секунды', 'секунд')} до конца`
  const m = Math.floor(left / 60)
  const s = left % 60
  return `за ${m}:${String(s).padStart(2, '0')} до конца`
}

// ---------------------------------------------------------------- факты

interface GoalAt {
  ev: MatchEvent
  home: boolean
  sec: number | null
}

interface MatchFacts {
  m: Match
  home: TournamentTeam
  away: TournamentTeam
  goals: GoalAt[]
  timed: boolean
  seconds: number
  /** шансы до матча */
  pre: { home: number; draw: number; away: number }
  /** победитель: 1 — хозяева, −1 — гости, 0 — ничья */
  winner: 1 | 0 | -1
  /** наибольшее отставание, которое отыграла команда, не проигравшая матч (с её стороны) */
  comeback: { side: 1 | -1; deficit: number; at: string } | null
  /** гол, после которого победитель повёл окончательно */
  decisive: GoalAt | null
  fatigue: Fatigue
}

interface PlayerLine {
  id: string
  name: string
  teamId: string
  goals: number
  assists: number
  matches: number
  gkMatches: number
  gkConceded: number
  gkClean: number
  delta: number
  reds: number
  yellows: number
  debut: boolean
  hatTricks: number
  braces: number
}

export function buildReview(L: League, tournamentId: string, variant = 0): string {
  const rand = rng(hash(`${tournamentId}:${variant}`))
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!
  const fill = (xs: readonly string[], vars: Record<string, string | number>) =>
    pick(xs).replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? `{${k}}`))

  const t = L.tournaments.find((x) => x.id === tournamentId)
  if (!t) return ''
  const teams = L.teams.filter((x) => x.tournament_id === t.id)
  const teamById = new Map(teams.map((x) => [x.id, x]))
  const matches = L.matches
    .filter((m) => m.tournament_id === t.id && m.status === 'finished' && m.home_score != null && m.away_score != null)
    .sort((a, b) => a.circle - b.circle || a.matchday - b.matchday || a.position - b.position)
  if (teams.length < 2 || matches.length === 0) return ''

  const playerById = new Map(L.players.map((p) => [p.id, p]))
  const pname = (id: string | null | undefined) => {
    const p = id ? playerById.get(id) : undefined
    return p ? fullName(p) : 'кто-то'
  }
  const q = (teamId: string) => `«${teamById.get(teamId)?.name ?? 'команда'}»`
  const roster = L.roster.filter((r) => r.tournament_id === t.id)
  const seconds = (t.match_minutes || 5) * 60
  const matchIds = new Set(matches.map((m) => m.id))
  const events = L.events.filter((e) => matchIds.has(e.match_id))

  // прошлые турниры — для сравнений
  const order = [...L.tournaments].filter((x) => x.status === 'finished' || x.id === t.id).sort((a, b) => a.created_at.localeCompare(b.created_at))
  const past = order.slice(0, order.findIndex((x) => x.id === t.id))
  const tNumber = past.length + 1

  // ------------------------------------------------ матчи
  const avg = (teamId: string) => Number(teamById.get(teamId)?.avg_rating ?? NaN)
  const facts: MatchFacts[] = matches.map((m, i) => {
    const home = teamById.get(m.home_team_id)!
    const away = teamById.get(m.away_team_id)!
    const evs = events.filter((e) => e.match_id === m.id && (e.type === 'goal' || e.type === 'own_goal'))
    const timed = evs.length > 0 && evs.every((e) => e.match_second != null)
    const goals: GoalAt[] = evs
      .map((ev) => ({ ev, home: ev.team_id === m.home_team_id, sec: ev.match_second ?? null }))
      .sort((a, b) => (timed ? a.sec! - b.sec! : a.ev.created_at.localeCompare(b.ev.created_at)))
    const prev = matches[i - 1]
    const played = (id: string) => Boolean(prev && (prev.home_team_id === id || prev.away_team_id === id))
    const fatigue = ((played(home.id) ? 1 : 0) - (played(away.id) ? 1 : 0)) as Fatigue
    const ha = avg(home.id)
    const aa = avg(away.id)
    const diff = Number.isFinite(ha) && Number.isFinite(aa) ? ha - aa : 0
    const pre = winProbability(diff, 0, 0, seconds, fatigue)
    const winner = (Math.sign(m.home_score! - m.away_score!) as 1 | 0 | -1)

    // отставание, которое отыграла не проигравшая команда
    let comeback: MatchFacts['comeback'] = null
    let h = 0
    let a = 0
    for (const g of goals) {
      if (g.home) h++
      else a++
      for (const side of [1, -1] as const) {
        if (winner === -side) continue
        const deficit = side === 1 ? a - h : h - a
        if (deficit > 0 && (!comeback || deficit > comeback.deficit)) comeback = { side, deficit, at: side === 1 ? `${h}:${a}` : `${a}:${h}` }
      }
    }

    let decisive: GoalAt | null = null
    if (winner !== 0) {
      const loserGoals = winner === 1 ? m.away_score! : m.home_score!
      let n = 0
      for (const g of goals) {
        if (g.home === (winner === 1) && ++n === loserGoals + 1) decisive = g
      }
    }
    return { m, home, away, goals, timed, seconds, pre, winner, comeback, decisive, fatigue }
  })

  // ------------------------------------------------ игроки
  const lines = new Map<string, PlayerLine>()
  const prevPlayers = new Set(L.roster.filter((r) => past.some((p) => p.id === r.tournament_id)).map((r) => r.player_id))
  for (const r of roster) {
    const hist: RatingChange[] = (L.ratings.get(r.player_id)?.history ?? []).filter((h) => h.tournament_id === t.id)
    const bonus = (L.ratings.get(r.player_id)?.bonuses ?? []).filter((b) => b.tournament_id === t.id).reduce((s, b) => s + b.delta, 0)
    const gk = hist.filter((h) => h.gk_share >= 0.5)
    lines.set(r.player_id, {
      id: r.player_id,
      name: pname(r.player_id),
      teamId: r.tournament_team_id,
      goals: 0,
      assists: 0,
      matches: hist.length,
      gkMatches: gk.length,
      gkConceded: gk.reduce((s, h) => s + h.gk_conceded, 0),
      gkClean: gk.filter((h) => h.gk_conceded === 0).length,
      delta: hist.reduce((s, h) => s + h.delta, 0) + bonus,
      reds: 0,
      yellows: 0,
      debut: !prevPlayers.has(r.player_id),
      hatTricks: 0,
      braces: 0,
    })
  }
  for (const e of events) {
    const scorer = e.player_id ? lines.get(e.player_id) : undefined
    if (e.type === 'goal' && scorer) scorer.goals++
    if (e.type === 'goal' && e.assist_player_id) {
      const a = lines.get(e.assist_player_id)
      if (a) a.assists++
    }
    if (e.type === 'red' && scorer) scorer.reds++
    if (e.type === 'yellow' && scorer) scorer.yellows++
  }
  for (const f of facts) {
    const per = new Map<string, number>()
    for (const g of f.goals) if (g.ev.type === 'goal' && g.ev.player_id) per.set(g.ev.player_id, (per.get(g.ev.player_id) ?? 0) + 1)
    for (const [pid, n] of per) {
      const l = lines.get(pid)
      if (!l) continue
      if (n >= 3) l.hatTricks++
      else if (n === 2) l.braces++
    }
  }
  const all = [...lines.values()]
  const top = (key: (l: PlayerLine) => number, min = 1) => {
    const best = Math.max(...all.map(key))
    return best >= min ? { value: best, who: all.filter((l) => key(l) === best) } : null
  }

  // ------------------------------------------------ таблица
  const table = computeStandings(teams, matches)
  const champId = t.winner_team_id && teamById.has(t.winner_team_id) ? t.winner_team_id : table[0]!.team.id
  const champ = table.find((r) => r.team.id === champId)!
  const second = table.find((r) => r.team.id !== champId)!
  const last = table[table.length - 1]!
  const gap = champ.points - second.points
  const champPlayers = all.filter((l) => l.teamId === champId)

  // когда титул стал недосягаем для остальных
  const days = [...new Set(matches.map((m) => `${m.circle}:${m.matchday}`))]
  let clinchedAt: number | null = null
  for (let d = 0; d < days.length - 1; d++) {
    const done = matches.filter((m) => days.indexOf(`${m.circle}:${m.matchday}`) <= d)
    const rest = matches.filter((m) => days.indexOf(`${m.circle}:${m.matchday}`) > d)
    const st = computeStandings(teams, done)
    const cp = st.find((r) => r.team.id === champId)!.points
    const safe = st.every(
      (r) => r.team.id === champId || r.points + 3 * rest.filter((m) => m.home_team_id === r.team.id || m.away_team_id === r.team.id).length < cp,
    )
    if (safe) {
      clinchedAt = d + 1
      break
    }
  }
  const ratingRank = teams
    .filter((x) => Number.isFinite(avg(x.id)))
    .sort((a, b) => avg(b.id) - avg(a.id))
    .findIndex((x) => x.id === champId)
  const ratedTeams = teams.filter((x) => Number.isFinite(avg(x.id))).length
  const underdog = ratedTeams >= 3 && ratingRank === ratedTeams - 1
  const favourite = ratedTeams >= 3 && ratingRank === 0

  // ------------------------------------------------ история
  const titles = (pid: string) =>
    order
      .slice(0, past.length + 1)
      .filter((x) => x.winner_team_id && L.roster.some((r) => r.tournament_id === x.id && r.player_id === pid && r.tournament_team_id === x.winner_team_id))
      .length
  const prevT = past[past.length - 1]
  const wonPrev = (pid: string) =>
    Boolean(prevT?.winner_team_id && L.roster.some((r) => r.tournament_id === prevT.id && r.player_id === pid && r.tournament_team_id === prevT.winner_team_id))
  const mvpCount = (pid: string) => order.slice(0, past.length + 1).filter((x) => x.mvp_player_id === pid).length

  const out: string[] = []
  const goalsTotal = matches.reduce((s, m) => s + m.home_score! + m.away_score!, 0)

  // ================================================= заголовок и итог
  const C = q(champId)
  let headline: string
  if (underdog)
    headline = fill(['Сенсация двора: титул у {C}', 'Аутсайдер по рейтингу, чемпион по факту — {C}', 'Рейтинг ошибся: золото у {C}', 'Никто не ставил на {C}. Зря'], { C })
  else if (clinchedAt !== null && clinchedAt <= days.length - 2)
    headline = fill(['{C} на голову выше всех', 'Без шансов для остальных: титул у {C}', 'Досрочно и заслуженно — {C}', 'Турнир одной команды: {C}'], { C })
  else if (gap === 0)
    headline = fill(['Фотофиниш: золото у {C}', 'Решили мелочи — титул у {C}', 'Поровну очков, но чемпион один — {C}'], { C })
  else if (gap === 1)
    headline = fill(['Нервы до конца, золото у {C}', 'На одно очко лучше всех — {C}', 'Чемпионство на тоненького: {C}'], { C })
  else headline = fill(['{C} — чемпион!', 'Золото турнира у {C}', 'Турнир за {C}', 'Двор покорился команде {C}'], { C })
  out.push(`**🏆 ${t.name}: ${headline}**`)

  const record = [
    `${champ.won} ${plural(champ.won, 'победа', 'победы', 'побед')}`,
    champ.drawn ? `${champ.drawn} ${plural(champ.drawn, 'ничья', 'ничьи', 'ничьих')}` : '',
    champ.lost ? `${champ.lost} ${plural(champ.lost, 'поражение', 'поражения', 'поражений')}` : 'ни одного поражения',
  ].filter(Boolean)
  const intro: string[] = []
  intro.push(
    fill(
      [
        'Команда {C} выиграла турнир: {rec}, {pts} и разница мячей {gf}:{ga}.',
        'Чемпион — команда {C}: {rec}, в сумме {pts}, мячи {gf}:{ga}.',
        'Турнир за командой {C}. Итог — {rec}, {pts}, разница {gf}:{ga}.',
      ],
      { C, rec: listJoin(record), pts: pointsW(champ.points), gf: champ.gf, ga: champ.ga },
    ),
  )
  const S = q(second.team.id)
  if (clinchedAt !== null && clinchedAt < days.length)
    intro.push(
      fill(
        [
          'Титул был оформлен уже после {d} тура — остальные матчи доигрывали на престиж.',
          'Вопрос с золотом закрылся досрочно, после {d} тура.',
          'После {d} тура догнать чемпиона было уже математически невозможно.',
        ],
        { d: ordinal(clinchedAt).replace('-й', '-го') },
      ),
    )
  else if (gap === 0)
    intro.push(
      fill(
        champ.gd !== second.gd
          ? ['С командой {S} очков поровну ({p}) — всё решила разница мячей.', 'У команды {S} столько же очков ({p}), но разница мячей оказалась на стороне чемпиона.']
          : ['С командой {S} очков поровну ({p}) — всё решили личные встречи.', 'У команды {S} столько же очков ({p}), но личные встречи оказались на стороне чемпиона.'],
        { S, p: champ.points },
      ),
    )
  else if (gap <= 2)
    intro.push(fill(['Второе место у команды {S} — отставание всего {g}.', 'Команда {S} дышала в спину до самого конца: минус {g}.'], { S, g: pointsW(gap) }))
  else intro.push(fill(['Отрыв от второго места (команда {S}) — {g}.', 'Ближайший преследователь, команда {S}, отстала на {g}.'], { S, g: pointsW(gap) }))

  if (underdog)
    intro.push(fill(['По среднему рейтингу состава команда была самой слабой из {n} — тем приятнее.', 'Перед стартом у неё был самый низкий средний рейтинг из {n} команд.'], { n: ratedTeams }))
  else if (favourite) intro.push(pick(['Фаворит по рейтингу оправдал ожидания.', 'Самый сильный по рейтингу состав подтвердил статус.', 'Рейтинг не обманул: самый сильный состав и забрал золото.']))

  if (champPlayers.length) {
    const names = champPlayers.map((l) => l.name)
    const veteran = [...champPlayers].sort((a, b) => titles(b.id) - titles(a.id))[0]!
    const vt = titles(veteran.id)
    let extra = ''
    const repeat = champPlayers.filter((l) => wonPrev(l.id))
    if (repeat.length === champPlayers.length && repeat.length > 0) extra = pick([' Тот же состав выигрывает второй турнир подряд.', ' И это второе золото подряд.'])
    else if (repeat.length) extra = fill([' {who} {verb} второй турнир подряд.', ' {who}: второй титул подряд.'], { who: listJoin(repeat.map((l) => l.name)), verb: repeat.length > 1 ? 'выигрывают' : 'выигрывает' })
    else if (vt >= 2) extra = fill([' {who} — уже {n} титул в лиге.', ' {who}: теперь {n2} в копилке.'], { who: veteran.name, n: ordinal(vt), n2: `${vt} ${plural(vt, 'титул', 'титула', 'титулов')}` })
    else if (tNumber > 1) extra = pick([' Для всех это первый титул в лиге.', ' Первое золото в лиге для каждого из них.'])
    intro.push(fill(['Состав чемпионов: {names}.', 'В составе: {names}.'], { names: listJoin(names) }) + extra)
  }
  if (last.team.id !== champId && table.length >= 3)
    intro.push(
      fill(
        [
          'Последнее место — у команды {L} ({p}).',
          'Замыкает таблицу команда {L}: {p}, зато сколько опыта.',
          'Команде {L} — последнее место и {p}. Следующий турнир — шанс отыграться.',
        ],
        { L: q(last.team.id), p: pointsW(last.points) },
      ),
    )
  out.push(intro.join(' '))

  // ================================================= герой
  const mvp = t.mvp_player_id ? lines.get(t.mvp_player_id) : undefined
  const hero =
    mvp ?? [...all].sort((a, b) => b.goals + b.assists - (a.goals + a.assists) || b.delta - a.delta)[0]
  if (hero) {
    const hp: string[] = []
    const keeper = hero.gkMatches * 2 >= hero.matches && hero.gkMatches > 0
    const ga = keeper
      ? `${hero.gkClean} ${plural(hero.gkClean, 'сухой матч', 'сухих матча', 'сухих матчей')} из ${hero.gkMatches} в воротах`
      : gaW(hero.goals, hero.assists)
    hp.push(
      fill(
        mvp
          ? ['{N} — лучший игрок турнира: {ga}, рейтинг {d}.', 'Приз лучшему игроку забирает {N}: {ga}, рейтинг {d}.', '{N} — MVP: {ga}, к рейтингу {d}.']
          : ['{N} — главный по результативности: {ga}, рейтинг {d}.', 'Больше всех сделал для команды {N}: {ga}, рейтинг {d}.'],
        { N: hero.name, ga, d: signed(hero.delta) },
      ),
    )
    if (mvp && mvpCount(mvp.id) >= 2)
      hp.push(fill(['Это уже {n} приз MVP в его коллекции.', 'Приз лучшему для него не в новинку — {n} по счёту.'], { n: ordinal(mvpCount(mvp.id)) }))
    if (hero.hatTricks) hp.push(fill(['В активе ещё и хет-трик.', 'Отдельно — хет-трик в одном из матчей.'], {}))
    const scorers = top((l) => l.goals)
    if (scorers && !scorers.who.some((l) => l.id === hero.id))
      hp.push(
        fill(['Лучший бомбардир — {who} ({g}).', 'Больше всех забил {who}: {g}.'], {
          who: listJoin(scorers.who.map((l) => l.name)),
          g: goalsW(scorers.value),
        }).replace('забил', scorers.who.length > 1 ? 'забили' : 'забил'),
      )
    else if (scorers && scorers.who.length === 1) hp.push(fill(['Он же лучший бомбардир турнира.', 'Заодно и лучший бомбардир.'], {}))
    const assisters = top((l) => l.assists)
    if (assisters && !assisters.who.some((l) => l.id === hero.id) && assisters.value >= 2)
      hp.push(
        fill(['Главный распасовщик — {who} ({a}).', 'Больше всех отдал {who} — {a}.'], { who: listJoin(assisters.who.map((l) => l.name)), a: assistsW(assisters.value) }).replace(
          'отдал',
          assisters.who.length > 1 ? 'отдали' : 'отдал',
        ),
      )
    const hat = all.filter((l) => l.hatTricks > 0 && l.id !== hero.id)
    if (hat.length) hp.push(fill(['Хет-трик в активе у {who}.', '{who} — автор хет-трика.'], { who: listJoin(hat.map((l) => l.name)) }))
    out.push(`**⭐ ${pick(['Герой турнира', 'Главный герой', 'Человек турнира'])}**\n${hp.join(' ')}`)
  }

  // ================================================= ключевые моменты
  const moments: string[] = []
  const score = (f: MatchFacts) => `${q(f.home.id)} ${f.m.home_score}:${f.m.away_score} ${q(f.away.id)}`
  const winnerId = (f: MatchFacts) => (f.winner === 1 ? f.home.id : f.away.id)
  const loserId = (f: MatchFacts) => (f.winner === 1 ? f.away.id : f.home.id)

  const upset = facts
    .filter((f) => f.winner !== 0)
    .map((f) => ({ f, p: f.winner === 1 ? f.pre.home : f.pre.away }))
    .sort((a, b) => a.p - b.p)[0]
  const upsetOpp = upset ? (upset.f.winner === 1 ? upset.f.pre.away : upset.f.pre.home) : 0
  if (upset && upset.p < 0.25 && upsetOpp >= 2 * upset.p)
    moments.push(
      fill(
        [
          'Сенсация турнира: {s} — до матча на победу команды {W} было всего {p}.',
          'Главный сюрприз — {s}: модель давала команде {W} лишь {p} на победу.',
          'Против всех прогнозов: {s}, хотя до игры у команды {W} было {p} на успех.',
        ],
        { W: q(winnerId(upset.f)), Lq: q(loserId(upset.f)), s: score(upset.f), p: pct(upset.p) },
      ),
    )

  const cb = facts.filter((f) => f.comeback).sort((a, b) => b.comeback!.deficit - a.comeback!.deficit || Math.abs(b.winner) - Math.abs(a.winner))[0]
  if (cb && (cb.comeback!.deficit >= 2 || cb.winner !== 0)) {
    const side = cb.comeback!.side
    const teamId = side === 1 ? cb.home.id : cb.away.id
    moments.push(
      fill(
        [
          'Камбэк турнира: команда {T} проигрывала {at}, но вырвала {res} — {s}.',
          'Характер показала команда {T}: при счёте {at} не в её пользу — итоговое {s}.',
          '{s}: команда {T} уступала {at} и всё равно {res2}.',
        ],
        {
          T: q(teamId),
          at: cb.comeback!.at,
          res: cb.winner === 0 ? 'ничью' : 'победу',
          res2: cb.winner === 0 ? 'ушла с очком' : 'победила',
          s: score(cb),
        },
      ),
    )
  }

  const late = facts
    .filter((f) => f.timed && f.decisive && f.decisive.sec != null && f.seconds - f.decisive.sec <= 45 && f.decisive.ev.player_id)
    .sort((a, b) => b.decisive!.sec! - a.decisive!.sec!)[0]
  if (late) {
    const g = late.decisive!
    moments.push(
      fill(
        [
          'Гол в последний момент: {N} забил {when} и принёс команде {W} победу — {s}.',
          '{N} решил матч {when}: {s}.',
          'Самая нервная концовка — {s}: победный гол забил {N} {when}.',
        ],
        { N: pname(g.ev.player_id), when: beforeEnd(late.seconds - g.sec!), W: q(winnerId(late)), s: score(late) },
      ),
    )
  }

  // самый весомый гол — по росту ожидаемых очков команды
  let swing: { f: MatchFacts; g: GoalAt; from: number; to: number } | null = null
  for (const f of facts) {
    if (!f.timed || (late && f.m.id === late.m.id)) continue
    const ha = avg(f.home.id)
    const aa = avg(f.away.id)
    const diff = Number.isFinite(ha) && Number.isFinite(aa) ? ha - aa : 0
    let lead = 0
    for (const g of f.goals) {
      const before = winProbability(diff, lead, g.sec!, f.seconds, f.fatigue)
      lead += g.home ? 1 : -1
      const after = winProbability(diff, lead, g.sec!, f.seconds, f.fatigue)
      const xp = (o: typeof before) => (g.home ? 3 * o.home + o.draw : 3 * o.away + o.draw)
      if (g.ev.type === 'goal' && g.ev.player_id && (!swing || xp(after) - xp(before) > swing.to - swing.from))
        swing = { f, g, from: xp(before), to: xp(after) }
    }
  }
  if (swing && swing.to - swing.from >= 1.1) {
    const win = (o: { home: number; away: number }) => (swing!.g.home ? o.home : o.away)
    const ha = avg(swing.f.home.id)
    const aa = avg(swing.f.away.id)
    const diff = Number.isFinite(ha) && Number.isFinite(aa) ? ha - aa : 0
    const leadBefore = swing.f.goals.slice(0, swing.f.goals.indexOf(swing.g)).reduce((s, g) => s + (g.home ? 1 : -1), 0)
    const p1 = win(winProbability(diff, leadBefore, swing.g.sec!, swing.f.seconds, swing.f.fatigue))
    const p2 = win(winProbability(diff, leadBefore + (swing.g.home ? 1 : -1), swing.g.sec!, swing.f.seconds, swing.f.fatigue))
    moments.push(
      fill(
        [
          'Самый весомый гол: {N} в матче {s} — шансы команды на победу подскочили с {p1} до {p2}.',
          'Гол, который перевернул всё: {N}, {s}. Шансы на победу — с {p1} до {p2} одним ударом.',
        ],
        { N: pname(swing.g.ev.player_id), s: score(swing.f), p1: pct(p1), p2: pct(p2) },
      ),
    )
  }

  const big = [...facts].sort(
    (a, b) => Math.abs(b.m.home_score! - b.m.away_score!) - Math.abs(a.m.home_score! - a.m.away_score!) || b.m.home_score! + b.m.away_score! - (a.m.home_score! + a.m.away_score!),
  )[0]!
  const bigMargin = Math.abs(big.m.home_score! - big.m.away_score!)
  if (bigMargin >= 3 && moments.length < 4)
    moments.push(fill(['Самый крупный счёт турнира — {s}.', 'Разгром дня: {s}.', 'Без шансов: {s} — крупнейшая победа турнира.'], { s: score(big) }))
  const wild = [...facts].sort((a, b) => b.m.home_score! + b.m.away_score! - (a.m.home_score! + a.m.away_score!))[0]!
  const wildN = wild.m.home_score! + wild.m.away_score!
  if (wild !== big && wildN >= 5 && moments.length < 4) moments.push(fill(['Самый голевой матч — {s}, {n} на двоих.', 'Перестрелка турнира: {s}.'], { s: score(wild), n: goalsW(wildN) }))

  const puskas = t.best_goal_event_id ? events.find((e) => e.id === t.best_goal_event_id) : undefined
  if (puskas?.player_id && moments.length < 5) {
    const f = facts.find((x) => x.m.id === puskas.match_id)
    moments.push(
      fill(['Премия Пушкаша — {N} за гол в матче {s}.', 'Самый красивый гол турнира забил {N} ({s}).'], { N: pname(puskas.player_id), s: f ? score(f) : '' }).replace(' ()', ''),
    )
  }

  const tiredWins = facts.filter((f) => f.fatigue !== 0 && f.winner === f.fatigue).length
  if (tiredWins >= 2 && moments.length < 5)
    moments.push(fill(['{n} команды побеждали, играя второй матч подряд, — усталость сегодня не аргумент.', 'Второй матч подряд — не приговор: таких побед в турнире {c}.'], { n: timesW(tiredWins), c: tiredWins }))

  if (moments.length) out.push(`**🔥 ${pick(['Ключевые моменты', 'Моменты турнира', 'Что запомнилось'])}**\n${moments.map((x) => `• ${x}`).join('\n')}`)

  // ================================================= рейтинг
  const movers = all.filter((l) => l.matches > 0).sort((a, b) => b.delta - a.delta)
  const up = movers.filter((l) => l.delta >= 0.5).slice(0, 3)
  const down = movers.filter((l) => l.delta <= -0.5).reverse().slice(0, 2)
  if (up.length || down.length) {
    const rp: string[] = []
    if (up.length)
      rp.push(fill(['Больше всех прибавили: {list}.', 'В плюсе по рейтингу: {list}.', 'Рост турнира: {list}.'], { list: up.map((l) => `${l.name} ${signed(l.delta)}`).join(', ') }))
    if (down.length)
      rp.push(fill(['Просели: {list}.', 'Больше всех потеряли: {list}.', 'В минусе: {list}.'], { list: down.map((l) => `${l.name} ${signed(l.delta)}`).join(', ') }))
    const debut = all.filter((l) => l.debut && l.matches > 0).sort((a, b) => b.goals + b.assists - (a.goals + a.assists) || b.delta - a.delta)[0]
    if (debut && tNumber > 1)
      rp.push(
        fill(['Дебют турнира — {N}: {ga}, к рейтингу {d}.', 'Новичок {N} в первом же турнире: {ga}, рейтинг {d}.'], {
          N: debut.name,
          ga: gaW(debut.goals, debut.assists),
          d: signed(debut.delta),
        }),
      )
    out.push(`**📈 ${pick(['Рейтинг', 'Кто вырос, кто просел', 'Движение рейтинга'])}**\n${rp.join(' ')}`)
  }

  // ================================================= вратари
  const keepers = all.filter((l) => l.gkMatches >= 2).sort((a, b) => b.gkClean - a.gkClean || a.gkConceded / a.gkMatches - b.gkConceded / b.gkMatches)
  if (keepers.length && keepers[0]!.gkClean > 0) {
    const k = keepers[0]!
    const kp = [
      k.gkConceded === 0
        ? fill(['{N} — {m} в воротах и ни одного пропущенного гола.', 'Непробиваемый {N}: {m} на ноль.'], { N: k.name, m: matchesW(k.gkMatches) })
        : fill(
            ['Больше всех сухих матчей — {N}: {c} из {m}, пропущено всего {g}.', '{N} — {c} на ноль из {m}, в сумме пропущено {g}.', 'Надёжнее всех в воротах — {N}: {c} сухих из {m}.'],
            { N: k.name, c: k.gkClean, m: k.gkMatches, g: k.gkConceded },
          ),
    ]
    out.push(`**🧤 ${pick(['Вратари', 'Последний рубеж', 'В рамке'])}**\n${kp.join(' ')}`)
  }

  // ================================================= подколки
  const jokes: string[] = []
  const razzie = t.worst_player_id ? lines.get(t.worst_player_id) : undefined
  if (razzie)
    jokes.push(
      fill(['🍓 Волчья малина уходит к {N}. Бывает.', '🍓 {N} получает волчью малину — повесить рядом с медалями не получится.', '🍓 Волчья малина — {N}. Отыгрываться есть где.'], {
        N: razzie.name,
      }),
    )
  const ghost = all
    .filter((l) => l.matches - l.gkMatches >= 5 && l.goals + l.assists === 0 && l.id !== razzie?.id)
    .sort((a, b) => b.matches - b.gkMatches - (a.matches - a.gkMatches))[0]
  if (ghost)
    jokes.push(
      fill(
        [
          '👻 {N} провёл {m} без голов и передач. Зато никто не скажет, что мешал.',
          '👻 {N}: {m} без результативных действий — режим невидимки включён.',
          '👻 {N}: {m}, ноль голов, ноль передач. Работа без мяча тоже работа.',
        ],
        { N: ghost.name, m: matchesW(ghost.matches - ghost.gkMatches) },
      ),
    )
  const sieve = all.filter((l) => l.gkMatches >= 3 && l.id !== keepers[0]?.id).sort((a, b) => b.gkConceded / b.gkMatches - a.gkConceded / a.gkMatches)[0]
  if (sieve && sieve.gkConceded / sieve.gkMatches >= 1.2 && jokes.length < 3)
    jokes.push(
      fill(['🥅 {N} в воротах пропускал по {x} за матч — самый загруженный человек на поле.', '🥅 {N}: {g} пропущенных за {m}. Вратарь — профессия героическая.'], {
        N: sieve.name,
        x: num(sieve.gkConceded / sieve.gkMatches),
        g: goalsW(sieve.gkConceded),
        m: matchesW(sieve.gkMatches),
      }),
    )
  const drawKing = [...table].sort((a, b) => b.drawn - a.drawn)[0]!
  if (drawKing.drawn >= 3 && jokes.length < 3)
    jokes.push(fill(['🤝 У команды {T} {n} — дипломаты турнира.', '🤝 {n} у команды {T}. Мир, дружба, по очку.'], { T: q(drawKing.team.id), n: `${drawKing.drawn} ${plural(drawKing.drawn, 'ничья', 'ничьи', 'ничьих')}` }))
  const reds = all.filter((l) => l.reds > 0)
  if (reds.length && jokes.length < 3) jokes.push(fill(['🟥 {who} — с красной карточкой. Темперамент!', '🟥 {who} — красная карточка и время остыть на скамейке.'], { who: listJoin(reds.map((l) => l.name)) }))
  if (jokes.length) out.push(`**😅 ${pick(['Без обид', 'Немного иронии', 'Подколки'])}**\n${jokes.join('\n')}`)

  // ================================================= цифры
  const np: string[] = []
  const zeros = facts.filter((f) => f.m.home_score === 0 && f.m.away_score === 0).length
  const perMatch = goalsTotal / matches.length
  np.push(
    fill(['{m}, {g} — в среднем {avg} за игру{z}.', 'Сыграно {m}, забито {g} ({avg} за матч){z}.'], {
      m: matchesW(matches.length),
      g: goalsW(goalsTotal),
      avg: num(perMatch),
      z: zeros ? `, ${zeros} ${plural(zeros, 'нулевая ничья', 'нулевые ничьи', 'нулевых ничьих')}` : '',
    }),
  )
  const samePast = past.filter((x) => x.match_minutes === t.match_minutes)
  if (samePast.length >= 2) {
    const rate = (id: string) => {
      const ms = L.matches.filter((m) => m.tournament_id === id && m.status === 'finished' && m.home_score != null)
      return ms.length ? ms.reduce((s, m) => s + m.home_score! + m.away_score!, 0) / ms.length : NaN
    }
    const rates = samePast.map((x) => rate(x.id)).filter(Number.isFinite)
    if (rates.length && perMatch > Math.max(...rates))
      np.push(pick(['Это самый результативный турнир лиги в таком формате.', 'Рекорд результативности среди турниров с такими матчами.']))
    else if (rates.length && perMatch < Math.min(...rates)) np.push(pick(['Самый скупой на голы турнир в таком формате.', 'Рекорд — но со знаком минус: так мало не забивали ещё никогда.']))
  }
  const scorers = top((l) => l.goals)
  if (scorers && past.length) {
    let rec = 0
    for (const p of past) {
      const ids = new Set(L.matches.filter((m) => m.tournament_id === p.id).map((m) => m.id))
      const per = new Map<string, number>()
      for (const e of L.events) if (e.type === 'goal' && e.player_id && ids.has(e.match_id)) per.set(e.player_id, (per.get(e.player_id) ?? 0) + 1)
      rec = Math.max(rec, ...per.values())
    }
    const who = listJoin(scorers.who.map((l) => l.name))
    if (scorers.value > rec) np.push(fill(['{who}: {g} — новый рекорд лиги за один турнир.', 'Рекорд: {g} у {who} — раньше больше {r} за турнир не забивал никто.'], { who, g: goalsW(scorers.value), r: rec }))
    else if (scorers.value === rec) np.push(fill(['{g} у {who} — повторение рекорда лиги за турнир.'], { who, g: goalsW(scorers.value) }))
  }
  np.push(fill(['Это был {n} турнир лиги.', 'Позади {n} турнир в истории лиги.'], { n: ordinal(tNumber) }))
  out.push(`**📊 ${pick(['Цифры', 'В цифрах', 'Статистика'])}**\n${np.join(' ')}`)

  out.push(pick(['До встречи на следующем турнире! ⚽', 'Отыграться можно уже на следующем турнире. ⚽', 'Следующий турнир — шанс на реванш. ⚽', 'Всем спасибо за игру! ⚽']))
  return out.join('\n\n')
}
