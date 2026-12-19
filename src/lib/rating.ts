// Рейтинг игрока (OVR 50–99) по системе ELO: командная часть + личный вклад по позиции.
// Считается целиком из истории завершённых матчей — отдельно нигде не хранится.
import type { Match, MatchEvent, MatchGkChange, MatchGoalkeeper, MatchSub, Player, Position, RosterEntry, Tournament } from './types'

/** Роль, в которой игрок оценивается в конкретном матче */
export type MatchRole = 'GK' | 'DEF' | 'MID' | 'FWD'

export const RATING_START = 65
export const RATING_MIN = 50
export const RATING_MAX = 99
/** Сколько первых матчей рейтинг калибруется (меняется сильнее) */
export const CALIBRATION_MATCHES = 10
/**
 * Во сколько раз быстрее меняется рейтинг в первом матче (дальше множитель плавно спадает до 1).
 * Было 2,5: новичок в сильной команде за один турнир взлетал в топ на одних командных победах.
 */
const CALIBRATION_BOOST = 1.75

/** Разница рейтингов, при которой фаворит побеждает в ~91% случаев (аналог 400 в классическом ELO) */
const SCALE = 20
/** Сдвиг за командный результат: победа над равным ≈ +K/2 */
const K_TEAM = 1.2
/** Множитель личного вклада */
const K_PERSONAL = 0.5
/** Во сколько раз голы и передачи весят больше базовых весов позиции (подравнивает личное и командное) */
const ATTACK_BOOST = 2
/** Предел изменения за матч у откалиброванного игрока */
const MAX_DELTA = 2.5

/**
 * Сейвы вратаря (тестово): удары соперника в створ минус его голы. Считаются с турниров, созданных
 * не раньше этой даты (раньше гол не засчитывался ударом в створ, статистика неполная), и только в матчах,
 * где судья отмечал удары (ударов больше, чем голов) — иначе «0 сейвов» значило бы «не считали».
 */
export const SAVES_FROM = '2026-12-14'
/** Сколько стоит каждый сейв сверх ожидаемого (средняя доля отражённых ударов в лиге) — для сравнения, пропущенный гол 0,6 */
const SAVE_WEIGHT = 0.3
/** Априорная доля отражённых ударов в створ, пока своих данных мало (вес — 20 ударов) */
const SAVE_PCT_PRIOR = 0.55

const PENALTY = { yellow: -0.3, red: -1.0, own_goal: -0.6 }
/** Награды по итогам турнира: MVP, победа, «Премия Пушкаша» (лучший гол), «Волчья малина» (худший игрок) */
const BONUS = { mvp: 1.5, champion: 0.75, puskas: 0.5, razzie: -0.5 }
/** Какая доля суммы наград списывается со всех участников турнира: гасит рост среднего рейтинга, но не полностью */
const POOL_SHARE = 0.5

/** Как роль весит компоненты матча */
const ROLE: Record<MatchRole, { team: number; goal: number; assist: number; conceded: number; clean: number }> = {
  //       командный результат | гол | ассист | каждый пропущенный ниже среднего | сухой матч
  GK:  { team: 1.0, goal: 0.3, assist: 0.3, conceded: 0.6,  clean: 0.8 },
  DEF: { team: 1.0, goal: 0.5, assist: 0.5, conceded: 0.35, clean: 0.4 },
  MID: { team: 0.9, goal: 0.7, assist: 0.7, conceded: 0.15, clean: 0.15 },
  FWD: { team: 0.7, goal: 1.0, assist: 0.5, conceded: 0,    clean: 0 },
}

export interface RatingChange {
  match_id: string
  tournament_id: string
  opponent_team_id: string
  role: MatchRole
  before: number
  after: number
  delta: number
  /** составляющие изменения (до калибровочного множителя и ограничения) */
  team: number
  personal: number
  penalties: number
  result: 'W' | 'D' | 'L'
  goals_for: number
  goals_against: number
  goals: number
  assists: number
  /** средний рейтинг своего состава и соперника перед матчем */
  team_avg: number
  opp_avg: number
  calibration: number
  /** доля матча в воротах (0–1) и пропущено за это время */
  gk_share: number
  gk_conceded: number
  /** сейвы и удары в створ за свой отрезок в воротах; null — в этом матче сейвы не считались */
  gk_saves: number | null
  gk_shots_faced: number | null
  /** доля матча на поле, 0–1 (меньше 1 — были замены) */
  pitch_share: number
}

