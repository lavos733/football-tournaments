import { useMemo, useState } from 'react'
import { AwardList, type AwardView } from '../components/AwardList'
import { ErrorBox, Loading, Page, Section } from '../components/ui'
import { useAuth } from '../lib/auth'
import { fullName, plural } from '../lib/format'
import { useQuery } from '../lib/hooks'
import { awardMeta, computeMonthAwards, monthLabel, monthsWithTournaments, type AwardResult } from '../lib/monthAwards'
import { loadLeague } from '../lib/ratingData'
import { q, supabase } from '../lib/supabase'
import { confirmAction } from '../lib/telegram'
import { toast, toastError } from '../lib/toast'
import type { MonthAward } from '../lib/types'

/**
 * Награды месяца: предварительный расчёт и подведение итогов (администратор).
 * После подведения итогов награды видны в профилях игроков и больше не пересчитываются сами.
 */
export default function MonthAwardsPage() {
  const { profile } = useAuth()
  const isAdmin = Boolean(profile?.is_admin)
  const [picked, setPicked] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const { data, loading, error, reload } = useQuery(async () => {
    const [league, saved] = await Promise.all([
      loadLeague(),
      // до миграции 020 таблицы нет
      q<MonthAward[]>(supabase.from('month_awards').select('*').order('ord')).catch(() => null),
    ])
    return { league, saved }
  }, [])

  const months = useMemo(
    () => (data ? monthsWithTournaments(data.league.tournaments).filter((m) => data.league.matches.some((x) => m.tournaments.some((t) => t.id === x.tournament_id))) : []),
    [data],
  )
  const month = picked ?? months[0]?.month ?? null
  const info = months.find((m) => m.month === month)
  const preview = useMemo(() => (data && month ? computeMonthAwards(data.league, month) : []), [data, month])

  if (loading && !data) return <Page title="Награды месяца" back="/profile"><Loading /></Page>
  if (error || !data) return <Page title="Награды месяца" back="/profile"><ErrorBox text={error ?? 'Не удалось загрузить'} onRetry={reload} /></Page>

  const names = new Map(data.league.players.map((p) => [p.id, fullName(p)]))
  const view = (a: AwardResult | MonthAward): AwardView => ({
    ...awardMeta(a),
    playerName: names.get(a.player_id) ?? '—',
    partnerName: a.partner_id ? names.get(a.partner_id) ?? '—' : null,
  })
  const saved = data.saved?.filter((a) => a.month === month) ?? []
  const isSaved = saved.length > 0
  const rows: (AwardResult | MonthAward)[] = isSaved ? saved : preview
  const list = rows.map(view)
  const main = rows.filter((a) => a.category === 'main').map(view)
  const fun = rows.filter((a) => a.category === 'fun').map(view)
  const migrationMissing = data.saved === null

  async function save() {
    if (!month) return
    const text = isSaved
      ? `Пересчитать итоги за ${monthLabel(month).toLowerCase()}? Сохранённые награды заменятся текущим расчётом.`
      : `Подвести итоги за ${monthLabel(month).toLowerCase()}? Игроки увидят ${preview.length} ${plural(preview.length, 'награду', 'награды', 'наград')} в профилях.`
    if (!(await confirmAction(text))) return
    setBusy(true)
    try {
      await q(supabase.rpc('save_month_awards', { p_month: month, p_awards: preview }))
      toast('Итоги месяца сохранены')
      reload()
    } catch (e) {
      toastError(e)
    } finally {
      setBusy(false)
    }
  }

  async function clear() {
    if (!month || !(await confirmAction(`Отменить итоги за ${monthLabel(month).toLowerCase()}? Награды пропадут из профилей.`))) return
    setBusy(true)
    try {
      await q(supabase.rpc('clear_month_awards', { p_month: month }))
      toast('Итоги отменены')
      reload()
    } catch (e) {
      toastError(e)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Page title="Награды месяца" back="/profile">
      {months.length === 0 ? (
        <div className="card state">Награды появятся, когда завершится первый турнир</div>
      ) : (
        <>
          <div className="chips">
            {months.map((m) => (
              <button key={m.month} type="button" className={`chip ${m.month === month ? 'active' : ''}`} onClick={() => setPicked(m.month)}>
                {monthLabel(m.month)}
              </button>
            ))}
          </div>

          <div className="card awards-status">
            {isSaved ? (
              <p>
                ✅ Итоги подведены {new Date(saved[0]!.created_at).toLocaleDateString('ru-RU')} — награды видны в профилях игроков.
              </p>
            ) : (
              <p>📝 Предварительный расчёт: игроки пока не видят эти награды.</p>
            )}
            <p className="muted small">
              {info?.tournaments.length ?? 0} {plural(info?.tournaments.length ?? 0, 'турнир', 'турнира', 'турниров')}, завершено{' '}
              {info?.tournaments.filter((t) => t.status === 'finished').length ?? 0} ·{' '}
              {list.length} {plural(list.length, 'награда', 'награды', 'наград')}
            </p>
            {info && info.unfinished.length > 0 && (
              <p className="notice">
                Ещё не завершены: {info.unfinished.map((t) => t.name).join(', ')}. Сыгранные матчи уже учтены, но бонусы чемпиону и MVP появятся
                в рейтинге после завершения — тогда нажмите «Пересчитать итоги».
              </p>
            )}
            {migrationMissing && <p className="notice">Нужна миграция 020_month_awards.sql — без неё итоги не сохранить.</p>}
            {isAdmin && !migrationMissing && (
              <div className="awards-actions">
                <button className="btn btn-primary btn-block" disabled={busy || preview.length === 0} onClick={save}>
                  {isSaved ? 'Пересчитать итоги' : 'Подвести итоги'}
                </button>
                {isSaved && (
                  <button className="btn btn-ghost btn-block" disabled={busy} onClick={clear}>
                    Отменить итоги
                  </button>
                )}
              </div>
            )}
          </div>

          {main.length > 0 && (
            <Section title={`Главные · ${main.length}`}>
              <AwardList items={main} withWinner withNotes={isAdmin} />
            </Section>
          )}
          {fun.length > 0 && (
            <Section title={`Шуточные · ${fun.length}`}>
              <AwardList items={fun} withWinner withNotes={isAdmin} />
            </Section>
          )}
        </>
      )}
    </Page>
  )
}
