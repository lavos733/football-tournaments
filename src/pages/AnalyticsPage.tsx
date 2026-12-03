import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ErrorBox, Loading, Page, Section } from '../components/ui'
import { flushAnalytics } from '../lib/analytics'
import { useQuery } from '../lib/hooks'
import { q, supabase } from '../lib/supabase'

interface Report {
  today: number
  wau: number
  mau: number
  sessions: number
  avg_session_sec: number
  avg_day_sec: number
  days: { day: string; users: number; sessions: number }[]
  pages: { path: string | null; views: number; users: number }[]
  clicks: { label: string | null; path: string | null; clicks: number; users: number }[]
  users: { name: string | null; player_id?: string | null; username?: string | null; days: number; sessions: number; sec: number; last: string }[]
}

const PAGE_NAMES: Record<string, string> = {
  '/tournaments': 'Список турниров',
  '/tournaments/:id': 'Турнир',
  '/tournaments/:id/teams/:id': 'Команда в турнире',
  '/tournaments/:id/matches/:id': 'Матч',
  '/series/:id': 'Серия турниров',
  '/players': 'Список игроков',
  '/players/:id': 'Игрок',
  '/teams': 'Список команд',
  '/teams/:id': 'Команда',
  '/profile': 'Профиль',
  '/awards': 'Награды месяца',
  '/analytics': 'Аналитика',
}
const pageName = (path: string | null) => (path ? PAGE_NAMES[path] ?? path : '—')

/** 75 → «1 мин 15 с», 4000 → «1 ч 7 мин» */
function duration(sec: number): string {
  const s = Math.round(sec)
  if (s < 60) return `${s} с`
  const m = Math.floor(s / 60)
  if (m < 60) return s % 60 && m < 10 ? `${m} мин ${s % 60} с` : `${m} мин`
  return `${Math.floor(m / 60)} ч ${m % 60} мин`
}

function lastSeen(iso: string): string {
  const d = new Date(iso)
  const days = Math.floor((Date.now() - d.getTime()) / 86_400_000)
  if (days === 0) return `сегодня ${d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`
  if (days === 1) return 'вчера'
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })
}

/** Аналитика за 30 дней — только для администратора */
export default function AnalyticsPage() {
  const { data, loading, error, reload } = useQuery(
    async () => {
      await flushAnalytics().catch(() => {})
      return q<Report>(supabase.rpc('analytics_report', { p_tz: Intl.DateTimeFormat().resolvedOptions().timeZone }))
    },
    [],
  )

  if (loading && !data) return <Page title="Аналитика" back="/profile"><Loading /></Page>
  if (error || !data) {
    const noMigration = /analytics_report|schema cache|does not exist/i.test(error ?? '')
    return (
      <Page title="Аналитика" back="/profile">
        <ErrorBox text={noMigration ? 'Нужна миграция 022_analytics.sql' : error ?? 'Не удалось загрузить'} onRetry={reload} />
      </Page>
    )
  }

  const max = Math.max(1, ...data.days.map((d) => d.users))
  const stickiness = data.mau ? Math.round((data.days.reduce((s, d) => s + d.users, 0) / data.days.length / data.mau) * 100) : 0

  return (
    <Page title="Аналитика" back="/profile">
      {data.mau === 0 ? (
        <div className="card state">Данных пока нет — они появятся, когда игроки начнут заходить в приложение</div>
      ) : (
        <>
          <div className="stats-grid">
            <Stat value={data.today} label="сегодня" />
            <Stat value={data.wau} label="за 7 дней" />
            <Stat value={data.mau} label="за 30 дней" />
            <Stat value={`${stickiness}%`} label="DAU / MAU" />
          </div>
          <div className="stats-grid analytics-time">
            <Stat value={data.sessions} label="заходов" />
            <Stat value={duration(data.avg_session_sec)} label="один заход" />
            <Stat value={duration(data.avg_day_sec)} label="в день на игрока" />
          </div>

          <Section title="Игроков в день · 30 дней">
            <div className="card analytics-chart">
              <div className="analytics-bars">
                {data.days.map((d) => (
                  <div key={d.day} className="analytics-bar" title={`${new Date(d.day).toLocaleDateString('ru-RU')}: ${d.users}`}>
                    {d.users > 0 && <span className="analytics-bar-num">{d.users}</span>}
                    <div className="analytics-bar-fill" style={{ height: `${(d.users / max) * 100}%` }} />
                  </div>
                ))}
              </div>
              <div className="analytics-axis muted small">
                <span>{new Date(data.days[0]!.day).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })}</span>
                <span>сегодня</span>
              </div>
            </div>
          </Section>

          <Section title="Что смотрят">
            <Table head={['Экран', 'Открыт', 'Людей']} rows={data.pages.map((p) => [pageName(p.path), p.views, p.users])} />
          </Section>

          <Section title="Куда нажимают">
            <Table
              head={['Нажатие', 'Раз', 'Людей']}
              rows={data.clicks.map((c) => [
                <>
                  {c.label?.startsWith('→ ') ? `→ ${pageName(c.label.slice(2))}` : c.label ?? '—'}
                  <div className="muted small">{pageName(c.path)}</div>
                </>,
                c.clicks,
                c.users,
              ])}
            />
          </Section>

          <Section title={`Кто заходил · ${data.users.length}`}>
            <Table
              head={['Игрок', 'Дней', 'Время', 'Был']}
              rows={data.users.map((u) => [
                u.player_id ? (
                  <Link to={`/players/${u.player_id}`}>{u.name ?? 'Без имени'}</Link>
                ) : (
                  <>
                    {u.name ?? 'Без имени'}
                    <div className="muted small">
                      не привязан{u.username ? ` · @${u.username}` : ''}
                    </div>
                  </>
                ),
                u.days,
                duration(u.sec),
                lastSeen(u.last),
              ])}
            />
          </Section>
          <p className="muted small analytics-note">
            Время считается, пока приложение открыто на экране. Ваши собственные заходы тоже учитываются.
          </p>
        </>
      )}
    </Page>
  )
}

function Stat({ value, label }: { value: string | number; label: string }) {
  return (
    <div className="stat">
      <div className="stat-value">{value}</div>
      <div className="stat-label">{label}</div>
    </div>
  )
}

function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <div className="card table-wrap">
      <table className="standings analytics-table">
        <thead>
          <tr>
            {head.map((h, i) => (
              <th key={h} className={i === 0 ? 'left' : undefined}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j} className={j === 0 ? 'left' : 'nowrap'}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