export interface TournamentBonus {
  tournament_id: string
  /** pool — доля участника в общем списании наград турнира (награды в сумме дают ноль) */
  kind: 'mvp' | 'champion' | 'puskas' | 'razzie' | 'pool'
  delta: number
}

export interface PlayerRating {
  player_id: string
  rating: number
  /** округлённое значение для показа */
  ovr: number
  matches: number
  provisional: boolean
  history: RatingChange[]
  bonuses: TournamentBonus[]
  /** рейтинг после каждого матча и бонуса, начиная со стартового — для графика */
  points: number[]
}

export interface RatingInput {
  players: Pick<Player, 'id' | 'position'>[]
  tournaments: (Pick<Tournament, 'id' | 'created_at' | 'mvp_player_id' | 'winner_team_id' | 'status' | 'match_minutes'> &
    Partial<Pick<Tournament, 'worst_player_id' | 'best_goal_event_id'>>)[]
  roster: Pick<RosterEntry, 'tournament_id' | 'tournament_team_id' | 'player_id'>[]
  matches: Match[]
  events: MatchEvent[]
  goalkeepers: MatchGoalkeeper[]
  /** замены вратаря по ходу матча */
  gkChanges?: MatchGkChange[]
  /** кто начал матч на скамейке и замены полевых (миграция 018) */
  bench?: { match_id: string; player_id: string }[]
  subs?: MatchSub[]
  absences: { match_id: string; player_id: string }[]
  /** командная статистика матча (миграции 027, 029) — для сейвов */
  teamStats?: { match_id: string; team_id: string; shots: number; shots_on_target: number }[]
}

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x))
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : RATING_START)

/** Роль игрока в поле по его позиции (вратарь в поле считается защитником). */
export function fieldRole(position: Position | null): MatchRole {
  if (position === 'FWD' || position === 'DEF') return position
  if (position === 'GK') return 'DEF'
  return 'MID' // MID, UNI в поле и позиция не указана
}

export interface KeeperSpell {
  /** доля матча в воротах, 0–1 */
  share: number
  /** пропущено, пока стоял в воротах */
  conceded: number
}

/**
 * Кто сколько простоял в воротах команды и сколько пропустил за это время.
 * Стартовый вратарь — с 0-й секунды, дальше каждая замена. Гол засчитывается тому, кто стоял в воротах
 * на секунде гола; если время неизвестно — по порядку записи. Та же логика, что в статистике (миграция 013).
 */
export function keeperSpells(
  m: Pick<Match, 'id' | 'timer_left'>,
  teamId: string,
  matchSeconds: number,
  starter: string | null,
  changes: MatchGkChange[],
  events: MatchEvent[],
): Map<string, KeeperSpell> {
  const starts = [
    ...(starter ? [{ player: starter, sec: 0 as number | null, at: '' }] : []),
    ...changes
      .filter((c) => c.match_id === m.id && c.team_id === teamId)
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .map((c) => ({ player: c.player_id, sec: c.match_second, at: c.created_at })),
  ]
  const len = m.timer_left == null ? null : matchSeconds - m.timer_left
  const conceded = events.filter((e) => (e.type === 'goal' || e.type === 'own_goal') && e.team_id !== teamId)
  const out = new Map<string, KeeperSpell>()
  starts.forEach((s, i) => {
    const next = starts[i + 1]
    const bySeconds = s.sec != null && (!next || next.sec != null)
    const inSpell = (e: MatchEvent) =>
      e.match_second != null && bySeconds
        ? e.match_second >= s.sec! && (!next || e.match_second < next.sec!)
        : e.created_at >= s.at && (!next || e.created_at < next.at)
    // время неизвестно (не было таймера) — делим матч поровну между отрезками
    const share =
      len && len > 0 && bySeconds ? Math.max(0, ((next ? next.sec! : len) - s.sec!) / len) : 1 / starts.length
    const prev = out.get(s.player) ?? { share: 0, conceded: 0 }
    out.set(s.player, { share: Math.min(1, prev.share + share), conceded: prev.conceded + conceded.filter(inSpell).length })
  })
  return out
}

