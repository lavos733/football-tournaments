// Мини-приложение на один телефон: турнир без сервера. Всё хранится в localStorage,
// после турнира файл переносится в базу бота скриптом scripts/import-lite.mjs.
// Расписание, таблица и автоматическая статистика повторяют правила бота (миграции 021, 029, 030, src/lib/standings.ts).
'use strict'
const KEY = 'ft-lite'
const COLORS = [['Красные', '#e53935'], ['Синие', '#1e88e5'], ['Жёлтые', '#fdd835'], ['Белые', '#f5f5f5'], ['Зелёные', '#43a047'], ['Чёрные', '#212121'], ['Оранжевые', '#fb8c00']]
const STATS = [['shots', 'Удары'], ['shots_on_target', 'В створ'], ['shots_blocked', 'Заблокировано'], ['shots_woodwork', 'В каркас'], ['corners', 'Угловые'], ['fouls', 'Фолы']]
/** эти удары считаются и в общем числе ударов */
const ALSO_SHOT = new Set(['shots_on_target', 'shots_blocked', 'shots_woodwork'])

const $ = (id) => document.getElementById(id)
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const uuid = () => {
  if (crypto.randomUUID) return crypto.randomUUID()
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6] & 15) | 64
  b[8] = (b[8] & 63) | 128
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}
const now = () => new Date().toISOString()

function fresh() {
  const d = new Date()
  const date = `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}`
  return {
    v: 1, id: uuid(), name: `Чемпион двора ${date}`, created_at: now(), minutes: 5, rounds: 5, stage: 'setup',
    teams: COLORS.slice(0, 3).map(([name, color]) => ({ id: uuid(), name, color })),
    roster: {}, newPlayers: [], matches: [], events: [], mvp: null,
  }
}
function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY))
    if (s && s.v === 1) return s
  } catch { /* повреждённые данные — начинаем заново */ }
  return fresh()
}
let S = load()
let view = S.stage === 'setup' ? 'setup' : 'matches'
let openId = null

function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(S))
  } catch {
    toast('Не удалось сохранить! Скачайте файл турнира')
  }
}
let toastTimer
function toast(t) {
  $('toast').textContent = t
  $('toast').classList.add('on')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => $('toast').classList.remove('on'), 2500)
}

// ---- данные
const players = () => [...window.PLAYERS, ...S.newPlayers]
const player = (id) => players().find((p) => p.id === id)
const pname = (id) => (id ? player(id)?.name ?? '?' : 'Автор неизвестен')
const team = (id) => S.teams.find((t) => t.id === id)
const squad = (teamId) => players().filter((p) => S.roster[p.id] === teamId)
const match = (id) => S.matches.find((m) => m.id === id)
const eventsOf = (id) => S.events.filter((e) => e.match_id === id)
const ordered = () => [...S.matches].sort((a, b) => a.matchday - b.matchday || a.position - b.position)
const dot = (t) => `<span class="dot" style="background:${esc(t.color)}"></span>`
const label = (p) => `${p.num != null ? `№${p.num} ` : ''}${esc(p.name)}`
const score = (m) => {
  const n = (t) => eventsOf(m.id).filter((e) => (e.type === 'goal' || e.type === 'own_goal') && e.team_id === t).length
  return [n(m.home), n(m.away)]
}
const total = () => S.minutes * 60
const left = (m) => (m.left == null ? total() : m.since ? Math.max(0, m.left - Math.floor((Date.now() - new Date(m.since)) / 1000)) : m.left)
const second = (m) => total() - left(m)
const mmss = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

