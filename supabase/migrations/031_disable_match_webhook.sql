-- Universal пока не нужен: перестаём слать события матча в match-webhook.
-- Каждое изменение матча, события, замены, смены вратаря и командной статистики
-- вызывало edge function match-webhook (а она — universal-sync), это лишние вызовы.
-- Функция match_webhook_notify() остаётся: чтобы вернуть, пересоздать триггеры из 024 и 027.

drop trigger if exists match_webhook on public.matches;
drop trigger if exists match_webhook on public.match_events;
drop trigger if exists match_webhook on public.match_gk_changes;
drop trigger if exists match_webhook on public.match_subs;
drop trigger if exists match_webhook on public.match_team_stats;