export interface PitchTime {
  /** доля матча на поле, 0–1 */
  share: number
  /** пропущено командой, пока игрок был на поле */
  conceded: number
}

/**
 * Кто сколько был на поле и сколько команда пропустила за это время.
 * Стартуют все игравшие, кроме запасных; дальше — замены по порядку записи.
 * Время замены — по таймеру; если его нет, замены считаются равномерно распределёнными по матчу,
 * а голы относятся к отрезку по порядку записи (как у вратарей).
 */
export function pitchTimes(
  m: Pick<Match, 'id' | 'timer_left'>,
  teamId: string,
  matchSeconds: number,
  lineup: string[],
  bench: Set<string>,
  subs: MatchSub[],
  events: MatchEvent[],
): Map<string, PitchTime> {
  const list = subs.filter((s) => s.match_id === m.id && s.team_id === teamId).sort((a, b) => a.created_at.localeCompare(b.created_at))
  const len = m.timer_left == null ? null : matchSeconds - m.timer_left
  const timed = len != null && len > 0 && list.every((s) => s.match_second != null)
  const total = timed ? len! : 1
  // границы отрезков: начало, каждая замена, конец
  const cuts = list.map((s, i) => (timed ? Math.min(s.match_second!, total) : (i + 1) / (list.length + 1)))
  const against = events.filter((e) => (e.type === 'goal' || e.type === 'own_goal') && e.team_id !== teamId)
  const segmentOf = (e: MatchEvent) =>
    timed && e.match_second != null
      ? list.filter((s) => s.match_second! <= e.match_second!).length
      : list.filter((s) => s.created_at <= e.created_at).length

  const on = new Set(lineup.filter((p) => !bench.has(p)))
  const out = new Map<string, PitchTime>(lineup.map((p) => [p, { share: 0, conceded: 0 }]))
  for (let i = 0; i <= list.length; i++) {
    const from = i === 0 ? 0 : cuts[i - 1]!
    const to = i === list.length ? total : cuts[i]!
    const goals = against.filter((e) => segmentOf(e) === i).length
    for (const p of on) {
      const pt = out.get(p) ?? { share: 0, conceded: 0 }
      out.set(p, { share: pt.share + Math.max(0, to - from) / total, conceded: pt.conceded + goals })
    }
    const s = list[i]
    if (s) {
      on.delete(s.player_out)
      on.add(s.player_in)
    }
  }
  for (const [p, pt] of out) out.set(p, { ...pt, share: Math.min(1, pt.share) })
  return out
}

