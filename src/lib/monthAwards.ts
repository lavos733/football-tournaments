// Награды месяца: серьёзные (по позициям, статистика) и шуточные.
// У каждой награды ровно один победитель: при равенстве решают дополнительные показатели,
// в командных наградах — личный вклад в этих матчах, в личных — кто раньше набрал.
// Оценочные серьёзные награды — не больше одной в руки (бомбардир и ассистент — по факту).

import { fullName, plural } from './format'
import type { PlayerRating, RatingChange } from './rating'
import type { League } from './review'
import { computeStandings } from './standings'
import type { Match, Position, Tournament } from './types'
import { winProbability, type Fatigue, type Outcome } from './winProb'

export type AwardCategory = 'main' | 'fun'

export interface AwardResult {
  award: string
  emoji: string
  title: string
  category: AwardCategory
  /** что считали — для подсказки */
  description: string
  player_id: string
  /** второй игрок: партнёр по связке, соперник, вратарь-жертва */
  partner_id: string | null
  /** цифра победителя: «18 голов» */
  value: string
  /** двое следом */
  runners_up: { name: string; value: string }[]
  /** почему не лидер или как решилось равенство */
  note: string | null
}

/** Месяц турнира, «2026-11» — по местному времени */
export function monthKey(iso: string): string {
  const d = new Date(iso)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

const MONTHS = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь']
export function monthLabel(key: string): string {
  const [y, m] = key.split('-').map(Number)
  return `${MONTHS[m! - 1]} ${y}`
}

// ---------------------------------------------------------------- очки за матч по позиции

const GOAL: Record<Position, number> = { GK: 5, DEF: 5, UNI: 4, MID: 4, FWD: 3 }
const CLEAN: Record<Position, number> = { GK: 4, DEF: 3, UNI: 2, MID: 1, FWD: 0 }
const CONC: Record<Position, number> = { GK: 1, DEF: 1, UNI: 0.5, MID: 0, FWD: 0 }

/** Очки за матч в поле: победа +2, ничья +1, гол и сухой матч — по позиции, пас +2, пропущенный и карточка — минус */
function matchPoints(h: RatingChange, role: Position, cards: number): number {
  return (
    (h.result === 'W' ? 2 : h.result === 'D' ? 1 : 0) +
    h.goals * GOAL[role] +
    h.assists * 2 +
    (h.goals_against === 0 ? CLEAN[role] : 0) -
    h.goals_against * CONC[role] -
    cards
  )
}

// ---------------------------------------------------------------- статистика игрока за месяц

interface S {
  id: string
  pos: Position | null
  matches: number
  goals: number
  assists: number
  w: number
  dr: number
  l: number
  pts: number
  // вратарь
  gkShare: number
  gkConc: number
  gkMatches: number
  gkClean: number
  cleanCur: number
  cleanRun: number
  gkGA: number
  gkDay: number
  // голы
  decisive: number
  savior: number
  swing: number
  last60: number
  last30: number
  first60: number
  opener: number
  doubles: number
  hattricks: number
  padding: number
  goahead: number
  cards: number
  // командные истории (с личным вкладом: ga — гол+пас, dl — рейтинг в этих матчах)
  comeback: number
  blown: number
  nil: number
  underdog: number
  terminator: number
  tiredLoss: number
  scoreless: number
  teamGoals: number
  cur: number
  curGA: number
  streak: number
  streakGA: number
  noGA: number
  dryCur: number
  dryRun: number
  openers: number
  openerPts: number
  lastM: number
  lastPts: number
  restM: number
  restPts: number
  absDelta: number
  // шансы
  xp: number
  real: number
  surprise: number
  tm: number
  tLen: number
  leadT: number
  trailT: number
  miracle: number
  blownSure: number
  // турниры
  tourn: number
  titles: number
  second: number
  last: number
  mvp: number
  // рейтинг
  start: number
  end: number
  delta: number
  newbie: boolean
  // очки за матч в поле: по своей позиции и как у нападающего
  fieldN: number
  fpOwn: number
  fpFwd: number
  ga: Record<string, number>
  dl: Record<string, number>
  reach: Record<string, number>
}

function blank(id: string, pos: Position | null): S {
  return {
    id, pos, matches: 0, goals: 0, assists: 0, w: 0, dr: 0, l: 0, pts: 0,
    gkShare: 0, gkConc: 0, gkMatches: 0, gkClean: 0, cleanCur: 0, cleanRun: 0, gkGA: 0, gkDay: 0,
    decisive: 0, savior: 0, swing: 0, last60: 0, last30: 0, first60: 0, opener: 0, doubles: 0, hattricks: 0, padding: 0, goahead: 0, cards: 0,
    comeback: 0, blown: 0, nil: 0, underdog: 0, terminator: 0, tiredLoss: 0, scoreless: 0, teamGoals: 0,
    cur: 0, curGA: 0, streak: 0, streakGA: 0, noGA: 0, dryCur: 0, dryRun: 0,
    openers: 0, openerPts: 0, lastM: 0, lastPts: 0, restM: 0, restPts: 0, absDelta: 0,
    xp: 0, real: 0, surprise: 0, tm: 0, tLen: 0, leadT: 0, trailT: 0, miracle: 0, blownSure: 0,
    tourn: 0, titles: 0, second: 0, last: 0, mvp: 0,
    start: 0, end: 0, delta: 0, newbie: false, fieldN: 0, fpOwn: 0, fpFwd: 0,
    ga: {}, dl: {}, reach: {},
  }
}

type NumKey = { [K in keyof S]: S[K] extends number ? K : never }[keyof S]

export interface MonthData {
  month: string
  tournaments: Tournament[]
  /** турниры месяца, которые ещё не завершены */
  unfinished: Tournament[]
}

/** Месяцы, в которых были турниры, — новые сверху */
export function monthsWithTournaments(tournaments: Tournament[]): MonthData[] {
  const by = new Map<string, Tournament[]>()
  for (const t of tournaments) {
    const k = monthKey(t.created_at)
    by.set(k, [...(by.get(k) ?? []), t])
  }
  return [...by]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([month, ts]) => ({
      month,
      tournaments: ts.sort((a, b) => a.created_at.localeCompare(b.created_at)),
      unfinished: ts.filter((t) => t.status !== 'finished'),
    }))
}

// ---------------------------------------------------------------- каталог наград

/** Название, значок и описание каждой награды. Профиль и экран месяца берут их отсюда,
 * поэтому переименование сразу видно и в уже подведённых месяцах. */