/** Расписание — тот же порядок, что составляет бот */
function schedule(ids, rounds) {
  const out = []
  const add = (circle, matchday, position, home, away) => out.push({
    id: uuid(), circle, matchday, position, home, away, status: 'scheduled', left: null, since: null, gk: {}, gkChanges: [],
    stats: { [home]: zero(), [away]: zero() },
  })
  if (ids.length === 4) {
    const H = [4, 1, 3, 2, 1, 3, 2, 3, 4, 1, 4, 2, 4, 1, 2, 3, 3, 1, 2, 3, 1, 4, 2, 4]
    const A = [3, 2, 1, 4, 4, 2, 1, 4, 2, 3, 1, 3, 3, 2, 4, 1, 2, 4, 1, 4, 3, 2, 3, 1]
    for (let k = 1; k <= rounds; k++) for (let r = 0; r < 3; r++) for (let i = 1; i <= 2; i++) {
      const x = ((k - 1) % 4) * 6 + r * 2 + i - 1
      add(k, (k - 1) * 3 + r + 1, i, ids[H[x] - 1], ids[A[x] - 1])
    }
    return out
  }
  const n = ids.length + (ids.length % 2)
  for (let k = 1; k <= rounds; k++) {
    let arr = ids.length < n ? [...ids, null] : [...ids]
    for (let r = 0; r <= n - 2; r++) {
      let ord = 0
      for (let i = 0; i < n / 2; i++) {
        const a = arr[i], b = arr[n - 1 - i]
        if (a == null || b == null) continue
        let [h, w] = i === 0 && r % 2 === 1 ? [b, a] : [a, b]
        if (k % 2 === 0) [h, w] = [w, h]
        add(k, (k - 1) * (n - 1) + r + 1, ++ord, h, w)
      }
      arr = [arr[0], arr[n - 1], ...arr.slice(1, n - 1)]
    }
  }
  return out
}
function zero() {
  return Object.fromEntries(STATS.map(([k]) => [k, 0]))
}

/** Очки → разница → личные встречи → забитые → название */
function standings() {
  const rows = new Map(S.teams.map((t) => [t.id, { t, p: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0, pts: 0 }]))
  const played = ordered().filter((m) => m.status === 'finished').map((m) => ({ m, s: score(m) }))
  for (const { m, s } of played) for (const [id, f, a] of [[m.home, s[0], s[1]], [m.away, s[1], s[0]]]) {
    const r = rows.get(id)
    r.p++; r.gf += f; r.ga += a
    if (f > a) { r.w++; r.pts += 3 } else if (f === a) { r.d++; r.pts++ } else r.l++
  }
  const gd = (r) => r.gf - r.ga
  const list = [...rows.values()].sort((a, b) => b.pts - a.pts || gd(b) - gd(a))
  const out = []
  for (let i = 0; i < list.length;) {
    let j = i + 1
    while (j < list.length && list[j].pts === list[i].pts && gd(list[j]) === gd(list[i])) j++
    const g = list.slice(i, j)
    const h2h = new Map(g.map((r) => [r.t.id, 0]))
    for (const { m, s } of played) {
      if (!h2h.has(m.home) || !h2h.has(m.away)) continue
      const [x, y] = s[0] > s[1] ? [3, 0] : s[0] < s[1] ? [0, 3] : [1, 1]
      h2h.set(m.home, h2h.get(m.home) + x)
      h2h.set(m.away, h2h.get(m.away) + y)
    }
    g.sort((a, b) => h2h.get(b.t.id) - h2h.get(a.t.id) || b.gf - a.gf || a.t.name.localeCompare(b.t.name, 'ru'))
    out.push(...g)
    i = j
  }
  return out
}
function scorers() {
  const m = new Map()
  const get = (id) => m.get(id) ?? m.set(id, { id, g: 0, a: 0 }).get(id)
  for (const e of S.events) if (e.type === 'goal') {
    if (e.player_id) get(e.player_id).g++
    if (e.assist_player_id) get(e.assist_player_id).a++
  }
  return [...m.values()].sort((x, y) => y.g + y.a - x.g - x.a || y.g - x.g || pname(x.id).localeCompare(pname(y.id), 'ru'))
}

// ---- изменения
function bump(m, t, k, d) {
  const s = m.stats[t]
  if (s[k] + d < 0) return
  s[k] += d
  if (ALSO_SHOT.has(k)) s.shots = Math.max(0, s.shots + d)
}
function autoStats(m, e, d) {
  const s = m.stats[e.team_id]
  const add = (k) => { s[k] = Math.max(0, s[k] + d) }
  if (e.type === 'goal') { add('shots'); add('shots_on_target') }
  if (e.type === 'yellow') add('fouls')
}
function addEvent(m, type, teamId, playerId, assistId = null, sec = second(m)) {
  const e = { id: uuid(), match_id: m.id, type, team_id: teamId, player_id: playerId, assist_player_id: assistId, match_second: sec, created_at: now() }
  S.events.push(e)
  autoStats(m, e, 1)
  const yellows = eventsOf(m.id).filter((x) => x.type === 'yellow' && x.player_id === playerId).length
  if (type === 'yellow' && yellows === 2) {
    S.events.push({ ...e, id: uuid(), type: 'red', created_at: now() })
    toast('Вторая жёлтая — записал и красную')
  }
}
function pause(m) {
  m.left = left(m)
  m.since = null
}

