import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '../lib/hooks'
import { q, supabase } from '../lib/supabase'
import { POS_SHORT, ageLabel, fullName } from '../lib/format'
import type { Player } from '../lib/types'
import { PlayerForm } from './PlayerForm'
import { Avatar, ErrorBox, Loading, Sheet } from './ui'

/**
 * Выбор игроков из общей базы: отмечаешь сразу нескольких и жмёшь «Добавить».
 * disabled: { [playerId]: причина } — такие игроки показываются, но выбрать их нельзя.
 * max — сколько ещё можно добавить (остальные строки блокируются, когда лимит набран).
 */
export function PlayerPicker({
  open,
  title = 'Добавить игроков',
  disabled = {},
  max,
  onClose,
  onPick,
}: {
  open: boolean
  title?: string
  disabled?: Record<string, string>
  max?: number
  onClose(): void
  onPick(players: Player[]): void
}) {
  const [search, setSearch] = useState('')
  const [creating, setCreating] = useState(false)
  const [selected, setSelected] = useState<Player[]>([])
  const searchRef = useRef<HTMLInputElement>(null)
  const { data, loading, error, reload } = useQuery(
    () => (open ? q(supabase.from('players').select('*').order('last_name').order('first_name').limit(1000)) : Promise.resolve([])),
    [open],
  )

  // каждое открытие — с чистого листа
  useEffect(() => {
    if (open) {
      setSelected([])
      setSearch('')
    }
  }, [open])

  const list = useMemo(() => {
    const s = search.trim().toLowerCase()
    const all = (data as Player[] | undefined) ?? []
    return s ? all.filter((p) => fullName(p).toLowerCase().includes(s)) : all
  }, [data, search])

  const chosen = new Set(selected.map((p) => p.id))
  const full = max !== undefined && selected.length >= max

  function toggle(p: Player) {
    if (chosen.has(p.id)) {
      setSelected(selected.filter((x) => x.id !== p.id))
      return
    }
    if (full) return
    setSelected([...selected, p])
    // нашёл по поиску — поле очищается, можно сразу искать следующего
    if (search) {
      setSearch('')
      searchRef.current?.focus()
    }
  }

  return (
    <>
      <Sheet open={open && !creating} title={title} onClose={onClose}>
        <div className="picker-search">
          <input ref={searchRef} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Поиск по имени" autoFocus />
        </div>
        <button className="btn btn-secondary btn-block" onClick={() => setCreating(true)} disabled={full}>
          + Новый игрок
        </button>
        {selected.length > 0 && (
          <div className="picker-chips">
            {selected.map((p) => (
              <button key={p.id} className="picker-chip" onClick={() => toggle(p)} aria-label={`Убрать ${fullName(p)}`}>
                {fullName(p)} ✕
              </button>
            ))}
          </div>
        )}
        {loading ? (
          <Loading />
        ) : error ? (
          <ErrorBox text={error} onRetry={reload} />
        ) : (
          <div className="list">
            {list.map((p) => {
              const reason = disabled[p.id]
              const on = chosen.has(p.id)
              return (
                <button
                  key={p.id}
                  className={`row picker-row${on ? ' picked' : ''}`}
                  disabled={Boolean(reason) || (full && !on)}
                  onClick={() => toggle(p)}
                  aria-pressed={on}
                >
                  <Avatar src={p.photo_url} name={fullName(p)} size={36} />
                  <div className="row-main">
                    <div className="row-title">{fullName(p)}</div>
                    <div className="row-sub">{reason ?? [p.number != null && `№${p.number}`, p.position && POS_SHORT[p.position], ageLabel(p.birth_date)].filter(Boolean).join(' · ')}</div>
                  </div>
                  {!reason && <span className="picker-check">{on ? '✓' : ''}</span>}
                </button>
              )
            })}
            {list.length === 0 && <div className="state">Никого не нашли</div>}
          </div>
        )}
        <div className="picker-footer">
          <button className="btn btn-primary btn-block" disabled={selected.length === 0} onClick={() => onPick(selected)}>
            {selected.length === 0
              ? max !== undefined
                ? `Отметьте игроков · можно ещё ${max}`
                : 'Отметьте игроков'
              : `Добавить · ${selected.length}${max !== undefined ? ` из ${max}` : ''}`}
          </button>
        </div>
      </Sheet>
      <PlayerForm
        open={open && creating}
        onClose={() => setCreating(false)}
        onSaved={(p) => {
          setCreating(false)
          reload()
          if (!full) setSelected((s) => [...s, p])
        }}
      />
    </>
  )
}