export const AWARDS = {
  top_scorer: { emoji: '⚽', title: 'Лучший бомбардир', category: 'main' as AwardCategory, description: 'Больше всех голов за месяц' },
  top_assist: { emoji: '🎯', title: 'Лучший ассистент', category: 'main' as AwardCategory, description: 'Больше всех голевых передач за месяц' },
  player_of_month: { emoji: '⭐', title: 'Игрок месяца', category: 'main' as AwardCategory, description: 'Самый высокий рейтинг на конец месяца (от 20 матчей)' },
  best_gk: { emoji: '🧤', title: 'Лучший вратарь', category: 'main' as AwardCategory, description: 'Меньше всех пропускает за матч в воротах (от 10 матчей)' },
  best_def: { emoji: '🛡', title: 'Лучший защитник', category: 'main' as AwardCategory, description: 'Больше всех очков за матч среди защитников: сухие матчи, голы, передачи (от 20 матчей в поле)' },
  best_mid: { emoji: '🎼', title: 'Лучший полузащитник', category: 'main' as AwardCategory, description: 'Больше всех очков за матч среди полузащитников (от 20 матчей в поле)' },
  best_uni: { emoji: '🔄', title: 'Лучший универсал', category: 'main' as AwardCategory, description: 'Больше всех очков за матч среди универсалов (от 20 матчей в поле)' },
  best_fwd: { emoji: '🔥', title: 'Лучший нападающий', category: 'main' as AwardCategory, description: 'Больше всех очков нападающего за матч среди всех игроков: голы, передачи, результат (от 20 матчей в поле)' },
  revelation: { emoji: '🌱', title: 'Открытие месяца', category: 'main' as AwardCategory, description: 'Лучший рейтинг среди тех, кто впервые сыграл в этом месяце (от 5 матчей)' },
  progress: { emoji: '📈', title: 'Прогресс месяца', category: 'main' as AwardCategory, description: 'Больше всех прибавил в рейтинге за месяц (от 10 матчей)' },
  talisman: { emoji: '🍀', title: 'Талисман месяца', category: 'main' as AwardCategory, description: 'Больше всех очков за матч у команды, когда он на поле (от 20 матчей)' },
  clutch: { emoji: '🧊', title: 'Мистер Клатч', category: 'fun' as AwardCategory, description: 'Больше всех решающих голов — после которых команда уже не упускала победу' },
  savior: { emoji: '🚑', title: 'Спасатель', category: 'fun' as AwardCategory, description: 'Больше всех голов, спасших ничью' },
  swing: { emoji: '⚡', title: 'Человек-перелом', category: 'fun' as AwardCategory, description: 'Его голы сильнее всех поднимали шансы команды (сумма прироста ожидаемых очков)' },
  late_king: { emoji: '⏰', title: 'Король концовок', category: 'fun' as AwardCategory, description: 'Больше всех голов в последнюю минуту' },
  last_second: { emoji: '🕐', title: 'Последняя секунда', category: 'fun' as AwardCategory, description: 'Больше всех голов в последние 30 секунд' },
  early: { emoji: '☕', title: 'Кофе не допил', category: 'fun' as AwardCategory, description: 'Больше всех голов в первую минуту' },
  opener: { emoji: '🍾', title: 'Открывашка', category: 'fun' as AwardCategory, description: 'Чаще всех открывал счёт' },
  doubles: { emoji: '✌️', title: 'Дубль-машина', category: 'fun' as AwardCategory, description: 'Больше всех матчей с двумя голами и больше' },
  hattrick: { emoji: '🎩', title: 'Хет-трик', category: 'fun' as AwardCategory, description: 'Больше всех хет-триков' },
  finisher: { emoji: '🔪', title: 'Контрольный в голову', category: 'fun' as AwardCategory, description: 'Больше всех голов, когда команда уже вела' },
  icebreaker: { emoji: '🚀', title: 'Ледокол', category: 'fun' as AwardCategory, description: 'Чаще всех выводил команду вперёд при ничейном счёте' },
  altruist: { emoji: '🤲', title: 'Альтруист', category: 'fun' as AwardCategory, description: 'Передач больше, чем голов, — с самым большим отрывом (от 20 матчей)' },
  first_violin: { emoji: '🎻', title: 'Первая скрипка', category: 'fun' as AwardCategory, description: 'Самая большая доля участия в голах команды (от 20 матчей)' },
  comeback: { emoji: '🔙', title: 'Король камбэков', category: 'fun' as AwardCategory, description: 'Чаще всех команда уступала, но не проиграла' },
  blown: { emoji: '🫠', title: 'Слил', category: 'fun' as AwardCategory, description: 'Чаще всех команда вела и не выиграла' },
  notary: { emoji: '📜', title: 'Нотариус', category: 'fun' as AwardCategory, description: 'Больше всех ничьих' },
  boredom: { emoji: '😴', title: 'Скука месяца', category: 'fun' as AwardCategory, description: 'Больше всех матчей 0:0' },
  underdog: { emoji: '🎰', title: 'Против букмекера', category: 'fun' as AwardCategory, description: 'Больше всех побед, когда шансы до матча были ниже 30%' },
  terminator: { emoji: '🔋', title: 'Терминатор', category: 'fun' as AwardCategory, description: 'Больше всех побед во втором матче подряд' },
  exhausted: { emoji: '😮‍💨', title: 'Выдохся', category: 'fun' as AwardCategory, description: 'Больше всех поражений во втором матче подряд' },
  streak: { emoji: '🏃', title: 'Серия', category: 'fun' as AwardCategory, description: 'Самая длинная серия побед' },
  punchbag: { emoji: '🥊', title: 'Груша', category: 'fun' as AwardCategory, description: 'Больше всех поражений' },
  starving: { emoji: '🥶', title: 'Сухой паёк', category: 'fun' as AwardCategory, description: 'Чаще всех его команда не забивала (от 20 матчей)' },
  sleepy: { emoji: '🛌', title: 'Не проснулся', category: 'fun' as AwardCategory, description: 'Меньше всех очков в первом матче турниров (от 4 турниров)' },
  battery: { emoji: '🪫', title: 'Батарейка села', category: 'fun' as AwardCategory, description: 'Сильнее всех проседает в последнем круге турнира (от 20 матчей)' },
  month_champion: { emoji: '🏆', title: 'Чемпион месяца', category: 'fun' as AwardCategory, description: 'Больше всех выигранных турниров за месяц' },
  eternal_second: { emoji: '🥈', title: 'Вечный второй', category: 'fun' as AwardCategory, description: 'Больше всех вторых мест' },
  wooden_spoon: { emoji: '🥄', title: 'Деревянная ложка', category: 'fun' as AwardCategory, description: 'Больше всех последних мест' },
  sieve: { emoji: '🕳', title: 'Решето', category: 'fun' as AwardCategory, description: 'Больше всех пропускает за матч в воротах (от 10 матчей)' },
  dry: { emoji: '🧱', title: 'Сухарь', category: 'fun' as AwardCategory, description: 'Самая длинная серия сухих матчей в воротах' },
  gk_scorer: { emoji: '🧤⚽', title: 'Вратарь-бомбардир', category: 'fun' as AwardCategory, description: 'Больше всех голов и передач, стоя в воротах весь матч' },
  keeper_for_day: { emoji: '🥅', title: 'Вратарь поневоле', category: 'fun' as AwardCategory, description: 'Больше всех матчей в воротах у полевого игрока' },
  ghost: { emoji: '👻', title: 'Призрак', category: 'fun' as AwardCategory, description: 'Больше всех матчей без гола и передачи (от 20 матчей, без вратарей)' },
  invisible: { emoji: '🌫', title: 'Невидимка', category: 'fun' as AwardCategory, description: 'Самая длинная серия без гола и передачи (без вратарей)' },
  passenger: { emoji: '🚌', title: 'Пассажир', category: 'fun' as AwardCategory, description: 'Команда с ним набирает больше всех, а сам почти не забивает и не отдаёт (от 20 матчей, без вратарей)' },
  rocket_down: { emoji: '📉', title: 'Ракета вниз', category: 'fun' as AwardCategory, description: 'Больше всех потерял в рейтинге за месяц (от 10 матчей)' },
  lost_newbie: { emoji: '🐣', title: 'Не понял, куда попал', category: 'fun' as AwardCategory, description: 'Новичок с самым большим падением рейтинга' },
  butcher: { emoji: '🟨', title: 'Мясник', category: 'fun' as AwardCategory, description: 'Больше всех карточек' },
  rollercoaster: { emoji: '🎢', title: 'Американские горки', category: 'fun' as AwardCategory, description: 'Сильнее всех скачет рейтинг от матча к матчу (от 20 матчей)' },
  lucky: { emoji: '🌈', title: 'Везунчик', category: 'fun' as AwardCategory, description: 'Больше всех очков сверх ожидаемых по шансам до матча (от 20 матчей)' },
  cursed: { emoji: '🐈‍⬛', title: 'Проклятый', category: 'fun' as AwardCategory, description: 'Больше всех очков недобрал до ожидаемых по шансам (от 20 матчей)' },
  sensation: { emoji: '🎲', title: 'Ходячая сенсация', category: 'fun' as AwardCategory, description: 'Самые неожиданные результаты матчей по шансам до матча (от 20 матчей)' },
  robot: { emoji: '🤖', title: 'Робот', category: 'fun' as AwardCategory, description: 'Матчи заканчивались так, как ждала модель (от 20 матчей)' },
  miracle: { emoji: '✨', title: 'Чудотворец', category: 'fun' as AwardCategory, description: 'Больше всех побед, когда шанс на победу по ходу матча падал ниже 15%' },
  blown_sure: { emoji: '💸', title: 'Упустил верняк', category: 'fun' as AwardCategory, description: 'Чаще всех не выигрывал при шансах на победу 85% и выше' },
  always_ahead: { emoji: '🦁', title: 'Всегда впереди', category: 'fun' as AwardCategory, description: 'Дольше всех его команда вела в счёте (от 15 матчей с таймером)' },
  always_behind: { emoji: '🐢', title: 'Вечно догоняющий', category: 'fun' as AwardCategory, description: 'Дольше всех его команда уступала в счёте (от 15 матчей с таймером)' },
  duo: { emoji: '🤝', title: 'Связка месяца', category: 'main' as AwardCategory, description: 'Пара «пас → гол», которая забила больше всех' },
  nemesis: { emoji: '🙈', title: 'Неудобный соперник', category: 'fun' as AwardCategory, description: 'Больше всех встреч с одним соперником без единой победы (от 8 встреч)' },
  favorite_victim: { emoji: '🪤', title: 'Любимая жертва', category: 'fun' as AwardCategory, description: 'Больше всех голов одному вратарю; при равенстве — за меньшее число встреч' },
  best_day: { emoji: '🎂', title: 'Лучший день', category: 'fun' as AwardCategory, description: 'Больше всех голов и передач за один турнир' },
  black_day: { emoji: '🌧', title: 'Чёрный день', category: 'fun' as AwardCategory, description: 'Самое большое падение рейтинга за один турнир' },
} satisfies Record<string, { emoji: string; title: string; category: AwardCategory; description: string }>
export type AwardKey = keyof typeof AWARDS