// ---- экраны
function render() {
  const nav = $('nav')
  nav.hidden = S.stage === 'setup'
  nav.innerHTML = `<div>${[['matches', 'Матчи'], ['table', 'Таблица'], ['file', 'Файл']].map(([v, t]) => `<button data-a="view" data-v="${v}" class="${view === v ? 'on' : ''}">${t}</button>`).join('')}</div>`
  $('app').innerHTML = { setup: vSetup, matches: vMatches, match: vMatch, table: vTable, file: vFile }[view]()
  showOffline()
  tick()
}

function vSetup() {
  const teamCards = S.teams.map((t) => {
    const sq = squad(t.id)
    const avg = sq.length ? (sq.reduce((s, p) => s + (p.r ?? 65), 0) / sq.length).toFixed(1).replace('.', ',') : '—'
    return `<div class="p"><span class="grow">${dot(t)}${esc(t.name)} <span class="muted">${sq.length} игр., рейтинг ${avg}</span></span></div>`
  }).join('')
  return `<h1>Новый турнир</h1><p class="muted" id="off"></p>
  <div class="card">
    <label>Название<input data-c="name" value="${esc(S.name)}"></label>
    <div class="row two"><label>Минут в матче<input data-c="minutes" type="number" inputmode="numeric" min="5" max="20" value="${S.minutes}"></label>
    <label>Кругов<input data-c="rounds" type="number" inputmode="numeric" min="1" max="7" value="${S.rounds}"></label></div>
    <div class="muted" style="margin-bottom:6px">Команды (от 2 до 4)</div>
    <div class="chips">${COLORS.map(([n, c]) => `<button data-a="team" data-c="${c}" data-n="${n}" class="${S.teams.some((t) => t.color === c) ? 'on' : ''}">${dot({ color: c })}${n}</button>`).join('')}</div>
    <div style="margin-top:10px">${teamCards}</div>
  </div>
  <div class="card"><h2>Кто за кого играет</h2>
    ${players().map((p) => `<div class="p"><span class="grow">${label(p)}</span>${S.teams.map((t) => `<button data-a="assign" data-p="${p.id}" data-t="${t.id}" aria-label="${esc(p.name)} — ${esc(t.name)}" aria-pressed="${S.roster[p.id] === t.id}" class="${S.roster[p.id] === t.id ? 'on' : ''}" style="background:${esc(t.color)}"><span class="ck">${S.roster[p.id] === t.id ? '✓' : ''}</span></button>`).join('')}</div>`).join('')}
    <button class="wide" data-a="newplayer">+ Новый игрок</button>
  </div>
  <button class="main wide" data-a="start">Начать турнир</button>
  <button class="wide" data-a="restore">Загрузить турнир из файла</button>`
}

function vMatches() {
  const list = ordered()
  const next = list.find((m) => m.status === 'scheduled')
  const live = list.some((m) => m.status === 'live')
  const done = list.filter((m) => m.status === 'finished').length
  return `<h1>${esc(S.name)}</h1><p class="muted">Сыграно ${done} из ${list.length}</p>
  ${list.map((m) => {
    const s = score(m)
    const cls = m.status === 'live' ? 'live' : m.status === 'finished' ? 'done' : m === next && !live ? 'next' : ''
    return `<button class="m ${cls}" data-a="open" data-m="${m.id}"><span class="t">${dot(team(m.home))}${esc(team(m.home).name)}</span><b>${m.status === 'scheduled' ? '–' : `${s[0]}:${s[1]}`}</b><span class="t">${esc(team(m.away).name)} ${dot(team(m.away))}</span></button>`
  }).join('')}
  ${S.stage === 'done' ? `<p class="muted">Турнир завершён. Отправьте файл на вкладке «Файл».</p><button class="wide" data-a="unfinish">Вернуться к турниру</button>` : `<button class="main wide" data-a="finishT" ${done < list.length ? 'disabled' : ''}>Завершить турнир</button>`}`
}

