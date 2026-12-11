import { useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { q, supabase } from '../lib/supabase'
import { toastError } from '../lib/toast'
import { POSITIONS, ageLabel, fullName } from '../lib/format'
import type { Player, Position } from '../lib/types'
import { PhotoInput } from './PhotoInput'
import { Avatar, Field, Sheet } from './ui'

/** Создание / редактирование игрока. Пока вводится имя — подсказывает похожих, чтобы не плодить дубли. */
export function PlayerForm({
  open,
  player,
  onClose,
  onSaved,
}: {
  open: boolean
  player?: Player
  onClose(): void
  onSaved(p: Player): void
}) {
  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [position, setPosition] = useState<Position | null>(null)
  const [birthDate, setBirthDate] = useState('')
  const [number, setNumber] = useState('')
  const [photo, setPhoto] = useState<string | null>(null)
  const [similar, setSimilar] = useState<Player[]>([])
  const [sameNumber, setSameNumber] = useState<Player[]>([])
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    setFirstName(player?.first_name ?? '')
    setLastName(player?.last_name ?? '')
    setPosition(player?.position ?? null)
    setBirthDate(player?.birth_date ?? '')
    setNumber(player?.number == null ? '' : String(player.number))
    setPhoto(player?.photo_url ?? null)
    setSimilar([])
    // только при открытии: фоновое обновление данных не должно сбрасывать ввод
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // поиск похожих игроков (только при создании)
  useEffect(() => {
    if (player || !open) return
    const last = lastName.trim()
    const first = firstName.trim()
    if (last.length < 2 && first.length < 2) {
      setSimilar([])
      return
    }
    const timer = setTimeout(async () => {
      let req = supabase.from('players').select('*').limit(5)
      if (last.length >= 2) req = req.ilike('last_name', `${last}%`)
      if (first.length >= 2) req = req.ilike('first_name', `${first}%`)
      const { data } = await req
      setSimilar((data as Player[]) ?? [])
    }, 300)
    return () => clearTimeout(timer)
  }, [firstName, lastName, player, open])

  // номер можно взять любой, даже занятый, — только предупреждаем
  useEffect(() => {
    const n = Number(number)
    if (!open || number === '' || n < 1 || n > 100) {
      setSameNumber([])
      return
    }
    const timer = setTimeout(async () => {
      let req = supabase.from('players').select('*').eq('number', n).limit(5)
      if (player) req = req.neq('id', player.id)
      const { data } = await req
      setSameNumber((data as Player[]) ?? [])
    }, 300)
    return () => clearTimeout(timer)
  }, [number, player, open])

  const numberValid = number === '' || (Number(number) >= 1 && Number(number) <= 100)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!firstName.trim() || !numberValid) return
    setBusy(true)
    const values = {
      first_name: firstName.trim(),
      last_name: lastName.trim(),
      position,
      birth_date: birthDate || null,
      number: number === '' ? null : Number(number),
      photo_url: photo,
    }
    try {
      const saved = player
        ? await q(supabase.from('players').update(values).eq('id', player.id).select().single())
        : await q(supabase.from('players').insert(values).select().single())
      onSaved(saved as Player)
    } catch (err) {
      toastError(err)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Sheet open={open} title={player ? 'Редактировать игрока' : 'Новый игрок'} onClose={onClose}>
      <form onSubmit={submit} className="form">
        <PhotoInput value={photo} name={`${firstName} ${lastName}`} onChange={setPhoto} />
        <Field label="Имя">
          <input value={firstName} onChange={(e) => setFirstName(e.target.value)} placeholder="Иван" required autoFocus />
        </Field>
        <Field label="Фамилия">
          <input value={lastName} onChange={(e) => setLastName(e.target.value)} placeholder="Петров" />
        </Field>

        {similar.length > 0 && (
          <div className="similar">
            <div className="similar-title">Похожие игроки уже есть в базе:</div>
            {similar.map((p) => (
              <Link key={p.id} to={`/players/${p.id}`} className="similar-row" onClick={onClose}>
                <Avatar src={p.photo_url} name={fullName(p)} size={28} />
                <span>{fullName(p)}</span>
                <span className="muted">{ageLabel(p.birth_date) ?? ''}</span>
              </Link>
            ))}
          </div>
        )}

        <Field label="Позиция">
          <div className="chips">
            {(Object.keys(POSITIONS) as Position[]).map((k) => (
              <button key={k} type="button" className={`chip ${position === k ? 'active' : ''}`} onClick={() => setPosition(position === k ? null : k)}>
                {POSITIONS[k]}
              </button>
            ))}
          </div>
        </Field>
        <Field label="Игровой номер">
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={100}
            step={1}
            value={number}
            onChange={(e) => setNumber(e.target.value.replace(/\D/g, '').slice(0, 3))}
            placeholder="От 1 до 100"
          />
          {!numberValid && <div className="field-hint danger">Номер — от 1 до 100</div>}
          {numberValid && sameNumber.length > 0 && (
            <div className="field-hint">
              №{number} уже у: {sameNumber.map(fullName).join(', ')}. Сохранить всё равно можно.
            </div>
          )}
        </Field>
        <Field label="Дата рождения">
          <input type="date" value={birthDate} onChange={(e) => setBirthDate(e.target.value)} max={new Date().toISOString().slice(0, 10)} />
        </Field>
        <button className="btn btn-primary btn-block" disabled={busy || !firstName.trim() || !numberValid}>
          {busy ? 'Сохраняю…' : player ? 'Сохранить' : 'Создать игрока'}
        </button>
      </form>
    </Sheet>
  )
}
