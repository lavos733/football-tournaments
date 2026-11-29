-- Рецензия турнира.
--   review          — текст, написанный или поправленный вручную; null — показывается автоматическая рецензия
--   review_variant  — номер варианта формулировок автоматической рецензии («Другой вариант»)
--   review_sent_at  — когда рецензию последний раз отправили в чат (ставит функция tournament-post)
-- Менять могут организатор и судьи турнира (политика update из 007).
-- Вставить целиком в Supabase → SQL Editor → Run (после 001–016)

alter table public.tournaments
  add column if not exists review         text,
  add column if not exists review_variant integer not null default 0,
  add column if not exists review_sent_at timestamptz;

alter table public.tournaments drop constraint if exists tournaments_review_length;
alter table public.tournaments add constraint tournaments_review_length check (review is null or char_length(review) <= 4000);

grant update (review, review_variant) on public.tournaments to authenticated;