export function computeRatings(input: RatingInput): Map<string, PlayerRating> {
  const out = new Map<string, PlayerRating>()
  const get = (id: string) => {
    let r = out.get(id)
    if (!r) out.set(id, (r = { player_id: id, rating: RATING_START, ovr: RATING_START, matches: 0, provisional: true, history: [], bonuses: [], points: [RATING_START] }))
    return r
  }
  const position = new Map(input.players.map((p) => [p.id, p.position]))
  input.players.forEach((p) => get(p.id))

  const tOrder = [...input.tournaments].sort((a, b) => a.created_at.localeCompare(b.created_at))
  const absent = new Set(input.absences.map((a) => `${a.match_id}:${a.player_id}`))
  const keeper = new Map(input.goalkeepers.map((g) => [`${g.match_id}:${g.team_id}`, g.player_id]))
  const gkChanges = input.gkChanges ?? []
  const subs = input.subs ?? []
  const bench = new Set((input.bench ?? []).map((b) => `${b.match_id}:${b.player_id}`))
  const subbed = new Set(subs.map((s) => s.match_id))
  const eventsBy = new Map<string, MatchEvent[]>()
  input.events.forEach((e) => eventsBy.set(e.match_id, [...(eventsBy.get(e.match_id) ?? []), e]))
  const statsOf = new Map((input.teamStats ?? []).map((s) => [`${s.match_id}:${s.team_id}`, s]))
  // средняя доля отражённых ударов в створ по лиге (с априорными 20 ударами)
  let savedSum = SAVE_PCT_PRIOR * 20
  let facedSum = 20

  // Средние уровни накапливаются по ходу истории, всё — в пересчёте на минуту игры,
  // чтобы матчи по 5 и по 10 минут сравнивались честно:
  // сколько пропускает команда (априори 1 за 10 минут) и как часто играет на ноль (априори в 30% матчей)
  let gaSum = 1 * 4
  let gaMinutes = 10 * 4
  let cleanSum = 0.3 * 4
  let teamMatches = 4
  // сколько голов и передач приходится на игрока каждой роли (априори 0,2 гола и 0,14 передачи за 10 минут):
  // от нападающего ждут голов как от среднего нападающего, от защитника — как от среднего защитника
  const rates = {} as Record<MatchRole, { goals: number; assists: number; minutes: number }>
  for (const r of Object.keys(ROLE) as MatchRole[]) rates[r] = { goals: 0.2 * 10, assists: 0.14 * 10, minutes: 10 * 10 }
  const expAttack = (r: MatchRole, w: (typeof ROLE)[MatchRole], minutes: number) =>
    ((w.goal * rates[r].goals + w.assist * rates[r].assists) / rates[r].minutes) * minutes
  const played: [MatchRole, number, number, number][] = []

  for (const t of tOrder) {
    const matches = input.matches
      .filter((m) => m.tournament_id === t.id && m.status === 'finished' && m.home_score != null && m.away_score != null)
      .sort((a, b) => a.circle - b.circle || a.matchday - b.matchday || a.position - b.position)
    const rosterOf = (teamId: string) =>
      input.roster.filter((r) => r.tournament_team_id === teamId).map((r) => r.player_id)

    for (const m of matches) {
      const evs = eventsBy.get(m.id) ?? []
      const sides = [
        { team: m.home_team_id, gf: m.home_score!, ga: m.away_score! },
        { team: m.away_team_id, gf: m.away_score!, ga: m.home_score! },
      ].map((s) => {
        const squad = rosterOf(s.team).filter((p) => !absent.has(`${m.id}:${p}`))
        // без запасных и замен все игравшие — весь матч на поле (так было до миграции 018)
        const hasSubs = subbed.has(m.id) || squad.some((p) => bench.has(`${m.id}:${p}`))
        const time = hasSubs
          ? pitchTimes(m, s.team, t.match_minutes * 60, squad, new Set(squad.filter((p) => bench.has(`${m.id}:${p}`))), subs, evs)
          : null
        const share = (p: string) => (time ? time.get(p)?.share ?? 0 : 1)
        return { ...s, time, share, lineup: squad.filter((p) => share(p) > 0) }
      })
      // сила состава — средний рейтинг с весом по времени на поле (без замен — обычное среднее)
      const avgOf = (s: (typeof sides)[number]) => {
        if (!s.time) return avg(s.lineup.map((id) => get(id).rating))
        const w = s.lineup.reduce((sum, id) => sum + s.share(id), 0)
        return w > 0 ? s.lineup.reduce((sum, id) => sum + get(id).rating * s.share(id), 0) / w : RATING_START
      }
      const avgs = sides.map(avgOf)
      // сейвы: удары соперника в створ минус его голы (не автоголы); только если судья вёл удары в этом матче
      const st = sides.map((s) => statsOf.get(`${m.id}:${s.team}`))
      const realGoals = sides.map((s) => evs.filter((e) => e.type === 'goal' && e.team_id === s.team).length)
      const savesTracked =
        t.created_at >= SAVES_FROM && st[0] != null && st[1] != null && st[0].shots + st[1].shots > realGoals[0] + realGoals[1]
      const savePct = savedSum / facedSum
      /** удары в створ и сейвы против команды стороны i */
      const facedBy = (i: number) => {
        const shots = st[1 - i]?.shots_on_target ?? 0
        return { shots, saves: Math.max(0, shots - realGoals[1 - i]) }
      }
      const minutes = t.match_minutes ?? 10
      const baselineGA = (gaSum / gaMinutes) * minutes
      const pClean = cleanSum / teamMatches
      played.length = 0

      const updates: [string, number, RatingChange][] = []
      sides.forEach((s, i) => {
        const teamAvg = avgs[i]
        const oppAvg = avgs[1 - i]
        const expected = 1 / (1 + Math.pow(10, (oppAvg - teamAvg) / SCALE))
        const score = s.gf > s.ga ? 1 : s.gf === s.ga ? 0.5 : 0
        const gd = Math.abs(s.gf - s.ga)
        const gdMult = 1 + 0.15 * Math.max(0, Math.min(gd, 5) - 1)
        const teamBase = K_TEAM * (score - expected) * gdMult
        const spells = keeperSpells(m, s.team, t.match_minutes * 60, keeper.get(`${m.id}:${s.team}`) ?? null, gkChanges, evs)
        // удары по времени не отмечены — делим сейвы между вратарями по времени в воротах
        const faced = facedBy(i)
        const spellTotal = [...spells.values()].reduce((sum, x) => sum + x.share, 0)

        for (const pid of s.lineup) {
          const pr = get(pid)
          // p — доля матча на поле (меньше 1 — были замены); в воротах — долю матча f, в поле — p − f;
          // веса ролей смешиваются пропорционально времени, командная часть и ожидания масштабируются на p
          const p = s.share(pid)
          const spell = spells.get(pid)
          const f = Math.min(spell?.share ?? 0, p)
          const fRel = f / p
          const field = ROLE[fieldRole(position.get(pid) ?? null)]
          const gkw = ROLE.GK
          const mix = (k: 'team' | 'goal' | 'assist') => fRel * gkw[k] + (1 - fRel) * field[k]
          const role: MatchRole = fRel >= 0.5 ? 'GK' : fieldRole(position.get(pid) ?? null)
          const goals = evs.filter((e) => e.type === 'goal' && e.player_id === pid).length
          const assists = evs.filter((e) => e.type === 'goal' && e.assist_player_id === pid).length
          const own = evs.filter((e) => e.type === 'own_goal' && e.player_id === pid).length
          const yellow = evs.filter((e) => e.type === 'yellow' && e.player_id === pid).length
          const red = evs.filter((e) => e.type === 'red' && e.player_id === pid).length

          // личный вклад: голы/ассисты и оборона относительно среднего уровня,
          // против более сильного соперника (относительно себя) стоит дороже
          const attack = ATTACK_BOOST * (mix('goal') * goals + mix('assist') * assists)
          // оборона в поле — по пропущенным командой; в воротах — по пропущенным за свой отрезок
          // сухой матч — относительно того, как часто команды вообще играют на ноль: иначе рейтинг всех растёт
          const gkConceded = spell?.conceded ?? 0
          let fieldDefense: number
          if (p >= 1) fieldDefense = (1 - f) * (field.conceded * (baselineGA - s.ga) + field.clean * ((s.ga === 0 ? 1 : 0) - pClean))
          else {
            // был на поле часть матча: пропущенные за своё время в поле (вне ворот), сухой — если отыграл в поле хотя бы полматча
            const fieldShare = p - f
            const gaField = Math.max(0, (s.time?.get(pid)?.conceded ?? 0) - gkConceded)
            fieldDefense =
              field.conceded * (fieldShare * baselineGA - gaField) +
              (fieldShare >= 0.5 ? field.clean * fieldShare * ((gaField === 0 ? 1 : 0) - pClean) : 0)
          }
          const gkPart = savesTracked && f > 0 && spellTotal > 0 ? (spell?.share ?? 0) / spellTotal : 0
          const gkSaves = savesTracked && f > 0 ? faced.saves * gkPart : null
          const gkFaced = savesTracked && f > 0 ? faced.shots * gkPart : null
          const gkDefense =
            f > 0
              ? gkw.conceded * (f * baselineGA - gkConceded) +
                (f >= 0.5 ? gkw.clean * f * ((gkConceded === 0 ? 1 : 0) - pClean) : 0) +
                (gkSaves != null ? SAVE_WEIGHT * (gkSaves - savePct * gkFaced!) : 0)
              : 0
          const defense = fieldDefense + gkDefense
          // ожидаемый вклад — средние голы и передачи игрока той же роли за матч такой длины
          const fr = fieldRole(position.get(pid) ?? null)
          const expectedAttack = ATTACK_BOOST * ((p - f) * expAttack(fr, field, minutes) + f * expAttack('GK', gkw, minutes))
          played.push([role, goals, assists, minutes * p])
          const oppFactor = clamp(Math.pow(10, (oppAvg - pr.rating) / (2 * SCALE)), 0.6, 1.6)
          const personal = K_PERSONAL * (attack - expectedAttack + defense) * (attack - expectedAttack + defense > 0 ? oppFactor : 1 / oppFactor)
          const team = teamBase * mix('team') * p
          const penalties = PENALTY.yellow * yellow + PENALTY.red * red + PENALTY.own_goal * own

          const calibration = pr.matches < CALIBRATION_MATCHES ? 1 + (CALIBRATION_BOOST - 1) * (1 - pr.matches / CALIBRATION_MATCHES) : 1
          const raw = clamp(team + personal + penalties, -MAX_DELTA, MAX_DELTA) * calibration
          updates.push([pid, raw, {
            match_id: m.id, tournament_id: t.id, opponent_team_id: sides[1 - i].team, role,
            before: pr.rating, after: pr.rating, delta: 0,
            team, personal, penalties,
            result: score === 1 ? 'W' : score === 0.5 ? 'D' : 'L',
            goals_for: s.gf, goals_against: s.ga, goals, assists,
            team_avg: teamAvg, opp_avg: oppAvg, calibration,
            gk_share: f, gk_conceded: gkConceded, gk_saves: gkSaves, gk_shots_faced: gkFaced, pitch_share: p,
          }])
        }
      })
      // применяем одновременно, чтобы порядок игроков не влиял на ожидания
      for (const [pid, raw, ch] of updates) {
        const pr = get(pid)
        const next = clamp(pr.rating + raw, RATING_MIN, RATING_MAX)
        ch.after = next
        ch.delta = next - pr.rating
        pr.rating = next
        pr.matches++
        pr.history.push(ch)
        pr.points.push(next)
      }
      gaSum += sides[0].ga + sides[1].ga
      gaMinutes += 2 * minutes
      cleanSum += (sides[0].ga === 0 ? 1 : 0) + (sides[1].ga === 0 ? 1 : 0)
      teamMatches += 2
      if (savesTracked) for (const i of [0, 1]) {
        savedSum += facedBy(i).saves
        facedSum += facedBy(i).shots
      }
      for (const [r, g, a, min] of played) {
        rates[r].goals += g
        rates[r].assists += a
        rates[r].minutes += min
      }
    }

    if (t.status === 'finished') {
      const bonus = (pid: string, kind: keyof typeof BONUS) => {
        const pr = get(pid)
        const next = clamp(pr.rating + BONUS[kind], RATING_MIN, RATING_MAX)
        pr.bonuses.push({ tournament_id: t.id, kind, delta: next - pr.rating })
        pr.rating = next
        pr.points.push(next)
      }
      if (t.winner_team_id) input.roster.filter((r) => r.tournament_team_id === t.winner_team_id).forEach((r) => bonus(r.player_id, 'champion'))
      if (t.mvp_player_id) bonus(t.mvp_player_id, 'mvp')
      const puskas = t.best_goal_event_id ? input.events.find((e) => e.id === t.best_goal_event_id)?.player_id : null
      if (puskas) bonus(puskas, 'puskas')
      if (t.worst_player_id) bonus(t.worst_player_id, 'razzie')
      // часть суммы наград поровну списывается со всех участников турнира,
      // иначе каждый турнир добавляет в систему ~5 очков и средний рейтинг быстро ползёт вверх
      const given = [...out.values()].flatMap((r) => r.bonuses.filter((b) => b.tournament_id === t.id)).reduce((s, b) => s + b.delta, 0)
      const field = [...new Set(input.roster.filter((r) => r.tournament_id === t.id).map((r) => r.player_id))].filter((pid) =>
        get(pid).history.some((h) => h.tournament_id === t.id),
      )
      if (given !== 0 && field.length) {
        const share = (-given * POOL_SHARE) / field.length
        for (const pid of field) {
          const pr = get(pid)
          const next = clamp(pr.rating + share, RATING_MIN, RATING_MAX)
          pr.bonuses.push({ tournament_id: t.id, kind: 'pool', delta: next - pr.rating })
          pr.rating = next
          pr.points.push(next)
        }
      }
    }
  }

  for (const r of out.values()) {
    r.ovr = Math.round(r.rating)
    r.provisional = r.matches < CALIBRATION_MATCHES
  }
  return out
}
