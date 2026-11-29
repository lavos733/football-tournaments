import { useState } from 'react'
import { Link } from 'react-router-dom'

export interface AwardView {
  award: string
  emoji: string
  title: string
  description: string
  value: string
  runners_up: { name: string; value: string }[]
  note: string | null
  player_id: string
  partner_id: string | null
  playerName: string
  partnerName: string | null
}

/** Кто второй игрок в награде на двоих */
function partnerLabel(a: AwardView): string | null {
  if (!a.partnerName) return null
  if (a.award === 'duo') return `${a.playerName} → ${a.partnerName}`
  if (a.award === 'nemesis') return `соперник: ${a.partnerName}`
  if (a.award === 'favorite_victim') return `вратарь: ${a.partnerName}`
  return a.partnerName
}

/**
 * Список наград. withWinner — показывать победителя (экран месяца); без него — для профиля игрока.
 * withNotes — пояснения, как решились равенства (видит администратор).
 */
export function AwardList({ items, withWinner, withNotes, limit }: { items: AwardView[]; withWinner?: boolean; withNotes?: boolean; limit?: number }) {
  const [all, setAll] = useState(false)
  const shown = limit && !all ? items.slice(0, limit) : items
  return (
    <div className="list card">
      {shown.map((a) => {
        const pair = partnerLabel(a)
        return (
          <div key={a.award} className="award-row">
            <span className="award-emoji" aria-hidden>
              {a.emoji}
            </span>
            <div className="award-main">
              <div className="award-title">{a.title}</div>
              {withWinner && (
                <Link to={`/players/${a.player_id}`} className="award-winner">
                  {a.award === 'duo' && pair ? pair : a.playerName}
                </Link>
              )}
              <div className="award-value">
                {a.value}
                {pair && !(withWinner && a.award === 'duo') && <span className="muted"> · {pair}</span>}
              </div>
              {a.runners_up.length > 0 && (
                <div className="award-runners">
                  Следом: {a.runners_up.map((r) => `${r.name} — ${r.value}`).join(' · ')}
                </div>
              )}
              {withNotes && a.note && <div className="award-note">{a.note}</div>}
              {withNotes && <div className="award-desc">{a.description}</div>}
            </div>
          </div>
        )
      })}
      {limit && items.length > limit && (
        <button type="button" className="award-more" onClick={() => setAll(!all)}>
          {all ? 'Свернуть' : `Показать все · ${items.length}`}
        </button>
      )}
    </div>
  )
}
