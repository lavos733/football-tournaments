import { useEffect, useState, type FormEvent } from 'react'
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { startAnalytics, trackPage } from './lib/analytics'
import { browserLoginAllowed, useAuth } from './lib/auth'
import { isConfigured, supabase } from './lib/supabase'
import { inTelegram, launchDiag, looksLikeTelegram, tgUserName } from './lib/telegram'
import { Toaster, toastError } from './lib/toast'
import TournamentsPage from './pages/TournamentsPage'
import TournamentPage from './pages/TournamentPage'
import TournamentTeamPage from './pages/TournamentTeamPage'
import MatchPage from './pages/MatchPage'
import SeriesPage from './pages/SeriesPage'
import PlayersPage from './pages/PlayersPage'
import PlayerPage from './pages/PlayerPage'
import TeamsPage from './pages/TeamsPage'
import TeamPage from './pages/TeamPage'
import ProfilePage from './pages/ProfilePage'
import MonthAwardsPage from './pages/MonthAwardsPage'
import AnalyticsPage from './pages/AnalyticsPage'

export default function App() {
  const { loading, userId, error, retry } = useAuth()
  const location = useLocation()
  useEffect(() => trackPage(location.pathname), [location.pathname])
  useEffect(() => {
    if (!userId) return
    startAnalytics()
    // не привязан к игроку — бот напомнит найти себя (сервер сам решает, писать ли: раз в 3 дня, не больше 3 раз)
    if (inTelegram) supabase.functions.invoke('link-reminder').catch(() => {})
  }, [userId])

  if (!isConfigured) return <SetupScreen />
  if (loading) return <div className="welcome"><div className="welcome-logo">⚽</div><p className="muted">Входим…</p></div>
  if (error) return <AuthErrorScreen text={error} onRetry={retry} />
  if (!userId) {
    if (inTelegram) return <AuthErrorScreen text="Не удалось войти через Telegram" onRetry={retry} />
    return browserLoginAllowed ? <WelcomeScreen /> : <OpenInTelegramScreen />
  }

  return (
    <div className="app">
      <Routes>
        <Route path="/" element={<Navigate to="/tournaments" replace />} />
        <Route path="/tournaments" element={<TournamentsPage />} />
        <Route path="/tournaments/:id" element={<TournamentPage />} />
        <Route path="/tournaments/:id/teams/:teamId" element={<TournamentTeamPage />} />
        <Route path="/tournaments/:id/matches/:matchId" element={<MatchPage />} />
        <Route path="/series/:id" element={<SeriesPage />} />
        <Route path="/players" element={<PlayersPage />} />
        <Route path="/players/:id" element={<PlayerPage />} />
        <Route path="/teams" element={<TeamsPage />} />
        <Route path="/teams/:id" element={<TeamPage />} />
        <Route path="/profile" element={<ProfilePage />} />
        <Route path="/awards" element={<MonthAwardsPage />} />
        <Route path="/analytics" element={<AnalyticsPage />} />
        <Route path="*" element={<Navigate to="/tournaments" replace />} />
      </Routes>
      <nav className="tabbar">
        <NavLink to="/tournaments">
          <span className="tab-icon">🏆</span>Турниры
        </NavLink>
        <NavLink to="/players">
          <span className="tab-icon">👤</span>Игроки
        </NavLink>
        <NavLink to="/teams">
          <span className="tab-icon">👕</span>Команды
        </NavLink>
        <NavLink to="/profile">
          <span className="tab-icon">⚙️</span>Профиль
        </NavLink>
      </nav>
      <Toaster />
    </div>
  )
}

function WelcomeScreen() {
  const { signIn } = useAuth()
  const [name, setName] = useState(tgUserName())
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    try {
      await signIn(name.trim())
    } catch (err) {
      toastError(err)
      setBusy(false)
    }
  }

  return (
    <div className="welcome">
      <div className="welcome-logo">⚽</div>
      <h1>Турниры</h1>
      <p className="muted">Товарищеские турниры, команды и статистика игроков</p>
      <form className="form" onSubmit={submit}>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Как тебя зовут?" required autoFocus />
        <button className="btn btn-primary btn-block" disabled={busy || !name.trim()}>
          {busy ? 'Входим…' : 'Начать'}
        </button>
      </form>
      <Toaster />
    </div>
  )
}

function AuthErrorScreen({ text, onRetry }: { text: string; onRetry(): void }) {
  return (
    <div className="welcome">
      <div className="welcome-logo">⚠️</div>
      <h1>Не получилось войти</h1>
      <p className="muted">{text}</p>
      <button className="btn btn-primary btn-block" onClick={onRetry}>
        Попробовать снова
      </button>
    </div>
  )
}

function OpenInTelegramScreen() {
  if (looksLikeTelegram) {
    // открыто в Telegram, но он не передал данные для входа
    return (
      <div className="welcome">
        <div className="welcome-logo">⚽</div>
        <h1>Не получилось войти</h1>
        <p className="muted">
          Telegram не передал данные для входа. Закройте приложение и откройте его кнопкой «Открыть» в чате с ботом. Если не поможет —
          обновите Telegram и выключите VPN или блокировщик рекламы.
        </p>
        <button className="btn btn-primary btn-block" onClick={() => window.location.reload()}>
          Попробовать снова
        </button>
        <p className="muted small">{launchDiag}</p>
      </div>
    )
  }
  return (
    <div className="welcome">
      <div className="welcome-logo">⚽</div>
      <h1>Турниры</h1>
      <p className="muted">Приложение открывается из Telegram — через кнопку в нашем боте.</p>
    </div>
  )
}

function SetupScreen() {
  return (
    <div className="welcome">
      <div className="welcome-logo">🔧</div>
      <h1>Нужно подключить Supabase</h1>
      <p className="muted">
        Создайте файл <code>.env</code> по образцу <code>.env.example</code> и перезапустите приложение.
      </p>
    </div>
  )
}