const EV = { goal: '⚽', own_goal: '⚽ автогол,', yellow: '🟨', red: '🟥' }
function vMatch() {
  const m = match(openId)
  const [h, a] = [team(m.home), team(m.away)]
  const s = score(m)
  const live = m.status === 'live' && S.stage !== 'done'
  const pair = (action, text) => `<div class="row two" style="margin-top:8px">${[h, a].map((t) => `<button data-a="${action}" data-t="${t.id}">${dot(t)}${text}</button>`).join('')}</div>`
  const keeper = (t) => {
    const cur = m.gkChanges.filter((c) => c.team_id === t.id).at(-1)?.player_id ?? m.gk[t.id] ?? ''
    return `<label>🧤 ${esc(t.name)}<select data-c="gk" data-t="${t.id}" ${S.stage === 'done' || m.status === 'finished' ? 'disabled' : ''}><option value="">не выбран</option>${squad(t.id).map((p) => `<option value="${p.id}" ${p.id === cur ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>`
  }
  const feed = [
    ...eventsOf(m.id).map((e) => ({ at: e.created_at, sec: e.match_second, del: `data-a="delEvent" data-e="${e.id}"`, html: `${dot(team(e.team_id))}${EV[e.type]} ${esc(pname(e.player_id))}${e.assist_player_id ? ` <span class="muted">пас: ${esc(pname(e.assist_player_id))}</span>` : ''}` })),
    ...m.gkChanges.map((c) => ({ at: c.created_at, sec: c.match_second, del: `data-a="delGk" data-e="${c.id}"`, html: `${dot(team(c.team_id))}🧤 в ворота: ${esc(pname(c.player_id))}` })),
  ].sort((x, y) => y.at.localeCompare(x.at))
  return `<button data-a="view" data-v="matches">← Матчи</button>
  <div class="card" style="margin-top:10px">
    <div class="score"><div>${dot(h)}${esc(h.name)}</div><b>${s[0]}:${s[1]}</b><div>${esc(a.name)} ${dot(a)}</div></div>
    <div id="clock"></div>
    ${m.status === 'scheduled' ? `<button class="main wide" data-a="go">Начать матч</button>` : ''}
    ${live ? `<div class="row two"><button data-a="timer">${m.since ? '⏸ Пауза' : '▶ Пуск'}</button><button class="main" data-a="end">Завершить матч</button></div>` : ''}
    ${m.status === 'finished' && S.stage !== 'done' ? `<button class="wide" data-a="reopen">Исправить результат</button>` : ''}
  </div>
  ${live ? `<div class="card"><div class="big">${pair('goal', 'Гол')}</div>${pair('yellow', '🟨 Жёлтая')}${pair('red', '🟥 Красная')}</div>` : ''}
  <div class="card"><h2>Вратари</h2><div class="row two">${keeper(h)}${keeper(a)}</div></div>
  ${m.status !== 'scheduled' ? `<div class="card"><h2>События</h2>${feed.length ? feed.map((f) => `<div class="p"><span class="grow"><span class="muted">${mmss(f.sec)}</span> ${f.html}</span>${live ? `<button class="danger" ${f.del} aria-label="Удалить">✕</button>` : ''}</div>`).join('') : '<p class="muted">Пока ничего</p>'}</div>
  <div class="card"><h2>Статистика</h2><div class="st">${STATS.map(([k, t]) => {
    const side = (x) => `<div>${live ? `<button data-a="stat" data-t="${x.id}" data-k="${k}" data-d="-1" aria-label="${t}, ${esc(x.name)}: минус">−</button>` : ''}<span>${m.stats[x.id][k]}</span>${live ? `<button data-a="stat" data-t="${x.id}" data-k="${k}" data-d="1" aria-label="${t}, ${esc(x.name)}: плюс">+</button>` : ''}</div>`
    return `${side(h)}<i>${t}</i>${side(a)}`
  }).join('')}</div>${live ? '<p class="muted">Гол сам добавляет удар и удар в створ, жёлтая — фол.</p>' : ''}</div>` : ''}
  ${live && !feed.length ? `<button class="wide danger" data-a="cancel">Отменить начало</button>` : ''}`
}

function vTable() {
  const sc = scorers()
  return `<h1>Таблица</h1><div class="card"><table><tr><th></th><th>Команда</th><th>И</th><th>В</th><th>Н</th><th>П</th><th>Мячи</th><th>О</th></tr>
  ${standings().map((r, i) => `<tr><td>${i + 1}</td><td>${dot(r.t)}${esc(r.t.name)}</td><td>${r.p}</td><td>${r.w}</td><td>${r.d}</td><td>${r.l}</td><td>${r.gf}:${r.ga}</td><td><b>${r.pts}</b></td></tr>`).join('')}</table></div>
  <div class="card"><h2>Голы и передачи</h2>${sc.length ? `<table><tr><th></th><th>Игрок</th><th>Голы</th><th>Пасы</th><th>Г+П</th></tr>${sc.map((r, i) => `<tr><td>${i + 1}</td><td>${dot(team(S.roster[r.id]))}${esc(pname(r.id))}</td><td>${r.g}</td><td>${r.a}</td><td><b>${r.g + r.a}</b></td></tr>`).join('')}</table>` : '<p class="muted">Голов пока нет</p>'}</div>`
}

function vFile() {
  return `<h1>Файл турнира</h1><p class="muted" id="off"></p><div class="card"><p>Турнир хранится только в этом телефоне и этом браузере. Сохраняйте файл несколько раз за день: по нему можно продолжить на другом телефоне, а после турнира перенести всё в бота.</p>
  <button class="main wide" data-a="share">Отправить файл</button><button class="wide" data-a="download">Скачать файл</button><button class="wide" data-a="restore">Загрузить из файла</button></div>
  <button class="wide danger" data-a="reset">Удалить и начать новый турнир</button>`
}

function tick() {
  const el = $('clock')
  if (!el) return
  const m = match(openId)
  const l = left(m)
  el.textContent = mmss(l)
  el.classList.toggle('end', l === 0)
  if (l === 0 && m.since) {
    pause(m)
    save()
    navigator.vibrate?.([400, 150, 400])
    render()
    toast('Время вышло')
  }
}
setInterval(tick, 250)

// экран не гаснет, пока идёт таймер
let lock = null
async function awake() {
  const need = S.matches.some((m) => m.since)
  try {
    if (need && !lock && document.visibilityState === 'visible') {
      lock = await navigator.wakeLock?.request('screen')
      lock?.addEventListener('release', () => { lock = null })
    } else if (!need && lock) await lock.release()
  } catch { /* не поддерживается — не страшно */ }
}
document.addEventListener('visibilitychange', awake)

/** Окно с выбором; вернёт значение или undefined, если закрыли */
function pick(title, options) {
  const d = $('dlg')
  return new Promise((res) => {
    d.innerHTML = `<h2>${title}</h2><div class="list">${options.map((o, i) => `<button data-i="${i}">${o.html}</button>`).join('')}<button data-i="x" class="danger">Отмена</button></div>`
    // событие close приходит с задержкой — отвечаем сразу по нажатию, чтобы быстрые касания не терялись
    d.onclick = (e) => {
      const i = e.target.closest('[data-i]')?.dataset.i
      if (i == null) return
      d.close()
      res(options[i]?.value)
    }
    d.oncancel = () => res(undefined)
    d.showModal()
    d.scrollTop = 0
  })
}
const asOptions = (list) => list.map((p) => ({ html: label(p), value: p.id }))

const fileName = () => `${S.name.replace(/[^\p{L}\p{N}.]+/gu, '_')}.json`
const fileBlob = () => new Blob([JSON.stringify(S, null, 1)], { type: 'application/json' })
function download() {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(fileBlob())
  a.download = fileName()
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 5000)
}

const A = {
  view(d) { view = d.v },
  team(d) {
    const t = S.teams.find((x) => x.color === d.c)
    if (t) {
      if (S.teams.length <= 2) return toast('Нужно минимум 2 команды')
      if (squad(t.id).length && !confirm(`Убрать команду «${t.name}»? Её игроки останутся без команды.`)) return
      squad(t.id).forEach((p) => delete S.roster[p.id])
      S.teams = S.teams.filter((x) => x !== t)
    } else {
      if (S.teams.length >= 4) return toast('Больше 4 команд нельзя')
      S.teams.push({ id: uuid(), name: d.n, color: d.c })
    }
  },
  assign(d) {
    if (S.roster[d.p] === d.t) delete S.roster[d.p]
    else S.roster[d.p] = d.t
  },
  newplayer() {
    const name = prompt('Имя и фамилия нового игрока')?.trim()
    if (!name) return
    if (players().some((p) => p.name.toLowerCase() === name.toLowerCase())) return toast('Такой игрок уже есть в списке')
    S.newPlayers.push({ id: uuid(), name, num: null, pos: null, r: 65 })
  },
  start() {
    if (!S.name.trim()) return toast('Введите название')
    const empty = S.teams.find((t) => !squad(t.id).length)
    if (empty) return toast(`В команде «${empty.name}» нет игроков`)
    const small = S.teams.filter((t) => squad(t.id).length < 5)
    if (small.length && !confirm(`Меньше 5 игроков: ${small.map((t) => t.name).join(', ')}. Всё равно начать?`)) return
    S.matches = schedule(S.teams.map((t) => t.id), S.rounds)
    S.stage = 'play'
    view = 'matches'
  },
  open(d) { openId = d.m; view = 'match'; scrollTo(0, 0) },
  go() {
    const m = match(openId)
    const other = S.matches.find((x) => x.status === 'live')
    if (other) return toast('Сначала завершите идущий матч')
    if ((!m.gk[m.home] || !m.gk[m.away]) && !confirm('Вратари выбраны не у обеих команд. Начать всё равно?')) return
    Object.assign(m, { status: 'live', left: total(), since: now() })
  },
  timer() {
    const m = match(openId)
    if (m.since) pause(m)
    else if (left(m) === 0) toast('Время матча вышло')
    else m.since = now()
  },
  end() {
    const m = match(openId)
    if (left(m) > 0 && !confirm('Время ещё не вышло. Завершить матч?')) return
    pause(m)
    m.status = 'finished'
    view = 'matches'
  },
  reopen() {
    if (S.matches.some((x) => x.status === 'live')) return toast('Сначала завершите идущий матч')
    match(openId).status = 'live'
  },
  cancel() {
    const m = match(openId)
    Object.assign(m, { status: 'scheduled', left: null, since: null, stats: { [m.home]: zero(), [m.away]: zero() } })
  },
  async goal(d) {
    const m = match(openId)
    const sec = second(m) // время — момент нажатия, а не выбора автора
    const rival = d.t === m.home ? m.away : m.home
    let who = await pick(`${dot(team(d.t))}Кто забил?`, [...asOptions(squad(d.t)), { html: 'Автогол соперника', value: 'own' }, { html: 'Автор неизвестен', value: 'none' }])
    if (!who) return
    if (who === 'own') {
      who = await pick('Кто забил в свои ворота?', asOptions(squad(rival)))
      if (who) addEvent(m, 'own_goal', d.t, who, null, sec)
      return
    }
    if (who === 'none') return addEvent(m, 'goal', d.t, null, null, sec)
    const as = await pick('Кто отдал пас?', [{ html: '<b>Без передачи</b>', value: 'none' }, ...asOptions(squad(d.t).filter((p) => p.id !== who))])
    if (!as) return toast('Гол не записан')
    addEvent(m, 'goal', d.t, who, as === 'none' ? null : as, sec)
  },
  yellow(d) { return card(d, 'yellow') },
  red(d) { return card(d, 'red') },
  delEvent(d) {
    const e = S.events.find((x) => x.id === d.e)
    if (!confirm('Удалить событие?')) return
    autoStats(match(e.match_id), e, -1)
    S.events = S.events.filter((x) => x !== e)
  },
  delGk(d) {
    if (!confirm('Удалить замену вратаря?')) return
    const m = match(openId)
    m.gkChanges = m.gkChanges.filter((c) => c.id !== d.e)
  },
  stat(d) { bump(match(openId), d.t, d.k, Number(d.d)) },
  async finishT() {
    const ids = players().filter((p) => S.roster[p.id])
    const mvp = await pick(`Победитель: ${esc(standings()[0].t.name)}. Лучший игрок турнира?`, [{ html: '<b>Выберу позже в боте</b>', value: 'none' }, ...asOptions(ids)])
    if (!mvp) return
    S.mvp = mvp === 'none' ? null : mvp
    S.winner = standings()[0].t.id
    S.stage = 'done'
    view = 'file'
  },
  unfinish() {
    S.stage = 'play'
    S.winner = null
    view = 'matches'
  },
  async share() {
    const f = new File([fileBlob()], fileName(), { type: 'application/json' })
    if (!navigator.canShare?.({ files: [f] })) return download()
    try {
      await navigator.share({ files: [f] })
    } catch (e) {
      if (e.name !== 'AbortError') download()
    }
  },
  download,
  restore() {
    const i = document.createElement('input')
    i.type = 'file'
    i.accept = '.json,application/json'
    i.onchange = async () => {
      try {
        const s = JSON.parse(await i.files[0].text())
        if (s.v !== 1 || !Array.isArray(s.matches) || !Array.isArray(s.teams)) throw new Error()
        if (S.stage !== 'setup' && !confirm(`Заменить текущий турнир «${S.name}» турниром «${s.name}»?`)) return
        S = s
        view = S.stage === 'setup' ? 'setup' : 'matches'
        save()
        render()
      } catch {
        toast('Это не файл турнира')
      }
    }
    i.click()
  },
  reset() {
    if (!confirm('Удалить турнир с этого телефона? Без сохранённого файла вернуть его нельзя.')) return
    S = fresh()
    view = 'setup'
  },
}
async function card(d, type) {
  const m = match(openId)
  const sec = second(m)
  const who = await pick(`${dot(team(d.t))}Кому карточка?`, asOptions(squad(d.t)))
  if (who) addEvent(m, type, d.t, who, null, sec)
}

document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-a]')
  if (!b) return
  await A[b.dataset.a](b.dataset)
  save()
  render()
  awake()
})
document.addEventListener('change', (e) => {
  const c = e.target.dataset.c
  if (!c) return
  const v = e.target.value
  if (c === 'name') S.name = v.trim()
  if (c === 'minutes') S.minutes = Math.min(20, Math.max(5, Math.round(Number(v)) || 5))
  if (c === 'rounds') S.rounds = Math.min(7, Math.max(1, Math.round(Number(v)) || 1))
  if (c === 'gk') {
    const m = match(openId)
    const t = e.target.dataset.t
    const midGame = m.status === 'live' && m.gk[t] && second(m) > 0
    if (v && midGame && confirm('Это замена вратаря по ходу матча?\nОК — замена сейчас, Отмена — исправить того, кто стоял с начала.')) {
      m.gkChanges.push({ id: uuid(), team_id: t, player_id: v, match_second: second(m), created_at: now() })
    } else {
      m.gkChanges = m.gkChanges.filter((x) => x.team_id !== t)
      if (v) m.gk[t] = v
      else delete m.gk[t]
    }
  }
  save()
  render()
})

awake()
navigator.storage?.persist?.()

// копия страницы для работы без интернета; на экране видно, сохранилась ли она
let offline = 'wait'
const OFFLINE = {
  wait: 'Сохраняю страницу для работы без интернета…',
  ok: '✅ Страница сохранена: откроется и без интернета',
  no: '⚠️ Без интернета страница может не открыться: не закрывайте вкладку. Попробуйте Safari или Chrome.',
}
function showOffline() {
  const el = $('off')
  if (el) el.textContent = OFFLINE[offline]
}
async function prepareOffline() {
  if (offline === 'ok') return
  try {
    if (!('serviceWorker' in navigator)) throw new Error('нет поддержки')
    await navigator.serviceWorker.register('sw.js')
    await navigator.serviceWorker.ready
    offline = 'ok'
  } catch {
    offline = navigator.serviceWorker?.controller ? 'ok' : 'no'
  }
  showOffline()
}
render()
prepareOffline()
addEventListener('online', prepareOffline)
