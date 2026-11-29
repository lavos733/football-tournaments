import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useQuery } from '../lib/hooks'
import { loadLeague } from '../lib/ratingData'
import { buildReview } from '../lib/review'
import { q, supabase } from '../lib/supabase'
import { confirmAction, haptic } from '../lib/telegram'
import { toast, toastError } from '../lib/toast'
import type { Tournament } from '../lib/types'
import { Sheet } from './ui'

const MAX_LENGTH = 4000

/** Рецензия завершённого турнира: автоматическая (из шаблонов) или написанная вручную. */
export function TournamentReview({ t, canManage, onChanged }: { t: Tournament; canManage: boolean; onChanged(): void }) {
  const [expanded, setExpanded] = useState(false)
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  // история всей лиги нужна только для автоматической рецензии
  const league = useQuery(() => (t.review ? Promise.resolve(null) : loadLeague()), [t.id, Boolean(t.review)])
  const variant = t.review_variant ?? 0
  const auto = useMemo(() => (league.data ? buildReview(league.data, t.id, variant) : ''), [league.data, t.id, variant])
  const text = t.review ?? auto
  const manual = Boolean(t.review)

  if (!manual && league.loading && !league.data) return <div className="card review muted small">Собираем рецензию турнира…</div>
  if (!text) return null

  async function run(action: () => Promise<void>) {
    setBusy(true)
    try {
      await action()
    } catch (e) {
      toastError(e)
    } finally {
      setBusy(false)
    }
  }

  const save = (patch: Partial<Tournament>) =>
    run(async () => {
      await q(supabase.from('tournaments').update(patch).eq('id', t.id))
      onChanged()
    })

  const send = () =>
    run(async () => {
      const again = t.review_sent_at ? ' Она уже отправлялась — уйдёт ещё раз.' : ''
      if (!(await confirmAction(`Отправить рецензию в чат команды?${again}`))) return
      const { data, error } = await supabase.functions.invoke('tournament-post', { body: { tournament_id: t.id, text } })
      const message = (data as { error?: string } | null)?.error
      if (message) throw new Error(message)
      if (error) throw error
      haptic('success')
      toast('Рецензия отправлена в чат')
      onChanged()
    })

  const copy = () =>
    run(async () => {
      await navigator.clipboard.writeText(text.replace(/\*\*(.+?)\*\*/g, '$1'))
      toast('Текст скопирован')
    })

  const blocks = text.split(/\n{2,}/)
  const shown = expanded ? blocks : blocks.slice(0, 2)

  return (
    <div className="card review">
      <div className="review-head">
        <span className="review-label">📝 Рецензия турнира</span>
        <span className="muted small">{manual ? 'правка вручную' : 'автоматическая'}</span>
      </div>
      <div className="review-text">{shown.map((b, i) => <ReviewBlock key={i} text={b} />)}</div>
      {blocks.length > 2 && (
        <button className="link review-more" onClick={() => setExpanded(!expanded)}>
          {expanded ? 'Свернуть' : 'Читать полностью'}
        </button>
      )}
      {expanded && (
        <div className="review-actions">
          <button className="btn btn-secondary btn-sm" disabled={busy} onClick={copy}>
            Скопировать
          </button>
          {canManage && (
            <>
              <button className="btn btn-primary btn-sm" disabled={busy} onClick={send}>
                📤 В чат
              </button>
              {!manual && (
                <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => save({ review_variant: variant + 1 })}>
                  🔄 Другой вариант
                </button>
              )}
              <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setEditing(true)}>
                ✏️ Править
              </button>
            </>
          )}
        </div>
      )}
      {expanded && canManage && t.review_sent_at && (
        <div className="muted small">Отправлено в чат {new Date(t.review_sent_at).toLocaleString('ru', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}</div>
      )}
      <EditSheet
        open={editing}
        initial={text}
        manual={manual}
        busy={busy}
        onClose={() => setEditing(false)}
        onSave={async (v) => {
          await save({ review: v })
          setEditing(false)
        }}
        onReset={async () => {
          if (!(await confirmAction('Вернуть автоматическую рецензию? Ручной текст будет удалён.'))) return
          await save({ review: null })
          setEditing(false)
        }}
      />
    </div>
  )
}

/** Абзац рецензии: **заголовок** — жирным, строки — с переносами */
function ReviewBlock({ text }: { text: string }) {
  return (
    <p>
      {text.split('\n').map((line, i) => (
        <Fragment key={i}>
          {i > 0 && <br />}
          {bold(line)}
        </Fragment>
      ))}
    </p>
  )
}

function bold(line: string): ReactNode[] {
  return line.split(/(\*\*.+?\*\*)/g).map((part, i) => (part.startsWith('**') && part.endsWith('**') ? <b key={i}>{part.slice(2, -2)}</b> : part))
}

function EditSheet({
  open,
  initial,
  manual,
  busy,
  onClose,
  onSave,
  onReset,
}: {
  open: boolean
  initial: string
  manual: boolean
  busy: boolean
  onClose(): void
  onSave(v: string): void
  onReset(): void
}) {
  const [value, setValue] = useState(initial)
  useEffect(() => {
    if (open) setValue(initial)
  }, [open, initial])
  const trimmed = value.trim()
  return (
    <Sheet open={open} title="Рецензия турнира" onClose={onClose}>
      <div className="form">
        <textarea className="review-input" value={value} onChange={(e) => setValue(e.target.value)} rows={16} maxLength={MAX_LENGTH} />
        <div className="field-hint">
          **Заголовок** — жирная строка, пустая строка — новый абзац. {value.length}/{MAX_LENGTH}
        </div>
        <button className="btn btn-primary btn-block" disabled={busy || !trimmed || trimmed === initial.trim()} onClick={() => onSave(trimmed)}>
          Сохранить
        </button>
        {manual && (
          <button className="btn btn-ghost btn-block" disabled={busy} onClick={onReset}>
            Вернуть автоматическую
          </button>
        )}
      </div>
    </Sheet>
  )
}