/** Текущие название, значок и описание награды; для награды, которой больше нет, — сохранённые */
export function awardMeta<T extends { award: string; emoji: string; title: string; description: string }>(row: T): T {
  const m = (AWARDS as Record<string, { emoji: string; title: string; description: string }>)[row.award]
  return m ? { ...row, emoji: m.emoji, title: m.title, description: m.description } : row
}

/** Матчей в турнире: круги × пары команд */
function expectedMatches(teams: number, rounds: number): number {
  return (rounds * teams * (teams - 1)) / 2
}

export function computeMonthAwards(L: League, month: string): AwardResult[] {
  // все сыгранные матчи месяца — и турниров, которые ещё не завершены
  const NOV = L.tournaments
    .filter((t) => t.status !== 'draft' && monthKey(t.created_at) === month && L.matches.some((m) => m.tournament_id === t.id && m.status === 'finished'))
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
  if (NOV.length === 0) return []
  const inMonth = new Set(NOV.map((t) => t.id))
  const monthStart = NOV[0]!.created_at
  const tCreated = new Map(L.tournaments.map((t) => [t.id, t.created_at]))
  const players = new Map(L.players.map((p) => [p.id, p]))
  const name = (id: string) => {
    const p = players.get(id)
    return p ? fullName(p) : '—'
  }
  const position = (id: string) => ((players.get(id) as { position?: Position | null } | undefined)?.position ?? null) as Position | null

  const hist = new Map<string, RatingChange>()
  for (const [pid, r] of L.ratings) for (const h of r.history) if (inMonth.has(h.tournament_id)) hist.set(`${h.match_id}:${pid}`, h)

  const S = new Map<string, S>()
  const get = (id: string) => {
    let s = S.get(id)
    if (!s) S.set(id, (s = blank(id, position(id))))
    return s
  }
  let tick = 0
  const inc = (s: S, k: NumKey, by = 1) => {
    ;(s[k] as number) += by
    s.reach[k] = ++tick
  }
  /** командная история: +1 и личный вклад в этом матче */
  const incT = (s: S, k: NumKey, h: { goals: number; assists: number; delta: number }) => {
    ;(s[k] as number) += 1
    s.ga[k] = (s.ga[k] ?? 0) + h.goals + h.assists
    s.dl[k] = (s.dl[k] ?? 0) + h.delta
  }
  const pairs = new Map<string, { n: number; at: number }>()
  const h2h = new Map<string, { w: number; n: number }>()
  const victims = new Map<string, { n: number; at: number }>()
  const facedKeeper = new Map<string, number>()
  const days = new Map<string, { ga: number; delta: number; at: number }>()

  for (const t of NOV) {
    const ms = L.matches
      .filter((m) => m.tournament_id === t.id && m.status === 'finished')
      .sort((a, b) => a.circle - b.circle || a.matchday - b.matchday || a.position - b.position)
    const len = t.match_minutes * 60
    const lastCircle = Math.max(...ms.map((m) => m.circle))
    const seenTeams = new Set<string>()
    const teamPlayers = (team: string) => L.roster.filter((r) => r.tournament_team_id === team).map((r) => r.player_id)

    ms.forEach((m, i) => {
      const prev: Match | undefined = ms[i - 1]
      const H = m.home_team_id
      const A = m.away_team_id
      const playedPrev = (id: string) => Boolean(prev && (prev.home_team_id === id || prev.away_team_id === id))
      const fatigue = ((playedPrev(H) ? 1 : 0) - (playedPrev(A) ? 1 : 0)) as Fatigue
      const hp = teamPlayers(H).filter((p) => hist.has(`${m.id}:${p}`))
      const ap = teamPlayers(A).filter((p) => hist.has(`${m.id}:${p}`))
      const h0 = hist.get(`${m.id}:${hp[0] ?? ap[0]}`)
      const diff = h0 ? (hp[0] ? h0.team_avg - h0.opp_avg : h0.opp_avg - h0.team_avg) : 0
      const pre = winProbability(diff, 0, 0, len, fatigue)
      const keeper = (pl: string[]) => pl.find((p) => (hist.get(`${m.id}:${p}`)?.gk_share ?? 0) >= 0.5)
      const kH = keeper(hp)
      const kA = keeper(ap)
      const hs = m.home_score ?? 0
      const as = m.away_score ?? 0

      const evs = L.events.filter((e) => e.match_id === m.id)
      const goalEvs = evs.filter((e) => e.type === 'goal' || e.type === 'own_goal')
      const timed = m.timer_left != null && goalEvs.every((e) => e.match_second != null)
      const goals = [...goalEvs].sort((a, b) => (timed ? a.match_second! - b.match_second! : 0) || a.created_at.localeCompare(b.created_at))
      const winner = hs > as ? H : as > hs ? A : null
      const loserScore = Math.min(hs, as)
      const played = len - (m.timer_left ?? 0)

      let lead = 0
      let hc = 0
      let ac = 0
      let homeLed = false
      let awayLed = false
      let lastSec = 0
      let leadT = 0
      let trailT = 0
      const probs: Outcome[] = [pre]
      const scorers = new Map<string, number>()
      goals.forEach((e, ord) => {
        const isHome = e.team_id === H
        const sec = timed ? Math.min(e.match_second!, len) : 0
        if (timed) {
          if (lead > 0) leadT += sec - lastSec
          else if (lead < 0) trailT += sec - lastSec
          lastSec = sec
        }
        const mine = isHome ? lead : -lead
        const before = winProbability(diff, lead, sec, len, fatigue)
        lead += isHome ? 1 : -1
        if (isHome) hc++
        else ac++
        if (lead > 0) homeLed = true
        if (lead < 0) awayLed = true
        const after = winProbability(diff, lead, sec, len, fatigue)
        if (timed) probs.push(before, after)
        if (e.type !== 'goal' || !e.player_id) return
        const s = get(e.player_id)
        const xp = (o: Outcome) => (isHome ? 3 * o.home + o.draw : 3 * o.away + o.draw)
        if (timed) inc(s, 'swing', xp(after) - xp(before))
        if (winner === e.team_id && (isHome ? hc : ac) === loserScore + 1) inc(s, 'decisive')
        if (!winner && ord === goals.length - 1) inc(s, 'savior')
        if (timed) {
          if (sec >= len - 60) inc(s, 'last60')
          if (sec >= len - 30) inc(s, 'last30')
          if (sec < 60) inc(s, 'first60')
        }
        if (ord === 0) inc(s, 'opener')
        if (mine >= 1) inc(s, 'padding')
        if (mine === 0) inc(s, 'goahead')
        scorers.set(e.player_id, (scorers.get(e.player_id) ?? 0) + 1)
        const k = isHome ? kA : kH
        if (k) {
          const key = `${e.player_id}>${k}`
          victims.set(key, { n: (victims.get(key)?.n ?? 0) + 1, at: ++tick })
        }
        if (e.assist_player_id) {
          const key = `${e.assist_player_id}>${e.player_id}`
          pairs.set(key, { n: (pairs.get(key)?.n ?? 0) + 1, at: ++tick })
        }
      })
      if (timed) {
        if (lead > 0) leadT += played - lastSec
        else if (lead < 0) trailT += played - lastSec
      }
      for (const [p, n] of scorers) {
        if (n >= 2) inc(get(p), 'doubles')
        if (n >= 3) inc(get(p), 'hattricks')
      }
      for (const e of evs) if ((e.type === 'yellow' || e.type === 'red') && e.player_id) inc(get(e.player_id), 'cards', e.type === 'red' ? 2 : 1)
      const cardsOf = (pid: string) => evs.filter((e) => e.player_id === pid && (e.type === 'yellow' || e.type === 'red')).length

      for (const [team, list, opp, isHome] of [
        [H, hp, ap, true],
        [A, ap, hp, false],
      ] as const) {
        const res = winner === team ? 'W' : winner ? 'L' : 'D'
        const gf = isHome ? hs : as
        const trailed = isHome ? awayLed : homeLed
        const led = isHome ? homeLed : awayLed
        const win = (o: Outcome) => (isHome ? o.home : o.away)
        const lose = (o: Outcome) => (isHome ? o.away : o.home)
        const pWin = win(pre)
        const second = playedPrev(team)
        const first = !seenTeams.has(team)
        const myRes = res === 'W' ? 1 : res === 'D' ? 0 : -1
        const minWin = Math.min(...probs.map(win))
        const maxWin = Math.max(...probs.map(win))
        for (const pid of list) {
          const h = hist.get(`${m.id}:${pid}`)!
          const s = get(pid)
          const pts = res === 'W' ? 3 : res === 'D' ? 1 : 0
          inc(s, 'matches')
          inc(s, 'goals', h.goals)
          inc(s, 'assists', h.assists)
          s.pts += pts
          s.absDelta += Math.abs(h.delta)
          if (h.goals + h.assists === 0) {
            s.noGA++
            s.dryCur++
            s.dryRun = Math.max(s.dryRun, s.dryCur)
          } else s.dryCur = 0
          if (res === 'W') {
            inc(s, 'w')
            s.cur++
            s.curGA += h.goals + h.assists
            if (s.cur > s.streak || (s.cur === s.streak && s.curGA > s.streakGA)) {
              s.streak = s.cur
              s.streakGA = s.curGA
            }
            if (pWin < 0.3) incT(s, 'underdog', h)
            if (second) incT(s, 'terminator', h)
          } else {
            s.cur = 0
            s.curGA = 0
            if (res === 'D') incT(s, 'dr', h)
            else {
              incT(s, 'l', h)
              if (second) incT(s, 'tiredLoss', h)
            }
          }
          if (trailed && res !== 'L') incT(s, 'comeback', h)
          if (led && res !== 'W') incT(s, 'blown', h)
          if (hs === 0 && as === 0) incT(s, 'nil', h)
          if (gf === 0) s.scoreless++
          s.teamGoals += gf
          if (first) {
            s.openers++
            s.openerPts += pts
          }
          if (m.circle === lastCircle) {
            s.lastM++
            s.lastPts += pts
          } else {
            s.restM++
            s.restPts += pts
          }
          // шансы до матча
          s.xp += 3 * win(pre) + pre.draw
          s.real += pts
          s.surprise += -Math.log(Math.max(1e-6, myRes === 1 ? win(pre) : myRes === 0 ? pre.draw : lose(pre)))
          if (timed) {
            s.tm++
            s.tLen += played
            s.leadT += isHome ? leadT : trailT
            s.trailT += isHome ? trailT : leadT
            if (res === 'W' && minWin < 0.15) incT(s, 'miracle', h)
            if (res !== 'W' && maxWin >= 0.85) incT(s, 'blownSure', h)
          }
          // вратарь
          if (h.gk_share > 0) {
            s.gkShare += h.gk_share
            s.gkConc += h.gk_conceded
            if (h.gk_share >= 0.5) {
              inc(s, 'gkMatches')
              if (s.pos !== 'GK') inc(s, 'gkDay')
              if (h.gk_conceded === 0) {
                inc(s, 'gkClean')
                s.cleanCur++
                if (s.cleanCur > s.cleanRun) {
                  s.cleanRun = s.cleanCur
                  s.reach.cleanRun = ++tick
                }
              } else s.cleanCur = 0
            }
            if (h.gk_share >= 0.99 && h.goals + h.assists > 0) inc(s, 'gkGA', h.goals + h.assists)
          }
          // очки за матч в поле
          if (h.gk_share < 0.5) {
            s.fieldN++
            s.fpOwn += matchPoints(h, s.pos ?? 'UNI', cardsOf(pid))
            s.fpFwd += matchPoints(h, 'FWD', cardsOf(pid))
          }
          const dk = `${pid}:${t.id}`
          const day = days.get(dk) ?? { ga: 0, delta: 0, at: 0 }
          days.set(dk, { ga: day.ga + h.goals + h.assists, delta: day.delta + h.delta, at: ++tick })
          const oppKeeper = isHome ? kA : kH
          if (oppKeeper) facedKeeper.set(`${pid}>${oppKeeper}`, (facedKeeper.get(`${pid}>${oppKeeper}`) ?? 0) + 1)
          for (const q of opp) {
            const k = `${pid}>${q}`
            const x = h2h.get(k) ?? { w: 0, n: 0 }
            h2h.set(k, { w: x.w + (res === 'W' ? 1 : 0), n: x.n + 1 })
          }
        }
      }
      seenTeams.add(H)
      seenTeams.add(A)
    })

    // места команд — когда турнир завершён или все его матчи сыграны
    const complete = t.status === 'finished' || (t.rounds != null && ms.length >= expectedMatches(L.teams.filter((x) => x.tournament_id === t.id).length, t.rounds))
    if (!complete) {
      if (t.mvp_player_id && S.has(t.mvp_player_id)) get(t.mvp_player_id).mvp++
      continue
    }
    const tt = L.teams.filter((x) => x.tournament_id === t.id)
    const order = computeStandings(tt, ms).map((r) => r.team.id)
    if (t.winner_team_id && order[0] !== t.winner_team_id && order.includes(t.winner_team_id)) {
      order.splice(order.indexOf(t.winner_team_id), 1)
      order.unshift(t.winner_team_id)
    }
    for (const r of L.roster.filter((x) => x.tournament_id === t.id)) {
      const s = S.get(r.player_id)
      if (!s) continue
      s.tourn++
      const place = order.indexOf(r.tournament_team_id)
      const d = days.get(`${r.player_id}:${t.id}`) ?? { ga: 0, delta: 0 }
      const c = { goals: d.ga, assists: 0, delta: d.delta }
      if (place === 0) incT(s, 'titles', c)
      if (place === 1) incT(s, 'second', c)
      if (place === order.length - 1 && order.length > 1) incT(s, 'last', c)
    }
    if (t.mvp_player_id && S.has(t.mvp_player_id)) get(t.mvp_player_id).mvp++
  }

  // рейтинг: на начало и конец месяца
  for (const [pid, s] of S) {
    const r: PlayerRating | undefined = L.ratings.get(pid)
    if (!r) continue
    const month = r.history.filter((h) => inMonth.has(h.tournament_id))
    const after = r.history.find((h) => !inMonth.has(h.tournament_id) && (tCreated.get(h.tournament_id) ?? '') > monthStart)
    s.start = month[0]?.before ?? r.rating
    s.end = after ? after.before : r.rating
    s.delta = s.end - s.start
    s.newbie = !r.history.some((h) => (tCreated.get(h.tournament_id) ?? '') < monthStart)
  }

  // ---------------------------------------------------------------- выбор победителей

  const all = [...S.values()].filter((s) => s.matches > 0)
  const regular = all.filter((s) => s.matches >= 20)
  const field = (list: S[]) => list.filter((s) => s.gkMatches < s.matches / 2)
  const n1 = (x: number) => (Math.round(x * 10) / 10).toString().replace('.', ',')
  const n2 = (x: number) => x.toFixed(2).replace('.', ',')
  const signed = (x: number) => `${x >= 0 ? '+' : '−'}${n1(Math.abs(x))}`
  const pct = (x: number) => `${Math.round(x * 100)}%`
  const cnt = (n: number, one: string, few: string, many: string) => `${n} ${plural(n, one, few, many)}`
  const goalsW = (n: number) => cnt(n, 'гол', 'гола', 'голов')
  const matchesW = (n: number) => cnt(n, 'матч', 'матча', 'матчей')
  const gaW = (g: number, a: number) => `${goalsW(g)} и ${cnt(a, 'передача', 'передачи', 'передач')}`
  const ga = (s: S, k: string) => s.ga[k] ?? 0
  const dl = (s: S, k: string) => s.dl[k] ?? 0

  const out: AwardResult[] = []
  const taken = new Map<string, string>() // игрок → оценочная награда

  interface Def {
    key: AwardKey
    emoji: string
    title: string
    category: AwardCategory
    description: string
    pool: S[]
    /** ключи сравнения, больше — лучше */
    by: ((s: S) => number)[]
    value: (s: S) => string
    /** при полном равенстве — кто раньше набрал */
    reach?: string
    /** не выдавать, если главный показатель нулевой */
    need?: (s: S) => boolean
    /** оценочная: не больше одной в руки */
    exclusive?: boolean
  }

  function award(d: Def) {
    const cmp = (a: S, b: S) => {
      for (const k of d.by) {
        const x = k(b) - k(a)
        if (Math.abs(x) > 1e-9) return x
      }
      if (d.reach) {
        const x = (a.reach[d.reach] ?? Infinity) - (b.reach[d.reach] ?? Infinity)
        if (x) return x
      }
      return a.id.localeCompare(b.id)
    }
    const sorted = d.pool.filter((s) => (d.need ? d.need(s) : true)).sort(cmp)
    const free = d.exclusive ? sorted.filter((s) => !taken.has(s.id)) : sorted
    const win = free[0]
    if (!win) return
    const above = sorted.slice(0, sorted.indexOf(win)).filter((s) => taken.has(s.id))
    const tied = free.filter((s) => s !== win && Math.abs(d.by[0]!(s) - d.by[0]!(win)) < 1e-9)
    const note = above.length
      ? `Выше: ${above.map((s) => `${name(s.id)} — уже «${taken.get(s.id)}»`).join(', ')}`
      : tied.length
        ? `Поровну с: ${tied.map((s) => name(s.id)).join(', ')} — решил дополнительный показатель`
        : null
    if (d.exclusive) taken.set(win.id, d.title)
    out.push({
      award: d.key,
      emoji: d.emoji,
      title: d.title,
      category: d.category,
      description: d.description,
      player_id: win.id,
      partner_id: null,
      value: d.value(win),
      runners_up: free.slice(1, 3).map((s) => ({ name: name(s.id), value: d.value(s) })),
      note,
    })
  }

  /** награда на пару игроков (связка, соперник, жертва) */
  function pairAward(key: AwardKey, list: { a: string; b: string; score: number[]; value: string; label: string }[]) {
    const sorted = [...list].sort((x, y) => {
      for (let i = 0; i < x.score.length; i++) {
        const d = y.score[i]! - x.score[i]!
        if (Math.abs(d) > 1e-9) return d
      }
      return 0
    })
    const win = sorted[0]
    if (!win) return
    const tied = sorted.slice(1).filter((x) => x.score[0] === win.score[0])
    out.push({
      award: key, ...AWARDS[key],
      player_id: win.a, partner_id: win.b, value: win.value,
      runners_up: sorted.slice(1, 3).map((x) => ({ name: x.label, value: x.value })),
      note: tied.length ? `Поровну с: ${tied.map((x) => x.label).join(', ')} — решил дополнительный показатель` : null,
    })
  }

  const gkPool = all.filter((s) => s.gkMatches >= 10)
  const gkRate = (s: S) => s.gkConc / Math.max(s.gkShare, 1e-9)
  const fp = (s: S) => s.fpOwn / Math.max(1, s.fieldN)
  const fpF = (s: S) => s.fpFwd / Math.max(1, s.fieldN)
  const byPos = (p: Position) => all.filter((s) => s.pos === p && s.fieldN >= 20)
  const ppm = (s: S) => s.pts / s.matches
  const fpVal = (s: S, f: (s: S) => number) => `${n2(f(s))} очка за матч в поле · ${gaW(s.goals, s.assists)}`

  // --- серьёзные: статистика
  award({ key: 'top_scorer', ...AWARDS.top_scorer, pool: all, by: [(s) => s.goals, (s) => -s.matches], reach: 'goals', need: (s) => s.goals > 0, value: (s) => `${goalsW(s.goals)} за ${matchesW(s.matches)}` })
  award({ key: 'top_assist', ...AWARDS.top_assist, pool: all, by: [(s) => s.assists, (s) => -s.matches], reach: 'assists', need: (s) => s.assists > 0, value: (s) => `${cnt(s.assists, 'передача', 'передачи', 'передач')} за ${matchesW(s.matches)}` })
  // --- серьёзные: оценочные, одна в руки
  award({ key: 'player_of_month', ...AWARDS.player_of_month, pool: regular, by: [(s) => s.end, (s) => s.delta], exclusive: true, value: (s) => `рейтинг ${n1(s.end)} (${signed(s.delta)} за месяц)` })
  award({ key: 'best_gk', ...AWARDS.best_gk, pool: gkPool, by: [(s) => -gkRate(s), (s) => s.gkClean, (s) => s.gkMatches], exclusive: true, value: (s) => `${n2(gkRate(s))} пропущенного за матч, ${s.gkClean} сухих из ${s.gkMatches}` })
  award({ key: 'best_def', ...AWARDS.best_def, pool: byPos('DEF'), by: [fp, (s) => s.fieldN], exclusive: true, value: (s) => `${fpVal(s, fp)}` })
  award({ key: 'best_mid', ...AWARDS.best_mid, pool: byPos('MID'), by: [fp, (s) => s.fieldN], exclusive: true, value: (s) => fpVal(s, fp) })
  award({ key: 'best_uni', ...AWARDS.best_uni, pool: byPos('UNI'), by: [fp, (s) => s.fieldN], exclusive: true, value: (s) => fpVal(s, fp) })
  award({ key: 'best_fwd', ...AWARDS.best_fwd, pool: all.filter((s) => s.fieldN >= 20), by: [fpF, (s) => s.goals], exclusive: true, value: (s) => fpVal(s, fpF) })
  award({ key: 'revelation', ...AWARDS.revelation, pool: all.filter((s) => s.newbie && s.matches >= 5), by: [(s) => s.end, (s) => s.goals + s.assists], exclusive: true, value: (s) => `рейтинг ${n1(s.end)}, ${gaW(s.goals, s.assists)}` })
  award({ key: 'progress', ...AWARDS.progress, pool: all.filter((s) => s.matches >= 10), by: [(s) => s.delta], need: (s) => s.delta > 0, exclusive: true, value: (s) => `${signed(s.delta)} к рейтингу` })
  award({ key: 'talisman', ...AWARDS.talisman, pool: regular, by: [ppm, (s) => s.matches, (s) => s.goals + s.assists], exclusive: true, value: (s) => `${n2(ppm(s))} очка за матч у команды` })
  pairAward(
    'duo',
    [...pairs].map(([k, v]) => {
      const [a, b] = k.split('>') as [string, string]
      return { a, b, score: [v.n, -v.at], value: goalsW(v.n), label: `${name(a)} → ${name(b)}` }
    }),
  )

  // --- шуточные: голы
  award({ key: 'clutch', ...AWARDS.clutch, pool: all, by: [(s) => s.decisive, (s) => -s.matches], reach: 'decisive', need: (s) => s.decisive > 0, value: (s) => cnt(s.decisive, 'решающий гол', 'решающих гола', 'решающих голов') })
  award({ key: 'savior', ...AWARDS.savior, pool: all, by: [(s) => s.savior, (s) => -s.matches], reach: 'savior', need: (s) => s.savior > 0, value: (s) => cnt(s.savior, 'гол спас ничью', 'гола спасли ничью', 'голов спасли ничью') })
  award({ key: 'swing', ...AWARDS.swing, pool: all, by: [(s) => s.swing], need: (s) => s.swing > 0, value: (s) => `+${n1(s.swing)} ожидаемых очка команде` })
  award({ key: 'late_king', ...AWARDS.late_king, pool: all, by: [(s) => s.last60, (s) => s.last30], reach: 'last60', need: (s) => s.last60 > 0, value: (s) => cnt(s.last60, 'гол в последнюю минуту', 'гола в последнюю минуту', 'голов в последнюю минуту') })
  award({ key: 'last_second', ...AWARDS.last_second, pool: all, by: [(s) => s.last30, (s) => -s.matches], reach: 'last30', need: (s) => s.last30 > 0, value: (s) => cnt(s.last30, 'гол в последние 30 секунд', 'гола в последние 30 секунд', 'голов в последние 30 секунд') })
  award({ key: 'early', ...AWARDS.early, pool: all, by: [(s) => s.first60, (s) => -s.matches], reach: 'first60', need: (s) => s.first60 > 0, value: (s) => cnt(s.first60, 'гол в первую минуту', 'гола в первую минуту', 'голов в первую минуту') })
  award({ key: 'opener', ...AWARDS.opener, pool: all, by: [(s) => s.opener, (s) => -s.matches], reach: 'opener', need: (s) => s.opener > 0, value: (s) => `открыл счёт ${cnt(s.opener, 'раз', 'раза', 'раз')}` })
  award({ key: 'doubles', ...AWARDS.doubles, pool: all, by: [(s) => s.doubles, (s) => s.hattricks], reach: 'doubles', need: (s) => s.doubles > 0, value: (s) => cnt(s.doubles, 'дубль', 'дубля', 'дублей') })
  award({ key: 'hattrick', ...AWARDS.hattrick, pool: all, by: [(s) => s.hattricks], reach: 'hattricks', need: (s) => s.hattricks > 0, value: (s) => cnt(s.hattricks, 'хет-трик', 'хет-трика', 'хет-триков') })
  award({ key: 'finisher', ...AWARDS.finisher, pool: all, by: [(s) => s.padding, (s) => -s.matches], reach: 'padding', need: (s) => s.padding > 0, value: (s) => cnt(s.padding, 'гол при ведущей команде', 'гола при ведущей команде', 'голов при ведущей команде') })
  award({ key: 'icebreaker', ...AWARDS.icebreaker, pool: all, by: [(s) => s.goahead, (s) => -s.matches], reach: 'goahead', need: (s) => s.goahead > 0, value: (s) => `${cnt(s.goahead, 'раз', 'раза', 'раз')} вывел вперёд` })
  award({ key: 'altruist', ...AWARDS.altruist, pool: regular, by: [(s) => s.assists - s.goals, (s) => s.assists], need: (s) => s.assists > s.goals, value: (s) => `${cnt(s.assists, 'передача', 'передачи', 'передач')} и ${goalsW(s.goals)}` })
  award({ key: 'first_violin', ...AWARDS.first_violin, pool: regular, by: [(s) => (s.goals + s.assists) / Math.max(1, s.teamGoals)], need: (s) => s.goals + s.assists > 0, value: (s) => `участвовал в ${pct((s.goals + s.assists) / Math.max(1, s.teamGoals))} голов команды` })

  // --- шуточные: командные истории
  award({ key: 'comeback', ...AWARDS.comeback, pool: all, by: [(s) => s.comeback, (s) => ga(s, 'comeback'), (s) => dl(s, 'comeback')], need: (s) => s.comeback > 0, value: (s) => `${cnt(s.comeback, 'раз', 'раза', 'раз')} уступали и не проиграли` })
  award({ key: 'blown', ...AWARDS.blown, pool: all, by: [(s) => s.blown, (s) => -ga(s, 'blown'), (s) => -dl(s, 'blown')], need: (s) => s.blown > 0, value: (s) => `${cnt(s.blown, 'раз', 'раза', 'раз')} вели и не выиграли` })
  award({ key: 'notary', ...AWARDS.notary, pool: all, by: [(s) => s.dr, (s) => s.dr / s.matches, (s) => ga(s, 'dr')], need: (s) => s.dr > 0, value: (s) => `${cnt(s.dr, 'ничья', 'ничьи', 'ничьих')} из ${s.matches}` })
  award({ key: 'boredom', ...AWARDS.boredom, pool: all, by: [(s) => s.nil, (s) => s.nil / s.matches, (s) => -dl(s, 'nil')], need: (s) => s.nil > 0, value: (s) => `${matchesW(s.nil)} 0:0` })
  award({ key: 'underdog', ...AWARDS.underdog, pool: all, by: [(s) => s.underdog, (s) => ga(s, 'underdog'), (s) => dl(s, 'underdog')], need: (s) => s.underdog > 0, value: (s) => cnt(s.underdog, 'победа при шансах ниже 30%', 'победы при шансах ниже 30%', 'побед при шансах ниже 30%') })
  award({ key: 'terminator', ...AWARDS.terminator, pool: all, by: [(s) => s.terminator, (s) => ga(s, 'terminator'), (s) => dl(s, 'terminator')], need: (s) => s.terminator > 0, value: (s) => cnt(s.terminator, 'победа во втором матче подряд', 'победы во втором матче подряд', 'побед во втором матче подряд') })
  award({ key: 'exhausted', ...AWARDS.exhausted, pool: all, by: [(s) => s.tiredLoss, (s) => -ga(s, 'tiredLoss'), (s) => -dl(s, 'tiredLoss')], need: (s) => s.tiredLoss > 0, value: (s) => cnt(s.tiredLoss, 'поражение во втором матче подряд', 'поражения во втором матче подряд', 'поражений во втором матче подряд') })
  award({ key: 'streak', ...AWARDS.streak, pool: all, by: [(s) => s.streak, (s) => s.streakGA], need: (s) => s.streak > 1, value: (s) => cnt(s.streak, 'победа подряд', 'победы подряд', 'побед подряд') })
  award({ key: 'punchbag', ...AWARDS.punchbag, pool: all, by: [(s) => s.l, (s) => -ga(s, 'l'), (s) => -dl(s, 'l')], need: (s) => s.l > 0, value: (s) => `${cnt(s.l, 'поражение', 'поражения', 'поражений')} из ${s.matches}` })
  award({ key: 'starving', ...AWARDS.starving, pool: regular, by: [(s) => s.scoreless / s.matches, (s) => s.scoreless], need: (s) => s.scoreless > 0, value: (s) => `в ${s.scoreless} из ${s.matches} матчей команда не забила` })
  award({ key: 'sleepy', ...AWARDS.sleepy, pool: all.filter((s) => s.openers >= 4), by: [(s) => -s.openerPts, (s) => s.openers], value: (s) => `${cnt(s.openerPts, 'очко', 'очка', 'очков')} в ${s.openers} первых матчах` })
  award({ key: 'battery', ...AWARDS.battery, pool: regular.filter((s) => s.lastM >= 8 && s.restM > 0), by: [(s) => s.restPts / s.restM - s.lastPts / s.lastM], need: (s) => s.restPts / s.restM > s.lastPts / s.lastM, value: (s) => `${n2(s.lastPts / s.lastM)} очка за матч в последнем круге против ${n2(s.restPts / s.restM)} до него` })

  // --- шуточные: турниры
  award({ key: 'month_champion', ...AWARDS.month_champion, pool: all, by: [(s) => s.titles, (s) => s.mvp, (s) => ga(s, 'titles')], need: (s) => s.titles > 0, value: (s) => `${cnt(s.titles, 'титул', 'титула', 'титулов')}${s.mvp ? ` и ${s.mvp} MVP` : ''}` })
  award({ key: 'eternal_second', ...AWARDS.eternal_second, pool: all, by: [(s) => s.second, (s) => s.second / s.tourn, (s) => ga(s, 'second')], need: (s) => s.second > 0, value: (s) => `${cnt(s.second, 'второе место', 'вторых места', 'вторых мест')} из ${s.tourn}` })
  award({ key: 'wooden_spoon', ...AWARDS.wooden_spoon, pool: all, by: [(s) => s.last, (s) => -ga(s, 'last'), (s) => -dl(s, 'last')], need: (s) => s.last > 0, value: (s) => `${cnt(s.last, 'последнее место', 'последних места', 'последних мест')} из ${s.tourn}` })

  // --- шуточные: вратари
  award({ key: 'sieve', ...AWARDS.sieve, pool: gkPool, by: [gkRate, (s) => s.gkConc], value: (s) => `${n2(gkRate(s))} пропущенного за матч в воротах` })
  award({ key: 'dry', ...AWARDS.dry, pool: all, by: [(s) => s.cleanRun, (s) => s.gkClean], reach: 'cleanRun', need: (s) => s.cleanRun > 1, value: (s) => cnt(s.cleanRun, 'сухой матч подряд', 'сухих матча подряд', 'сухих матчей подряд') })
  award({ key: 'gk_scorer', ...AWARDS.gk_scorer, pool: all, by: [(s) => s.gkGA], reach: 'gkGA', need: (s) => s.gkGA > 0, value: (s) => `гол+пас из ворот: ${s.gkGA}` })
  award({ key: 'keeper_for_day', ...AWARDS.keeper_for_day, pool: all, by: [(s) => s.gkDay], reach: 'gkDay', need: (s) => s.gkDay > 0, value: (s) => `${matchesW(s.gkDay)} в воротах` })

  // --- шуточные: антинаграды
  award({ key: 'ghost', ...AWARDS.ghost, pool: field(regular), by: [(s) => s.noGA / s.matches, (s) => s.noGA], value: (s) => `${s.noGA} из ${matchesW(s.matches)} без гола и передачи` })
  award({ key: 'invisible', ...AWARDS.invisible, pool: field(all), by: [(s) => s.dryRun], value: (s) => `${matchesW(s.dryRun)} подряд без гола и передачи` })
  award({ key: 'passenger', ...AWARDS.passenger, pool: field(regular).filter((s) => (s.goals + s.assists) / s.matches <= 0.15), by: [ppm], value: (s) => `${n2(ppm(s))} очка за матч у команды при ${gaW(s.goals, s.assists)}` })
  award({ key: 'rocket_down', ...AWARDS.rocket_down, pool: all.filter((s) => s.matches >= 10), by: [(s) => -s.delta], need: (s) => s.delta < 0, value: (s) => `${signed(s.delta)} к рейтингу` })
  award({ key: 'lost_newbie', ...AWARDS.lost_newbie, pool: all.filter((s) => s.newbie), by: [(s) => -s.delta], need: (s) => s.delta < 0, value: (s) => `${signed(s.delta)} к рейтингу` })
  award({ key: 'butcher', ...AWARDS.butcher, pool: all, by: [(s) => s.cards, (s) => -s.matches], reach: 'cards', need: (s) => s.cards > 0, value: (s) => cnt(s.cards, 'карточка', 'карточки', 'карточек') })
  award({ key: 'rollercoaster', ...AWARDS.rollercoaster, pool: regular, by: [(s) => s.absDelta / s.matches], value: (s) => `рейтинг скачет на ±${n2(s.absDelta / s.matches)} за матч` })

  // --- шуточные: по шансам
  award({ key: 'lucky', ...AWARDS.lucky, pool: regular, by: [(s) => s.real - s.xp], need: (s) => s.real > s.xp, value: (s) => `${cnt(s.real, 'очко', 'очка', 'очков')} при ожидаемых ${n1(s.xp)}` })
  award({ key: 'cursed', ...AWARDS.cursed, pool: regular, by: [(s) => s.xp - s.real], need: (s) => s.xp > s.real, value: (s) => `${cnt(s.real, 'очко', 'очка', 'очков')} при ожидаемых ${n1(s.xp)}` })
  award({ key: 'sensation', ...AWARDS.sensation, pool: regular, by: [(s) => s.surprise / s.matches], value: (s) => `неожиданность ${n2(s.surprise / s.matches)} за матч` })
  award({ key: 'robot', ...AWARDS.robot, pool: regular, by: [(s) => -s.surprise / s.matches], value: (s) => `неожиданность ${n2(s.surprise / s.matches)} за матч` })
  award({ key: 'miracle', ...AWARDS.miracle, pool: all, by: [(s) => s.miracle, (s) => ga(s, 'miracle'), (s) => dl(s, 'miracle')], need: (s) => s.miracle > 0, value: (s) => cnt(s.miracle, 'победа при шансах ниже 15%', 'победы при шансах ниже 15%', 'побед при шансах ниже 15%') })
  award({ key: 'blown_sure', ...AWARDS.blown_sure, pool: all, by: [(s) => s.blownSure, (s) => -ga(s, 'blownSure'), (s) => -dl(s, 'blownSure')], need: (s) => s.blownSure > 0, value: (s) => `не выиграли при шансах 85%+: ${cnt(s.blownSure, 'раз', 'раза', 'раз')}` })
  award({ key: 'always_ahead', ...AWARDS.always_ahead, pool: all.filter((s) => s.tm >= 15), by: [(s) => s.leadT / s.tLen], value: (s) => `команда вела ${pct(s.leadT / s.tLen)} времени` })
  award({ key: 'always_behind', ...AWARDS.always_behind, pool: all.filter((s) => s.tm >= 15), by: [(s) => s.trailT / s.tLen], value: (s) => `команда уступала ${pct(s.trailT / s.tLen)} времени` })

  // --- шуточные: дни, пары, соперники
  const dayList = [...days].map(([k, v]) => ({ pid: k.split(':')[0]!, tid: k.split(':')[1]!, ...v }))
  const tName = (id: string) => NOV.find((t) => t.id === id)?.name ?? ''
  const bestDay = [...dayList].sort((a, b) => b.ga - a.ga || a.at - b.at)
  if (bestDay[0] && bestDay[0].ga > 0)
    out.push({
      award: 'best_day', ...AWARDS.best_day,
      player_id: bestDay[0].pid, partner_id: null, value: `гол+пас: ${bestDay[0].ga} — ${tName(bestDay[0].tid)}`,
      runners_up: bestDay.slice(1, 3).map((x) => ({ name: name(x.pid), value: `${x.ga} — ${tName(x.tid)}` })), note: null,
    })
  const blackDay = [...dayList].sort((a, b) => a.delta - b.delta || a.at - b.at)
  if (blackDay[0] && blackDay[0].delta < 0)
    out.push({
      award: 'black_day', ...AWARDS.black_day,
      player_id: blackDay[0].pid, partner_id: null, value: `${signed(blackDay[0].delta)} — ${tName(blackDay[0].tid)}`,
      runners_up: blackDay.slice(1, 3).map((x) => ({ name: name(x.pid), value: `${signed(x.delta)} — ${tName(x.tid)}` })), note: null,
    })
  pairAward(
    'nemesis',
    [...h2h].filter(([, x]) => x.w === 0 && x.n >= 8).map(([k, x]) => {
      const [a, b] = k.split('>') as [string, string]
      return { a, b, score: [x.n], value: `0 побед в ${x.n} встречах`, label: `${name(a)} против ${name(b)}` }
    }),
  )
  pairAward(
    'favorite_victim',
    [...victims].map(([k, v]) => {
      const [a, b] = k.split('>') as [string, string]
      const met = facedKeeper.get(k) ?? 1
      return { a, b, score: [v.n, -met, -v.at], value: `${goalsW(v.n)} за ${cnt(met, 'встречу', 'встречи', 'встреч')}`, label: `${name(a)} → ${name(b)}` }
    }),
  )

  return out
}
