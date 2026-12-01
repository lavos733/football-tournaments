interface TgUser {
  id: number
  first_name: string
  last_name?: string
  username?: string
}

interface TgWebApp {
  initData: string
  setHeaderColor?(color: string): void
  setBackgroundColor?(color: string): void
  initDataUnsafe?: { user?: TgUser }
  colorScheme?: 'light' | 'dark'
  ready(): void
  expand(): void
  showConfirm?(message: string, cb: (ok: boolean) => void): void
  enableClosingConfirmation?(): void
  disableClosingConfirmation?(): void
  disableVerticalSwipes?(): void
  enableVerticalSwipes?(): void
  BackButton: { show(): void; hide(): void; onClick(cb: () => void): void; offClick(cb: () => void): void }
  HapticFeedback?: { notificationOccurred(type: 'success' | 'error' | 'warning'): void }
}

/** Объект Telegram из telegram-web-app.js; undefined, если скрипт не загрузился (плохая сеть, VPN, блокировщик) */
export const tg: TgWebApp | undefined = (window as unknown as { Telegram?: { WebApp?: TgWebApp } }).Telegram?.WebApp

/** Параметры запуска, которые Telegram передаёт в адресе: #tgWebAppData=…&tgWebAppVersion=… */
const launchParams = (() => {
  try {
    const p = new URLSearchParams(window.location.hash.slice(1))
    if (p.get('tgWebAppData')) sessionStorage.setItem('tgLaunch', window.location.hash.slice(1))
    return new URLSearchParams(p.get('tgWebAppData') ? window.location.hash.slice(1) : sessionStorage.getItem('tgLaunch') ?? '')
  } catch {
    return new URLSearchParams()
  }
})()

/** Подписанные данные для входа: от скрипта Telegram, а если он не загрузился — из адреса запуска */
export const initData: string = tg?.initData || launchParams.get('tgWebAppData') || ''

/** true — открыто внутри Telegram, false — в обычном браузере */
export const inTelegram = Boolean(initData)

/** Кнопки и окна Telegram доступны (скрипт загрузился) */
export const tgApi = inTelegram && Boolean(tg)

/** Признаки, что страница открыта в Telegram, даже если данных для входа нет */
export const looksLikeTelegram =
  inTelegram || Boolean(tg) || launchParams.has('tgWebAppVersion') || 'TelegramWebviewProxy' in window

/** Тех. сведения для экрана ошибки — чтобы понять, почему не вышло войти */
export const launchDiag = [
  `скрипт: ${tg ? 'есть' : 'нет'}`,
  `данные: ${initData ? 'есть' : 'нет'}`,
  `версия: ${(tg as { version?: string } | undefined)?.version ?? launchParams.get('tgWebAppVersion') ?? '—'}`,
  `платформа: ${(tg as { platform?: string } | undefined)?.platform ?? launchParams.get('tgWebAppPlatform') ?? '—'}`,
].join(' · ')

export function tgUser(): TgUser | undefined {
  if (tg?.initDataUnsafe?.user) return tg.initDataUnsafe.user
  try {
    const raw = new URLSearchParams(initData).get('user')
    return raw ? (JSON.parse(raw) as TgUser) : undefined
  } catch {
    return undefined
  }
}

export function initTelegram() {
  if (!tgApi || !tg) return
  tg.ready()
  tg.expand()
  if (tg.colorScheme) document.documentElement.dataset.theme = tg.colorScheme
  // шапка Telegram в цвет нашей тёмной шапки
  tg.setHeaderColor?.(tg.colorScheme === 'dark' ? '#00141b' : '#001e28')
}

export function tgUserName(): string {
  const u = tgUser()
  return u ? [u.first_name, u.last_name].filter(Boolean).join(' ') : ''
}

export function confirmAction(message: string): Promise<boolean> {
  if (tgApi && tg?.showConfirm) return new Promise((resolve) => tg!.showConfirm!(message, resolve))
  return Promise.resolve(window.confirm(message))
}

/** На время ведения матча: закрытие — только с подтверждением, свайп вниз не сворачивает приложение. Возвращает отмену. */
export function guardClosing(): () => void {
  if (!tgApi || !tg) return () => {}
  tg.enableClosingConfirmation?.()
  tg.disableVerticalSwipes?.()
  return () => {
    tg!.disableClosingConfirmation?.()
    tg!.enableVerticalSwipes?.()
  }
}

export function haptic(type: 'success' | 'error' | 'warning') {
  tg?.HapticFeedback?.notificationOccurred(type)
}
