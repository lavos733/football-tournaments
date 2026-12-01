import { supabase } from './supabase'

/**
 * Аналитика: события копятся и раз в 15 секунд (и при сворачивании) уходят в app_events.
 * open — запуск, page — экран, click — нажатие, ping — каждые 30 секунд, пока приложение на экране.
 * Ошибки (например, до миграции 022) молча игнорируются — приложение работает как обычно.
 */
type EventName = 'open' | 'page' | 'click' | 'ping'
interface AppEvent {
  session_id: string
  name: EventName
  path: string | null
  label: string | null
}

const enabled = !['localhost', '127.0.0.1'].includes(window.location.hostname)
const sessionId = crypto.randomUUID()
let queue: AppEvent[] = []
let started = false
let disabled = false
let currentPath = ''

/** /tournaments/1f2e…/matches/9a… → /tournaments/:id/matches/:id */
export function normalizePath(path: string): string {
  return path
    .replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '/:id')
    .replace(/\/\d+(?=\/|$)/g, '/:id')
    .slice(0, 100)
}

function track(name: EventName, label: string | null = null) {
  if (!enabled || !started || disabled) return
  queue.push({ session_id: sessionId, name, path: currentPath || null, label: label ? label.slice(0, 80) : null })
}

async function flush() {
  if (queue.length === 0 || disabled) return
  const batch = queue
  queue = []
  const { error } = await supabase.from('app_events').insert(batch)
  // таблицы ещё нет — больше не пытаемся
  if (error && /app_events|schema cache|does not exist/i.test(error.message)) disabled = true
}

/** Подпись нажатия: data-track, aria-label, текст кнопки или адрес ссылки */
function clickLabel(el: HTMLElement): string | null {
  const own = el.dataset.track || el.getAttribute('aria-label')
  if (own) return own
  if (el instanceof HTMLAnchorElement) {
    const href = el.getAttribute('href') ?? ''
    const text = el.closest('.tabbar') ? el.textContent?.trim() : null
    return text ? `Вкладка «${text}»` : `→ ${normalizePath(href.replace(/^https?:\/\/[^/]+/, '').replace(import.meta.env.BASE_URL.replace(/\/$/, ''), '') || '/')}`
  }
  const text = el.textContent?.replace(/\s+/g, ' ').trim()
  return text || null
}

/** Запустить сбор, когда пользователь вошёл (до входа писать нельзя) */
export function startAnalytics() {
  if (!enabled || started) return
  started = true
  track('open')
  if (currentPath) track('page')
  setInterval(() => {
    if (document.visibilityState === 'visible') track('ping')
  }, 30_000)
  setInterval(flush, 15_000)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void flush()
  })
  document.addEventListener(
    'click',
    (e) => {
      const el = (e.target as HTMLElement | null)?.closest<HTMLElement>('button, a, [role="button"], .chip, .tab')
      if (!el) return
      track('click', clickLabel(el))
    },
    true,
  )
}

/** Открыт экран */
export function trackPage(pathname: string) {
  const path = normalizePath(pathname)
  if (path === currentPath) return
  currentPath = path
  track('page')
}
